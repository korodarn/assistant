export interface PcmAudioMetrics {
  sampleCount: number;
  durationMs: number;
  rmsDbfs: number;
  peakDbfs: number;
  zcr: number;
}

export interface UtteranceSpeechStats {
  speechWindowCount: number;
  speechDurationMs: number;
  vadProbMax: number;
  vadProbMean: number;
}

export interface VadGateConfig {
  /** Minimum cumulative VAD-positive speech duration (excluding pre-roll & trailing silence). */
  minSpeechMs: number;
  /** Minimum average Silero VAD probability across VAD-positive windows (0..1). */
  minVadProbMean: number;
  /** Minimum RMS energy (dBFS) across VAD-positive windows. Use <= -96 to disable. */
  minRmsDbfs: number;
  /** Maximum zero-crossing rate (0..1) across VAD-positive windows. Use >= 1 to disable. */
  maxZcr: number;
  /** When true, logs VAD onset probes and every utterance decision with waveform metrics. */
  debugLog: boolean;
}

export const DISABLED_VAD_GATE: VadGateConfig = {
  minSpeechMs: 0,
  minVadProbMean: 0,
  minRmsDbfs: -96,
  maxZcr: 1,
  debugLog: false,
};

const FLOOR_DBFS = -96;

function linearToDbfs(value: number): number {
  if (!Number.isFinite(value) || value <= 1e-5) {
    return FLOOR_DBFS;
  }
  return Math.max(FLOOR_DBFS, Math.round(20 * Math.log10(value) * 10) / 10);
}

/**
 * Computes basic time-domain waveform metrics on mono 16-bit signed little-endian PCM.
 */
export function analyzePcmS16le(audio: Uint8Array, sampleRate: number): PcmAudioMetrics {
  const sampleCount = Math.floor(audio.byteLength / 2);
  if (sampleCount <= 0 || sampleRate <= 0) {
    return {
      sampleCount: 0,
      durationMs: 0,
      rmsDbfs: FLOOR_DBFS,
      peakDbfs: FLOOR_DBFS,
      zcr: 0,
    };
  }

  const view = new DataView(audio.buffer, audio.byteOffset, sampleCount * 2);
  let sumSq = 0;
  let peak = 0;
  let crossings = 0;
  let prevSample = 0;

  for (let i = 0; i < sampleCount; i++) {
    const s = view.getInt16(i * 2, true) / 32768;
    const abs = Math.abs(s);
    sumSq += s * s;
    if (abs > peak) peak = abs;
    if (i > 0 && ((prevSample >= 0 && s < 0) || (prevSample < 0 && s >= 0))) {
      crossings++;
    }
    prevSample = s;
  }

  const rms = Math.sqrt(sumSq / sampleCount);
  const zcr = sampleCount > 1 ? Math.round((crossings / (sampleCount - 1)) * 1000) / 1000 : 0;

  return {
    sampleCount,
    durationMs: Math.round((sampleCount / sampleRate) * 1000),
    rmsDbfs: linearToDbfs(rms),
    peakDbfs: linearToDbfs(peak),
    zcr,
  };
}

export function evaluateUtteranceGate(
  speechMetrics: PcmAudioMetrics,
  stats: UtteranceSpeechStats,
  gate: VadGateConfig,
): { accepted: boolean; reason: string | null } {
  if (gate.minSpeechMs > 0 && stats.speechDurationMs < gate.minSpeechMs) {
    return {
      accepted: false,
      reason: `short_speech (${stats.speechDurationMs}ms < ${gate.minSpeechMs}ms)`,
    };
  }
  if (gate.minVadProbMean > 0 && stats.vadProbMean < gate.minVadProbMean) {
    return {
      accepted: false,
      reason: `low_vad_prob (${stats.vadProbMean.toFixed(2)} < ${gate.minVadProbMean.toFixed(2)})`,
    };
  }
  if (gate.minRmsDbfs > FLOOR_DBFS && speechMetrics.rmsDbfs < gate.minRmsDbfs) {
    return {
      accepted: false,
      reason: `low_rms (${speechMetrics.rmsDbfs.toFixed(1)}dBFS < ${gate.minRmsDbfs.toFixed(1)}dBFS)`,
    };
  }
  if (gate.maxZcr < 1 && speechMetrics.zcr > gate.maxZcr) {
    return {
      accepted: false,
      reason: `high_zcr (${speechMetrics.zcr.toFixed(3)} > ${gate.maxZcr.toFixed(3)})`,
    };
  }
  return { accepted: true, reason: null };
}

export function formatUtteranceMetrics(
  fullDurationMs: number,
  speechMetrics: PcmAudioMetrics,
  stats: UtteranceSpeechStats,
): string {
  return [
    `dur=${fullDurationMs}ms`,
    `speech=${stats.speechDurationMs}ms (${stats.speechWindowCount} win)`,
    `vadMax=${stats.vadProbMax.toFixed(2)}`,
    `vadMean=${stats.vadProbMean.toFixed(2)}`,
    `rms=${speechMetrics.rmsDbfs.toFixed(1)}dBFS`,
    `peak=${speechMetrics.peakDbfs.toFixed(1)}dBFS`,
    `zcr=${speechMetrics.zcr.toFixed(3)}`,
  ].join(' ');
}
