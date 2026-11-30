export type PipelineStatus =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking';

export type ClientWsEvent =
  | {
      type: 'mic.start';
      sampleRate: number;
      channels: number;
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
