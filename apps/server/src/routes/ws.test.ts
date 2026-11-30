import { afterEach, describe, expect, test } from 'bun:test';
import type { ServerWsEvent } from '@assistant/shared';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createDatabase } from '../db/client.ts';
import { createConversation, listMessagesByConversation } from '../db/repositories.ts';
import { seedDefaultRoles } from '../db/seed.ts';
import { SentenceBuffer } from '../pipeline/sentence-buffer.ts';
import { HttpInferenceProvider, type InferenceProvider } from '../providers/inference.ts';
import type { LLMProvider } from '../providers/llm.ts';

function createTestEnv() {
  const { db, sqlite } = createDatabase(':memory:');
  seedDefaultRoles(db);
  const config = loadConfig({});
  return { db, sqlite, config };
}

describe('SentenceBuffer', () => {
  test('splits complete sentences and preserves abbreviations and decimals', () => {
    const buf = new SentenceBuffer();
    const out: string[] = [];

    for (const token of ['Dr. ', 'Smith ', 'has ', '3.14 ', 'pies. ', 'Wow! ', 'Ready?']) {
      out.push(...buf.push(token));
    }
    out.push(...buf.flush());

    expect(out).toEqual(['Dr. Smith has 3.14 pies.', 'Wow!', 'Ready?']);
  });
});

