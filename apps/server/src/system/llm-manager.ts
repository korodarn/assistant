import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  LlmActivateRequest,
  LlmCatalogResponse,
  LlmRuntimeConfig,
  OllamaModelInfo,
  Qwen4ModelInfo,
} from '@assistant/shared';
import {
  OpenAICompatibleLLMProvider,
  type LLMProvider,
  type LLMStreamOptions,
} from '../providers/llm.ts';

const BYTES_PER_GIB = 1024 ** 3;
const SHARD_PATTERN = /^(.*?)-(\d{5})-of-(\d{5})\.gguf$/;
const QUANT_PATTERN = /(UD-(?:IQ|Q)\d+_[A-Z0-9_]+|(?:IQ|Q)\d+_[A-Z0-9_]+|BF16|F16|F32)/i;
const RECOMMENDED_DOWNLOAD_CMD = './scripts/download-model.sh UD-IQ3_XXS';
const STDERR_TAIL_LIMIT = 2000;
const STOP_SIGTERM_TIMEOUT_MS = 5000;
const OLLAMA_PROBE_TIMEOUT_MS = 2000;
const QWEN4_HEALTH_PROBE_TIMEOUT_MS = 1000;

export interface ManagedProcessLike {
  pid?: number;
  kill(signal?: number | NodeJS.Signals): void;
  exited: Promise<number>;
  stderr?: ReadableStream<Uint8Array> | null;
}

export interface LlmManagerOptions {
  initialConfig: LlmRuntimeConfig;
  ollamaBaseUrl: string;
  qwen4BinaryPath: string;
  qwen4ModelsDir: string;
  qwen4Port: number;
  fetchImpl?: typeof fetch;
  spawnImpl?: (
    cmd: string[],
    opts: { stderr: 'pipe'; stdout: 'ignore' },
  ) => ManagedProcessLike;
  healthPollIntervalMs?: number;
  healthTimeoutMs?: number;
}

interface OllamaTagModel {
  name?: string;
  model?: string;
  size?: number;
  details?: {
    parameter_size?: string;
    quantization_level?: string;
    family?: string;
  };
}

interface OllamaTagsPayload {
  models?: OllamaTagModel[];
}

interface OllamaPsModel {
  name?: string;
  model?: string;
  size?: number;
  size_vram?: number;
}

interface OllamaPsPayload {
  models?: OllamaPsModel[];
}

interface ShardGroup {
  dir: string;
  prefix: string;
  declaredTotal: number;
  shards: Array<{ index: number; filePath: string; sizeBytes: number }>;
}

/**
 * LLMProvider wrapper that always reads the currently active runtime config
 * so backend/model switches take effect immediately for subsequent chat turns.
 */
export class DynamicLLMProvider implements LLMProvider {
  readonly name = 'dynamic-llm';
  private readonly getConfig: () => LlmRuntimeConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(getConfig: () => LlmRuntimeConfig, fetchImpl: typeof fetch = fetch) {
    this.getConfig = getConfig;
    this.fetchImpl = fetchImpl;
  }

  async *streamChat(options: LLMStreamOptions): AsyncIterable<string> {
    const cfg = this.getConfig();
    const delegate = new OpenAICompatibleLLMProvider(
      {
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
      },
      this.fetchImpl,
    );
    yield* delegate.streamChat(options);
  }
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  init?: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractQuant(text: string): string {
  const match = QUANT_PATTERN.exec(text);
  return match?.[1] ? match[1].toUpperCase() : 'GGUF';
}

function collectGgufFiles(rootDir: string, maxDepth = 2): string[] {
  if (!existsSync(rootDir)) return [];
  const results: string[] = [];

  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          walk(fullPath, depth + 1);
        }
      } else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.toLowerCase().endsWith('.gguf')) {
        try {
          if (statSync(fullPath).isFile()) {
            results.push(fullPath);
          }
        } catch {
          // Ignore broken symlinks or unreadable files.
        }
      }
    }
  };

  walk(rootDir, 0);
  return results;
}

