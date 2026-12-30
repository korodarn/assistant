function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export type SpeakingAmplitudeListener = (active: boolean, amplitude: number) => void;

export interface AudioPlaybackQueueOptions {
  onSpeakingAmplitude?: SpeakingAmplitudeListener;
}

/**
 * Sequential WebAudio playback queue for streamed TTS audio chunks.
 * Supports immediate cancellation on barge-in or Stop and optional RMS lip-sync sampling.
 */
export class AudioPlaybackQueue {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private rafId: number | null = null;
  private smoothedAmplitude = 0;
  private onSpeakingAmplitude?: SpeakingAmplitudeListener;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private decodeChain: Promise<void> = Promise.resolve();
  private generation = 0;

  constructor(options?: AudioPlaybackQueueOptions) {
    this.onSpeakingAmplitude = options?.onSpeakingAmplitude;
  }

  setSpeakingAmplitudeListener(cb?: SpeakingAmplitudeListener): void {
    this.onSpeakingAmplitude = cb;
  }

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext();
      this.analyser = null;
      this.timeData = null;
    }
    if (!this.analyser) {
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      analyser.connect(this.ctx.destination);
      this.analyser = analyser;
      this.timeData = new Uint8Array(analyser.fftSize);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private startAmplitudeLoop(): void {
    if (this.rafId !== null || typeof requestAnimationFrame !== 'function') {
      return;
    }

    const tick = () => {
      this.rafId = null;
      if (this.activeSources.size === 0 || !this.analyser || !this.timeData) {
        this.stopAmplitudeLoop();
        return;
      }

      this.analyser.getByteTimeDomainData(this.timeData);
      let sumSq = 0;
      for (let i = 0; i < this.timeData.length; i++) {
        const centered = (this.timeData[i]! - 128) / 128;
        sumSq += centered * centered;
      }
      const rms = Math.sqrt(sumSq / this.timeData.length);
      const raw = Math.max(0, Math.min(1, (rms - 0.012) * 5.2));
      const coeff = raw > this.smoothedAmplitude ? 0.55 : 0.28;
      this.smoothedAmplitude += (raw - this.smoothedAmplitude) * coeff;

      this.onSpeakingAmplitude?.(true, this.smoothedAmplitude);

      if (this.activeSources.size > 0 && this.rafId === null) {
        this.rafId = requestAnimationFrame(tick);
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopAmplitudeLoop(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
    this.smoothedAmplitude = 0;
    this.onSpeakingAmplitude?.(false, 0);
  }

  enqueueBase64(dataBase64: string, mimeType: string, sampleRate: number): void {
    const myGen = this.generation;
    this.decodeChain = this.decodeChain.then(async () => {
      if (myGen !== this.generation) return;

      try {
        const ctx = this.ensureContext();
        const rawBuffer = base64ToArrayBuffer(dataBase64);

        let audioBuffer: AudioBuffer;
        if (mimeType.includes('wav')) {
          audioBuffer = await ctx.decodeAudioData(rawBuffer.slice(0));
        } else {
          const samples = new Int16Array(rawBuffer);
          audioBuffer = ctx.createBuffer(1, samples.length, sampleRate || 24000);
          const channel = audioBuffer.getChannelData(0);
          for (let i = 0; i < samples.length; i++) {
            channel[i] = samples[i]! / 32768;
          }
        }

        if (myGen !== this.generation) return;

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(this.analyser ?? ctx.destination);

        const now = ctx.currentTime;
        const startAt = Math.max(now, this.nextStartTime);
        this.nextStartTime = startAt + audioBuffer.duration;

        this.activeSources.add(source);
        source.onended = () => {
          if (this.activeSources.delete(source) && this.activeSources.size === 0) {
            this.stopAmplitudeLoop();
          }
        };
        source.start(startAt);
        this.startAmplitudeLoop();
      } catch (err) {
        console.error('[audio-player] Failed to decode/play audio chunk:', err);
      }
    });
  }

  stop(): void {
    this.generation++;
    this.nextStartTime = 0;
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Source may have already finished.
      }
    }
    this.activeSources.clear();
    this.stopAmplitudeLoop();
  }

  dispose(): void {
    this.stop();
    this.analyser = null;
    this.timeData = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
