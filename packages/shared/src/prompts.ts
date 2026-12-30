import type { Message, MessageSender } from './messages.ts';
import { parseAvatarConfig, type BrevityLevel, type RoleCard } from './roles.ts';

export interface PromptBuildOptions {
  /** Whether to allow non-verbal tags (e.g., [laughter], [sigh]) in RP mode. Defaults to true. */
  enableNonVerbalTags?: boolean;
  /** Whether to append 3D avatar expression/gesture cue guidance when the role has an avatar enabled. Defaults to true. */
  enableAvatarCues?: boolean;
}

export interface LLMMessageDTO {
  role: MessageSender;
  content: string;
}

type PromptRoleInput = Pick<RoleCard, 'mode' | 'systemPrompt' | 'brevityLevel'> & {
  avatarConfigJson?: string | null;
};

const BREVITY_GUIDANCE: Record<BrevityLevel, string | null> = {
  concise:
    'Response style: Answer in 1-3 sentences by default. Avoid filler or monologuing. Only when relevant, offer a single brief, actionable follow-up question rather than taking over the conversation.',
  balanced:
    'Response style: Be clear, direct, and well-paced. Keep responses focused without unnecessary filler.',
  unrestricted: null,
};

const RP_NON_VERBAL_GUIDANCE =
  'Voice expression: When natural for the scene, you may include expressive non-verbal cues such as [laughter] or [sigh].';

const AVATAR_CUE_GUIDANCE = [
  'Avatar presence: You have a visible 3D animated avatar on screen beside the chat that can mirror your emotions and subtle body language.',
  'When genuinely warranted by your reply, you may include inline cue tags (stripped from chat and speech automatically) using only these exact names:',
  '- Expressions: neutral, happy, shy, surprised, wink, angry, sad',
  '- Gestures: nod, shake_head, wave_r, ponder, laugh_forward, laugh_back',
  'Format: [expr:happy], [gesture:nod], or [expr:shy gesture:nod] (optional weight like [expr:happy:0.8]). Place cues at the start of a reply or right where the mood shifts. Use them sparingly and naturally, and never mention or explain these tags in your text.',
].join('\n');

/**
 * Assembles the final system prompt for a Role Card, applying brevity guardrails,
 * RP expression hints, and avatar cue instructions according to the role configuration.
 */
export function buildRoleSystemPrompt(
  role: PromptRoleInput,
  options: PromptBuildOptions = {},
): string {
  const parts: string[] = [];
  const basePrompt = role.systemPrompt.trim();
  if (basePrompt.length > 0) {
    parts.push(basePrompt);
  }

  const brevityNote = BREVITY_GUIDANCE[role.brevityLevel];
  if (brevityNote) {
    parts.push(brevityNote);
  }

  const allowTags = options.enableNonVerbalTags ?? true;
  if (role.mode === 'rp' && allowTags) {
    parts.push(RP_NON_VERBAL_GUIDANCE);
  }

  const allowAvatarCues = options.enableAvatarCues ?? true;
  if (allowAvatarCues) {
    const avatarConfig = parseAvatarConfig(role.avatarConfigJson);
    if (avatarConfig?.enabled && avatarConfig.enableExpressions !== false) {
      parts.push(AVATAR_CUE_GUIDANCE);
    }
  }

  return parts.join('\n\n');
}

/**
 * Builds the ordered chat message array for an OpenAI-compatible LLM request
 * from a Role Card and persisted conversation history.
 */
export function buildLLMMessages(
  role: PromptRoleInput,
  history: ReadonlyArray<Pick<Message, 'sender' | 'content'>>,
  options: PromptBuildOptions = {},
): LLMMessageDTO[] {
  const messages: LLMMessageDTO[] = [];
  const systemPrompt = buildRoleSystemPrompt(role, options);
  if (systemPrompt.length > 0) {
    messages.push({ role: 'system', content: systemPrompt });
  }

  for (const entry of history) {
    messages.push({
      role: entry.sender,
      content: entry.content,
    });
  }

  return messages;
}
