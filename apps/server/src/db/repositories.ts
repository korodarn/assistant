import { and, asc, desc, eq, gt, gte, or, sql } from 'drizzle-orm';
import type {
  Conversation,
  CreateConversationInput,
  CreateMessageInput,
  CreateRoleInput,
  Message,
  RoleCard,
  TruncateMessagesResult,
  UpdateConversationInput,
  UpdateMessageInput,
  UpdateRoleInput,
} from '@assistant/shared';
import type { AppDatabase } from './client.ts';
import { conversations, messages, roles } from './schema.ts';

export class DomainError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export function listRoles(db: AppDatabase): RoleCard[] {
  return db.select().from(roles).orderBy(asc(roles.createdAt), asc(sql`rowid`)).all();
}

export function getRoleById(db: AppDatabase, id: string): RoleCard | null {
  return db.select().from(roles).where(eq(roles.id, id)).get() ?? null;
}

export function createRole(db: AppDatabase, input: CreateRoleInput): RoleCard {
  const now = Date.now();
  const row: RoleCard = {
    id: crypto.randomUUID(),
    name: input.name,
    mode: input.mode,
    systemPrompt: input.systemPrompt,
    brevityLevel: input.brevityLevel,
    voiceId: input.voiceId ?? null,
    avatarConfigJson: input.avatarConfigJson ?? null,
    createdAt: now,
    updatedAt: now,
  };
  db.insert(roles).values(row).run();
  return row;
}

export function updateRole(db: AppDatabase, id: string, input: UpdateRoleInput): RoleCard | null {
  const existing = getRoleById(db, id);
  if (!existing) return null;

  const updated: RoleCard = {
    ...existing,
    name: input.name ?? existing.name,
    mode: input.mode ?? existing.mode,
    systemPrompt: input.systemPrompt ?? existing.systemPrompt,
    brevityLevel: input.brevityLevel ?? existing.brevityLevel,
    voiceId: input.voiceId !== undefined ? input.voiceId : existing.voiceId,
    avatarConfigJson:
      input.avatarConfigJson !== undefined ? input.avatarConfigJson : existing.avatarConfigJson,
    updatedAt: Date.now(),
  };

  db.update(roles)
    .set({
      name: updated.name,
      mode: updated.mode,
      systemPrompt: updated.systemPrompt,
      brevityLevel: updated.brevityLevel,
      voiceId: updated.voiceId,
      avatarConfigJson: updated.avatarConfigJson,
      updatedAt: updated.updatedAt,
    })
    .where(eq(roles.id, id))
    .run();

  return updated;
}

export function deleteRole(db: AppDatabase, id: string): 'deleted' | 'not_found' | 'in_use' {
  const existing = getRoleById(db, id);
  if (!existing) return 'not_found';

  const linked = db
    .select({ id: conversations.id })
    .from(conversations)
    .where(eq(conversations.roleId, id))
    .get();
  if (linked) return 'in_use';

  db.delete(roles).where(eq(roles.id, id)).run();
  return 'deleted';
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

export function listConversations(db: AppDatabase): Conversation[] {
  return db
    .select()
    .from(conversations)
    .orderBy(desc(conversations.updatedAt), desc(sql`rowid`))
    .all();
}

export function getConversationById(db: AppDatabase, id: string): Conversation | null {
  return db.select().from(conversations).where(eq(conversations.id, id)).get() ?? null;
}

export function createConversation(db: AppDatabase, input: CreateConversationInput): Conversation {
  const role = getRoleById(db, input.roleId);
  if (!role) {
    throw new DomainError(404, 'ROLE_NOT_FOUND', `Role "${input.roleId}" not found`);
  }

  const now = Date.now();
  const title = input.title?.trim() || `${role.name} Chat`;
  const row: Conversation = {
    id: crypto.randomUUID(),
    roleId: input.roleId,
    title,
    createdAt: now,
    updatedAt: now,
  };

  db.insert(conversations).values(row).run();
  return row;
}

export function updateConversation(
  db: AppDatabase,
  id: string,
  input: UpdateConversationInput,
): Conversation | null {
  const existing = getConversationById(db, id);
  if (!existing) return null;

  if (input.roleId !== undefined) {
    const role = getRoleById(db, input.roleId);
    if (!role) {
      throw new DomainError(404, 'ROLE_NOT_FOUND', `Role "${input.roleId}" not found`);
    }
  }

  const updated: Conversation = {
    ...existing,
    roleId: input.roleId ?? existing.roleId,
    title: input.title !== undefined ? input.title.trim() || existing.title : existing.title,
    updatedAt: Date.now(),
  };

  db.update(conversations)
    .set({
      roleId: updated.roleId,
      title: updated.title,
      updatedAt: updated.updatedAt,
    })
    .where(eq(conversations.id, id))
    .run();

  return updated;
}

export function deleteConversation(db: AppDatabase, id: string): boolean {
  const existing = getConversationById(db, id);
  if (!existing) return false;
  db.delete(conversations).where(eq(conversations.id, id)).run();
  return true;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export function listMessagesByConversation(db: AppDatabase, conversationId: string): Message[] {
  return db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt), asc(sql`rowid`))
    .all();
}

