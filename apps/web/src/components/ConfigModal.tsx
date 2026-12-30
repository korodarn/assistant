import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import {
  estimateResourceBudget,
  type AppRuntimeSettings,
  type AudioRuntimeConfig,
  type AvatarRuntimeSettings,
  type DeviceTarget,
  type HardwareStats,
  type LlmActivateRequest,
  type LlmBackendKind,
  type LlmCatalogResponse,
  type LlmRuntimeConfig,
  type PocketDecodeSteps,
  type ResourceBudgetSegment,
  type VoiceCatalogResponse,
} from '@assistant/shared';

export interface ConfigModalApi {
  fetchHardware: () => Promise<HardwareStats>;
  fetchLlmCatalog: () => Promise<LlmCatalogResponse>;
  activateLlm: (
    req: LlmActivateRequest,
  ) => Promise<{ active: LlmRuntimeConfig; catalog: LlmCatalogResponse }>;
  unloadLlms: () => Promise<{ ok: boolean; catalog: LlmCatalogResponse }>;
  fetchVoices: () => Promise<VoiceCatalogResponse>;
  configureAudio: (
    audio: AudioRuntimeConfig,
  ) => Promise<{ audio: AudioRuntimeConfig; health: unknown }>;
  unloadAudio: () => Promise<unknown>;
  saveSettings: (partial: Partial<AppRuntimeSettings>) => Promise<AppRuntimeSettings>;
}

export interface ConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: AppRuntimeSettings;
  onSettingsApplied: (settings: AppRuntimeSettings) => void;
  api: ConfigModalApi;
}

interface BlockFeedback {
  kind: 'success' | 'error';
  message: string;
}

const CONTEXT_SIZES = [8192, 16384, 32768, 65536] as const;
const WHISPER_MODELS = [
  'tiny.en',
  'base.en',
  'small.en',
  'medium.en',
  'large-v3-turbo',
] as const;

const SEGMENT_BG: Record<ResourceBudgetSegment['color'], string> = {
  slate: 'bg-zinc-500',
  emerald: 'bg-emerald-500',
  sky: 'bg-sky-500',
  violet: 'bg-violet-500',
  amber: 'bg-amber-500',
  rose: 'bg-rose-500',
};

const SEGMENT_DOT: Record<ResourceBudgetSegment['color'], string> = {
  slate: 'bg-zinc-400',
  emerald: 'bg-emerald-400',
  sky: 'bg-sky-400',
  violet: 'bg-violet-400',
  amber: 'bg-amber-400',
  rose: 'bg-rose-400',
};