function buildQwen4Entry(
  modelsDir: string,
  entryFile: string,
  baseName: string,
  shardCount: number,
  totalBytes: number,
): Qwen4ModelInfo {
  const rel = path.relative(modelsDir, entryFile);
  const quant = extractQuant(`${rel} ${baseName}`);
  const totalGb = totalBytes / BYTES_PER_GIB;
  const estimatedVramGb = Math.max(4, Math.round((totalGb - 11.5) * 10) / 10);
  const estimatedRamGb = Math.round(Math.min(11.5, totalGb * 0.35) * 10) / 10;

  return {
    id: rel.replaceAll(path.sep, '/'),
    label: baseName,
    quant,
    entryFile,
    shardCount,
    totalBytes,
    estimatedVramGb,
    estimatedRamGb,
  };
}

/**
 * Scans `modelsDir` (up to depth 2) for GGUF files, grouping multi-shard sets
 * matching `<prefix>-00001-of-0000N.gguf` into single catalog entries.
 */
export function scanQwen4Models(modelsDir: string): Qwen4ModelInfo[] {
  const files = collectGgufFiles(modelsDir, 2);
  const groups = new Map<string, ShardGroup>();
  const entries: Qwen4ModelInfo[] = [];

  for (const filePath of files) {
    let sizeBytes = 0;
    try {
      sizeBytes = statSync(filePath).size;
    } catch {
      continue;
    }

    const dir = path.dirname(filePath);
    const fileName = path.basename(filePath);
    const shardMatch = SHARD_PATTERN.exec(fileName);

    if (shardMatch?.[1] && shardMatch[2] && shardMatch[3]) {
      const prefix = shardMatch[1];
      const index = Number.parseInt(shardMatch[2], 10);
      const declaredTotal = Number.parseInt(shardMatch[3], 10);
      const key = `${dir}\0${prefix}\0${declaredTotal}`;

      let group = groups.get(key);
      if (!group) {
        group = { dir, prefix, declaredTotal, shards: [] };
        groups.set(key, group);
      }
      group.shards.push({ index, filePath, sizeBytes });
    } else {
      const baseName = fileName.replace(/\.gguf$/i, '');
      entries.push(buildQwen4Entry(modelsDir, filePath, baseName, 1, sizeBytes));
    }
  }

  for (const group of groups.values()) {
    group.shards.sort((a, b) => a.index - b.index);
    const firstShard = group.shards.find((s) => s.index === 1) ?? group.shards[0];
    if (!firstShard) continue;
    const totalBytes = group.shards.reduce((sum, s) => sum + s.sizeBytes, 0);
    entries.push(
      buildQwen4Entry(modelsDir, firstShard.filePath, group.prefix, group.shards.length, totalBytes),
    );
  }

  entries.sort((a, b) => {
    if (a.totalBytes !== b.totalBytes) return a.totalBytes - b.totalBytes;
    return a.label.localeCompare(b.label);
  });

  return entries;
}

function defaultSpawn(
  cmd: string[],
  opts: { stderr: 'pipe'; stdout: 'ignore' },
): ManagedProcessLike {
  const proc = Bun.spawn(cmd, { stdout: opts.stdout, stderr: opts.stderr });
  return {
    pid: proc.pid,
    kill: (signal) => proc.kill(signal),
    exited: proc.exited,
    stderr: proc.stderr && typeof proc.stderr !== 'number' ? proc.stderr : null,
  };
}

