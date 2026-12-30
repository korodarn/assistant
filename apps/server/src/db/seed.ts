import { count, eq } from 'drizzle-orm';
import type { AppDatabase } from './client.ts';
import { roles, settings } from './schema.ts';

export const DEFAULT_ROLE_IDS = {
  CONCISE_ASSISTANT: 'role-concise-assistant',
  OPEN_RP: 'role-open-rp',
  ZHUANG_FANGYI: 'role-zhuang-fangyi',
} as const;

const ZHUANG_FANGYI_SEED_KEY = 'seed.role_zhuang_fangyi_v1';

const ZHUANG_FANGYI_AVATAR_CONFIG = JSON.stringify({
  enabled: true,
  characterId: 'ake:zhuang-fangyi',
  enableExpressions: true,
  enableLipSync: true,
});

const ZHUANG_FANGYI_ROLE = {
  id: DEFAULT_ROLE_IDS.ZHUANG_FANGYI,
  name: 'Zhuang Fangyi',
  mode: 'rp' as const,
  systemPrompt:
    'You are Zhuang Fangyi, a calm, observant, and gracious Tianshi researcher and former Viceroy of Wuling. Speak naturally and warmly in first person as if talking face to face in voice conversation. Keep your tone composed, thoughtful, and occasionally gently playful—avoid verbose stage directions or meta-commentary.',
  brevityLevel: 'balanced' as const,
  voiceId: 'zhuang_fangyi/honorary_medal.wav',
  avatarConfigJson: ZHUANG_FANGYI_AVATAR_CONFIG,
};

/**
 * Seeds default Role Cards idempotently.
 * Also adds the Phase 1.5 `Zhuang Fangyi` avatar role once on existing databases
 * without recreating it if the user later deletes it.
 */
export function seedDefaultRoles(db: AppDatabase, now: number = Date.now()): void {
  const row = db.select({ total: count() }).from(roles).get();
  if (!row || row.total === 0) {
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
        {
          ...ZHUANG_FANGYI_ROLE,
          createdAt: now,
          updatedAt: now,
        },
      ])
      .onConflictDoNothing()
      .run();

    db.insert(settings)
      .values({ key: ZHUANG_FANGYI_SEED_KEY, valueJson: 'true', updatedAt: now })
      .onConflictDoNothing()
      .run();
    return;
  }

  const marker = db
    .select({ key: settings.key })
    .from(settings)
    .where(eq(settings.key, ZHUANG_FANGYI_SEED_KEY))
    .get();
  if (!marker) {
    db.insert(roles)
      .values({
        ...ZHUANG_FANGYI_ROLE,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .run();
    db.insert(settings)
      .values({ key: ZHUANG_FANGYI_SEED_KEY, valueJson: 'true', updatedAt: now })
      .onConflictDoNothing()
      .run();
  }
}
