import type {
  AudioRuntimeConfig,
  AvatarRuntimeSettings,
  LlmRuntimeConfig,
  OllamaModelInfo,
  Qwen4ModelInfo,
} from './system.ts';

export interface ResourceBudgetSegment {
  id: string;
  label: string;
  gb: number;
  color: 'slate' | 'emerald' | 'sky' | 'violet' | 'amber' | 'rose';
}

export interface ResourceBudgetWarning {
  level: 'warn' | 'danger';
  message: string;
}

export interface ResourceBudgetInput {
  llm: LlmRuntimeConfig;
  audio: AudioRuntimeConfig;
  avatar: Pick<AvatarRuntimeSettings, 'enabled'>;
  ollamaModels?: ReadonlyArray<OllamaModelInfo>;
  qwen4Models?: ReadonlyArray<Qwen4ModelInfo>;
  vramCapacityGb?: number;
  ramCapacityGb?: number;
}

export interface ResourceBudgetEstimate {
  vramSegments: ResourceBudgetSegment[];
  ramSegments: ResourceBudgetSegment[];
  totalVramGb: number;
  totalRamGb: number;
  vramCapacityGb: number;
  ramCapacityGb: number;
  warnings: ResourceBudgetWarning[];
}

const BYTES_PER_GIB = 1024 ** 3;
const DESKTOP_VRAM_RESERVE_GB = 1.5;
const OS_RAM_RESERVE_GB = 8.0;
const AVATAR_VRAM_GB = 0.6;
const AVATAR_RAM_GB = 0.3;
const SILERO_GB = 0.1;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function estimateWhisperGb(model: string): { vram: number; ram: number } {
  const m = model.toLowerCase();
  if (m.includes('tiny')) return { vram: 0.35, ram: 0.5 };
  if (m.includes('base')) return { vram: 0.5, ram: 0.65 };
  if (m.includes('small')) return { vram: 0.9, ram: 1.1 };
  if (m.includes('medium')) return { vram: 1.9, ram: 2.2 };
  if (m.includes('turbo')) return { vram: 2.2, ram: 2.6 };
  if (m.includes('large')) return { vram: 3.3, ram: 3.8 };
  return { vram: 1.0, ram: 1.2 };
}

function estimateLlmFootprint(
  llm: LlmRuntimeConfig,
  ollamaModels?: ReadonlyArray<OllamaModelInfo>,
  qwen4Models?: ReadonlyArray<Qwen4ModelInfo>,
): { vramGb: number; ramGb: number; label: string } {
  if (llm.backend === 'qwen4') {
    const matched = llm.qwen4ModelFile
      ? qwen4Models?.find((m) => m.entryFile === llm.qwen4ModelFile)
      : qwen4Models?.[0];
    const ctxTokens = llm.qwen4ContextSize ?? 32768;
    const kvCacheGb = (ctxTokens / 1000) * 0.055;
    const cudaOverheadGb = 0.5;
    const baseVram = matched ? matched.estimatedVramGb : 20.5;
    const baseRam = matched ? matched.estimatedRamGb : 11.5;
    return {
      label: matched ? `Qwen4 ${matched.quant} (${Math.round(ctxTokens / 1024)}k)` : 'Qwen4-35B-A3B',
      vramGb: round2(baseVram + kvCacheGb + cudaOverheadGb),
      ramGb: round2(baseRam + 0.8),
    };
  }

  if (llm.backend === 'ollama') {
    const matched = ollamaModels?.find((m) => m.name === llm.model);
    if (matched) {
      const weightsGb = matched.sizeBytes / BYTES_PER_GIB;
      const kvAndOverheadGb = Math.max(0.8, weightsGb * 0.14);
      return {
        label: `Ollama · ${matched.name}`,
        vramGb: round2(weightsGb + kvAndOverheadGb),
        ramGb: 1.2,
      };
    }
    return {
      label: llm.model ? `Ollama · ${llm.model}` : 'Ollama LLM',
      vramGb: 9.0,
      ramGb: 1.2,
    };
  }

  return {
    label: `External · ${llm.model || 'Custom'}`,
    vramGb: 0,
    ramGb: 0.2,
  };
}

/**
 * Pure memory budget estimator for the Lego-Block config view.
 * Produces stacked VRAM and System RAM segments plus actionable overflow warnings.
 */
