import { describe, expect, test } from 'bun:test';
import { buildLLMMessages, buildRoleSystemPrompt } from '@assistant/shared';
import { createApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { createDatabase } from '../db/client.ts';
import { seedDefaultRoles } from '../db/seed.ts';
import {
  LLMProviderError,
  OpenAICompatibleLLMProvider,
  type LLMChatMessage,
  type LLMProvider,
  type LLMStreamOptions,
} from '../providers/llm.ts';

function setupTestServer(llmProvider: LLMProvider) {
  const config = loadConfig({
    DATABASE_URL: ':memory:',
    CORS_ORIGIN: 'http://localhost:5173',
  });
  const { db, sqlite } = createDatabase(':memory:');
  seedDefaultRoles(db);
  const app = createApp({ config, db, llmProvider });
  return { app, db, sqlite };
}

function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = 'message';
    let dataLine = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLine = line.slice(5).trim();
      }
    }
    if (dataLine) {
      frames.push({ event, data: JSON.parse(dataLine) as Record<string, unknown> });
    }
  }
  return frames;
}

describe('Prompt builder (@assistant/shared)', () => {
  test('applies concise guardrails for assistant mode and omits clamping for unrestricted RP', () => {
    const concisePrompt = buildRoleSystemPrompt({
      mode: 'assistant',
      systemPrompt: 'You are a helpful assistant.',
      brevityLevel: 'concise',
    });
    expect(concisePrompt).toContain('You are a helpful assistant.');
    expect(concisePrompt).toContain('1-3 sentences');

    const rpPrompt = buildRoleSystemPrompt({
      mode: 'rp',
      systemPrompt: 'You are Aria, a witty navigator.',
      brevityLevel: 'unrestricted',
    });
    expect(rpPrompt).toContain('You are Aria, a witty navigator.');
    expect(rpPrompt).not.toContain('1-3 sentences');
    expect(rpPrompt).toContain('[laughter]');

    const rpNoTags = buildRoleSystemPrompt(
      {
        mode: 'rp',
        systemPrompt: 'You are Aria.',
        brevityLevel: 'unrestricted',
      },
      { enableNonVerbalTags: false },
    );
    expect(rpNoTags).toBe('You are Aria.');
  });

  test('buildLLMMessages prepends system prompt and maps history', () => {
    const messages = buildLLMMessages(
      { mode: 'assistant', systemPrompt: 'Base', brevityLevel: 'balanced' },
      [
        { sender: 'user', content: 'Hi' },
        { sender: 'assistant', content: 'Hello!' },
      ],
    );

    expect(messages).toHaveLength(3);
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain('Base');
    expect(messages[1]).toEqual({ role: 'user', content: 'Hi' });
    expect(messages[2]).toEqual({ role: 'assistant', content: 'Hello!' });
  });
});

