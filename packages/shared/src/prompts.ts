import type { Message, MessageSender } from './messages.ts';
import type { BrevityLevel, RoleCard } from './roles.ts';

export interface PromptBuildOptions {
  /** Whether to allow OmniVoice non-verbal tags (e.g., [laughter], [sigh]) in RP mode. Defaults to true. */
  enableNonVerbalTags?: boolean;
}

export interface LLMMessageDTO {
  role: MessageSender;
  content: string;
}

const BREVITY_GUIDANCE: Record<BrevityLevel, string | null> = {
  concise:
    'Response style: Answer in 1-3 sentences by default. Avoid filler or monologuing. Only when relevant, offer a single brief, actionable follow-up question rather than taking over the conversation.',
  balanced:
    'Response style: Be clear, direct, and well-paced. Keep responses focused without unnecessary filler.',
  unrestricted: null,
};

const RP_NON_VERBAL_GUIDANCE =
  'Voice expression: When natural for the scene, you may include expressive non-verbal cues such as [laughter] or [sigh].';

/**
 * Assembles the final system prompt for a Role Card, applying brevity guardrails
 * or RP expression hints according to the role's mode and brevity level.
 */
export function buildRoleSystemPrompt(
  role: Pick<RoleCard, 'mode' | 'systemPrompt' | 'brevityLevel'>,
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

  return parts.join('\n\n');
}

/**
 * Builds the ordered chat message array for an OpenAI-compatible LLM request
 * from a Role Card and persisted conversation history.
 */
export function buildLLMMessages(
  role: Pick<RoleCard, 'mode' | 'systemPrompt' | 'brevityLevel'>,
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
