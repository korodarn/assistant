import { buildLLMMessages, parseAvatarConfig } from '@assistant/shared';
import type { AppDatabase } from '../db/client.ts';
import {
  DomainError,
  createMessage,
  getConversationById,
  getRoleById,
  listMessagesByConversation,
  updateConversation,
} from '../db/repositories.ts';
import { AvatarCueParser } from '../pipeline/avatar-cue-parser.ts';
import { LLMProviderError, type LLMProvider } from '../providers/llm.ts';

interface ChatRequestBody {
  content?: string;
  temperature?: number;
  maxTokens?: number;
}

function formatSseEvent(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

function summarizeTitle(content: string): string {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 48) return singleLine;
  return `${singleLine.slice(0, 45).trimEnd()}...`;
}

async function parseChatRequest(req: Request): Promise<ChatRequestBody> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new DomainError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError(400, 'INVALID_BODY', 'Request body must be a JSON object');
  }

  const body = raw as Record<string, unknown>;
  const result: ChatRequestBody = {};

  if ('content' in body && body.content !== undefined && body.content !== null) {
    if (typeof body.content !== 'string' || body.content.trim().length === 0) {
      throw new DomainError(400, 'VALIDATION_ERROR', '"content" must be a non-empty string');
    }
    result.content = body.content.trim();
  }

  if ('temperature' in body && body.temperature !== undefined) {
    if (typeof body.temperature !== 'number' || !Number.isFinite(body.temperature)) {
      throw new DomainError(400, 'VALIDATION_ERROR', '"temperature" must be a finite number');
    }
    result.temperature = body.temperature;
  }

  if ('maxTokens' in body && body.maxTokens !== undefined) {
    if (typeof body.maxTokens !== 'number' || !Number.isInteger(body.maxTokens) || body.maxTokens <= 0) {
      throw new DomainError(400, 'VALIDATION_ERROR', '"maxTokens" must be a positive integer');
    }
    result.maxTokens = body.maxTokens;
  }

  return result;
}

/**
 * Handles `POST /api/conversations/:id/chat` by optionally persisting a new user
 * message, assembling the Role Card prompt + history, and streaming LLM tokens over SSE.
 */
export async function handleChatRequest(
  req: Request,
  url: URL,
  db: AppDatabase,
  llmProvider: LLMProvider,
  headers: HeadersInit,
): Promise<Response | null> {
  const match = /^\/api\/conversations\/([^/]+)\/chat$/.exec(url.pathname);
  if (!match || req.method !== 'POST') {
    return null;
  }

  const conversationId = decodeURIComponent(match[1]!);

  try {
    const conversation = getConversationById(db, conversationId);
    if (!conversation) {
      return Response.json(
        { error: `Conversation "${conversationId}" not found`, code: 'CONVERSATION_NOT_FOUND' },
        { status: 404, headers },
      );
    }

    const role = getRoleById(db, conversation.roleId);
    if (!role) {
      return Response.json(
        { error: `Role "${conversation.roleId}" not found`, code: 'ROLE_NOT_FOUND' },
        { status: 404, headers },
      );
    }

    const body = await parseChatRequest(req);
    const isFirstMessage = listMessagesByConversation(db, conversationId).length === 0;

    const createdUserMessage = body.content
      ? createMessage(db, conversationId, { sender: 'user', content: body.content })
      : null;

    if (
      createdUserMessage &&
      isFirstMessage &&
      (conversation.title === 'New Conversation' || conversation.title === `${role.name} Chat`)
    ) {
      updateConversation(db, conversationId, { title: summarizeTitle(createdUserMessage.content) });
    }

    const history = listMessagesByConversation(db, conversationId);
    const avatarConfig = parseAvatarConfig(role.avatarConfigJson);
    const parseAvatarCues = Boolean(
      avatarConfig?.enabled && avatarConfig.enableExpressions !== false,
    );
    const llmMessages = buildLLMMessages(role, history);

    const abortController = new AbortController();
    const onRequestAbort = () => abortController.abort();
    req.signal.addEventListener('abort', onRequestAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const tempId = crypto.randomUUID();
        const cueParser = parseAvatarCues ? new AvatarCueParser() : null;
        let fullText = '';
        let persisted = false;

        try {
          if (createdUserMessage) {
            controller.enqueue(formatSseEvent('user.message', { message: createdUserMessage }));
          }

          controller.enqueue(formatSseEvent('llm.start', { tempId }));

          for await (const token of llmProvider.streamChat({
            messages: llmMessages,
            temperature: body.temperature,
            maxTokens: body.maxTokens,
            signal: abortController.signal,
          })) {
            if (abortController.signal.aborted) {
              break;
            }
            if (cueParser) {
              const parsed = cueParser.push(token);
              for (const cue of parsed.cues) {
                controller.enqueue(formatSseEvent('avatar.cue', { tempId, ...cue }));
              }
              if (parsed.text) {
                fullText += parsed.text;
                controller.enqueue(formatSseEvent('llm.token', { tempId, token: parsed.text }));
              }
            } else {
              fullText += token;
              controller.enqueue(formatSseEvent('llm.token', { tempId, token }));
            }
          }

          if (cueParser && !abortController.signal.aborted) {
            const flushed = cueParser.flush();
            for (const cue of flushed.cues) {
              controller.enqueue(formatSseEvent('avatar.cue', { tempId, ...cue }));
            }
            if (flushed.text) {
              fullText += flushed.text;
              controller.enqueue(formatSseEvent('llm.token', { tempId, token: flushed.text }));
            }
          }

          if (abortController.signal.aborted) {
            if (fullText.trim().length > 0 && !persisted) {
              persisted = true;
              try {
                createMessage(db, conversationId, { sender: 'assistant', content: fullText });
              } catch {
                // Conversation may have been deleted while streaming.
              }
            }
            return;
          }

          persisted = true;
          const assistantMessage = createMessage(db, conversationId, {
            sender: 'assistant',
            content: fullText,
          });
          controller.enqueue(formatSseEvent('llm.done', { tempId, message: assistantMessage }));
        } catch (err) {
          if (abortController.signal.aborted) {
            if (fullText.trim().length > 0 && !persisted) {
              persisted = true;
              try {
                createMessage(db, conversationId, { sender: 'assistant', content: fullText });
              } catch {
                // Conversation may have been deleted while streaming.
              }
            }
            return;
          }

          const message = err instanceof Error ? err.message : String(err);
          const code = err instanceof LLMProviderError ? 'LLM_ERROR' : 'INTERNAL_ERROR';
          console.error(`[chat][${llmProvider.name}] LLM stream failed:`, message);
          controller.enqueue(
            formatSseEvent('error', {
              code,
              message,
              stage: 'llm',
            }),
          );
        } finally {
          req.signal.removeEventListener('abort', onRequestAbort);
          try {
            controller.close();
          } catch {
            // Stream may already be closed on client disconnect.
          }
        }
      },
      cancel() {
        abortController.abort();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });
  } catch (err) {
    if (err instanceof DomainError) {
      return Response.json({ error: err.message, code: err.code }, { status: err.status, headers });
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    return Response.json({ error: message, code: 'INTERNAL_ERROR' }, { status: 500, headers });
  }
}
