export type PipelineStatus =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking';

export const AVATAR_EXPRESSIONS = [
  'neutral',
  'happy',
  'shy',
  'surprised',
  'wink',
  'angry',
  'sad',
] as const;

export type AvatarExpression = (typeof AVATAR_EXPRESSIONS)[number];

export const AVATAR_GESTURES = [
  'idle',
  'nod',
  'shake_head',
  'wave_r',
  'wave_l',
  'ponder',
  'laugh_forward',
  'laugh_back',
] as const;

export type AvatarGesture = (typeof AVATAR_GESTURES)[number];

export interface AvatarCuePayload {
  messageId?: string;
  expression?: AvatarExpression;
  expressionWeight?: number;
  gesture?: AvatarGesture;
  durationMs?: number;
}

export type MicMode = 'vad' | 'ptt';

export type ClientWsEvent =
  | {
      type: 'mic.start';
      sampleRate: number;
      channels: number;
      ttsEnabled?: boolean;
      mode?: MicMode;
    }
  | {
      type: 'mic.stop';
    }
  | {
      type: 'audio.chunk';
      seq: number;
      sampleRate: number;
      byteLength: number;
    }
  | {
      type: 'text.message';
      content: string;
      ttsEnabled?: boolean;
    }
  | {
      type: 'turn.regenerate';
      ttsEnabled?: boolean;
    }
  | {
      type: 'tts.config';
      enabled: boolean;
    }
  | {
      type: 'pipeline.cancel';
      reason?: 'barge_in' | 'user_stop';
    };

export type ServerWsEvent =
  | {
      type: 'pipeline.status';
      status: PipelineStatus;
    }
  | {
      type: 'transcript.partial';
      text: string;
    }
  | {
      type: 'transcript.final';
      messageId: string;
      text: string;
    }
  | {
      type: 'llm.token';
      messageId: string;
      token: string;
    }
  | {
      type: 'llm.done';
      messageId: string;
      content?: string;
    }
  | ({
      type: 'avatar.cue';
    } & AvatarCuePayload)
  | {
      type: 'pipeline.cancelled';
      reason: 'barge_in' | 'user_stop';
    }
  | {
      type: 'tts.audio';
      messageId: string;
      seq: number;
      mimeType: string;
      sampleRate: number;
      dataBase64: string;
    }
  | {
      type: 'error';
      code: string;
      message: string;
      stage?: 'vad' | 'stt' | 'llm' | 'tts' | 'ws';
    };
