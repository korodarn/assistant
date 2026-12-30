export type DeviceTarget = 'cpu' | 'cuda';

export type LlmBackendKind = 'ollama' | 'qwen4' | 'custom';

export type PocketDecodeSteps = 1 | 4 | 8;

export interface HardwareStats {
  gpu: {
    available: boolean;
    name: string | null;
    vramTotalMb: number;
    vramUsedMb: number;
    vramFreeMb: number;
  };
  ram: {
    totalMb: number;
    availableMb: number;
    usedMb: number;
  };
  sampledAt: number;
}

export interface OllamaModelInfo {
  name: string;
  sizeBytes: number;
  parameterSize?: string;
  quantizationLevel?: string;
  family?: string;
  loadedInVram?: boolean;
  vramBytes?: number;
}

export interface Qwen4ModelInfo {
  id: string;
  label: string;
  quant: string;
  entryFile: string;
  shardCount: number;
  totalBytes: number;
  estimatedVramGb: number;
  estimatedRamGb: number;
}

export interface LlmRuntimeConfig {
  backend: LlmBackendKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  qwen4ModelFile?: string | null;
  qwen4ContextSize?: number;
  qwen4Port?: number;
}

export interface LlmActivateRequest {
  backend: LlmBackendKind;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  qwen4ModelFile?: string;
  qwen4ContextSize?: number;
}

export interface LlmCatalogResponse {
  active: LlmRuntimeConfig;
  ollama: {
    reachable: boolean;
    baseUrl: string;
    models: OllamaModelInfo[];
    error?: string;
  };
  qwen4: {
    binaryExists: boolean;
    modelsDir: string;
    running: boolean;
    activeModelFile: string | null;
    activeContextSize: number | null;
    port: number;
    models: Qwen4ModelInfo[];
    recommendedDownloadCmd: string;
  };
}

export interface AudioRuntimeConfig {
  vadProvider: string;
  vadDevice: DeviceTarget;
  vadThreshold: number;
  sttProvider: string;
  sttModel: string;
  sttDevice: DeviceTarget;
  ttsProvider: string;
  ttsModel: string;
  ttsDevice: DeviceTarget;
  ttsDefaultVoice: string;
  pocketDecodeSteps: PocketDecodeSteps;
}

export interface AvatarRuntimeSettings {
  enabled: boolean;
  url: string;
  defaultCharacterId: string;
  enableExpressions: boolean;
  enableLipSync: boolean;
}

export interface AppRuntimeSettings {
  llm: LlmRuntimeConfig;
  audio: AudioRuntimeConfig;
  avatar: AvatarRuntimeSettings;
}

export interface PocketVoiceOption {
  id: string;
  label: string;
  path?: string;
  mood?: string;
  durationSeconds?: number;
  builtin?: boolean;
}

export interface KokoroVoiceOption {
  id: string;
  label: string;
  gender?: string;
  lang?: string;
  custom?: boolean;
}

export interface VoiceCatalogResponse {
  pocketVoices: PocketVoiceOption[];
  kokoroVoices: KokoroVoiceOption[];
}
