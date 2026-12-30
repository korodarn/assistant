import {
  AVATAR_EXPRESSIONS,
  AVATAR_GESTURES,
  type AvatarCuePayload,
  type AvatarExpression,
  type AvatarGesture,
} from '@assistant/shared';

const EXPRESSION_SET: ReadonlySet<string> = new Set(AVATAR_EXPRESSIONS);
const GESTURE_SET: ReadonlySet<string> = new Set(AVATAR_GESTURES);
const KEY_PREFIXES = ['expr:', 'gesture:'] as const;
const MAX_TAG_LENGTH = 80;

export interface AvatarCueParseResult {
  text: string;
  cues: AvatarCuePayload[];
}

function couldBeAvatarTagPrefix(inner: string): boolean {
  if (inner.length === 0) return true;
  const lower = inner.toLowerCase();
  for (const prefix of KEY_PREFIXES) {
    if (lower.length <= prefix.length) {
      if (prefix.startsWith(lower)) return true;
    } else if (lower.startsWith(prefix)) {
      return true;
    }
  }
  return false;
}

function parseAvatarTag(inner: string): AvatarCuePayload | null {
  const tokens = inner
    .trim()
    .split(/[\s,]+/)
    .filter((part) => part.length > 0);
  if (tokens.length === 0) return null;

  let expression: AvatarExpression | undefined;
  let expressionWeight: number | undefined;
  let gesture: AvatarGesture | undefined;

  for (const rawDirective of tokens) {
    const parts = rawDirective.split(':');
    if (parts.length < 2 || parts.length > 3) continue;

    const key = parts[0]!.toLowerCase();
    const value = parts[1]!.toLowerCase();

    if (key === 'expr') {
      if (!EXPRESSION_SET.has(value)) continue;

      let weight: number | undefined;
      if (parts.length === 3) {
        const weightStr = parts[2]!;
        if (weightStr.length === 0) continue;
        const parsed = Number(weightStr);
        if (!Number.isFinite(parsed)) continue;
        weight = Math.max(0, Math.min(1, parsed));
      }

      expression = value as AvatarExpression;
      expressionWeight = weight;
    } else if (key === 'gesture') {
      if (parts.length !== 2) continue;
      if (!GESTURE_SET.has(value)) continue;
      gesture = value as AvatarGesture;
    }
  }

  if (expression === undefined && gesture === undefined) {
    return null;
  }

  const cue: AvatarCuePayload = {};
  if (expression !== undefined) {
    cue.expression = expression;
    if (expressionWeight !== undefined) {
      cue.expressionWeight = expressionWeight;
    }
  }
  if (gesture !== undefined) {
    cue.gesture = gesture;
  }
  return cue;
}

/**
 * Streaming parser that extracts inline `[expr:...]` and `[gesture:...]` avatar cues
 * from LLM token chunks while leaving non-avatar bracket text (e.g. `[laughter]`,
 * `[sigh]`, `[1]`, `[link](url)`) untouched.
 */
export class AvatarCueParser {
  private inBracket = false;
  private bracketBuffer = '';
  private skipNextSpace = false;
  private hasEmittedNonWhitespace = false;
  private lastEmittedChar = '';

  push(token: string): AvatarCueParseResult {
    if (!token) return { text: '', cues: [] };

    let out = '';
    const cues: AvatarCuePayload[] = [];

    const emit = (chunk: string) => {
      if (!chunk) return;
      out += chunk;
      this.lastEmittedChar = chunk[chunk.length - 1]!;
      if (!this.hasEmittedNonWhitespace && /\S/.test(chunk)) {
        this.hasEmittedNonWhitespace = true;
      }
    };

    for (let i = 0; i < token.length; i++) {
      const ch = token[i]!;

      if (this.inBracket) {
        if (ch === ']') {
          const inner = this.bracketBuffer;
          this.inBracket = false;
          this.bracketBuffer = '';

          const cue = parseAvatarTag(inner);
          if (cue) {
            cues.push(cue);
            if (!this.hasEmittedNonWhitespace || /\s/.test(this.lastEmittedChar)) {
              this.skipNextSpace = true;
            }
          } else {
            emit(`[${inner}]`);
          }
          continue;
        }

        if (ch === '[') {
          emit(`[${this.bracketBuffer}`);
          this.bracketBuffer = '';
          continue;
        }

        this.bracketBuffer += ch;

        if (
          ch === '\n' ||
          this.bracketBuffer.length > MAX_TAG_LENGTH ||
          !couldBeAvatarTagPrefix(this.bracketBuffer)
        ) {
          emit(`[${this.bracketBuffer}`);
          this.inBracket = false;
          this.bracketBuffer = '';
        }
        continue;
      }

      if (this.skipNextSpace) {
        this.skipNextSpace = false;
        if (ch === ' ') {
          continue;
        }
      }

      if (ch === '[') {
        this.inBracket = true;
        this.bracketBuffer = '';
        continue;
      }

      emit(ch);
    }

    return { text: out, cues };
  }

  flush(): AvatarCueParseResult {
    if (!this.inBracket) {
      return { text: '', cues: [] };
    }

    const literal = `[${this.bracketBuffer}`;
    this.inBracket = false;
    this.bracketBuffer = '';
    this.lastEmittedChar = literal[literal.length - 1]!;
    if (!this.hasEmittedNonWhitespace && /\S/.test(literal)) {
      this.hasEmittedNonWhitespace = true;
    }
    return { text: literal, cues: [] };
  }

  reset(): void {
    this.inBracket = false;
    this.bracketBuffer = '';
    this.skipNextSpace = false;
    this.hasEmittedNonWhitespace = false;
    this.lastEmittedChar = '';
  }
}