export function estimateResourceBudget(input: ResourceBudgetInput): ResourceBudgetEstimate {
  const vramCapacityGb = input.vramCapacityGb && input.vramCapacityGb > 0 ? input.vramCapacityGb : 24;
  const ramCapacityGb = input.ramCapacityGb && input.ramCapacityGb > 0 ? input.ramCapacityGb : 62;

  const vramSegments: ResourceBudgetSegment[] = [
    { id: 'desktop', label: 'Desktop / OS Reserve', gb: DESKTOP_VRAM_RESERVE_GB, color: 'slate' },
  ];
  const ramSegments: ResourceBudgetSegment[] = [
    { id: 'os', label: 'OS / Browser / Server', gb: OS_RAM_RESERVE_GB, color: 'slate' },
  ];

  const llmEst = estimateLlmFootprint(input.llm, input.ollamaModels, input.qwen4Models);
  if (llmEst.vramGb > 0) {
    vramSegments.push({ id: 'llm', label: llmEst.label, gb: llmEst.vramGb, color: 'emerald' });
  }
  if (llmEst.ramGb > 0) {
    ramSegments.push({ id: 'llm', label: `${llmEst.label} (Host/Engram)`, gb: llmEst.ramGb, color: 'emerald' });
  }

  if (input.avatar.enabled) {
    vramSegments.push({ id: 'avatar', label: '3D Avatar (WebGL)', gb: AVATAR_VRAM_GB, color: 'rose' });
    ramSegments.push({ id: 'avatar', label: '3D Avatar (Browser)', gb: AVATAR_RAM_GB, color: 'rose' });
  }

  // STT
  const stt = input.audio.sttProvider.toLowerCase();
  if (stt === 'parakeet') {
    ramSegments.push({ id: 'stt', label: 'STT · Parakeet TDT 0.6B v3 (int8)', gb: 1.2, color: 'sky' });
  } else if (stt === 'faster-whisper') {
    const est = estimateWhisperGb(input.audio.sttModel);
    if (input.audio.sttDevice === 'cuda') {
      vramSegments.push({ id: 'stt', label: `STT · Whisper ${input.audio.sttModel}`, gb: est.vram, color: 'sky' });
    } else {
      ramSegments.push({ id: 'stt', label: `STT · Whisper ${input.audio.sttModel}`, gb: est.ram, color: 'sky' });
    }
  } else if (stt !== 'stub') {
    ramSegments.push({ id: 'stt', label: `STT · ${input.audio.sttProvider}`, gb: 0.8, color: 'sky' });
  }

  // TTS
  const tts = input.audio.ttsProvider.toLowerCase();
  if (tts === 'pocket-tts') {
    ramSegments.push({ id: 'tts', label: 'TTS · PocketTTS (CPU)', gb: 0.55, color: 'violet' });
  } else if (tts === 'kokoro') {
    if (input.audio.ttsDevice === 'cuda') {
      vramSegments.push({ id: 'tts', label: 'TTS · Kokoro (CUDA)', gb: 0.25, color: 'violet' });
      ramSegments.push({ id: 'tts', label: 'TTS · Kokoro G2P', gb: 0.35, color: 'violet' });
    } else {
      ramSegments.push({ id: 'tts', label: 'TTS · Kokoro (CPU)', gb: 0.45, color: 'violet' });
    }
  } else if (tts === 'omnivoice') {
    if (input.audio.ttsDevice === 'cuda') {
      vramSegments.push({ id: 'tts', label: 'TTS · OmniVoice (CUDA)', gb: 1.8, color: 'violet' });
    } else {
      ramSegments.push({ id: 'tts', label: 'TTS · OmniVoice (CPU)', gb: 2.2, color: 'violet' });
    }
  }

  // VAD
  if (input.audio.vadProvider.toLowerCase() !== 'stub') {
    if (input.audio.vadDevice === 'cuda') {
      vramSegments.push({ id: 'vad', label: 'VAD · Silero (CUDA)', gb: SILERO_GB, color: 'amber' });
    } else {
      ramSegments.push({ id: 'vad', label: 'VAD · Silero (CPU)', gb: SILERO_GB, color: 'amber' });
    }
  }

  const totalVramGb = round2(vramSegments.reduce((sum, s) => sum + s.gb, 0));
  const totalRamGb = round2(ramSegments.reduce((sum, s) => sum + s.gb, 0));
  const warnings: ResourceBudgetWarning[] = [];

  const dangerVramThreshold = Math.min(23.2, vramCapacityGb - 0.8);
  const warnVramThreshold = Math.min(22.0, vramCapacityGb - 2.0);

  if (totalVramGb > dangerVramThreshold) {
    const tips: string[] = [];
    if (input.llm.backend === 'qwen4' && (input.llm.qwen4ContextSize ?? 32768) >= 65536) {
      tips.push('lower Qwen4 context from 64k to 32k/16k');
    }
    if (input.llm.backend === 'qwen4') {
      tips.push('consider UD-IQ3_XXS (~17.2 GB trunk) for headroom');
    }
    if (
      input.audio.sttDevice === 'cuda' ||
      input.audio.ttsDevice === 'cuda' ||
      input.audio.vadDevice === 'cuda'
    ) {
      tips.push('move STT/TTS/VAD to CPU');
    }
    if (input.avatar.enabled) {
      tips.push('toggle 3D Avatar off to reclaim ~0.6 GB VRAM');
    }
    warnings.push({
      level: 'danger',
      message: `Projected VRAM (${totalVramGb} GB) exceeds safe headroom on ${round2(vramCapacityGb)} GB GPU${tips.length ? `: ${tips.join(', ')}.` : '.'}`,
    });
  } else if (totalVramGb > warnVramThreshold) {
    warnings.push({
      level: 'warn',
      message: `VRAM is tight (${totalVramGb} / ${round2(vramCapacityGb)} GB). Keep audio models on CPU and monitor for KV cache growth during long turns.`,
    });
  }

  if (totalRamGb > ramCapacityGb - 6) {
    warnings.push({
      level: 'danger',
      message: `Projected RAM (${totalRamGb} GB) leaves very little OS headroom on ${round2(ramCapacityGb)} GB RAM.`,
    });
  } else if (totalRamGb > ramCapacityGb - 12) {
    warnings.push({
      level: 'warn',
      message: `Projected RAM (${totalRamGb} / ${round2(ramCapacityGb)} GB) is approaching high-water mark.`,
    });
  }

  return {
    vramSegments,
    ramSegments,
    totalVramGb,
    totalRamGb,
    vramCapacityGb: round2(vramCapacityGb),
    ramCapacityGb: round2(ramCapacityGb),
    warnings,
  };
}
