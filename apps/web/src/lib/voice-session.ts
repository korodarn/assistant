import type {
  AvatarCuePayload,
  ClientWsEvent,
  MicMode,
  PipelineStatus,
  ServerWsEvent,
} from '@assistant/shared';

const SERVER_URL = (import.meta.env.VITE_SERVER_URL ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');

function buildWsUrl(conversationId: string): string {
  const wsBase = SERVER_URL.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
  return `${wsBase}/ws/session/${encodeURIComponent(conversationId)}`;
}

export interface VoiceSessionCallbacks {
  onStatus?: (status: PipelineStatus) => void;
  onTranscriptPartial?: (text: string) => void;
  onTranscriptFinal?: (messageId: string, text: string) => void;
  onLlmToken?: (messageId: string, token: string) => void;
  onLlmDone?: (messageId: string, content?: string) => void;
  onAvatarCue?: (cue: AvatarCuePayload) => void;
  onCancelled?: (reason: 'barge_in' | 'user_stop') => void;
  onTtsAudio?: (event: Extract<ServerWsEvent, { type: 'tts.audio' }>) => void;
  onError?: (err: { code: string; message: string; stage?: string }) => void;
  onOpen?: () => void;
  onClose?: () => void;
}

export class VoiceSessionClient {
  private readonly conversationId: string;
  private readonly callbacks: VoiceSessionCallbacks;
  private ws: WebSocket | null = null;
  private connectPromise: Promise<void> | null = null;

  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private silentGainNode: GainNode | null = null;
  private micRunning = false;
  private micGeneration = 0;

  constructor(conversationId: string, callbacks: VoiceSessionCallbacks) {
    this.conversationId = conversationId;
    this.callbacks = callbacks;
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(buildWsUrl(this.conversationId));
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      let settled = false;

      ws.onopen = () => {
        settled = true;
        this.connectPromise = null;
        this.callbacks.onOpen?.();
        resolve();
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          this.connectPromise = null;
          reject(new Error('WebSocket connection failed'));
        }
      };

      ws.onmessage = (msgEvent) => {
        if (typeof msgEvent.data !== 'string') return;
        let parsed: ServerWsEvent;
        try {
          parsed = JSON.parse(msgEvent.data) as ServerWsEvent;
        } catch {
          return;
        }
        this.dispatchServerEvent(parsed);
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          this.connectPromise = null;
          reject(new Error('WebSocket closed before opening'));
        }
        if (this.ws === ws) {
          this.ws = null;
        }
        this.stopMicCaptureOnly();
        this.callbacks.onClose?.();
      };
    });

    return this.connectPromise;
  }

  private dispatchServerEvent(event: ServerWsEvent): void {
    switch (event.type) {
      case 'pipeline.status':
        this.callbacks.onStatus?.(event.status);
        break;
      case 'transcript.partial':
        this.callbacks.onTranscriptPartial?.(event.text);
        break;
      case 'transcript.final':
        this.callbacks.onTranscriptFinal?.(event.messageId, event.text);
        break;
      case 'llm.token':
        this.callbacks.onLlmToken?.(event.messageId, event.token);
        break;
      case 'llm.done':
        this.callbacks.onLlmDone?.(event.messageId, event.content);
        break;
      case 'avatar.cue':
        this.callbacks.onAvatarCue?.({
          messageId: event.messageId,
          expression: event.expression,
          expressionWeight: event.expressionWeight,
          gesture: event.gesture,
          durationMs: event.durationMs,
        });
        break;
      case 'pipeline.cancelled':
        this.callbacks.onCancelled?.(event.reason);
        break;
      case 'tts.audio':
        this.callbacks.onTtsAudio?.(event);
        break;
      case 'error':
        this.callbacks.onError?.({
          code: event.code,
          message: event.message,
          stage: event.stage,
        });
        break;
    }
  }

  sendJson(event: ClientWsEvent): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
    }
  }

  async startMic(ttsEnabled: boolean, mode: MicMode = 'vad'): Promise<void> {
    if (this.micRunning) return;
    const myGen = ++this.micGeneration;
    await this.connect();
    if (myGen !== this.micGeneration) return;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Browser microphone capture (getUserMedia) is unavailable');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (myGen !== this.micGeneration) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }

    const ctx = new AudioContext({ sampleRate: 16000 });
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      await ctx.audioWorklet.addModule('/pcm-capture-processor.js');
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
      throw err;
    }

    if (myGen !== this.micGeneration) {
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
      return;
    }

    const source = ctx.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(ctx, 'pcm-capture-processor', {
      processorOptions: {
        targetSampleRate: 16000,
        chunkSize: 512,
      },
    });
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    worklet.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
      if (this.ws?.readyState === WebSocket.OPEN && this.micRunning) {
        this.ws.send(e.data);
      }
    };

    source.connect(worklet);
    worklet.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.mediaStream = stream;
    this.audioCtx = ctx;
    this.sourceNode = source;
    this.workletNode = worklet;
    this.silentGainNode = silentGain;
    this.micRunning = true;

    this.sendJson({
      type: 'mic.start',
      sampleRate: 16000,
      channels: 1,
      ttsEnabled,
      mode,
    });
  }

  stopMic(): void {
    const wasRunning = this.micRunning;
    this.stopMicCaptureOnly();
    if (wasRunning) {
      this.sendJson({ type: 'mic.stop' });
    }
  }

  private stopMicCaptureOnly(): void {
    this.micGeneration++;
    this.micRunning = false;
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }
    if (this.silentGainNode) {
      this.silentGainNode.disconnect();
      this.silentGainNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        track.stop();
      }
      this.mediaStream = null;
    }
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      void this.audioCtx.close();
      this.audioCtx = null;
    }
  }

  sendText(content: string, ttsEnabled: boolean): void {
    this.sendJson({
      type: 'text.message',
      content,
      ttsEnabled,
    });
  }

  regenerate(ttsEnabled: boolean): void {
    this.sendJson({
      type: 'turn.regenerate',
      ttsEnabled,
    });
  }

  setTtsEnabled(enabled: boolean): void {
    this.sendJson({
      type: 'tts.config',
      enabled,
    });
  }

  cancel(reason: 'barge_in' | 'user_stop' = 'user_stop'): void {
    this.sendJson({
      type: 'pipeline.cancel',
      reason,
    });
  }

  disconnect(): void {
    this.stopMicCaptureOnly();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close();
      }
      this.ws = null;
    }
    this.connectPromise = null;
  }
}
