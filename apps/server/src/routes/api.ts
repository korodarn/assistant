import type {
  BrevityLevel,
  CreateConversationInput,
  CreateMessageInput,
  CreateRoleInput,
  MessageSender,
  RoleMode,
  UpdateConversationInput,
  UpdateMessageInput,
  UpdateRoleInput,
} from '@assistant/shared';
import type { AppDatabase } from '../db/client.ts';
import {
  DomainError,
  createConversation,
  createMessage,
  createRole,
  deleteConversation,
  deleteMessage,
  deleteRole,
  getConversationById,
  getRoleById,
  listConversations,
  listMessagesByConversation,
  listRoles,
  truncateAfterMessage,
  updateConversation,
  updateMessage,
  updateRole,
} from '../db/repositories.ts';

const ROLE_MODES = new Set<RoleMode>(['assistant', 'rp']);
const BREVITY_LEVELS = new Set<BrevityLevel>(['concise', 'balanced', 'unrestricted']);
const MESSAGE_SENDERS = new Set<MessageSender>(['user', 'assistant', 'system']);

function jsonError(status: number, code: string, error: string, headers: HeadersInit): Response {
  return Response.json({ error, code }, { status, headers });
}

async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    throw new DomainError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new DomainError(400, 'INVALID_BODY', 'Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function requireNonEmptyString(
  obj: Record<string, unknown>,
  key: string,
): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new DomainError(400, 'VALIDATION_ERROR', `"${key}" must be a non-empty string`);
  }
  return val.trim();
}

function optionalNullableString(
  obj: Record<string, unknown>,
  key: string,
): string | null | undefined {
  if (!(key in obj)) return undefined;
  const val = obj[key];
  if (val === null) return null;
  if (typeof val === 'string') return val;
  throw new DomainError(400, 'VALIDATION_ERROR', `"${key}" must be a string or null`);
}

function parseCreateRoleInput(body: Record<string, unknown>): CreateRoleInput {
  const name = requireNonEmptyString(body, 'name');
  const systemPrompt = typeof body.systemPrompt === 'string' ? body.systemPrompt : '';
  const mode = body.mode as RoleMode;
  if (!ROLE_MODES.has(mode)) {
    throw new DomainError(400, 'VALIDATION_ERROR', `"mode" must be 'assistant' or 'rp'`);
  }
  const brevityLevel = (body.brevityLevel ??
    (mode === 'assistant' ? 'concise' : 'unrestricted')) as BrevityLevel;
  if (!BREVITY_LEVELS.has(brevityLevel)) {
    throw new DomainError(
      400,
      'VALIDATION_ERROR',
      `"brevityLevel" must be 'concise', 'balanced', or 'unrestricted'`,
    );
  }
  return {
    name,
    mode,
    systemPrompt,
    brevityLevel,
    voiceId: optionalNullableString(body, 'voiceId'),
    avatarConfigJson: optionalNullableString(body, 'avatarConfigJson'),
  };
}

function parseUpdateRoleInput(body: Record<string, unknown>): UpdateRoleInput {
  const input: UpdateRoleInput = {};
  if ('name' in body) input.name = requireNonEmptyString(body, 'name');
  if ('systemPrompt' in body) {
    if (typeof body.systemPrompt !== 'string') {
      throw new DomainError(400, 'VALIDATION_ERROR', `"systemPrompt" must be a string`);
    }
    input.systemPrompt = body.systemPrompt;
  }
  if ('mode' in body) {
    if (!ROLE_MODES.has(body.mode as RoleMode)) {
      throw new DomainError(400, 'VALIDATION_ERROR', `"mode" must be 'assistant' or 'rp'`);
    }
    input.mode = body.mode as RoleMode;
  }
  if ('brevityLevel' in body) {
    if (!BREVITY_LEVELS.has(body.brevityLevel as BrevityLevel)) {
      throw new DomainError(
        400,
        'VALIDATION_ERROR',
        `"brevityLevel" must be 'concise', 'balanced', or 'unrestricted'`,
      );
    }
    input.brevityLevel = body.brevityLevel as BrevityLevel;
  }
  const voiceId = optionalNullableString(body, 'voiceId');
  if (voiceId !== undefined) input.voiceId = voiceId;
  const avatarConfigJson = optionalNullableString(body, 'avatarConfigJson');
  if (avatarConfigJson !== undefined) input.avatarConfigJson = avatarConfigJson;
  return input;
}

