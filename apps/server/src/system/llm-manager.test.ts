import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LlmRuntimeConfig } from '@assistant/shared';
import {
  DynamicLLMProvider,
  LlmManager,
  type ManagedProcessLike,
} from './llm-manager.ts';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function writeSizedFile(filePath: string, bytes: number): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, Buffer.alloc(bytes));
}

function makeFakeProc(options?: {
  stderrText?: string;
  autoExitCode?: number | null;
  onKill?: (signal?: number | NodeJS.Signals) => void;
}): ManagedProcessLike & { resolveExit: (code: number) => void } {
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });

  if (options?.autoExitCode !== undefined && options.autoExitCode !== null) {
    queueMicrotask(() => resolveExit(options.autoExitCode!));
  }

  const stderr = options?.stderrText
    ? new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(options.stderrText));
          controller.close();
        },
      })
    : new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });

  return {
    pid: 4242,
    exited,
    stderr,
    resolveExit,
    kill(signal) {
      options?.onKill?.(signal);
      resolveExit(0);
    },
  };
}

function asFetch(
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function defaultLlmConfig(overrides?: Partial<LlmRuntimeConfig>): LlmRuntimeConfig {
  return {
    backend: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: 'ollama',
    model: 'qwen2.5:14b',
    ...overrides,
  };
}

describe('LlmManager', () => {
  test('groups multi-shard GGUF files and merges Ollama /api/tags + /api/ps', async () => {
    const root = createTempDir('llm-mgr-catalog-');
    const modelsDir = path.join(root, 'models');
    const binaryPath = path.join(root, 'llama-server');
    writeFileSync(binaryPath, '#!/bin/sh\n');

    // UD-IQ4_XS (2 shards)
    const iq4Dir = path.join(modelsDir, 'UD-IQ4_XS');
    writeSizedFile(
      path.join(iq4Dir, 'Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf'),
      1024,
    );
    writeSizedFile(
      path.join(iq4Dir, 'Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf'),
      2048,
    );

    // UD-IQ3_XXS (2 shards, smaller)
    const iq3Dir = path.join(modelsDir, 'UD-IQ3_XXS');
    writeSizedFile(
      path.join(iq3Dir, 'Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf'),
      512,
    );
    writeSizedFile(
      path.join(iq3Dir, 'Qwen4-35B-A3B-UD-IQ3_XXS-00002-of-00002.gguf'),
      512,
    );

    // Single unsharded GGUF
    writeSizedFile(path.join(modelsDir, 'tiny-Q4_K_M.gguf'), 256);

    const fakeFetch = asFetch(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return Response.json({
          models: [
            {
              name: 'qwen2.5:14b',
              size: 9_000_000_000,
              details: { parameter_size: '14.8B', quantization_level: 'Q4_K_M', family: 'qwen2' },
            },
            {
              name: 'llama3.2:3b',
              size: 2_000_000_000,
              details: { parameter_size: '3.2B', quantization_level: 'Q4_K_M', family: 'llama' },
            },
          ],
        });
      }
      if (url === 'http://127.0.0.1:11434/api/ps') {
        return Response.json({
          models: [{ name: 'qwen2.5:14b', size: 9_500_000_000, size_vram: 9_500_000_000 }],
        });
      }
      if (url === 'http://127.0.0.1:8080/health') {
        return new Response('offline', { status: 503 });
      }
      return new Response('not found', { status: 404 });
    });

    const manager = new LlmManager({
      initialConfig: defaultLlmConfig(),
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      qwen4BinaryPath: binaryPath,
      qwen4ModelsDir: modelsDir,
      qwen4Port: 8080,
      fetchImpl: fakeFetch,
    });

    const catalog = await manager.getCatalog();

    expect(catalog.ollama.reachable).toBe(true);
    expect(catalog.ollama.models).toHaveLength(2);
    expect(catalog.ollama.models[0]?.loadedInVram).toBe(true);
    expect(catalog.ollama.models[0]?.vramBytes).toBe(9_500_000_000);
    expect(catalog.ollama.models[1]?.loadedInVram).toBe(false);

    expect(catalog.qwen4.binaryExists).toBe(true);
    expect(catalog.qwen4.running).toBe(false);
    expect(catalog.qwen4.recommendedDownloadCmd).toBe('./scripts/download-model.sh UD-IQ3_XXS');
    expect(catalog.qwen4.models).toHaveLength(3);

    const iq4 = catalog.qwen4.models.find((m) => m.quant === 'UD-IQ4_XS');
    const iq3 = catalog.qwen4.models.find((m) => m.quant === 'UD-IQ3_XXS');
    const single = catalog.qwen4.models.find((m) => m.quant === 'Q4_K_M');

    expect(iq4?.shardCount).toBe(2);
    expect(iq4?.totalBytes).toBe(3072);
    expect(iq4?.entryFile.endsWith('00001-of-00002.gguf')).toBe(true);

    expect(iq3?.shardCount).toBe(2);
    expect(iq3?.totalBytes).toBe(1024);
    expect(iq3?.entryFile.endsWith('00001-of-00002.gguf')).toBe(true);

    expect(single?.shardCount).toBe(1);
    expect(single?.totalBytes).toBe(256);
  });

  test('activating Qwen4 evicts Ollama models BEFORE spawning llama-server with exact flags', async () => {
    const root = createTempDir('llm-mgr-qwen4-');
    const modelsDir = path.join(root, 'models');
    const binaryPath = path.join(root, 'llama-server');
    const modelFile = path.join(modelsDir, 'Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf');
    writeFileSync(binaryPath, '#!/bin/sh\n');
    writeSizedFile(modelFile, 128);

    const timeline: string[] = [];
    let capturedCmd: string[] = [];
    let evictedPayload: unknown = null;
    let killedSignals: Array<number | NodeJS.Signals | undefined> = [];
    let spawned = false;

    const fakeFetch = asFetch(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'http://127.0.0.1:11434/api/ps') {
        return Response.json({ models: [{ name: 'qwen2.5:14b' }] });
      }
      if (url === 'http://127.0.0.1:11434/api/generate') {
        timeline.push('evict-ollama');
        evictedPayload = JSON.parse(String(init?.body ?? '{}'));
        return Response.json({ done: true });
      }
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return Response.json({ models: [{ name: 'qwen2.5:14b', size: 1000 }] });
      }
      if (url === 'http://127.0.0.1:8080/health') {
        return spawned ? new Response('ok', { status: 200 }) : new Response('no', { status: 503 });
      }
      return new Response('not found', { status: 404 });
    });

    const manager = new LlmManager({
      initialConfig: defaultLlmConfig(),
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      qwen4BinaryPath: binaryPath,
      qwen4ModelsDir: modelsDir,
      qwen4Port: 8080,
      fetchImpl: fakeFetch,
      healthPollIntervalMs: 10,
      healthTimeoutMs: 500,
      spawnImpl: (cmd) => {
        timeline.push('spawn-llama');
        capturedCmd = cmd;
        spawned = true;
        return makeFakeProc({
          onKill: (sig) => killedSignals.push(sig),
        });
      },
    });

    const activeQwen4 = await manager.activate({
      backend: 'qwen4',
      qwen4ModelFile: modelFile,
      qwen4ContextSize: 16384,
    });

    expect(timeline).toEqual(['evict-ollama', 'spawn-llama']);
    expect(evictedPayload).toEqual({ model: 'qwen2.5:14b', keep_alive: 0 });
    expect(capturedCmd).toEqual([
      binaryPath,
      '--model', modelFile,
      '--alias', 'unsloth/Qwen4-35B-A3B',
      '--host', '127.0.0.1',
      '--port', '8080',
      '-ngl', '99',
      '-ot', 'per_layer_token_embd=CPU',
      '-c', '16384',
      '-fa', 'on',
      '--cache-type-k', 'q8_0',
      '--cache-type-v', 'q8_0',
      '--jinja',
      '-t', '8',
    ]);
    expect(activeQwen4).toEqual({
      backend: 'qwen4',
      baseUrl: 'http://127.0.0.1:8080/v1',
      apiKey: 'local',
      model: 'unsloth/Qwen4-35B-A3B',
      qwen4ModelFile: modelFile,
      qwen4ContextSize: 16384,
      qwen4Port: 8080,
    });

    // Switching back to Ollama stops managed llama-server first.
    const activeOllama = await manager.activate({
      backend: 'ollama',
      model: 'qwen2.5:14b',
    });

    expect(killedSignals).toEqual(['SIGTERM']);
    expect(activeOllama).toEqual({
      backend: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      apiKey: 'ollama',
      model: 'qwen2.5:14b',
    });
  });

  test('early llama-server crash surfaces stderr tail immediately', async () => {
    const root = createTempDir('llm-mgr-crash-');
    const modelsDir = path.join(root, 'models');
    const binaryPath = path.join(root, 'llama-server');
    const modelFile = path.join(modelsDir, 'broken-UD-IQ3_XXS.gguf');
    writeFileSync(binaryPath, '#!/bin/sh\n');
    writeSizedFile(modelFile, 64);

    const fakeFetch = asFetch(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/api/ps')) return Response.json({ models: [] });
      return new Response('down', { status: 503 });
    });

    const manager = new LlmManager({
      initialConfig: defaultLlmConfig(),
      ollamaBaseUrl: 'http://127.0.0.1:11434',
      qwen4BinaryPath: binaryPath,
      qwen4ModelsDir: modelsDir,
      qwen4Port: 8080,
      fetchImpl: fakeFetch,
      healthPollIntervalMs: 10,
      healthTimeoutMs: 5000,
      spawnImpl: () =>
        makeFakeProc({
          stderrText: 'CUDA out of memory while allocating KV cache',
          autoExitCode: 137,
        }),
    });

    await expect(
      manager.activate({
        backend: 'qwen4',
        qwen4ModelFile: modelFile,
        qwen4ContextSize: 65536,
      }),
    ).rejects.toThrow(/CUDA out of memory while allocating KV cache/);
  });

  test('DynamicLLMProvider delegates streamChat to updated active config', async () => {
    let current = defaultLlmConfig({
      backend: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'model-a',
    });
    const seenRequests: Array<{ url: string; model: string }> = [];

    const fakeFetch = asFetch(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
      seenRequests.push({ url, model: body.model ?? '' });

      const sse = [
        `data: ${JSON.stringify({ choices: [{ delta: { content: `from:${body.model}` } }] })}\n\n`,
        'data: [DONE]\n\n',
      ].join('');
      return new Response(sse, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    });

    const provider = new DynamicLLMProvider(() => current, fakeFetch);

    const firstChunks: string[] = [];
    for await (const chunk of provider.streamChat({
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      firstChunks.push(chunk);
    }

    current = defaultLlmConfig({
      backend: 'custom',
      baseUrl: 'http://127.0.0.1:9999/v1',
      apiKey: 'secret',
      model: 'model-b',
    });

    const secondChunks: string[] = [];
    for await (const chunk of provider.streamChat({
      messages: [{ role: 'user', content: 'hello again' }],
    })) {
      secondChunks.push(chunk);
    }

    expect(firstChunks).toEqual(['from:model-a']);
    expect(secondChunks).toEqual(['from:model-b']);
    expect(seenRequests).toEqual([
      { url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'model-a' },
      { url: 'http://127.0.0.1:9999/v1/chat/completions', model: 'model-b' },
    ]);
  });
});
