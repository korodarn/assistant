import type { Database } from 'bun:sqlite';
import type {
  AppRuntimeSettings,
  AudioRuntimeConfig,
  AvatarRuntimeSettings,
  LlmRuntimeConfig,
} from '@assistant/shared';

const KEY_LLM = 'runtime.llm';
const KEY_AUDIO = 'runtime.audio';
const KEY_AVATAR = 'runtime.avatar';

interface SettingsRow {
  value_json: string;
}

/**
 * Ensures the key/value `settings` table exists in SQLite.
 * Safe to invoke multiple times across startup and route handlers.
 */
export function ensureSettingsTable(sqlite: Database): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
}

function readJsonRecord(sqlite: Database, key: string): Record<string, unknown> | null {
  const row = sqlite
    .query('SELECT value_json FROM settings WHERE key = ?')
    .get(key) as SettingsRow | null;
  if (!row) return null;

  try {
    const parsed: unknown = JSON.parse(row.value_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed JSON and fall back to defaults.
  }
  return null;
}

function writeJsonValue(sqlite: Database, key: string, value: unknown): void {
  ensureSettingsTable(sqlite);
  sqlite
    .query(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value), Date.now());
}

function mergeDefined<T extends object>(base: T, override: Record<string, unknown> | null): T {
  if (!override) return { ...base };
  const merged = { ...base } as Record<string, unknown>;
  for (const key of Object.keys(override)) {
    const val = override[key];
    if (val !== undefined) {
      merged[key] = val;
    }
  }
  return merged as T;
}

export function getStoredSettings(
  sqlite: Database,
  defaults: AppRuntimeSettings,
): AppRuntimeSettings {
  ensureSettingsTable(sqlite);
  const llmOverride = readJsonRecord(sqlite, KEY_LLM);
  const audioOverride = readJsonRecord(sqlite, KEY_AUDIO);
  const avatarOverride = readJsonRecord(sqlite, KEY_AVATAR);

  return {
    llm: mergeDefined(defaults.llm, llmOverride),
    audio: mergeDefined(defaults.audio, audioOverride),
    avatar: mergeDefined(defaults.avatar, avatarOverride),
  };
}

export function saveLlmSettings(sqlite: Database, llm: LlmRuntimeConfig): void {
  writeJsonValue(sqlite, KEY_LLM, llm);
}

export function saveAudioSettings(sqlite: Database, audio: AudioRuntimeConfig): void {
  writeJsonValue(sqlite, KEY_AUDIO, audio);
}

export function saveAvatarSettings(sqlite: Database, avatar: AvatarRuntimeSettings): void {
  writeJsonValue(sqlite, KEY_AVATAR, avatar);
}

export function saveStoredSettings(
  sqlite: Database,
  partial: Partial<AppRuntimeSettings>,
  defaults: AppRuntimeSettings,
): AppRuntimeSettings {
  const current = getStoredSettings(sqlite, defaults);
  const next: AppRuntimeSettings = {
    llm: partial.llm ? { ...current.llm, ...partial.llm } : current.llm,
    audio: partial.audio ? { ...current.audio, ...partial.audio } : current.audio,
    avatar: partial.avatar ? { ...current.avatar, ...partial.avatar } : current.avatar,
  };

  if (partial.llm) {
    saveLlmSettings(sqlite, next.llm);
  }
  if (partial.audio) {
    saveAudioSettings(sqlite, next.audio);
  }
  if (partial.avatar) {
    saveAvatarSettings(sqlite, next.avatar);
  }

  return next;
}