function parseCreateConversationInput(body: Record<string, unknown>): CreateConversationInput {
  const roleId = requireNonEmptyString(body, 'roleId');
  let title: string | undefined;
  if ('title' in body && body.title !== undefined) {
    if (typeof body.title !== 'string') {
      throw new DomainError(400, 'VALIDATION_ERROR', `"title" must be a string`);
    }
    title = body.title;
  }
  return { roleId, title };
}

function parseUpdateConversationInput(body: Record<string, unknown>): UpdateConversationInput {
  const input: UpdateConversationInput = {};
  if ('roleId' in body) input.roleId = requireNonEmptyString(body, 'roleId');
  if ('title' in body) input.title = requireNonEmptyString(body, 'title');
  return input;
}

function parseCreateMessageInput(body: Record<string, unknown>): CreateMessageInput {
  const sender = body.sender as MessageSender;
  if (!MESSAGE_SENDERS.has(sender)) {
    throw new DomainError(
      400,
      'VALIDATION_ERROR',
      `"sender" must be 'user', 'assistant', or 'system'`,
    );
  }
  if (typeof body.content !== 'string') {
    throw new DomainError(400, 'VALIDATION_ERROR', `"content" must be a string`);
  }
  return {
    sender,
    content: body.content,
    audioUrl: optionalNullableString(body, 'audioUrl'),
  };
}

function parseUpdateMessageInput(body: Record<string, unknown>): UpdateMessageInput {
  if (typeof body.content !== 'string') {
    throw new DomainError(400, 'VALIDATION_ERROR', `"content" must be a string`);
  }
  return { content: body.content };
}

/**
 * Handles `/api/*` REST routes. Returns `null` if the path does not match `/api/*`.
 */
