export interface VadResult {
  isSpeech: boolean;
  probability: number;
  sampleRate: number;
}

export interface SttResult {
  text: string;
  language: string | null;
  durationSeconds: number;
}

export interface TtsSynthesizeOptions {
  voiceId?: string | null;
  format?: 'wav' | 'pcm';
  signal?: AbortSignal;
}

export interface TtsResult {
  audio: Uint8Array;
  mimeType: string;
  sampleRate: number;
}

export class InferenceProviderError extends Error {
  readonly stage: 'vad' | 'stt' | 'tts';
  readonly status?: number;
  readonly code: string;

  constructor(
    stage: 'vad' | 'stt' | 'tts',
    message: string,
    options?: { status?: number; code?: string },
  ) {
    super(message);
    this.name = 'InferenceProviderError';
    this.stage = stage;
    this.status = options?.status;
    this.code = options?.code ?? `${stage.toUpperCase()}_ERROR`;
  }
}

export interface InferenceProvider {
  readonly name: string;
  detectSpeech(audio: Uint8Array, sampleRate: number, signal?: AbortSignal): Promise<VadResult>;
  transcribe(audio: Uint8Array, sampleRate: number, signal?: AbortSignal): Promise<SttResult>;
  synthesize(text: string, options?: TtsSynthesizeOptions): Promise<TtsResult>;
}

async function parseErrorDetail(res: Response): Promise<{ code?: string; message: string }> {
  const fallback = res.statusText || `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as {
      error?: { code?: string; message?: string } | string;
      detail?: string;
    };
    if (body.error && typeof body.error === 'object') {
      return {
        code: body.error.code,
        message: body.error.message || fallback,
      };
    }
    if (typeof body.error === 'string') {
      return { message: body.error };
    }
    if (typeof body.detail === 'string') {
      return { message: body.detail };
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return { message: fallback };
}

function isTransientSocketReset(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return false;
  }
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ConnectionClosed') {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /ECONNRESET|socket connection was closed unexpectedly|connection closed/i.test(message);
}

function formatFetchError(stage: 'vad' | 'stt' | 'tts', url: string, err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  const rawMessage = err instanceof Error ? err.message : String(err);
  const label = stage.toUpperCase();
  const hint = isTransientSocketReset(err)
    ? ' — check inference sidecar logs if this persists'
    : '';
  console.error(
    `[inference][${stage}] Request failed (${url})${typeof code === 'string' ? ` [${code}]` : ''}: ${rawMessage}`,
  );
  return `${label} request failed: ${rawMessage}${hint}`;
}

/**
 * HTTP client for the stateless Python FastAPI inference sidecar (`services/inference`).
 */
export class HttpInferenceProvider implements InferenceProvider {
  readonly name = 'http-inference';
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  private async fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, init);
    } catch (err) {
      if (!isTransientSocketReset(err) || init.signal?.aborted) {
        throw err;
      }
      const retryHeaders = new Headers(init.headers);
      retryHeaders.set('Connection', 'close');
      return await fetch(url, {
        ...init,
        headers: retryHeaders,
      });
    }
  }

  async detectSpeech(
    audio: Uint8Array,
    sampleRate: number,
    signal?: AbortSignal,
  ): Promise<VadResult> {
    const url = `${this.baseUrl}/vad?sample_rate=${encodeURIComponent(sampleRate)}`;
    let res: Response;
    try {
      res = await this.fetchWithRetry(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: audio as BodyInit,
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new InferenceProviderError('vad', formatFetchError('vad', url, err));
    }

    if (!res.ok) {
      const detail = await parseErrorDetail(res);
      throw new InferenceProviderError('vad', detail.message, {
        status: res.status,
        code: detail.code,
      });
    }

    const data = (await res.json()) as {
      is_speech: boolean;
      probability: number;
      sample_rate: number;
    };
    return {
      isSpeech: Boolean(data.is_speech),
      probability: Number(data.probability),
      sampleRate: Number(data.sample_rate),
    };
  }

  async transcribe(
    audio: Uint8Array,
    sampleRate: number,
    signal?: AbortSignal,
  ): Promise<SttResult> {
    const url = `${this.baseUrl}/stt?sample_rate=${encodeURIComponent(sampleRate)}`;
    let res: Response;
    try {
      res = await this.fetchWithRetry(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: audio as BodyInit,
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new InferenceProviderError('stt', formatFetchError('stt', url, err));
    }

    if (!res.ok) {
      const detail = await parseErrorDetail(res);
      throw new InferenceProviderError('stt', detail.message, {
        status: res.status,
        code: detail.code,
      });
    }

    const data = (await res.json()) as {
      text: string;
      language: string | null;
      duration_seconds: number;
    };
    return {
      text: String(data.text ?? ''),
      language: data.language ?? null,
      durationSeconds: Number(data.duration_seconds ?? 0),
    };
  }

  async synthesize(text: string, options: TtsSynthesizeOptions = {}): Promise<TtsResult> {
    const format = options.format ?? 'wav';
    const url = `${this.baseUrl}/tts`;
    let res: Response;
    try {
      res = await this.fetchWithRetry(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voice_id: options.voiceId ?? null,
          format,
        }),
        signal: options.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new InferenceProviderError('tts', formatFetchError('tts', url, err));
    }

    if (!res.ok) {
      const detail = await parseErrorDetail(res);
      throw new InferenceProviderError('tts', detail.message, {
        status: res.status,
        code: detail.code,
      });
    }

    const arrayBuffer = await res.arrayBuffer();
    const headerRate = Number.parseInt(res.headers.get('X-Sample-Rate') ?? '', 10);
    const sampleRate = Number.isFinite(headerRate) && headerRate > 0 ? headerRate : 24000;
    const mimeType =
      res.headers.get('Content-Type')?.split(';')[0]?.trim() ||
      (format === 'pcm' ? 'audio/pcm' : 'audio/wav');

    return {
      audio: new Uint8Array(arrayBuffer),
      mimeType,
      sampleRate,
    };
  }
}