export function getMessageById(db: AppDatabase, id: string): Message | null {
  return db.select().from(messages).where(eq(messages.id, id)).get() ?? null;
}

export function createMessage(
  db: AppDatabase,
  conversationId: string,
  input: CreateMessageInput,
): Message {
  const conversation = getConversationById(db, conversationId);
  if (!conversation) {
    throw new DomainError(
      404,
      'CONVERSATION_NOT_FOUND',
      `Conversation "${conversationId}" not found`,
    );
  }

  const now = Date.now();
  const row: Message = {
    id: input.id ?? crypto.randomUUID(),
    conversationId,
    sender: input.sender,
    content: input.content,
    audioUrl: input.audioUrl ?? null,
    isEdited: false,
    createdAt: now,
  };

  db.insert(messages).values(row).run();
  db.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, conversationId)).run();
  return row;
}

export function updateMessage(
  db: AppDatabase,
  id: string,
  input: UpdateMessageInput,
): Message | null {
  const existing = getMessageById(db, id);
  if (!existing) return null;

  const now = Date.now();
  const updated: Message = {
    ...existing,
    content: input.content,
    isEdited: true,
  };

  db.update(messages)
    .set({
      content: updated.content,
      isEdited: true,
    })
    .where(eq(messages.id, id))
    .run();

  db.update(conversations)
    .set({ updatedAt: now })
    .where(eq(conversations.id, existing.conversationId))
    .run();

  return updated;
}

export function deleteMessage(db: AppDatabase, id: string): boolean {
  const existing = getMessageById(db, id);
  if (!existing) return false;

  db.delete(messages).where(eq(messages.id, id)).run();
  db.update(conversations)
    .set({ updatedAt: Date.now() })
    .where(eq(conversations.id, existing.conversationId))
    .run();
  return true;
}

export function truncateAfterMessage(
  db: AppDatabase,
  messageId: string,
  inclusive = false,
): TruncateMessagesResult | null {
  const target = db
    .select({
      id: messages.id,
      conversationId: messages.conversationId,
      createdAt: messages.createdAt,
      rowid: sql<number>`rowid`,
    })
    .from(messages)
    .where(eq(messages.id, messageId))
    .get();

  if (!target) return null;

  const rowidCol = sql<number>`rowid`;
  const rowidPredicate = inclusive
    ? gte(rowidCol, target.rowid)
    : gt(rowidCol, target.rowid);

  const deleted = db
    .delete(messages)
    .where(
      and(
        eq(messages.conversationId, target.conversationId),
        or(
          gt(messages.createdAt, target.createdAt),
          and(eq(messages.createdAt, target.createdAt), rowidPredicate),
        ),
      ),
    )
    .returning({ id: messages.id })
    .all();

  db.update(conversations)
    .set({ updatedAt: Date.now() })
    .where(eq(conversations.id, target.conversationId))
    .run();

  return { deletedCount: deleted.length };
}
