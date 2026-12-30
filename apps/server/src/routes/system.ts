import type { Database } from 'bun:sqlite';
import type {
  AppRuntimeSettings,
  AudioRuntimeConfig,
  AvatarRuntimeSettings,
  LlmActivateRequest,
  LlmBackendKind,
  LlmRuntimeConfig,
  VoiceCatalogResponse,
} from '@assistant/shared';
import {
  getStoredSettings,
  saveAudioSettings,
  saveLlmSettings,
  saveStoredSettings,
} from '../db/settings-repository.ts';
import { readHardwareStats } from '../system/hardware.ts';
import type { LlmManager } from '../system/llm-manager.ts';

const LLM_BACKENDS = new Set<LlmBackendKind>(['ollama', 'qwen4', 'custom']);
const PROXY_TIMEOUT_MS = 10_000;

export interface SystemRouteDependencies {
  sqlite: Database;
  defaultSettings: AppRuntimeSettings;
  llmManager: LlmManager;
  inferenceUrl: string;
  fetchImpl?: typeof fetch;
}

async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    throw new Error('Request body must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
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

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

function parseLlmActivateRequest(body: Record<string, unknown>): LlmActivateRequest {
  const backend = body.backend as LlmBackendKind;
  if (!LLM_BACKENDS.has(backend)) {
    throw new Error(`"backend" must be 'ollama', 'qwen4', or 'custom'`);
  }

  const req: LlmActivateRequest = { backend };
  if (typeof body.model === 'string') req.model = body.model;
  if (typeof body.baseUrl === 'string') req.baseUrl = body.baseUrl;
  if (typeof body.apiKey === 'string') req.apiKey = body.apiKey;
  if (typeof body.qwen4ModelFile === 'string') req.qwen4ModelFile = body.qwen4ModelFile;
  if (typeof body.qwen4ContextSize === 'number' && Number.isFinite(body.qwen4ContextSize)) {
    req.qwen4ContextSize = body.qwen4ContextSize;
  }
  return req;
}

function pickPartialSettings(
  body: Record<string, unknown>,
  current: AppRuntimeSettings,
): Partial<AppRuntimeSettings> {
  const partial: Partial<AppRuntimeSettings> = {};

  if (body.llm && typeof body.llm === 'object' && !Array.isArray(body.llm)) {
    partial.llm = {
      ...current.llm,
      ...(body.llm as Partial<LlmRuntimeConfig>),
    };
  }
  if (body.audio && typeof body.audio === 'object' && !Array.isArray(body.audio)) {
    partial.audio = {
      ...current.audio,
      ...(body.audio as Partial<AudioRuntimeConfig>),
    };
  }
  if (body.avatar && typeof body.avatar === 'object' && !Array.isArray(body.avatar)) {
    partial.avatar = {
      ...current.avatar,
      ...(body.avatar as Partial<AvatarRuntimeSettings>),
    };
  }

  return partial;
}

export async function handleSystemRequest(
  req: Request,
  url: URL,
  deps: SystemRouteDependencies,
  headers: HeadersInit,
): Promise<Response | null> {
  const pathname = url.pathname;
  if (!pathname.startsWith('/api/system/')) {
    return null;
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const inferenceBase = stripTrailingSlashes(deps.inferenceUrl);

  try {
    if (req.method === 'GET' && pathname === '/api/system/hardware') {
      const stats = await readHardwareStats();
      return Response.json(stats, { headers });
    }

    if (req.method === 'GET' && pathname === '/api/system/settings') {
      const stored = getStoredSettings(deps.sqlite, deps.defaultSettings);
      return Response.json(
        {
          ...stored,
          llm: deps.llmManager.getActiveConfig(),
        } satisfies AppRuntimeSettings,
        { headers },
      );
    }

    if (req.method === 'PATCH' && pathname === '/api/system/settings') {
      const body = await readJsonObject(req);
      const current = getStoredSettings(deps.sqlite, deps.defaultSettings);
      const partial = pickPartialSettings(body, current);
      const updated = saveStoredSettings(deps.sqlite, partial, deps.defaultSettings);
      return Response.json(updated, { headers });
    }

    if (req.method === 'GET' && pathname === '/api/system/llm/catalog') {
      const catalog = await deps.llmManager.getCatalog();
      return Response.json(catalog, { headers });
    }

    if (req.method === 'POST' && pathname === '/api/system/llm/activate') {
      const body = await readJsonObject(req);
      const activateReq = parseLlmActivateRequest(body);
      const active = await deps.llmManager.activate(activateReq);
      saveLlmSettings(deps.sqlite, active);
      const catalog = await deps.llmManager.getCatalog();
      return Response.json({ active, catalog }, { headers });
    }

    if (req.method === 'POST' && pathname === '/api/system/llm/unload') {
      await deps.llmManager.unloadAll();
      const catalog = await deps.llmManager.getCatalog();
      return Response.json({ ok: true, catalog }, { headers });
    }

    if (req.method === 'GET' && pathname === '/api/system/audio/status') {
      try {
        const res = await fetchWithTimeout(fetchImpl, `${inferenceBase}/health`, 3000);
        const text = await res.text();
        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          payload = { status: res.ok ? 'ok' : 'error', raw: text };
        }
        return Response.json(payload, { status: res.status, headers });
      } catch (err) {
        return Response.json(
          {
            status: 'unreachable',
            error: err instanceof Error ? err.message : 'Inference sidecar unreachable',
          },
          { status: 503, headers },
        );
      }
    }

    if (req.method === 'POST' && pathname === '/api/system/audio/configure') {
      const body = await readJsonObject(req);
      const current = getStoredSettings(deps.sqlite, deps.defaultSettings);
      const nextAudio: AudioRuntimeConfig = {
        ...current.audio,
        ...(body as Partial<AudioRuntimeConfig>),
      };

      let res: Response;
      try {
        res = await fetchWithTimeout(
          fetchImpl,
          `${inferenceBase}/providers/configure`,
          PROXY_TIMEOUT_MS,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(nextAudio),
          },
        );
      } catch (err) {
        return Response.json(
          {
            error: err instanceof Error ? err.message : 'Inference sidecar unreachable',
          },
          { status: 503, headers },
        );
      }

      const text = await res.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { raw: text };
      }

      if (!res.ok) {
        return Response.json(
          { error: 'Failed to configure audio providers', details: payload },
          { status: res.status, headers },
        );
      }

      saveAudioSettings(deps.sqlite, nextAudio);
      return Response.json({ audio: nextAudio, health: payload }, { headers });
    }

    if (req.method === 'POST' && pathname === '/api/system/audio/unload') {
      try {
        const res = await fetchWithTimeout(
          fetchImpl,
          `${inferenceBase}/providers/unload`,
          PROXY_TIMEOUT_MS,
          { method: 'POST' },
        );
        const text = await res.text();
        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          payload = { raw: text };
        }
        return Response.json(payload, { status: res.status, headers });
      } catch (err) {
        return Response.json(
          {
            error: err instanceof Error ? err.message : 'Inference sidecar unreachable',
          },
          { status: 503, headers },
        );
      }
    }

    if (req.method === 'GET' && pathname === '/api/system/voices') {
      const empty: VoiceCatalogResponse = { pocketVoices: [], kokoroVoices: [] };
      try {
        const res = await fetchWithTimeout(fetchImpl, `${inferenceBase}/voices`, 3000);
        if (!res.ok) {
          return Response.json(empty, { headers });
        }
        const payload = (await res.json()) as Partial<VoiceCatalogResponse>;
        return Response.json(
          {
            pocketVoices: Array.isArray(payload.pocketVoices) ? payload.pocketVoices : [],
            kokoroVoices: Array.isArray(payload.kokoroVoices) ? payload.kokoroVoices : [],
          } satisfies VoiceCatalogResponse,
          { headers },
        );
      } catch {
        return Response.json(empty, { headers });
      }
    }

    return Response.json({ error: 'Not Found', path: pathname }, { status: 404, headers });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : 'System request failed' },
      { status: 400, headers },
    );
  }
}
