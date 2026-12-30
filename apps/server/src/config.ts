import { homedir } from 'node:os';
import path from 'node:path';
import type { AppRuntimeSettings, LLMProviderConfig } from '@assistant/shared';
import type { VadGateConfig } from './pipeline/audio-metrics.ts';

export interface ServerConfig {
  host: string;
  port: number;
  databaseUrl: string;
  inferenceUrl: string;
  corsOrigin: string;
  allowLoopbackCors?: boolean;
  llm: LLMProviderConfig;
  ollamaBaseUrl: string;
  qwen4BinaryPath: string;
  qwen4ModelsDir: string;
  qwen4Port: number;
  avatarUrl: string;
  vadGate: VadGateConfig;
  defaultSettings: AppRuntimeSettings;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid port value: "${raw}"`);
  }
  return parsed;
}

function parseDevice(raw: string | undefined, fallback: 'cpu' | 'cuda'): 'cpu' | 'cuda' {
  return raw === 'cuda' || raw === 'cpu' ? raw : fallback;
}

function parseDecodeSteps(raw: string | undefined, fallback: 1 | 4 | 8): 1 | 4 | 8 {
  const n = Number.parseInt(raw ?? '', 10);
  return n === 1 || n === 4 || n === 8 ? n : fallback;
}

function parseFloatWithFallback(raw: string | undefined, fallback: number): number {
  const n = Number.parseFloat(raw ?? '');
  return Number.isFinite(n) ? n : fallback;
}

function parseBoolWithFallback(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  if (raw === '1' || raw.toLowerCase() === 'true') return true;
  if (raw === '0' || raw.toLowerCase() === 'false') return false;
  return fallback;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const llm: LLMProviderConfig = {
    baseUrl: env.LLM_BASE_URL ?? 'http://127.0.0.1:11434/v1',
    apiKey: env.LLM_API_KEY ?? 'local',
    model: env.LLM_MODEL ?? 'local-model',
  };
  const ollamaBaseUrl = (env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const qwen4Port = parsePort(env.QWEN4_PORT, 8080);
  const avatarUrl = (env.AVATAR_URL ?? 'http://127.0.0.1:5174').replace(/\/+$/, '');
  const initialBackend =
    llm.baseUrl.includes(`:${qwen4Port}`)
      ? 'qwen4'
      : llm.baseUrl.includes(':11434')
        ? 'ollama'
        : 'custom';

  const thresholdRaw = Number.parseFloat(env.VAD_THRESHOLD ?? '');
  const vadThreshold = Number.isFinite(thresholdRaw) ? thresholdRaw : 0.5;
  const vadGate: VadGateConfig = {
    minSpeechMs: parseFloatWithFallback(env.AUDIO_MIN_SPEECH_MS, 250),
    minVadProbMean: parseFloatWithFallback(env.AUDIO_MIN_VAD_PROB, 0.55),
    minRmsDbfs: parseFloatWithFallback(env.AUDIO_MIN_RMS_DBFS, -45),
    maxZcr: parseFloatWithFallback(env.AUDIO_MAX_ZCR, 0.45),
    debugLog: parseBoolWithFallback(env.AUDIO_DEBUG_LOG, true),
  };

  return {
    host: env.SERVER_HOST ?? '127.0.0.1',
    port: parsePort(env.SERVER_PORT, 3001),
    databaseUrl: env.DATABASE_URL ?? './data/assistant.db',
    inferenceUrl: env.INFERENCE_URL ?? 'http://127.0.0.1:8001',
    corsOrigin: env.CORS_ORIGIN ?? 'http://127.0.0.1:5173',
    allowLoopbackCors: !env.CORS_ORIGIN,
    llm,
    ollamaBaseUrl,
    qwen4BinaryPath:
      env.QWEN4_LLAMA_SERVER_BIN ?? '/home/korodarn/Projects/qwen4/llama.cpp/build/bin/llama-server',
    qwen4ModelsDir: env.QWEN4_MODELS_DIR ?? path.join(homedir(), 'Models', 'Qwen4-35B-A3B-GGUF'),
    qwen4Port,
    avatarUrl,
    vadGate,
    defaultSettings: {
      llm: {
        backend: initialBackend,
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
        model: llm.model,
        qwen4ModelFile: null,
        qwen4ContextSize: 32768,
        qwen4Port,
      },
      audio: {
        vadProvider: env.VAD_PROVIDER ?? 'silero',
        vadDevice: parseDevice(env.VAD_DEVICE, 'cpu'),
        vadThreshold,
        sttProvider: env.STT_PROVIDER ?? 'parakeet',
        sttModel: env.STT_MODEL ?? 'nemo-parakeet-tdt-0.6b-v3',
        sttDevice: parseDevice(env.STT_DEVICE, 'cpu'),
        ttsProvider: env.TTS_PROVIDER ?? 'pocket-tts',
        ttsModel: env.TTS_MODEL ?? 'kyutai/pocket-tts',
        ttsDevice: parseDevice(env.TTS_DEVICE, 'cpu'),
        ttsDefaultVoice: env.TTS_DEFAULT_VOICE ?? 'zhuang_fangyi/honorary_medal.wav',
        pocketDecodeSteps: parseDecodeSteps(env.TTS_POCKET_DECODE_STEPS, 4),
      },
      avatar: {
        enabled: env.AVATAR_ENABLED !== '0' && env.AVATAR_ENABLED !== 'false',
        url: avatarUrl,
        defaultCharacterId: env.AVATAR_DEFAULT_CHARACTER ?? 'ake:zhuang-fangyi',
        enableExpressions: true,
        enableLipSync: true,
      },
    },
  };
}