describe('OpenAICompatibleLLMProvider', () => {
  test('parses chunked SSE tokens and stops at [DONE]', async () => {
    const sseChunks = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" wor',
      'ld"}}]}\n\ndata: [DONE]\n\n',
    ];

    const fakeFetch = (async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of sseChunks) {
            controller.enqueue(new TextEncoder().encode(chunk));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new OpenAICompatibleLLMProvider(
      { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'local', model: 'test-model' },
      fakeFetch,
    );

    const tokens: string[] = [];
    for await (const token of provider.streamChat({
      messages: [{ role: 'user', content: 'Hi' }],
    })) {
      tokens.push(token);
    }

    expect(tokens.join('')).toBe('Hello world');
  });

  test('throws LLMProviderError on non-200 HTTP response', async () => {
    const fakeFetch = (async () =>
      new Response('model not found', { status: 404, statusText: 'Not Found' })) as unknown as typeof fetch;

    const provider = new OpenAICompatibleLLMProvider(
      { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'local', model: 'missing' },
      fakeFetch,
    );

    let caught: unknown;
    try {
      for await (const _ of provider.streamChat({
        messages: [{ role: 'user', content: 'Hi' }],
      })) {
        // noop
      }
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(LLMProviderError);
    expect((caught as LLMProviderError).status).toBe(404);
  });
});

describe('POST /api/conversations/:id/chat', () => {
  test('persists user message, auto-titles conversation, streams tokens, and persists assistant message', async () => {
    let capturedMessages: LLMChatMessage[] = [];
    const mockProvider: LLMProvider = {
      name: 'mock',
      async *streamChat(options: LLMStreamOptions) {
        capturedMessages = options.messages;
        yield 'Hello ';
        yield 'there!';
      },
    };

    const { app, sqlite } = setupTestServer(mockProvider);

    const rolesRes = await app.fetch(new Request('http://localhost/api/roles'));
    const roles = (await rolesRes.json()) as Array<{ id: string; name: string }>;
    const assistantRole = roles.find((r) => r.name === 'Concise Assistant')!;

    const convRes = await app.fetch(
      new Request('http://localhost/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleId: assistantRole.id }),
      }),
    );
    const conv = (await convRes.json()) as { id: string; title: string };
    expect(conv.title).toBe('Concise Assistant Chat');

    const chatRes = await app.fetch(
      new Request(`http://localhost/api/conversations/${conv.id}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'What is the capital of France?' }),
      }),
    );

    expect(chatRes.status).toBe(200);
    expect(chatRes.headers.get('Content-Type')).toContain('text/event-stream');

    const rawSse = await chatRes.text();
    const frames = parseSseFrames(rawSse);

    expect(frames[0]?.event).toBe('user.message');
    expect(frames[1]?.event).toBe('llm.start');
    expect(frames.filter((f) => f.event === 'llm.token').map((f) => f.data.token)).toEqual([
      'Hello ',
      'there!',
    ]);
    const doneFrame = frames.find((f) => f.event === 'llm.done');
    expect(doneFrame).toBeDefined();
    expect((doneFrame?.data.message as { content: string }).content).toBe('Hello there!');

    // Verify system prompt + user message were passed to LLM
    expect(capturedMessages[0]?.role).toBe('system');
    expect(capturedMessages[0]?.content).toContain('1-3 sentences');
    expect(capturedMessages[1]).toEqual({
      role: 'user',
      content: 'What is the capital of France?',
    });

    // Verify conversation auto-titled and both messages persisted
    const updatedConvRes = await app.fetch(
      new Request(`http://localhost/api/conversations/${conv.id}`),
    );
    const updatedConv = (await updatedConvRes.json()) as { title: string };
    expect(updatedConv.title).toBe('What is the capital of France?');

    const msgsRes = await app.fetch(
      new Request(`http://localhost/api/conversations/${conv.id}/messages`),
    );
    const msgs = (await msgsRes.json()) as Array<{ sender: string; content: string }>;
    expect(msgs.map((m) => [m.sender, m.content])).toEqual([
      ['user', 'What is the capital of France?'],
      ['assistant', 'Hello there!'],
    ]);

    sqlite.close();
  });

  test('supports regeneration without content and emits error event when LLM fails', async () => {
    let shouldFail = false;
    const mockProvider: LLMProvider = {
      name: 'mock',
      async *streamChat() {
        if (shouldFail) {
          throw new LLMProviderError('mock', 'Backend offline', 503);
        }
        yield 'Regenerated reply';
      },
    };

    const { app, sqlite } = setupTestServer(mockProvider);
    const rolesRes = await app.fetch(new Request('http://localhost/api/roles'));
    const roles = (await rolesRes.json()) as Array<{ id: string }>;

    const convRes = await app.fetch(
      new Request('http://localhost/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roleId: roles[0]!.id, title: 'Custom' }),
      }),
    );
    const conv = (await convRes.json()) as { id: string };

    // Seed a user message via REST
    await app.fetch(
      new Request(`http://localhost/api/conversations/${conv.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sender: 'user', content: 'Tell me a joke' }),
      }),
    );

    // Regenerate (no content in body)
    const regenRes = await app.fetch(
      new Request(`http://localhost/api/conversations/${conv.id}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );
    const regenFrames = parseSseFrames(await regenRes.text());
    expect(regenFrames.some((f) => f.event === 'user.message')).toBe(false);
    expect((regenFrames.find((f) => f.event === 'llm.done')?.data.message as { content: string }).content).toBe(
      'Regenerated reply',
    );

    // Now simulate LLM backend failure
    shouldFail = true;
    const errRes = await app.fetch(
      new Request(`http://localhost/api/conversations/${conv.id}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );
    const errFrames = parseSseFrames(await errRes.text());
    const errFrame = errFrames.find((f) => f.event === 'error');
    expect(errFrame?.data).toEqual({
      code: 'LLM_ERROR',
      message: 'Backend offline',
      stage: 'llm',
    });

    sqlite.close();
  });
});
