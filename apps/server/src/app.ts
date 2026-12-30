import { Database } from 'bun:sqlite';
import type { Server } from 'bun';
import type { ServerConfig } from './config.ts';
import type { AppDatabase } from './db/client.ts';
import { getStoredSettings } from './db/settings-repository.ts';
import { HttpInferenceProvider, type InferenceProvider } from './providers/inference.ts';
import type { LLMProvider } from './providers/llm.ts';
import { handleApiRequest } from './routes/api.ts';
import { handleChatRequest } from './routes/chat.ts';
import { handleSystemRequest } from './routes/system.ts';
import { createWsHandlers, type WsConnectionData } from './routes/ws.ts';
import { LlmManager } from './system/llm-manager.ts';

export interface AppDependencies {
  config: ServerConfig;
  db: AppDatabase;
  sqlite?: Database;
  llmProvider?: LLMProvider;
  llmManager?: LlmManager;
  inferenceProvider?: InferenceProvider;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function resolveCorsOrigin(requestOrigin: string | null, config: ServerConfig): string {
  if (config.corsOrigin === '*') {
    return '*';
  }

  const allowedOrigins = config.corsOrigin
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (requestOrigin) {
    if (allowedOrigins.includes(requestOrigin)) {
      return requestOrigin;
    }
    if (config.allowLoopbackCors && isLoopbackOrigin(requestOrigin)) {
      return requestOrigin;
    }
  }

  return allowedOrigins[0] ?? 'http://127.0.0.1:5173';
}

function buildCorsHeaders(req: Request, config: ServerConfig): HeadersInit {
  const allowOrigin = resolveCorsOrigin(req.headers.get('origin'), config);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  if (allowOrigin !== '*') {
    headers['Vary'] = 'Origin';
  }
  return headers;
}

/**
 * Builds the HTTP request handler for the server (used by both `Bun.serve` and tests).
 */
export function createApp({
  config,
  db,
  sqlite,
  llmProvider,
  llmManager,
  inferenceProvider,
}: AppDependencies) {
  const resolvedSqlite = sqlite ?? new Database(':memory:');
  const storedSettings = getStoredSettings(resolvedSqlite, config.defaultSettings);
  const resolvedLlmManager =
    llmManager ??
    new LlmManager({
      initialConfig: storedSettings.llm,
      ollamaBaseUrl: config.ollamaBaseUrl,
      qwen4BinaryPath: config.qwen4BinaryPath,
      qwen4ModelsDir: config.qwen4ModelsDir,
      qwen4Port: config.qwen4Port,
    });
  const resolvedLlmProvider = llmProvider ?? resolvedLlmManager.provider;
  const resolvedInferenceProvider =
    inferenceProvider ?? new HttpInferenceProvider(config.inferenceUrl);
  const wsHandlers = createWsHandlers({
    db,
    llmProvider: resolvedLlmProvider,
    inferenceProvider: resolvedInferenceProvider,
    vadGate: config.vadGate,
  });

  return {
    llmManager: resolvedLlmManager,
    websocket: wsHandlers.websocket,
    async fetch(req: Request, server?: Server<WsConnectionData>): Promise<Response> {
      const url = new URL(req.url);
      const corsHeaders = buildCorsHeaders(req, config);

      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        return Response.json(
          {
            status: 'ok',
            service: 'server',
          },
          { headers: corsHeaders },
        );
      }

      const wsUpgrade = wsHandlers.tryUpgrade(req, url, server, corsHeaders);
      if (wsUpgrade.handled) {
        return wsUpgrade.response ?? (undefined as unknown as Response);
      }

      const systemResponse = await handleSystemRequest(
        req,
        url,
        {
          sqlite: resolvedSqlite,
          defaultSettings: config.defaultSettings,
          llmManager: resolvedLlmManager,
          inferenceUrl: config.inferenceUrl,
        },
        corsHeaders,
      );
      if (systemResponse) {
        return systemResponse;
      }

      const chatResponse = await handleChatRequest(req, url, db, resolvedLlmProvider, corsHeaders);
      if (chatResponse) {
        return chatResponse;
      }

      const apiResponse = await handleApiRequest(req, url, db, corsHeaders);
      if (apiResponse) {
        return apiResponse;
      }

      return Response.json(
        { error: 'Not Found', path: url.pathname },
        { status: 404, headers: corsHeaders },
      );
    },
  };
}
