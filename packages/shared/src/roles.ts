export type RoleMode = 'assistant' | 'rp';

export type BrevityLevel = 'concise' | 'balanced' | 'unrestricted';

export interface AvatarConfig {
  enabled: boolean;
  characterId: string;
  enableExpressions?: boolean;
  enableLipSync?: boolean;
}

/**
 * Safely parses `roles.avatar_config_json` into a normalized `AvatarConfig`,
 * returning `null` if unset, malformed, or missing a valid `characterId`.
 */
export function parseAvatarConfig(raw: string | null | undefined): AvatarConfig | null {
  if (!raw || typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const characterId = typeof obj.characterId === 'string' ? obj.characterId.trim() : '';
  if (!characterId) return null;
  return {
    enabled: obj.enabled === true,
    characterId,
    enableExpressions: obj.enableExpressions !== false,
    enableLipSync: obj.enableLipSync !== false,
  };
}

export interface RoleCard {
  id: string;
  name: string;
  mode: RoleMode;
  systemPrompt: string;
  brevityLevel: BrevityLevel;
  voiceId: string | null;
  /** Optional avatar configuration JSON (`AvatarConfig`) for 3D avatar / Phase 4+ portraits */
  avatarConfigJson: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateRoleInput {
  name: string;
  mode: RoleMode;
  systemPrompt: string;
  brevityLevel: BrevityLevel;
  voiceId?: string | null;
  avatarConfigJson?: string | null;
}

export interface UpdateRoleInput {
  name?: string;
  mode?: RoleMode;
  systemPrompt?: string;
  brevityLevel?: BrevityLevel;
  voiceId?: string | null;
  avatarConfigJson?: string | null;
}
