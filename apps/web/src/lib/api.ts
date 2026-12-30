import type {
  AppRuntimeSettings,
  AudioRuntimeConfig,
  AvatarCuePayload,
  Conversation,
  CreateConversationInput,
  CreateRoleInput,
  HardwareStats,
  LlmActivateRequest,
  LlmCatalogResponse,
  LlmRuntimeConfig,
  Message,
  RoleCard,
  TruncateMessagesResult,
  UpdateConversationInput,
  UpdateRoleInput,
  VoiceCatalogResponse,
} from '@assistant/shared';

const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { code?: string; error?: string };
      if (errBody.code) code = errBody.code;
      if (errBody.error) message = errBody.error;
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiError(res.status, code, message);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export function listRoles(): Promise<RoleCard[]> {
  return requestJson<RoleCard[]>('/api/roles');
}

export function createRole(input: CreateRoleInput): Promise<RoleCard> {
  return requestJson<RoleCard>('/api/roles', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateRole(id: string, input: UpdateRoleInput): Promise<RoleCard> {
  return requestJson<RoleCard>(`/api/roles/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteRole(id: string): Promise<void> {
  return requestJson<void>(`/api/roles/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ---------------------------------------------------------------------------
// Conversations & Messages
// ---------------------------------------------------------------------------

export function listConversations(): Promise<Conversation[]> {
  return requestJson<Conversation[]>('/api/conversations');
}

export function createConversation(input: CreateConversationInput): Promise<Conversation> {
  return requestJson<Conversation>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateConversation(
  id: string,
  input: UpdateConversationInput,
): Promise<Conversation> {
  return requestJson<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function deleteConversation(id: string): Promise<void> {
  return requestJson<void>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function listMessages(conversationId: string): Promise<Message[]> {
  return requestJson<Message[]>(`/api/conversations/${encodeURIComponent(conversationId)}/messages`);
}

export function updateMessage(id: string, content: string): Promise<Message> {
  return requestJson<Message>(`/api/messages/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ content }),
  });
}

export function deleteMessage(id: string): Promise<void> {
  return requestJson<void>(`/api/messages/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export function truncateAfterMessage(
  id: string,
  inclusive: boolean,
): Promise<TruncateMessagesResult> {
  const qs = inclusive ? '?inclusive=true' : '';
  return requestJson<TruncateMessagesResult>(
    `/api/messages/${encodeURIComponent(id)}/truncate-after${qs}`,
    { method: 'POST' },
  );
}

// ---------------------------------------------------------------------------
// Streaming Chat (SSE)
// ---------------------------------------------------------------------------

export interface StreamChatCallbacks {
  onUserMessage?: (message: Message) => void;
  onStart?: (tempId: string) => void;
  onToken?: (tempId: string, token: string) => void;
  onAvatarCue?: (cue: AvatarCuePayload) => void;
  onDone?: (tempId: string, message: Message) => void;
  onError?: (err: { code: string; message: string; stage?: string }) => void;
}

export async function streamChat(
  conversationId: string,
  body: { content?: string; temperature?: number; maxTokens?: number },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(
    `${SERVER_URL}/api/conversations/${encodeURIComponent(conversationId)}/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    },
  );

  if (!res.ok) {
    let code = 'HTTP_ERROR';
    let message = res.statusText || `HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as { code?: string; error?: string };
      if (errBody.code) code = errBody.code;
      if (errBody.error) message = errBody.error;
    } catch {
      // Ignore
    }
    throw new ApiError(res.status, code, message);
  }

  if (!res.body) {
    throw new ApiError(500, 'EMPTY_STREAM', 'Server returned an empty SSE stream');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;

    let eventName = 'message';
    let dataRaw = '';
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataRaw += line.slice(5).trim();
      }
    }
    if (!dataRaw) return;

    const payload = JSON.parse(dataRaw) as Record<string, unknown>;
    switch (eventName) {
      case 'user.message':
        callbacks.onUserMessage?.(payload.message as Message);
        break;
      case 'llm.start':
        callbacks.onStart?.(payload.tempId as string);
        break;
      case 'llm.token':
        callbacks.onToken?.(payload.tempId as string, payload.token as string);
        break;
      case 'avatar.cue':
        callbacks.onAvatarCue?.({
          messageId: typeof payload.messageId === 'string' ? payload.messageId : undefined,
          expression: payload.expression as AvatarCuePayload['expression'],
          expressionWeight:
            typeof payload.expressionWeight === 'number' ? payload.expressionWeight : undefined,
          gesture: payload.gesture as AvatarCuePayload['gesture'],
          durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : undefined,
        });
        break;
      case 'llm.done':
        callbacks.onDone?.(payload.tempId as string, payload.message as Message);
        break;
      case 'error':
        callbacks.onError?.({
          code: String(payload.code ?? 'LLM_ERROR'),
          message: String(payload.message ?? 'Streaming error'),
          stage: payload.stage ? String(payload.stage) : undefined,
        });
        break;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? '';

      for (const block of blocks) {
        dispatchBlock(block);
      }
    }

    if (buffer.trim().length > 0) {
      dispatchBlock(buffer);
    }
  } finally {
    reader.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// System / Hardware / Model Config
// ---------------------------------------------------------------------------

export function fetchHardwareStats(): Promise<HardwareStats> {
  return requestJson<HardwareStats>('/api/system/hardware');
}

export function fetchRuntimeSettings(): Promise<AppRuntimeSettings> {
  return requestJson<AppRuntimeSettings>('/api/system/settings');
}

export function saveRuntimeSettings(
  partial: Partial<AppRuntimeSettings>,
): Promise<AppRuntimeSettings> {
  return requestJson<AppRuntimeSettings>('/api/system/settings', {
    method: 'PATCH',
    body: JSON.stringify(partial),
  });
}

export function fetchLlmCatalog(): Promise<LlmCatalogResponse> {
  return requestJson<LlmCatalogResponse>('/api/system/llm/catalog');
}

export function activateLlm(
  req: LlmActivateRequest,
): Promise<{ active: LlmRuntimeConfig; catalog: LlmCatalogResponse }> {
  return requestJson<{ active: LlmRuntimeConfig; catalog: LlmCatalogResponse }>(
    '/api/system/llm/activate',
    {
      method: 'POST',
      body: JSON.stringify(req),
    },
  );
}

export function unloadLlms(): Promise<{ ok: boolean; catalog: LlmCatalogResponse }> {
  return requestJson<{ ok: boolean; catalog: LlmCatalogResponse }>('/api/system/llm/unload', {
    method: 'POST',
  });
}

export function fetchAudioStatus(): Promise<unknown> {
  return requestJson<unknown>('/api/system/audio/status');
}

export function configureAudio(
  audio: AudioRuntimeConfig,
): Promise<{ audio: AudioRuntimeConfig; health: unknown }> {
  return requestJson<{ audio: AudioRuntimeConfig; health: unknown }>(
    '/api/system/audio/configure',
    {
      method: 'POST',
      body: JSON.stringify(audio),
    },
  );
}

export function unloadAudio(): Promise<unknown> {
  return requestJson<unknown>('/api/system/audio/unload', {
    method: 'POST',
  });
}

export function fetchVoices(): Promise<VoiceCatalogResponse> {
  return requestJson<VoiceCatalogResponse>('/api/system/voices');
}
