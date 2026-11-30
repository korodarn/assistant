export type RoleMode = 'assistant' | 'rp';

export type BrevityLevel = 'concise' | 'balanced' | 'unrestricted';

export interface RoleCard {
  id: string;
  name: string;
  mode: RoleMode;
  systemPrompt: string;
  brevityLevel: BrevityLevel;
  voiceId: string | null;
  /** Reserved for Phase 4 ComfyUI avatar configuration JSON */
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
