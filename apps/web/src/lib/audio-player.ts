function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Sequential WebAudio playback queue for streamed TTS audio chunks.
 * Supports immediate cancellation on barge-in or Stop.
 */
export class AudioPlaybackQueue {
  private ctx: AudioContext | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private decodeChain: Promise<void> = Promise.resolve();
  private generation = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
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
        source.connect(ctx.destination);

        const now = ctx.currentTime;
        const startAt = Math.max(now, this.nextStartTime);
        this.nextStartTime = startAt + audioBuffer.duration;

        this.activeSources.add(source);
        source.onended = () => {
          this.activeSources.delete(source);
        };
        source.start(startAt);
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
  }

  dispose(): void {
    this.stop();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
