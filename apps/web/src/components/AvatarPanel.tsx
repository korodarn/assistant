import { Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type { AvatarCuePayload, PipelineStatus } from '@assistant/shared';

export interface AvatarPanelProps {
  avatarBaseUrl: string;
  characterId: string;
  status: PipelineStatus;
  speaking: { active: boolean; amplitude: number };
  latestCue: (AvatarCuePayload & { seq: number }) | null;
  enableExpressions: boolean;
  enableLipSync: boolean;
  onHide?: () => void;
}

const READY_TIMEOUT_MS = 8000;

function buildAvatarUrl(baseUrl: string, characterId: string): string {
  const trimmed = baseUrl.trim() || 'http://127.0.0.1:5174';
  try {
    const url = new URL(trimmed);
    url.searchParams.set('mode', 'avatar');
    url.searchParams.set('mcp', 'off');
    url.searchParams.set('bg', 'transparent');
    if (characterId) {
      url.searchParams.set('character', characterId);
    }
    return url.toString();
  } catch {
    const separator = trimmed.includes('?') ? '&' : '?';
    const params = new URLSearchParams({
      mode: 'avatar',
      mcp: 'off',
      bg: 'transparent',
    });
    if (characterId) {
      params.set('character', characterId);
    }
    return `${trimmed}${separator}${params.toString()}`;
  }
}

function formatCharacterLabel(characterId: string): string {
  const cleaned = characterId.trim();
  if (!cleaned) return 'Avatar';
  const shortName = cleaned.includes(':') ? (cleaned.split(':').pop() ?? cleaned) : cleaned;
  return shortName
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function AvatarPanel(props: AvatarPanelProps) {
  const [iframeSrc, setIframeSrc] = createSignal<string | undefined>(undefined);
  const [avatarReady, setAvatarReady] = createSignal(false);
  const [avatarTimedOut, setAvatarTimedOut] = createSignal(false);

  let iframeRef: HTMLIFrameElement | undefined;
  let lastLoadedCharacterId = '';
  let lastSpeakingSent = false;
  let lastCueSeq = -1;
  let prevStatus: PipelineStatus = 'idle';

  const characterLabel = createMemo(() => formatCharacterLabel(props.characterId));

  const connectionState = createMemo(() => {
    if (avatarReady()) {
      return {
        label: 'Ready',
        dotClass: 'bg-emerald-400',
        textClass: 'text-emerald-300',
      };
    }
    if (avatarTimedOut()) {
      return {
        label: 'Offline',
        dotClass: 'bg-rose-400',
        textClass: 'text-rose-300',
      };
    }
    return {
      label: 'Connecting',
      dotClass: 'animate-pulse bg-amber-400',
      textClass: 'text-amber-300',
    };
  });

  const postToAvatar = (payload: Record<string, unknown>) => {
    iframeRef?.contentWindow?.postMessage(payload, '*');
  };

  // Capture initial iframe URL once (avoiding Babylon.js reloads on role switch)
  // and wire the avatar.ready postMessage listener with an 8s offline timeout.
  onSettled(() => {
    const initialBaseUrl = props.avatarBaseUrl;
    const initialCharId = props.characterId;
    lastLoadedCharacterId = initialCharId;
    setIframeSrc(buildAvatarUrl(initialBaseUrl, initialCharId));

    let ready = false;
    let timeoutId: number | null = null;

    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef?.contentWindow) return;
      if (event.data?.type === 'avatar.ready') {
        ready = true;
        setAvatarReady(true);
        setAvatarTimedOut(false);
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
      }
    };

    window.addEventListener('message', handleMessage);
    timeoutId = window.setTimeout(() => {
      if (!ready) {
        setAvatarTimedOut(true);
      }
    }, READY_TIMEOUT_MS);

    return () => {
      window.removeEventListener('message', handleMessage);
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };
  });

  // Forward normalized speaking amplitudes for lip-sync.
  createEffect(
    () => ({
      ready: avatarReady(),
      enabled: props.enableLipSync,
      active: props.speaking.active,
      amplitude: props.speaking.amplitude,
    }),
    ({ ready, enabled, active, amplitude }) => {
      if (!ready) return;
      if (enabled && active) {
        lastSpeakingSent = true;
        postToAvatar({
          type: 'avatar.speaking',
          active: true,
          amplitude,
        });
      } else if (lastSpeakingSent) {
        lastSpeakingSent = false;
        postToAvatar({
          type: 'avatar.speaking',
          active: false,
          amplitude: 0,
        });
      }
    },
  );

  // Forward deduplicated expression/gesture cues.
  createEffect(
    () => ({
      ready: avatarReady(),
      enabled: props.enableExpressions,
      cue: props.latestCue,
    }),
    ({ ready, enabled, cue }) => {
      if (!ready || !cue) return;
      if (cue.seq === lastCueSeq) return;
      lastCueSeq = cue.seq;
      if (!enabled) return;

      const payload: Record<string, unknown> = { type: 'avatar.perform' };
      if (cue.expression !== undefined) payload.expression = cue.expression;
      if (cue.expressionWeight !== undefined) payload.expressionWeight = cue.expressionWeight;
      if (cue.gesture !== undefined) payload.gesture = cue.gesture;
      if (cue.durationMs !== undefined) payload.durationMs = cue.durationMs;
      postToAvatar(payload);
    },
  );

  // Mirror pipeline thinking pose without clobbering cues fired during speaking.
  createEffect(
    () => ({
      ready: avatarReady(),
      status: props.status,
    }),
    ({ ready, status }) => {
      if (!ready) return;
      if (status === 'thinking' && prevStatus !== 'thinking') {
        postToAvatar({
          type: 'avatar.perform',
          gesture: 'ponder',
          gestureLoop: true,
        });
      } else if (
        prevStatus === 'thinking' &&
        (status === 'idle' || status === 'listening')
      ) {
        postToAvatar({
          type: 'avatar.perform',
          gesture: 'idle',
          gestureLoop: true,
        });
      }
      prevStatus = status;
    },
  );

  // Swap avatar character in-place via postMessage when role changes.
  createEffect(
    () => ({
      ready: avatarReady(),
      characterId: props.characterId,
    }),
    ({ ready, characterId }) => {
      if (!ready || !characterId) return;
      if (characterId === lastLoadedCharacterId) return;
      lastLoadedCharacterId = characterId;
      postToAvatar({
        type: 'avatar.character',
        characterId,
      });
    },
  );

  return (
    <div class="flex h-full flex-col bg-transparent">
      <div class="flex items-center justify-between gap-2 border-b border-zinc-800/80 px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <span class="truncate text-xs font-semibold tracking-tight text-zinc-100">
            {characterLabel()}
          </span>
          <span class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/80 px-2 py-0.5 text-[10px] font-medium">
            <span class={`h-1.5 w-1.5 rounded-full ${connectionState().dotClass}`} />
            <span class={connectionState().textClass}>{connectionState().label}</span>
          </span>
        </div>

        <Show when={props.onHide}>
          <button
            type="button"
            onClick={() => props.onHide?.()}
            class="shrink-0 rounded-md border border-zinc-800 px-2 py-0.5 text-[11px] font-medium text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200 transition-colors cursor-pointer"
          >
            Hide
          </button>
        </Show>
      </div>

      <div class="relative min-h-0 flex-1 bg-transparent">
        <iframe
          ref={iframeRef}
          src={iframeSrc()}
          title="3D Avatar"
          allow="autoplay"
          style={{ background: 'transparent', 'color-scheme': 'normal' }}
          class="h-full w-full border-0 bg-transparent"
        />

        <Show when={avatarTimedOut() && !avatarReady()}>
          <div class="pointer-events-none absolute inset-x-3 bottom-3 rounded-lg border border-zinc-700/80 bg-zinc-900/95 p-3 text-xs text-zinc-300 shadow-lg backdrop-blur">
            <p class="font-medium text-zinc-100">3D avatar viewer is not responding</p>
            <p class="mt-1 leading-relaxed text-zinc-400">
              Start it via <code class="rounded bg-zinc-800 px-1 py-0.5 text-zinc-200">start.sh</code>{' '}
              or run{' '}
              <code class="rounded bg-zinc-800 px-1 py-0.5 text-zinc-200">
                PORT=5174 npm run dev
              </code>{' '}
              in <code class="rounded bg-zinc-800 px-1 py-0.5 text-zinc-200">gacha-models</code>.
            </p>
          </div>
        </Show>
      </div>
    </div>
  );
}
