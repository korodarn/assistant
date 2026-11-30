import { count } from 'drizzle-orm';
import type { AppDatabase } from './client.ts';
import { roles } from './schema.ts';

export const DEFAULT_ROLE_IDS = {
  CONCISE_ASSISTANT: 'role-concise-assistant',
  OPEN_RP: 'role-open-rp',
} as const;

/**
 * Seeds the two default Phase 1 Role Cards if the roles table is empty.
 */
export function seedDefaultRoles(db: AppDatabase, now: number = Date.now()): void {
  const row = db.select({ total: count() }).from(roles).get();
  if (row && row.total > 0) {
    return;
  }

  db.insert(roles)
    .values([
      {
        id: DEFAULT_ROLE_IDS.CONCISE_ASSISTANT,
        name: 'Concise Assistant',
        mode: 'assistant',
        systemPrompt:
          'You are a focused, local-first voice and text assistant. Help the user capture notes, think through problems, and get clear answers quickly.',
        brevityLevel: 'concise',
        voiceId: null,
        avatarConfigJson: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: DEFAULT_ROLE_IDS.OPEN_RP,
        name: 'Open RP Companion',
        mode: 'rp',
        systemPrompt:
          'You are an expressive, collaborative roleplay and conversational companion. Stay in character, match the user’s tone and pacing, and respond naturally without meta-commentary.',
        brevityLevel: 'unrestricted',
        voiceId: null,
        avatarConfigJson: null,
        createdAt: now,
        updatedAt: now,
      },
    ])
    .onConflictDoNothing()
    .run();
}