describe('WebSocket /ws/session/:conversationId', () => {
  const cleanupFns: Array<() => void> = [];

  afterEach(() => {
    while (cleanupFns.length > 0) {
      cleanupFns.pop()!();
    }
  });

  test('returns 404 when upgrading for an unknown conversation', async () => {
    const { db, sqlite, config } = createTestEnv();
    const mockLlm: LLMProvider = {
      name: 'mock',
      async *streamChat() {},
    };
    const mockInference: InferenceProvider = {
      name: 'mock',
      async detectSpeech(_a, sampleRate) {
        return { isSpeech: false, probability: 0, sampleRate };
      },
      async transcribe() {
        return { text: '', language: 'en', durationSeconds: 0 };
      },
      async synthesize() {
        return { audio: new Uint8Array([1, 2]), mimeType: 'audio/wav', sampleRate: 24000 };
      },
    };

    const app = createApp({
      config,
      db,
      llmProvider: mockLlm,
      inferenceProvider: mockInference,
    });
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: app.fetch,
      websocket: app.websocket,
    });
    cleanupFns.push(() => {
      server.stop(true);
      sqlite.close();
    });

    const res = await fetch(`http://127.0.0.1:${server.port}/ws/session/missing-id`);
    expect(res.status).toBe(404);
  });

  test('runs voice pipeline: mic.start -> VAD -> STT -> LLM -> sentence-chunked TTS', async () => {
    const { db, sqlite, config } = createTestEnv();
    const seededRoles = (await (
      await createApp({ config, db }).fetch(new Request('http://localhost/api/roles'))
    ).json()) as Array<{ id: string }>;
    const conv = createConversation(db, { roleId: seededRoles[0]!.id });

    const ttsSentences: string[] = [];
    const mockLlm: LLMProvider = {
      name: 'mock',
      async *streamChat(_req: Parameters<LLMProvider['streamChat']>[0]) {
        for (const tok of ['Hello ', 'there. ', 'How ', 'are ', 'you?']) {
          yield tok;
        }
      },
    };
    const mockInference: InferenceProvider = {
      name: 'mock',
      async detectSpeech(_audio, sampleRate) {
        return { isSpeech: true, probability: 0.95, sampleRate };
      },
      async transcribe() {
        return { text: 'Hi assistant', language: 'en', durationSeconds: 0.5 };
      },
      async synthesize(text) {
        ttsSentences.push(text);
        return {
          audio: new TextEncoder().encode(`wav:${text}`),
          mimeType: 'audio/wav',
          sampleRate: 24000,
        };
      },
    };

    const app = createApp({
      config,
      db,
      llmProvider: mockLlm,
      inferenceProvider: mockInference,
    });
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: app.fetch,
      websocket: app.websocket,
    });
    cleanupFns.push(() => {
      server.stop(true);
      sqlite.close();
    });

    const events: ServerWsEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/session/${conv.id}`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out waiting for pipeline completion. Events: ${JSON.stringify(events)}`));
      }, 4000);

      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        const parsed = JSON.parse(e.data) as ServerWsEvent;
        events.push(parsed);
        if (
          parsed.type === 'pipeline.status' &&
          parsed.status === 'idle' &&
          events.some((ev) => ev.type === 'llm.done')
        ) {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('WebSocket error'));
      };
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'mic.start', sampleRate: 16000, channels: 1 }));
        // Send 300ms of 16kHz s16le PCM (9600 bytes > 250ms VAD window & 200ms min utterance)
        ws.send(new Uint8Array(9600));
        ws.send(JSON.stringify({ type: 'mic.stop' }));
      };
    });

    expect(events.some((e) => e.type === 'transcript.final' && e.text === 'Hi assistant')).toBe(true);
    expect(events.some((e) => e.type === 'llm.done')).toBe(true);
    expect(ttsSentences).toEqual(['Hello there.', 'How are you?']);
    const ttsEvents = events.filter((e) => e.type === 'tts.audio');
    expect(ttsEvents).toHaveLength(2);

    const saved = listMessagesByConversation(db, conv.id);
    expect(saved.map((m) => [m.sender, m.content])).toEqual([
      ['user', 'Hi assistant'],
      ['assistant', 'Hello there. How are you?'],
    ]);
  });

  test('cancels in-flight LLM and TTS on pipeline.cancel', async () => {
    const { db, sqlite, config } = createTestEnv();
    const seededRoles = await (await createApp({ config, db }).fetch(new Request('http://localhost/api/roles'))).json() as Array<{ id: string }>;
    const conv = createConversation(db, { roleId: seededRoles[0]!.id });

    let ttsCalled = false;
    const mockLlm: LLMProvider = {
      name: 'mock-slow',
      async *streamChat(req: Parameters<LLMProvider['streamChat']>[0]) {
        yield 'First ';
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2000);
          req.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        if (!req.signal?.aborted) {
          yield 'sentence. Second sentence.';
        }
      },
    };
    const mockInference: InferenceProvider = {
      name: 'mock',
      async detectSpeech(_a, sampleRate) {
        return { isSpeech: false, probability: 0, sampleRate };
      },
      async transcribe() {
        return { text: '', language: 'en', durationSeconds: 0 };
      },
      async synthesize() {
        ttsCalled = true;
        return { audio: new Uint8Array([1, 2]), mimeType: 'audio/wav', sampleRate: 24000 };
      },
    };

    const app = createApp({
      config,
      db,
      llmProvider: mockLlm,
      inferenceProvider: mockInference,
    });
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: app.fetch,
      websocket: app.websocket,
    });
    cleanupFns.push(() => {
      server.stop(true);
      sqlite.close();
    });

    const events: ServerWsEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/session/${conv.id}`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('Timed out waiting for cancel'));
      }, 3000);

      let sentCancel = false;
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        const parsed = JSON.parse(e.data) as ServerWsEvent;
        events.push(parsed);

        if (parsed.type === 'llm.token' && !sentCancel) {
          sentCancel = true;
          ws.send(JSON.stringify({ type: 'pipeline.cancel', reason: 'user_stop' }));
        } else if (sentCancel && parsed.type === 'pipeline.status' && parsed.status === 'idle') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('WebSocket error'));
      };
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'text.message', content: 'Hello', ttsEnabled: true }));
      };
    });

    expect(ttsCalled).toBe(false);
    expect(events.some((e) => e.type === 'tts.audio')).toBe(false);
    expect(events.some((e) => e.type === 'pipeline.cancelled' && e.reason === 'user_stop')).toBe(
      true,
    );
  });

  test('triggers voice barge-in when VAD detects speech during an active assistant turn', async () => {
    const { db, sqlite, config } = createTestEnv();
    const seededRoles = (await (
      await createApp({ config, db }).fetch(new Request('http://localhost/api/roles'))
    ).json()) as Array<{ id: string }>;
    const conv = createConversation(db, { roleId: seededRoles[0]!.id });

    // First window: speech, next 3 windows: silence (750ms hangover triggers STT + slow LLM),
    // 5th window: speech again while LLM is still streaming -> should trigger barge-in!
    let vadCalls = 0;
    const mockInference: InferenceProvider = {
      name: 'mock',
      async detectSpeech(_audio, sampleRate) {
        vadCalls++;
        const isSpeech = vadCalls === 1 || vadCalls >= 5;
        return { isSpeech, probability: isSpeech ? 0.95 : 0.05, sampleRate };
      },
      async transcribe() {
        return { text: 'Tell me a story', language: 'en', durationSeconds: 0.3 };
      },
      async synthesize() {
        return { audio: new Uint8Array([1, 2]), mimeType: 'audio/wav', sampleRate: 24000 };
      },
    };
    const mockLlm: LLMProvider = {
      name: 'mock-slow',
      async *streamChat(req: Parameters<LLMProvider['streamChat']>[0]) {
        yield 'Once upon ';
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2000);
          req.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
      },
    };

    const app = createApp({
      config,
      db,
      llmProvider: mockLlm,
      inferenceProvider: mockInference,
    });
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: app.fetch,
      websocket: app.websocket,
    });
    cleanupFns.push(() => {
      server.stop(true);
      sqlite.close();
    });

    const events: ServerWsEvent[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/session/${conv.id}`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Timed out waiting for voice barge-in. Events: ${JSON.stringify(events)}`));
      }, 3000);

      let sentBargeInAudio = false;
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        const parsed = JSON.parse(e.data) as ServerWsEvent;
        events.push(parsed);

        if (parsed.type === 'llm.token' && !sentBargeInAudio) {
          sentBargeInAudio = true;
          // Send 250ms window (8000 bytes at 16kHz s16le) -> VAD call #5 returns speech
          ws.send(new Uint8Array(8000));
        } else if (parsed.type === 'pipeline.cancelled' && parsed.reason === 'barge_in') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error('WebSocket error'));
      };
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'mic.start', sampleRate: 16000, channels: 1 }));
        // 4 windows of 250ms (32000 bytes): 1 speech + 3 silence (750ms) -> triggers finalizeUtterance
        ws.send(new Uint8Array(32000));
      };
    });

    expect(events.some((e) => e.type === 'pipeline.cancelled' && e.reason === 'barge_in')).toBe(
      true,
    );
  });

  test('HttpInferenceProvider calls /vad, /stt, and /tts endpoints correctly', async () => {
    const mockSidecar = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/vad') {
          const sr = Number(url.searchParams.get('sample_rate'));
          return Response.json({ is_speech: true, probability: 0.91, sample_rate: sr });
        }
        if (url.pathname === '/stt') {
          return Response.json({ text: 'hello world', language: 'en', duration_seconds: 0.4 });
        }
        if (url.pathname === '/tts') {
          const body = (await req.json()) as { text: string; voice_id: string | null };
          return new Response(new TextEncoder().encode(`wav:${body.text}`), {
            headers: {
              'Content-Type': 'audio/wav',
              'X-Sample-Rate': '24000',
            },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    });
    cleanupFns.push(() => mockSidecar.stop(true));

    const provider = new HttpInferenceProvider(`http://127.0.0.1:${mockSidecar.port}`);
    const vad = await provider.detectSpeech(new Uint8Array(320), 16000);
    expect(vad).toEqual({ isSpeech: true, probability: 0.91, sampleRate: 16000 });

    const stt = await provider.transcribe(new Uint8Array(320), 16000);
    expect(stt).toEqual({ text: 'hello world', language: 'en', durationSeconds: 0.4 });

    const tts = await provider.synthesize('Hi there', { voiceId: 'default' });
    expect(tts.mimeType).toBe('audio/wav');
    expect(tts.sampleRate).toBe(24000);
    expect(new TextDecoder().decode(tts.audio)).toBe('wav:Hi there');
  });
});