function appendTail(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > STDERR_TAIL_LIMIT ? next.slice(next.length - STDERR_TAIL_LIMIT) : next;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Manages runtime LLM backend switching between mutually exclusive local
 * Qwen4 (`llama-server`), Ollama, and custom OpenAI-compatible endpoints.
 */
export class LlmManager {
  private activeConfig: LlmRuntimeConfig;
  private readonly ollamaBaseUrl: string;
  private readonly qwen4BinaryPath: string;
  private readonly qwen4ModelsDir: string;
  private readonly qwen4Port: number;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: (
    cmd: string[],
    opts: { stderr: 'pipe'; stdout: 'ignore' },
  ) => ManagedProcessLike;
  private readonly healthPollIntervalMs: number;
  private readonly healthTimeoutMs: number;

  private managedProc: ManagedProcessLike | null = null;
  private managedProcExited = false;
  private activeQwen4ModelFile: string | null = null;
  private activeQwen4ContextSize: number | null = null;

  readonly provider: DynamicLLMProvider;

  constructor(options: LlmManagerOptions) {
    this.activeConfig = { ...options.initialConfig };
    this.ollamaBaseUrl = stripTrailingSlashes(options.ollamaBaseUrl);
    this.qwen4BinaryPath = options.qwen4BinaryPath;
    this.qwen4ModelsDir = options.qwen4ModelsDir;
    this.qwen4Port = options.qwen4Port;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl = options.spawnImpl ?? defaultSpawn;
    this.healthPollIntervalMs = options.healthPollIntervalMs ?? 500;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 90_000;

    this.provider = new DynamicLLMProvider(() => this.activeConfig, this.fetchImpl);
  }

  getActiveConfig(): LlmRuntimeConfig {
    return { ...this.activeConfig };
  }

  private async probeQwen4Health(timeoutMs = QWEN4_HEALTH_PROBE_TIMEOUT_MS): Promise<boolean> {
    try {
      const res = await fetchWithTimeout(
        this.fetchImpl,
        `http://127.0.0.1:${this.qwen4Port}/health`,
        timeoutMs,
      );
      return res.ok;
    } catch {
      return false;
    }
  }

  private async fetchOllamaPs(): Promise<OllamaPsModel[]> {
    const res = await fetchWithTimeout(
      this.fetchImpl,
      `${this.ollamaBaseUrl}/api/ps`,
      OLLAMA_PROBE_TIMEOUT_MS,
    );
    if (!res.ok) return [];
    const payload = (await res.json()) as OllamaPsPayload;
    return Array.isArray(payload.models) ? payload.models : [];
  }

  async getCatalog(): Promise<LlmCatalogResponse> {
    const ollamaPromise = (async (): Promise<LlmCatalogResponse['ollama']> => {
      try {
        const tagsRes = await fetchWithTimeout(
          this.fetchImpl,
          `${this.ollamaBaseUrl}/api/tags`,
          OLLAMA_PROBE_TIMEOUT_MS,
        );
        if (!tagsRes.ok) {
          return {
            reachable: false,
            baseUrl: this.ollamaBaseUrl,
            models: [],
            error: `Ollama returned HTTP ${tagsRes.status}`,
          };
        }

        const tagsPayload = (await tagsRes.json()) as OllamaTagsPayload;
        const psModels = await this.fetchOllamaPs().catch(() => [] as OllamaPsModel[]);
        const loadedMap = new Map<string, number>();

        for (const ps of psModels) {
          const name = ps.name ?? ps.model;
          if (!name) continue;
          const vramBytes =
            typeof ps.size_vram === 'number'
              ? ps.size_vram
              : typeof ps.size === 'number'
                ? ps.size
                : 0;
          loadedMap.set(name, vramBytes);
        }

        const models: OllamaModelInfo[] = (Array.isArray(tagsPayload.models) ? tagsPayload.models : [])
          .map((item) => {
            const name = item.name ?? item.model ?? '';
            if (!name) return null;
            const loadedInVram = loadedMap.has(name);
            const entry: OllamaModelInfo = {
              name,
              sizeBytes: typeof item.size === 'number' ? item.size : 0,
              parameterSize: item.details?.parameter_size,
              quantizationLevel: item.details?.quantization_level,
              family: item.details?.family,
              loadedInVram,
              vramBytes: loadedInVram ? loadedMap.get(name) : undefined,
            };
            return entry;
          })
          .filter((entry): entry is OllamaModelInfo => entry !== null);

        return {
          reachable: true,
          baseUrl: this.ollamaBaseUrl,
          models,
        };
      } catch (err) {
        return {
          reachable: false,
          baseUrl: this.ollamaBaseUrl,
          models: [],
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })();

    const qwen4RunningPromise = this.probeQwen4Health(QWEN4_HEALTH_PROBE_TIMEOUT_MS);
    const qwen4Models = scanQwen4Models(this.qwen4ModelsDir);

    const [ollama, running] = await Promise.all([ollamaPromise, qwen4RunningPromise]);

    return {
      active: this.getActiveConfig(),
      ollama,
      qwen4: {
        binaryExists: existsSync(this.qwen4BinaryPath),
        modelsDir: this.qwen4ModelsDir,
        running,
        activeModelFile: this.activeQwen4ModelFile,
        activeContextSize: this.activeQwen4ContextSize,
        port: this.qwen4Port,
        models: qwen4Models,
        recommendedDownloadCmd: RECOMMENDED_DOWNLOAD_CMD,
      },
    };
  }

  /**
   * Unloads all currently loaded Ollama models from VRAM using `keep_alive: 0`.
   * Best-effort: never throws if Ollama is offline.
   */
  async evictOllamaModels(): Promise<string[]> {
    let loaded: OllamaPsModel[];
    try {
      loaded = await this.fetchOllamaPs();
    } catch {
      return [];
    }

    const evicted: string[] = [];
    for (const item of loaded) {
      const modelName = item.name ?? item.model;
      if (!modelName) continue;
      try {
        const res = await fetchWithTimeout(
          this.fetchImpl,
          `${this.ollamaBaseUrl}/api/generate`,
          3000,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: modelName, keep_alive: 0 }),
          },
        );
        if (res.ok) {
          evicted.push(modelName);
        }
      } catch {
        // Best-effort eviction; continue to next model.
      }
    }
    return evicted;
  }

  async stopManagedLlamaServer(): Promise<void> {
    const proc = this.managedProc;
    this.managedProc = null;
    this.managedProcExited = false;
    this.activeQwen4ModelFile = null;
    this.activeQwen4ContextSize = null;

    if (!proc) return;

    try {
      proc.kill('SIGTERM');
    } catch {
      return;
    }

    const exitedCleanly = await Promise.race([
      proc.exited.then(() => true).catch(() => true),
      delay(STOP_SIGTERM_TIMEOUT_MS).then(() => false),
    ]);

    if (!exitedCleanly) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
      await Promise.race([
        proc.exited.catch(() => -1),
        delay(2000),
      ]);
    }
  }

  private async activateQwen4(req: LlmActivateRequest): Promise<LlmRuntimeConfig> {
    const discovered = scanQwen4Models(this.qwen4ModelsDir);
    const modelFile = req.qwen4ModelFile?.trim() || discovered[0]?.entryFile;
    if (!modelFile) {
      throw new Error(
        `No Qwen4 GGUF model found in ${this.qwen4ModelsDir}. Download one with: ${RECOMMENDED_DOWNLOAD_CMD}`,
      );
    }
    if (!existsSync(modelFile)) {
      throw new Error(`Qwen4 model file does not exist: ${modelFile}`);
    }
    if (!existsSync(this.qwen4BinaryPath)) {
      throw new Error(`llama-server binary not found at: ${this.qwen4BinaryPath}`);
    }

    const rawCtx = req.qwen4ContextSize ?? this.activeConfig.qwen4ContextSize ?? 32768;
    const ctxSize = Number.isFinite(rawCtx) && rawCtx > 0 ? Math.round(rawCtx) : 32768;

    await this.evictOllamaModels();

    const canReuse =
      this.managedProc !== null &&
      !this.managedProcExited &&
      this.activeQwen4ModelFile === modelFile &&
      this.activeQwen4ContextSize === ctxSize;

    if (!canReuse) {
      await this.stopManagedLlamaServer();

      const args = [
        '--model', modelFile,
        '--alias', 'unsloth/Qwen4-35B-A3B',
        '--host', '127.0.0.1',
        '--port', String(this.qwen4Port),
        '-ngl', '99',
        '-ot', 'per_layer_token_embd=CPU',
        '-c', String(ctxSize),
        '-fa', 'on',
        '--cache-type-k', 'q8_0',
        '--cache-type-v', 'q8_0',
        '--jinja',
        '-t', '8',
      ];

      const proc = this.spawnImpl([this.qwen4BinaryPath, ...args], {
        stderr: 'pipe',
        stdout: 'ignore',
      });

      this.managedProc = proc;
      this.managedProcExited = false;
      this.activeQwen4ModelFile = modelFile;
      this.activeQwen4ContextSize = ctxSize;

      let stderrTail = '';
      const stderrDone = (async () => {
        if (!proc.stderr) return;
        const reader = proc.stderr.getReader();
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              stderrTail = appendTail(stderrTail, decoder.decode(value, { stream: true }));
            }
          }
          stderrTail = appendTail(stderrTail, decoder.decode());
        } catch {
          // Ignore stream teardown errors.
        } finally {
          reader.releaseLock();
        }
      })();

      let exitCode: number | null = null;
      const exitPromise = proc.exited
        .then((code) => {
          exitCode = code;
          if (this.managedProc === proc) {
            this.managedProcExited = true;
          }
          return code;
        })
        .catch(() => {
          exitCode = -1;
          if (this.managedProc === proc) {
            this.managedProcExited = true;
          }
          return -1;
        });

      const deadline = Date.now() + this.healthTimeoutMs;
      let ready = false;

      while (Date.now() < deadline) {
        if (exitCode !== null) {
          await Promise.race([stderrDone, delay(150)]);
          this.managedProc = null;
          this.activeQwen4ModelFile = null;
          this.activeQwen4ContextSize = null;
          const tail = stderrTail.trim();
          throw new Error(
            `llama-server exited early (code ${exitCode})${tail ? `: ${tail}` : ''}`,
          );
        }

        if (await this.probeQwen4Health(QWEN4_HEALTH_PROBE_TIMEOUT_MS)) {
          ready = true;
          break;
        }

        await Promise.race([delay(this.healthPollIntervalMs), exitPromise]);
      }

      if (!ready) {
        if (exitCode !== null) {
          await Promise.race([stderrDone, delay(150)]);
          this.managedProc = null;
          this.activeQwen4ModelFile = null;
          this.activeQwen4ContextSize = null;
          const tail = stderrTail.trim();
          throw new Error(
            `llama-server exited early (code ${exitCode})${tail ? `: ${tail}` : ''}`,
          );
        }
        await this.stopManagedLlamaServer();
        const tail = stderrTail.trim();
        throw new Error(
          `Timed out waiting for llama-server health endpoint after ${this.healthTimeoutMs}ms${tail ? `: ${tail}` : ''}`,
        );
      }
    }

    this.activeConfig = {
      backend: 'qwen4',
      baseUrl: `http://127.0.0.1:${this.qwen4Port}/v1`,
      apiKey: 'local',
      model: 'unsloth/Qwen4-35B-A3B',
      qwen4ModelFile: modelFile,
      qwen4ContextSize: ctxSize,
      qwen4Port: this.qwen4Port,
    };

    return this.getActiveConfig();
  }

  private async activateOllama(req: LlmActivateRequest): Promise<LlmRuntimeConfig> {
    await this.stopManagedLlamaServer();

    const model = req.model?.trim() ?? '';
    if (!model) {
      throw new Error('Ollama model name is required');
    }

    let reachable = false;
    try {
      const res = await fetchWithTimeout(
        this.fetchImpl,
        `${this.ollamaBaseUrl}/api/tags`,
        OLLAMA_PROBE_TIMEOUT_MS,
      );
      reachable = res.ok;
    } catch {
      reachable = false;
    }

    if (!reachable) {
      throw new Error(`Ollama is unreachable at ${this.ollamaBaseUrl}`);
    }

    this.activeConfig = {
      backend: 'ollama',
      baseUrl: `${this.ollamaBaseUrl}/v1`,
      apiKey: 'ollama',
      model,
    };

    return this.getActiveConfig();
  }

  private async activateCustom(req: LlmActivateRequest): Promise<LlmRuntimeConfig> {
    await this.stopManagedLlamaServer();

    const baseUrl = req.baseUrl?.trim() ?? '';
    const model = req.model?.trim() ?? '';
    if (!baseUrl) {
      throw new Error('Custom LLM baseUrl is required');
    }
    if (!model) {
      throw new Error('Custom LLM model is required');
    }

    this.activeConfig = {
      backend: 'custom',
      baseUrl,
      apiKey: req.apiKey?.trim() || 'local',
      model,
    };

    return this.getActiveConfig();
  }

  async activate(req: LlmActivateRequest): Promise<LlmRuntimeConfig> {
    switch (req.backend) {
      case 'qwen4':
        return this.activateQwen4(req);
      case 'ollama':
        return this.activateOllama(req);
      case 'custom':
        return this.activateCustom(req);
      default:
        throw new Error(`Unsupported LLM backend: ${String(req.backend)}`);
    }
  }

  async unloadAll(): Promise<void> {
    await this.stopManagedLlamaServer();
    await this.evictOllamaModels();
  }

  async dispose(): Promise<void> {
    await this.stopManagedLlamaServer();
  }
}