export async function handleApiRequest(
  req: Request,
  url: URL,
  db: AppDatabase,
  headers: HeadersInit,
): Promise<Response | null> {
  const path = url.pathname;
  if (!path.startsWith('/api/')) {
    return null;
  }

  try {
    // -----------------------------------------------------------------------
    // Roles: /api/roles and /api/roles/:id
    // -----------------------------------------------------------------------
    if (path === '/api/roles') {
      if (req.method === 'GET') {
        return Response.json(listRoles(db), { headers });
      }
      if (req.method === 'POST') {
        const body = await readJsonObject(req);
        const created = createRole(db, parseCreateRoleInput(body));
        return Response.json(created, { status: 201, headers });
      }
    }

    const roleMatch = /^\/api\/roles\/([^/]+)$/.exec(path);
    if (roleMatch) {
      const roleId = decodeURIComponent(roleMatch[1]!);
      if (req.method === 'GET') {
        const role = getRoleById(db, roleId);
        return role
          ? Response.json(role, { headers })
          : jsonError(404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`, headers);
      }
      if (req.method === 'PATCH') {
        const body = await readJsonObject(req);
        const updated = updateRole(db, roleId, parseUpdateRoleInput(body));
        return updated
          ? Response.json(updated, { headers })
          : jsonError(404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`, headers);
      }
      if (req.method === 'DELETE') {
        const outcome = deleteRole(db, roleId);
        if (outcome === 'not_found') {
          return jsonError(404, 'ROLE_NOT_FOUND', `Role "${roleId}" not found`, headers);
        }
        if (outcome === 'in_use') {
          return jsonError(
            409,
            'ROLE_IN_USE',
            `Role "${roleId}" is referenced by existing conversations`,
            headers,
          );
        }
        return new Response(null, { status: 204, headers });
      }
    }

    // -----------------------------------------------------------------------
    // Conversations: /api/conversations, /api/conversations/:id,
    //                /api/conversations/:id/messages
    // -----------------------------------------------------------------------
    if (path === '/api/conversations') {
      if (req.method === 'GET') {
        return Response.json(listConversations(db), { headers });
      }
      if (req.method === 'POST') {
        const body = await readJsonObject(req);
        const created = createConversation(db, parseCreateConversationInput(body));
        return Response.json(created, { status: 201, headers });
      }
    }

    const convMessagesMatch = /^\/api\/conversations\/([^/]+)\/messages$/.exec(path);
    if (convMessagesMatch) {
      const conversationId = decodeURIComponent(convMessagesMatch[1]!);
      if (req.method === 'GET') {
        const conv = getConversationById(db, conversationId);
        if (!conv) {
          return jsonError(
            404,
            'CONVERSATION_NOT_FOUND',
            `Conversation "${conversationId}" not found`,
            headers,
          );
        }
        return Response.json(listMessagesByConversation(db, conversationId), { headers });
      }
      if (req.method === 'POST') {
        const body = await readJsonObject(req);
        const created = createMessage(db, conversationId, parseCreateMessageInput(body));
        return Response.json(created, { status: 201, headers });
      }
    }

    const convMatch = /^\/api\/conversations\/([^/]+)$/.exec(path);
    if (convMatch) {
      const conversationId = decodeURIComponent(convMatch[1]!);
      if (req.method === 'GET') {
        const conv = getConversationById(db, conversationId);
        return conv
          ? Response.json(conv, { headers })
          : jsonError(
              404,
              'CONVERSATION_NOT_FOUND',
              `Conversation "${conversationId}" not found`,
              headers,
            );
      }
      if (req.method === 'PATCH') {
        const body = await readJsonObject(req);
        const updated = updateConversation(db, conversationId, parseUpdateConversationInput(body));
        return updated
          ? Response.json(updated, { headers })
          : jsonError(
              404,
              'CONVERSATION_NOT_FOUND',
              `Conversation "${conversationId}" not found`,
              headers,
            );
      }
      if (req.method === 'DELETE') {
        const deleted = deleteConversation(db, conversationId);
        return deleted
          ? new Response(null, { status: 204, headers })
          : jsonError(
              404,
              'CONVERSATION_NOT_FOUND',
              `Conversation "${conversationId}" not found`,
              headers,
            );
      }
    }

    // -----------------------------------------------------------------------
    // Messages: /api/messages/:id and /api/messages/:id/truncate-after
    // -----------------------------------------------------------------------
    const truncateMatch = /^\/api\/messages\/([^/]+)\/truncate-after$/.exec(path);
    if (truncateMatch && req.method === 'POST') {
      const messageId = decodeURIComponent(truncateMatch[1]!);
      const inclusive = url.searchParams.get('inclusive') === 'true';
      const result = truncateAfterMessage(db, messageId, inclusive);
      return result
        ? Response.json(result, { headers })
        : jsonError(404, 'MESSAGE_NOT_FOUND', `Message "${messageId}" not found`, headers);
    }

    const messageMatch = /^\/api\/messages\/([^/]+)$/.exec(path);
    if (messageMatch) {
      const messageId = decodeURIComponent(messageMatch[1]!);
      if (req.method === 'PATCH') {
        const body = await readJsonObject(req);
        const updated = updateMessage(db, messageId, parseUpdateMessageInput(body));
        return updated
          ? Response.json(updated, { headers })
          : jsonError(404, 'MESSAGE_NOT_FOUND', `Message "${messageId}" not found`, headers);
      }
      if (req.method === 'DELETE') {
        const deleted = deleteMessage(db, messageId);
        return deleted
          ? new Response(null, { status: 204, headers })
          : jsonError(404, 'MESSAGE_NOT_FOUND', `Message "${messageId}" not found`, headers);
      }
    }

    return jsonError(404, 'NOT_FOUND', `Route ${req.method} ${path} not found`, headers);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.status, err.code, err.message, headers);
    }
    console.error('[api] Unhandled error:', err);
    return jsonError(500, 'INTERNAL_ERROR', 'Internal server error', headers);
  }
}
