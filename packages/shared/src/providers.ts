export interface LLMProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface InferenceProviderDescriptor {
  provider: string;
  device: string;
  model?: string;
  loaded?: boolean;
  extra?: Record<string, unknown>;
}

export interface InferenceHealthResponse {
  status: 'ok' | 'degraded';
  service: 'inference';
  providers: {
    vad: InferenceProviderDescriptor;
    stt: InferenceProviderDescriptor;
    tts: InferenceProviderDescriptor;
  };
  availableProviders?: {
    vad: string[];
    stt: string[];
    tts: string[];
  };
}
