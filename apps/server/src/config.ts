import type { LLMProviderConfig } from '@assistant/shared';

export interface ServerConfig {
  host: string;
  port: number;
  databaseUrl: string;
  inferenceUrl: string;
  corsOrigin: string;
  allowLoopbackCors?: boolean;
  llm: LLMProviderConfig;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid port value: "${raw}"`);
  }
  return parsed;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  return {
    host: env.SERVER_HOST ?? '127.0.0.1',
    port: parsePort(env.SERVER_PORT, 3001),
    databaseUrl: env.DATABASE_URL ?? './data/assistant.db',
    inferenceUrl: env.INFERENCE_URL ?? 'http://127.0.0.1:8001',
    corsOrigin: env.CORS_ORIGIN ?? 'http://127.0.0.1:5173',
    allowLoopbackCors: !env.CORS_ORIGIN,
    llm: {
      baseUrl: env.LLM_BASE_URL ?? 'http://127.0.0.1:11434/v1',
      apiKey: env.LLM_API_KEY ?? 'local',
      model: env.LLM_MODEL ?? 'local-model',
    },
  };
}