function bytesToGb(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

function mbToGb(mb: number): number {
  return Math.round((mb / 1024) * 100) / 100;
}

export function ConfigModal(props: ConfigModalProps) {
  const [hardware, setHardware] = createSignal<HardwareStats | null>(null);
  const [catalog, setCatalog] = createSignal<LlmCatalogResponse | null>(null);
  const [voices, setVoices] = createSignal<VoiceCatalogResponse>({
    pocketVoices: [],
    kokoroVoices: [],
  });

  const [draftLlm, setDraftLlm] = createSignal<LlmRuntimeConfig>({ ...props.settings.llm });
  const [draftAudio, setDraftAudio] = createSignal<AudioRuntimeConfig>({ ...props.settings.audio });
  const [draftAvatar, setDraftAvatar] = createSignal<AvatarRuntimeSettings>({
    ...props.settings.avatar,
  });

  const [refreshing, setRefreshing] = createSignal(false);
  const [llmBusy, setLlmBusy] = createSignal(false);
  const [llmStatusText, setLlmStatusText] = createSignal<string | null>(null);
  const [audioBusy, setAudioBusy] = createSignal(false);
  const [avatarBusy, setAvatarBusy] = createSignal(false);
  const [copiedHint, setCopiedHint] = createSignal(false);

  const [llmFeedback, setLlmFeedback] = createSignal<BlockFeedback | null>(null);
  const [ttsFeedback, setTtsFeedback] = createSignal<BlockFeedback | null>(null);
  const [sttFeedback, setSttFeedback] = createSignal<BlockFeedback | null>(null);
  const [avatarFeedback, setAvatarFeedback] = createSignal<BlockFeedback | null>(null);

  const refreshTelemetry = async () => {
    setRefreshing(true);
    try {
      const [hwResult, catResult, voiceResult] = await Promise.allSettled([
        props.api.fetchHardware(),
        props.api.fetchLlmCatalog(),
        props.api.fetchVoices(),
      ]);

      if (hwResult.status === 'fulfilled') {
        setHardware(hwResult.value);
      }
      if (catResult.status === 'fulfilled') {
        const nextCat = catResult.value;
        setCatalog(nextCat);
        setDraftLlm((prev) => {
          if (prev.backend === 'qwen4' && !prev.qwen4ModelFile && nextCat.qwen4.models.length > 0) {
            return {
              ...prev,
              qwen4ModelFile: nextCat.qwen4.models[0]!.entryFile,
              qwen4ContextSize: prev.qwen4ContextSize ?? 32768,
            };
          }
          if (prev.backend === 'ollama' && !prev.model && nextCat.ollama.models.length > 0) {
            return { ...prev, model: nextCat.ollama.models[0]!.name };
          }
          return prev;
        });
      }
      if (voiceResult.status === 'fulfilled') {
        setVoices(voiceResult.value);
      }
    } finally {
      setRefreshing(false);
    }
  };

  // Split createEffect: reset drafts and fetch live telemetry whenever modal opens.
  createEffect(
    () => props.isOpen,
    (open) => {
      if (!open) return;
      setDraftLlm({ ...props.settings.llm });
      setDraftAudio({ ...props.settings.audio });
      setDraftAvatar({ ...props.settings.avatar });
      setLlmFeedback(null);
      setTtsFeedback(null);
      setSttFeedback(null);
      setAvatarFeedback(null);
      void refreshTelemetry();
    },
  );

  const vramCapacityGb = createMemo(() => {
    const hw = hardware();
    if (hw?.gpu.available && hw.gpu.vramTotalMb > 0) {
      return mbToGb(hw.gpu.vramTotalMb);
    }
    return 24;
  });

  const ramCapacityGb = createMemo(() => {
    const hw = hardware();
    if (hw && hw.ram.totalMb > 0) {
      return mbToGb(hw.ram.totalMb);
    }
    return 62;
  });

  const liveVramUsedGb = createMemo(() => {
    const hw = hardware();
    return hw?.gpu.available ? mbToGb(hw.gpu.vramUsedMb) : null;
  });

  const liveRamUsedGb = createMemo(() => {
    const hw = hardware();
    return hw && hw.ram.totalMb > 0 ? mbToGb(hw.ram.usedMb) : null;
  });

  const budget = createMemo(() =>
    estimateResourceBudget({
      llm: draftLlm(),
      audio: draftAudio(),
      avatar: { enabled: draftAvatar().enabled },
      ollamaModels: catalog()?.ollama.models,
      qwen4Models: catalog()?.qwen4.models,
      vramCapacityGb: vramCapacityGb(),
      ramCapacityGb: ramCapacityGb(),
    }),
  );

  const hasIq3Xxs = createMemo(() => {
    const models = catalog()?.qwen4.models ?? [];
    return models.some((m) => m.quant.toUpperCase().includes('IQ3_XXS'));
  });

  const voiceSuggestions = createMemo(() => {
    const catalogVoices = voices();
    if (draftAudio().ttsProvider === 'kokoro') {
      return catalogVoices.kokoroVoices.map((v) => ({ id: v.id, label: v.label }));
    }
    return catalogVoices.pocketVoices.map((v) => ({ id: v.id, label: v.label }));
  });

  const handleBackendTab = (backend: LlmBackendKind) => {
    const cat = catalog();
    setLlmFeedback(null);
    setDraftLlm((prev) => {
      if (backend === 'ollama') {
        const fallbackModel = cat?.ollama.models[0]?.name ?? (prev.backend === 'ollama' ? prev.model : '');
        return {
          ...prev,
          backend,
          baseUrl: cat ? `${cat.ollama.baseUrl.replace(/\/+$/, '')}/v1` : prev.baseUrl,
          apiKey: 'ollama',
          model: prev.backend === 'ollama' && prev.model ? prev.model : fallbackModel,
        };
      }
      if (backend === 'qwen4') {
        const fallbackFile = prev.qwen4ModelFile ?? cat?.qwen4.models[0]?.entryFile ?? null;
        return {
          ...prev,
          backend,
          model: 'unsloth/Qwen4-35B-A3B',
          qwen4ModelFile: fallbackFile,
          qwen4ContextSize: prev.qwen4ContextSize ?? 32768,
        };
      }
      return {
        ...prev,
        backend: 'custom',
      };
    });
  };

  const handleApplyLlm = async () => {
    const llm = draftLlm();
    setLlmBusy(true);
    setLlmFeedback(null);
    setLlmStatusText(
      llm.backend === 'qwen4'
        ? 'Evicting Ollama & launching llama-server...'
        : llm.backend === 'ollama'
          ? 'Stopping Qwen4 & switching to Ollama...'
          : 'Applying custom endpoint...',
    );

    try {
      const req: LlmActivateRequest =
        llm.backend === 'qwen4'
          ? {
              backend: 'qwen4',
              qwen4ModelFile: llm.qwen4ModelFile ?? undefined,
              qwen4ContextSize: llm.qwen4ContextSize ?? 32768,
            }
          : llm.backend === 'ollama'
            ? {
                backend: 'ollama',
                model: llm.model,
              }
            : {
                backend: 'custom',
                baseUrl: llm.baseUrl,
                model: llm.model,
                apiKey: llm.apiKey,
              };

      const result = await props.api.activateLlm(req);
      setCatalog(result.catalog);
      setDraftLlm({ ...result.active });
      props.onSettingsApplied({
        llm: result.active,
        audio: props.settings.audio,
        avatar: props.settings.avatar,
      });
      setLlmFeedback({
        kind: 'success',
        message:
          result.active.backend === 'qwen4'
            ? `Qwen4 ready (${Math.round((result.active.qwen4ContextSize ?? 32768) / 1024)}k ctx)`
            : `Active: ${result.active.backend} · ${result.active.model}`,
      });
      void props.api.fetchHardware().then(setHardware).catch(() => {});
    } catch (err) {
      setLlmFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to activate LLM backend',
      });
    } finally {
      setLlmBusy(false);
      setLlmStatusText(null);
    }
  };

  const handleUnloadLlms = async () => {
    setLlmBusy(true);
    setLlmStatusText('Unloading all LLMs...');
    setLlmFeedback(null);
    try {
      const result = await props.api.unloadLlms();
      setCatalog(result.catalog);
      setLlmFeedback({ kind: 'success', message: 'All LLM weights unloaded from VRAM.' });
      void props.api.fetchHardware().then(setHardware).catch(() => {});
    } catch (err) {
      setLlmFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to unload LLMs',
      });
    } finally {
      setLlmBusy(false);
      setLlmStatusText(null);
    }
  };

  const handleApplyAudio = async (source: 'tts' | 'stt') => {
    setAudioBusy(true);
    if (source === 'tts') setTtsFeedback(null);
    else setSttFeedback(null);

    try {
      const result = await props.api.configureAudio(draftAudio());
      setDraftAudio({ ...result.audio });
      props.onSettingsApplied({
        llm: props.settings.llm,
        audio: result.audio,
        avatar: props.settings.avatar,
      });
      const msg: BlockFeedback = {
        kind: 'success',
        message:
          source === 'tts'
            ? `TTS configured: ${result.audio.ttsProvider} (${result.audio.ttsDevice})`
            : `STT configured: ${result.audio.sttProvider} (${result.audio.sttDevice})`,
      };
      if (source === 'tts') setTtsFeedback(msg);
      else setSttFeedback(msg);
      void props.api.fetchVoices().then(setVoices).catch(() => {});
      void props.api.fetchHardware().then(setHardware).catch(() => {});
    } catch (err) {
      const msg: BlockFeedback = {
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to configure audio sidecar',
      };
      if (source === 'tts') setTtsFeedback(msg);
      else setSttFeedback(msg);
    } finally {
      setAudioBusy(false);
    }
  };

  const handleUnloadAudio = async () => {
    setAudioBusy(true);
    setSttFeedback(null);
    try {
      await props.api.unloadAudio();
      setSttFeedback({ kind: 'success', message: 'Audio models unloaded from sidecar.' });
      void props.api.fetchHardware().then(setHardware).catch(() => {});
    } catch (err) {
      setSttFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to unload audio models',
      });
    } finally {
      setAudioBusy(false);
    }
  };

  const handleSaveAvatar = async () => {
    setAvatarBusy(true);
    setAvatarFeedback(null);
    try {
      const saved = await props.api.saveSettings({ avatar: draftAvatar() });
      setDraftAvatar({ ...saved.avatar });
      props.onSettingsApplied(saved);
      setAvatarFeedback({
        kind: 'success',
        message: saved.avatar.enabled
          ? '3D Avatar settings saved.'
          : '3D Avatar disabled (~0.6 GB VRAM saved).',
      });
    } catch (err) {
      setAvatarFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to save avatar settings',
      });
    } finally {
      setAvatarBusy(false);
    }
  };

  const copyDownloadCmd = async () => {
    const cmd = catalog()?.qwen4.recommendedDownloadCmd ?? './scripts/download-model.sh UD-IQ3_XXS';
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedHint(true);
      setTimeout(() => setCopiedHint(false), 1800);
    } catch {
      // Clipboard may be unavailable in insecure contexts.
    }
  };

  const vramBarTotal = () => Math.max(budget().vramCapacityGb, budget().totalVramGb, 1);
  const ramBarTotal = () => Math.max(budget().ramCapacityGb, budget().totalRamGb, 1);

  return (
    <Show when={props.isOpen}>
      <div
        class="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-4 backdrop-blur-sm sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-label="System Configuration"
        onClick={(e) => {
          if (e.target === e.currentTarget) props.onClose();
        }}
      >
        <div class="my-auto w-full max-w-6xl rounded-2xl border border-zinc-800 bg-zinc-950 text-zinc-100 shadow-2xl">
          {/* Header */}
          <div class="flex items-center justify-between border-b border-zinc-800 px-5 py-4 sm:px-6">
            <div>
              <h2 class="text-base font-semibold tracking-tight text-zinc-100">
                System Configuration &amp; Resource Budget
              </h2>
              <p class="mt-0.5 text-xs text-zinc-400">
                Lego-block local stack switcher · Preview projected VRAM &amp; RAM before applying
              </p>
            </div>
            <div class="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void refreshTelemetry()}
                disabled={refreshing()}
                class="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50"
              >
                {refreshing() ? 'Refreshing...' : 'Refresh'}
              </button>
              <button
                type="button"
                onClick={props.onClose}
                class="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                Close
              </button>
            </div>
          </div>

          <div class="space-y-5 p-5 sm:p-6">
            {/* Top Resource Budget Panel */}
            <section class="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class="text-xs font-semibold uppercase tracking-wider text-zinc-300">
                    Projected Resource Budget
                  </span>
                  <Show when={hardware()?.gpu.name}>
                    {(name) => (
                      <span class="rounded-full border border-zinc-700 bg-zinc-800/80 px-2 py-0.5 text-[11px] text-zinc-300">
                        {name()}
                      </span>
                    )}
                  </Show>
                </div>
                <span class="text-[11px] text-zinc-400">
                  Dashed marker = live usage (nvidia-smi / /proc/meminfo)
                </span>
              </div>

              <div class="space-y-4">
                {/* GPU VRAM Bar */}
                <div>
                  <div class="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <span class="font-medium text-zinc-200">GPU VRAM</span>
                    <span class="tabular-nums text-zinc-300">
                      Projected <strong>{budget().totalVramGb.toFixed(1)} GB</strong> /{' '}
                      {budget().vramCapacityGb.toFixed(1)} GB
                      <Show when={liveVramUsedGb() !== null}>
                        <span class="ml-2 text-zinc-400">
                          (Live: {liveVramUsedGb()!.toFixed(1)} GB used)
                        </span>
                      </Show>
                    </span>
                  </div>
                  <div class="relative h-5 w-full overflow-hidden rounded-full border border-zinc-700/80 bg-zinc-950">
                    <div class="flex h-full w-full">
                      <For each={budget().vramSegments}>
                        {(seg) => (
                          <div
                            title={`${seg.label}: ${seg.gb.toFixed(2)} GB`}
                            class={`${SEGMENT_BG[seg.color]} h-full border-r border-zinc-950/50 transition-all duration-300`}
                            style={{ width: `${(seg.gb / vramBarTotal()) * 100}%` }}
                          />
                        )}
                      </For>
                    </div>
                    <Show when={liveVramUsedGb() !== null}>
                      <div
                        class="pointer-events-none absolute inset-y-0 border-l-2 border-dashed border-white/90"
                        style={{
                          left: `${Math.min(100, ((liveVramUsedGb() ?? 0) / vramBarTotal()) * 100)}%`,
                        }}
                        title={`Live VRAM used: ${(liveVramUsedGb() ?? 0).toFixed(1)} GB`}
                      />
                    </Show>
                  </div>
                  <div class="mt-2 flex flex-wrap gap-1.5">
                    <For each={budget().vramSegments}>
                      {(seg) => (
                        <span class="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950/80 px-2 py-0.5 text-[11px] text-zinc-300">
                          <span class={`h-2 w-2 rounded-full ${SEGMENT_DOT[seg.color]}`} />
                          <span>{seg.label}</span>
                          <span class="tabular-nums text-zinc-400">{seg.gb.toFixed(1)}G</span>
                        </span>
                      )}
                    </For>
                  </div>
                </div>

                {/* System RAM Bar */}
                <div>
                  <div class="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-xs">
                    <span class="font-medium text-zinc-200">System RAM</span>
                    <span class="tabular-nums text-zinc-300">
                      Projected <strong>{budget().totalRamGb.toFixed(1)} GB</strong> /{' '}
                      {budget().ramCapacityGb.toFixed(1)} GB
                      <Show when={liveRamUsedGb() !== null}>
                        <span class="ml-2 text-zinc-400">
                          (Live: {liveRamUsedGb()!.toFixed(1)} GB used)
                        </span>
                      </Show>
                    </span>
                  </div>
                  <div class="relative h-5 w-full overflow-hidden rounded-full border border-zinc-700/80 bg-zinc-950">
                    <div class="flex h-full w-full">
                      <For each={budget().ramSegments}>
                        {(seg) => (
                          <div
                            title={`${seg.label}: ${seg.gb.toFixed(2)} GB`}
                            class={`${SEGMENT_BG[seg.color]} h-full border-r border-zinc-950/50 transition-all duration-300`}
                            style={{ width: `${(seg.gb / ramBarTotal()) * 100}%` }}
                          />
                        )}
                      </For>
                    </div>
                    <Show when={liveRamUsedGb() !== null}>
                      <div
                        class="pointer-events-none absolute inset-y-0 border-l-2 border-dashed border-white/90"
                        style={{
                          left: `${Math.min(100, ((liveRamUsedGb() ?? 0) / ramBarTotal()) * 100)}%`,
                        }}
                        title={`Live RAM used: ${(liveRamUsedGb() ?? 0).toFixed(1)} GB`}
                      />
                    </Show>
                  </div>
                  <div class="mt-2 flex flex-wrap gap-1.5">
                    <For each={budget().ramSegments}>
                      {(seg) => (
                        <span class="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950/80 px-2 py-0.5 text-[11px] text-zinc-300">
                          <span class={`h-2 w-2 rounded-full ${SEGMENT_DOT[seg.color]}`} />
                          <span>{seg.label}</span>
                          <span class="tabular-nums text-zinc-400">{seg.gb.toFixed(1)}G</span>
                        </span>
                      )}
                    </For>
                  </div>
                </div>
              </div>

              {/* Warnings */}
              <Show when={budget().warnings.length > 0}>
                <div class="mt-3 space-y-2">
                  <For each={budget().warnings}>
                    {(warning) => (
                      <div
                        class={`rounded-lg border px-3 py-2 text-xs ${
                          warning.level === 'danger'
                            ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                            : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                        }`}
                      >
                        {warning.message}
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </section>

            {/* 4 Lego-Block Cards */}
            <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* 1. LLM Block */}
              <section class="flex flex-col justify-between rounded-xl border border-emerald-500/25 bg-zinc-900/50 p-4">
                <div class="space-y-3">
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="h-2.5 w-2.5 rounded-full bg-emerald-400" />
                      <h3 class="text-sm font-semibold text-zinc-100">LLM Engine</h3>
                    </div>
                    <Show when={catalog()?.qwen4.running}>
                      <span class="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        Qwen4 Running
                      </span>
                    </Show>
                  </div>

                  {/* Backend Tabs */}
                  <div class="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950 p-1">
                    {(
                      [
                        { id: 'ollama', label: 'Ollama' },
                        { id: 'qwen4', label: 'Qwen4 (llama.cpp)' },
                        { id: 'custom', label: 'Custom OpenAI' },
                      ] as const
                    ).map((tab) => (
                      <button
                        type="button"
                        onClick={() => handleBackendTab(tab.id)}
                        class={`rounded-md px-2 py-1.5 text-xs font-medium transition ${
                          draftLlm().backend === tab.id
                            ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {/* Ollama Panel */}
                  <Show when={draftLlm().backend === 'ollama'}>
                    <div class="space-y-2">
                      <Show
                        when={catalog()?.ollama.reachable}
                        fallback={
                          <div class="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-400">
                            Ollama unreachable ({catalog()?.ollama.baseUrl ?? 'http://127.0.0.1:11434'}).
                            <Show when={catalog()?.ollama.error}>
                              {(err) => <span class="block text-rose-300/90">{err()}</span>}
                            </Show>
                          </div>
                        }
                      >
                        <label class="block text-xs text-zinc-400">
                          Discovered Ollama models
                          <select
                            value={draftLlm().model}
                            onChange={(e) =>
                              setDraftLlm((prev) => ({ ...prev, model: e.currentTarget.value }))
                            }
                            class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-emerald-500"
                          >
                            <For each={catalog()?.ollama.models ?? []}>
                              {(m) => (
                                <option value={m.name}>
                                  {m.name} ({bytesToGb(m.sizeBytes)} GB
                                  {m.quantizationLevel ? ` · ${m.quantizationLevel}` : ''})
                                  {m.loadedInVram ? ' [Loaded]' : ''}
                                </option>
                              )}
                            </For>
                          </select>
                        </label>
                        <div class="max-h-32 space-y-1 overflow-y-auto pr-1">
                          <For each={catalog()?.ollama.models ?? []}>
                            {(m) => (
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftLlm((prev) => ({ ...prev, model: m.name }))
                                }
                                class={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                                  draftLlm().model === m.name
                                    ? 'border-emerald-500/50 bg-emerald-500/10 text-zinc-100'
                                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700'
                                }`}
                              >
                                <span class="truncate font-medium">{m.name}</span>
                                <span class="ml-2 flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-400">
                                  <span>{bytesToGb(m.sizeBytes)} GB</span>
                                  <Show when={m.quantizationLevel}>
                                    {(q) => <span>· {q()}</span>}
                                  </Show>
                                  <Show when={m.loadedInVram}>
                                    <span class="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                      Loaded
                                    </span>
                                  </Show>
                                </span>
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </Show>

                  {/* Qwen4 Panel */}
                  <Show when={draftLlm().backend === 'qwen4'}>
                    <div class="space-y-3">
                      <div class="space-y-1.5">
                        <div class="flex items-center justify-between text-xs text-zinc-400">
                          <span>Discovered GGUF quants</span>
                          <Show when={!catalog()?.qwen4.binaryExists}>
                            <span class="text-rose-300">llama-server binary missing</span>
                          </Show>
                        </div>
                        <Show
                          when={(catalog()?.qwen4.models.length ?? 0) > 0}
                          fallback={
                            <div class="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs text-zinc-400">
                              No GGUF models found in {catalog()?.qwen4.modelsDir ?? 'models dir'}.
                            </div>
                          }
                        >
                          <div class="space-y-1.5">
                            <For each={catalog()?.qwen4.models ?? []}>
                              {(m) => (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraftLlm((prev) => ({ ...prev, qwen4ModelFile: m.entryFile }))
                                  }
                                  class={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition ${
                                    draftLlm().qwen4ModelFile === m.entryFile
                                      ? 'border-emerald-500/50 bg-emerald-500/10 text-zinc-100'
                                      : 'border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:border-zinc-700'
                                  }`}
                                >
                                  <div class="min-w-0">
                                    <div class="flex items-center gap-2">
                                      <span class="font-semibold text-emerald-300">{m.quant}</span>
                                      <span class="truncate text-zinc-300">{m.label}</span>
                                    </div>
                                    <div class="mt-0.5 text-[11px] text-zinc-400">
                                      {m.shardCount} shard{m.shardCount === 1 ? '' : 's'} ·{' '}
                                      {bytesToGb(m.totalBytes)} GB total · ~{m.estimatedVramGb} GB VRAM /{' '}
                                      ~{m.estimatedRamGb} GB RAM
                                    </div>
                                  </div>
                                </button>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>

                      <div>
                        <span class="block text-xs text-zinc-400">Context size (tokens)</span>
                        <div class="mt-1 grid grid-cols-4 gap-1.5">
                          <For each={CONTEXT_SIZES}>
                            {(size) => (
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftLlm((prev) => ({ ...prev, qwen4ContextSize: size }))
                                }
                                class={`rounded-lg border px-2 py-1.5 text-xs font-medium tabular-nums transition ${
                                  (draftLlm().qwen4ContextSize ?? 32768) === size
                                    ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                                    : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                                }`}
                              >
                                {size}
                              </button>
                            )}
                          </For>
                        </div>
                      </div>

                      <Show when={!hasIq3Xxs()}>
                        <div class="rounded-lg border border-amber-500/30 bg-amber-500/5 p-2.5 text-[11px] text-amber-200">
                          <div>Need extra VRAM headroom? Download UD-IQ3_XXS:</div>
                          <div class="mt-1.5 flex items-center gap-2">
                            <code class="flex-1 overflow-x-auto rounded bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-200">
                              {catalog()?.qwen4.recommendedDownloadCmd ??
                                './scripts/download-model.sh UD-IQ3_XXS'}
                            </code>
                            <button
                              type="button"
                              onClick={() => void copyDownloadCmd()}
                              class="shrink-0 rounded border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25"
                            >
                              {copiedHint() ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        </div>
                      </Show>
                    </div>
                  </Show>

                  {/* Custom OpenAI Panel */}
                  <Show when={draftLlm().backend === 'custom'}>
                    <div class="space-y-2.5">
                      <label class="block text-xs text-zinc-400">
                        Base URL
                        <input
                          type="text"
                          value={draftLlm().baseUrl}
                          onInput={(e) =>
                            setDraftLlm((prev) => ({ ...prev, baseUrl: e.currentTarget.value }))
                          }
                          placeholder="http://127.0.0.1:8000/v1"
                          class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-emerald-500"
                        />
                      </label>
                      <label class="block text-xs text-zinc-400">
                        Model
                        <input
                          type="text"
                          value={draftLlm().model}
                          onInput={(e) =>
                            setDraftLlm((prev) => ({ ...prev, model: e.currentTarget.value }))
                          }
                          placeholder="model-name"
                          class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-emerald-500"
                        />
                      </label>
                      <label class="block text-xs text-zinc-400">
                        API Key
                        <input
                          type="password"
                          value={draftLlm().apiKey}
                          onInput={(e) =>
                            setDraftLlm((prev) => ({ ...prev, apiKey: e.currentTarget.value }))
                          }
                          placeholder="local"
                          class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-emerald-500"
                        />
                      </label>
                    </div>
                  </Show>
                </div>

                <div class="mt-4 space-y-2 border-t border-zinc-800/80 pt-3">
                  <Show when={llmStatusText()}>
                    {(msg) => <div class="text-xs text-emerald-300">{msg()}</div>}
                  </Show>
                  <Show when={llmFeedback()}>
                    {(fb) => (
                      <div
                        class={`text-xs ${fb().kind === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}
                      >
                        {fb().message}
                      </div>
                    )}
                  </Show>
                  <div class="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={llmBusy()}
                      onClick={() => void handleApplyLlm()}
                      class="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {llmBusy() ? 'Switching...' : 'Apply & Launch LLM'}
                    </button>
                    <button
                      type="button"
                      disabled={llmBusy()}
                      onClick={() => void handleUnloadLlms()}
                      class="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Unload All LLMs
                    </button>
                  </div>
                </div>
              </section>

              {/* 2. TTS Block */}
              <section class="flex flex-col justify-between rounded-xl border border-violet-500/25 bg-zinc-900/50 p-4">
                <div class="space-y-3">
                  <div class="flex items-center gap-2">
                    <span class="h-2.5 w-2.5 rounded-full bg-violet-400" />
                    <h3 class="text-sm font-semibold text-zinc-100">TTS Voice Synthesis</h3>
                  </div>

                  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label class="block text-xs text-zinc-400">
                      Provider
                      <select
                        value={draftAudio().ttsProvider}
                        onChange={(e) =>
                          setDraftAudio((prev) => ({
                            ...prev,
                            ttsProvider: e.currentTarget.value,
                          }))
                        }
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-violet-500"
                      >
                        <option value="pocket-tts">pocket-tts</option>
                        <option value="kokoro">kokoro</option>
                        <option value="omnivoice">omnivoice</option>
                        <option value="stub">stub</option>
                      </select>
                    </label>

                    <label class="block text-xs text-zinc-400">
                      Device
                      <select
                        value={draftAudio().ttsDevice}
                        onChange={(e) =>
                          setDraftAudio((prev) => ({
                            ...prev,
                            ttsDevice: e.currentTarget.value as DeviceTarget,
                          }))
                        }
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-violet-500"
                      >
                        <option value="cpu">cpu</option>
                        <option value="cuda">cuda</option>
                      </select>
                    </label>
                  </div>

                  <Show when={draftAudio().ttsProvider === 'pocket-tts'}>
                    <div>
                      <span class="block text-xs text-zinc-400">PocketTTS decode steps</span>
                      <div class="mt-1 grid grid-cols-3 gap-1.5">
                        {([1, 4, 8] as const satisfies readonly PocketDecodeSteps[]).map((step) => (
                          <button
                            type="button"
                            onClick={() =>
                              setDraftAudio((prev) => ({ ...prev, pocketDecodeSteps: step }))
                            }
                            class={`rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                              draftAudio().pocketDecodeSteps === step
                                ? 'border-violet-500/50 bg-violet-500/20 text-violet-200'
                                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                            }`}
                          >
                            {step} step{step === 1 ? '' : 's'}
                          </button>
                        ))}
                      </div>
                    </div>
                  </Show>

                  <label class="block text-xs text-zinc-400">
                    Default voice
                    <input
                      type="text"
                      list="config-modal-voice-list"
                      value={draftAudio().ttsDefaultVoice}
                      onInput={(e) =>
                        setDraftAudio((prev) => ({
                          ...prev,
                          ttsDefaultVoice: e.currentTarget.value,
                        }))
                      }
                      placeholder="Select or type voice ID"
                      class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-violet-500"
                    />
                    <datalist id="config-modal-voice-list">
                      <For each={voiceSuggestions()}>
                        {(v) => <option value={v.id}>{v.label}</option>}
                      </For>
                    </datalist>
                  </label>
                </div>

                <div class="mt-4 space-y-2 border-t border-zinc-800/80 pt-3">
                  <Show when={ttsFeedback()}>
                    {(fb) => (
                      <div
                        class={`text-xs ${fb().kind === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}
                      >
                        {fb().message}
                      </div>
                    )}
                  </Show>
                  <button
                    type="button"
                    disabled={audioBusy()}
                    onClick={() => void handleApplyAudio('tts')}
                    class="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-violet-500 disabled:opacity-50"
                  >
                    {audioBusy() ? 'Applying...' : 'Apply Audio'}
                  </button>
                </div>
              </section>

              {/* 3. STT Block */}
              <section class="flex flex-col justify-between rounded-xl border border-sky-500/25 bg-zinc-900/50 p-4">
                <div class="space-y-3">
                  <div class="flex items-center gap-2">
                    <span class="h-2.5 w-2.5 rounded-full bg-sky-400" />
                    <h3 class="text-sm font-semibold text-zinc-100">STT Speech Recognition</h3>
                  </div>

                  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label class="block text-xs text-zinc-400">
                      Provider
                      <select
                        value={draftAudio().sttProvider}
                        onChange={(e) =>
                          setDraftAudio((prev) => ({
                            ...prev,
                            sttProvider: e.currentTarget.value,
                          }))
                        }
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-sky-500"
                      >
                        <option value="parakeet">parakeet</option>
                        <option value="faster-whisper">faster-whisper</option>
                        <option value="stub">stub</option>
                      </select>
                    </label>

                    <label class="block text-xs text-zinc-400">
                      Device
                      <select
                        value={draftAudio().sttDevice}
                        onChange={(e) =>
                          setDraftAudio((prev) => ({
                            ...prev,
                            sttDevice: e.currentTarget.value as DeviceTarget,
                          }))
                        }
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-sky-500"
                      >
                        <option value="cpu">cpu</option>
                        <option value="cuda">cuda</option>
                      </select>
                    </label>
                  </div>

                  <Show when={draftAudio().sttProvider === 'faster-whisper'}>
                    <label class="block text-xs text-zinc-400">
                      Faster-Whisper model size
                      <select
                        value={draftAudio().sttModel}
                        onChange={(e) =>
                          setDraftAudio((prev) => ({
                            ...prev,
                            sttModel: e.currentTarget.value,
                          }))
                        }
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-sky-500"
                      >
                        <For each={WHISPER_MODELS}>
                          {(model) => <option value={model}>{model}</option>}
                        </For>
                      </select>
                    </label>
                  </Show>
                </div>

                <div class="mt-4 space-y-2 border-t border-zinc-800/80 pt-3">
                  <Show when={sttFeedback()}>
                    {(fb) => (
                      <div
                        class={`text-xs ${fb().kind === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}
                      >
                        {fb().message}
                      </div>
                    )}
                  </Show>
                  <div class="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={audioBusy()}
                      onClick={() => void handleApplyAudio('stt')}
                      class="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-sky-500 disabled:opacity-50"
                    >
                      {audioBusy() ? 'Applying...' : 'Apply Audio'}
                    </button>
                    <button
                      type="button"
                      disabled={audioBusy()}
                      onClick={() => void handleUnloadAudio()}
                      class="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
                    >
                      Unload Audio Models
                    </button>
                  </div>
                </div>
              </section>

              {/* 4. 3D Avatar Block */}
              <section class="flex flex-col justify-between rounded-xl border border-rose-500/25 bg-zinc-900/50 p-4">
                <div class="space-y-3">
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="h-2.5 w-2.5 rounded-full bg-rose-400" />
                      <h3 class="text-sm font-semibold text-zinc-100">3D Avatar</h3>
                    </div>
                    <Show when={!draftAvatar().enabled}>
                      <span class="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-300">
                        ~0.6 GB VRAM saved
                      </span>
                    </Show>
                  </div>

                  <label class="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
                    <span class="text-zinc-200">Enable 3D Avatar pane</span>
                    <input
                      type="checkbox"
                      checked={draftAvatar().enabled}
                      onChange={(e) =>
                        setDraftAvatar((prev) => ({
                          ...prev,
                          enabled: e.currentTarget.checked,
                        }))
                      }
                      class="h-4 w-4 accent-rose-500"
                    />
                  </label>

                  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label class="block text-xs text-zinc-400">
                      Default Character ID
                      <input
                        type="text"
                        value={draftAvatar().defaultCharacterId}
                        onInput={(e) =>
                          setDraftAvatar((prev) => ({
                            ...prev,
                            defaultCharacterId: e.currentTarget.value,
                          }))
                        }
                        placeholder="ake:zhuang-fangyi"
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-rose-500"
                      />
                    </label>

                    <label class="block text-xs text-zinc-400">
                      Avatar URL
                      <input
                        type="text"
                        value={draftAvatar().url}
                        onInput={(e) =>
                          setDraftAvatar((prev) => ({ ...prev, url: e.currentTarget.value }))
                        }
                        placeholder="http://127.0.0.1:5174"
                        class="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-rose-500"
                      />
                    </label>
                  </div>

                  <div class="grid grid-cols-2 gap-2">
                    <label class="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
                      <span class="text-zinc-300">LLM Expressions</span>
                      <input
                        type="checkbox"
                        checked={draftAvatar().enableExpressions}
                        onChange={(e) =>
                          setDraftAvatar((prev) => ({
                            ...prev,
                            enableExpressions: e.currentTarget.checked,
                          }))
                        }
                        class="h-4 w-4 accent-rose-500"
                      />
                    </label>
                    <label class="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
                      <span class="text-zinc-300">Lip-Sync</span>
                      <input
                        type="checkbox"
                        checked={draftAvatar().enableLipSync}
                        onChange={(e) =>
                          setDraftAvatar((prev) => ({
                            ...prev,
                            enableLipSync: e.currentTarget.checked,
                          }))
                        }
                        class="h-4 w-4 accent-rose-500"
                      />
                    </label>
                  </div>
                </div>

                <div class="mt-4 space-y-2 border-t border-zinc-800/80 pt-3">
                  <Show when={avatarFeedback()}>
                    {(fb) => (
                      <div
                        class={`text-xs ${fb().kind === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}
                      >
                        {fb().message}
                      </div>
                    )}
                  </Show>
                  <button
                    type="button"
                    disabled={avatarBusy()}
                    onClick={() => void handleSaveAvatar()}
                    class="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-rose-500 disabled:opacity-50"
                  >
                    {avatarBusy() ? 'Saving...' : 'Save Avatar Settings'}
                  </button>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
