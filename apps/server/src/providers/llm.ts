import type { MessageSender } from '@assistant/shared';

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
