class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetSampleRate = options?.processorOptions?.targetSampleRate || 16000;
    this.chunkSize = options?.processorOptions?.chunkSize || 512;
    this.ring = new Int16Array(this.chunkSize);
    this.ringOffset = 0;
    this.resamplePos = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    const inputRate = sampleRate;
    const ratio = inputRate / this.targetSampleRate;

    if (Math.abs(ratio - 1) < 1e-6) {
      for (let i = 0; i < channel.length; i++) {
        this.pushSample(channel[i]);
      }
    } else {
      let pos = this.resamplePos;
      while (pos < channel.length) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = channel[idx];
        const s1 = idx + 1 < channel.length ? channel[idx + 1] : s0;
        this.pushSample(s0 + (s1 - s0) * frac);
        pos += ratio;
      }
      this.resamplePos = pos - channel.length;
    }

    return true;
  }

  pushSample(floatVal) {
    const clamped = Math.max(-1, Math.min(1, floatVal));
    this.ring[this.ringOffset++] = clamped < 0 ? clamped * 32768 : clamped * 32767;

    if (this.ringOffset >= this.chunkSize) {
      const out = this.ring.slice(0);
      this.port.postMessage(out.buffer, [out.buffer]);
      this.ringOffset = 0;
    }
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
