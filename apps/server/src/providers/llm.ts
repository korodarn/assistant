import type { LLMProviderConfig, MessageSender } from '@assistant/shared';

export interface LLMChatMessage {
  role: MessageSender;
  content: string;
}

export interface LLMStreamOptions {
  messages: LLMChatMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LLMProvider {
  readonly name: string;
  streamChat(options: LLMStreamOptions): AsyncIterable<string>;
}

export class LLMProviderError extends Error {
  readonly provider: string;
  readonly status?: number;

  constructor(provider: string, message: string, status?: number) {
    super(message);
    this.name = 'LLMProviderError';
    this.provider = provider;
    this.status = status;
  }
}

interface OpenAIChatChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
}

/**
 * Streams chat completions from any OpenAI-compatible HTTP endpoint
 * (llama.cpp server, Ollama `/v1`, vLLM, etc.).
 */
export class OpenAICompatibleLLMProvider implements LLMProvider {
  readonly name = 'openai-compatible';
  private readonly config: LLMProviderConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(config: LLMProviderConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async *streamChat(options: LLMStreamOptions): AsyncIterable<string> {
    const endpoint = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: options.messages,
      stream: true,
    };

    if (options.temperature !== undefined) {
      body.temperature = options.temperature;
    }
    if (options.maxTokens !== undefined) {
      body.max_tokens = options.maxTokens;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: options.signal,
      });
    } catch (err) {
      if (options.signal?.aborted) {
        return;
      }
      const detail = err instanceof Error ? err.message : String(err);
      throw new LLMProviderError(
        this.name,
        `Failed to reach LLM backend at ${endpoint}: ${detail}`,
      );
    }

    if (!response.ok) {
      const errorText = (await response.text().catch(() => '')).slice(0, 500);
      throw new LLMProviderError(
        this.name,
        `LLM backend returned HTTP ${response.status}: ${errorText || response.statusText}`,
        response.status,
      );
    }

    if (!response.body) {
      throw new LLMProviderError(this.name, 'LLM backend returned an empty response body');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || line.startsWith(':') || !line.startsWith('data:')) {
            continue;
          }

          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            return;
          }

          let parsed: OpenAIChatChunk;
          try {
            parsed = JSON.parse(payload) as OpenAIChatChunk;
          } catch {
            throw new LLMProviderError(
              this.name,
              `Malformed SSE JSON chunk from LLM backend: ${payload.slice(0, 200)}`,
            );
          }

          if (parsed.error?.message) {
            throw new LLMProviderError(this.name, `LLM stream error: ${parsed.error.message}`);
          }

          const token = parsed.choices?.[0]?.delta?.content;
          if (typeof token === 'string' && token.length > 0) {
            yield token;
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}
