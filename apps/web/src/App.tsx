import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import {
  parseAvatarConfig,
  type AppRuntimeSettings,
  type AvatarCuePayload,
  type Conversation,
  type CreateRoleInput,
  type Message,
  type MicMode,
  type PipelineStatus,
  type RoleCard,
  type UpdateRoleInput,
  type VoiceCatalogResponse,
} from '@assistant/shared';
import { AvatarPanel } from './components/AvatarPanel.tsx';
import { ConfigModal, type ConfigModalApi } from './components/ConfigModal.tsx';
import { ConversationSidebar } from './components/ConversationSidebar.tsx';
import { MessageItem } from './components/MessageItem.tsx';
import { RoleManagerDrawer } from './components/RoleManagerDrawer.tsx';
import { AudioPlaybackQueue } from './lib/audio-player.ts';
import {
  activateLlm,
  configureAudio,
  createConversation,
  createRole,
  deleteConversation,
  deleteMessage,
  deleteRole,
  fetchHardwareStats,
  fetchLlmCatalog,
  fetchRuntimeSettings,
  fetchVoices,
  listConversations,
  listMessages,
  listRoles,
  saveRuntimeSettings,
  streamChat,
  truncateAfterMessage,
  unloadAudio,
  unloadLlms,
  updateConversation,
  updateMessage,
  updateRole,
} from './lib/api.ts';
import { VoiceSessionClient } from './lib/voice-session.ts';

const DEFAULT_SETTINGS: AppRuntimeSettings = {
  llm: {
    backend: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: 'local',
    model: 'local-model',
    qwen4ModelFile: null,
    qwen4ContextSize: 32768,
    qwen4Port: 8080,
  },
  audio: {
    vadProvider: 'silero',
    vadDevice: 'cpu',
    vadThreshold: 0.5,
    sttProvider: 'parakeet',
    sttModel: 'nemo-parakeet-tdt-0.6b-v3',
    sttDevice: 'cpu',
    ttsProvider: 'pocket-tts',
    ttsModel: 'kyutai/pocket-tts',
    ttsDevice: 'cpu',
    ttsDefaultVoice: 'zhuang_fangyi/honorary_medal.wav',
    pocketDecodeSteps: 4,
  },
  avatar: {
    enabled: true,
    url: import.meta.env.VITE_AVATAR_URL ?? 'http://127.0.0.1:5174',
    defaultCharacterId: 'ake:zhuang-fangyi',
    enableExpressions: true,
    enableLipSync: true,
  },
};

const CONFIG_MODAL_API: ConfigModalApi = {
  fetchHardware: fetchHardwareStats,
  fetchLlmCatalog,
  activateLlm,
  unloadLlms,
  fetchVoices,
  configureAudio,
  unloadAudio,
  saveSettings: saveRuntimeSettings,
};

function statusBadgeStyle(status: PipelineStatus): { pill: string; dot: string } {
  switch (status) {
    case 'listening':
      return {
        pill: 'border-rose-500/40 bg-rose-500/10 text-rose-300',
        dot: 'animate-pulse bg-rose-400',
      };
    case 'transcribing':
      return {
        pill: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
        dot: 'animate-pulse bg-amber-400',
      };
    case 'thinking':
      return {
        pill: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
        dot: 'animate-pulse bg-sky-400',
      };
    case 'speaking':
      return {
        pill: 'border-violet-500/40 bg-violet-500/10 text-violet-300',
        dot: 'animate-pulse bg-violet-400',
      };
    default:
      return {
        pill: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
        dot: 'bg-emerald-400',
      };
  }
}

export function App() {
  const [roles, setRoles] = createSignal<RoleCard[]>([]);
  const [conversations, setConversations] = createSignal<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = createSignal<string | null>(null);
  const [messages, setMessages] = createSignal<Message[]>([]);
  const [streamingText, setStreamingText] = createSignal('');
  const [status, setStatus] = createSignal<PipelineStatus>('idle');
  const [composer, setComposer] = createSignal('');
  const [errorBanner, setErrorBanner] = createSignal<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = createSignal(false);
  const [roleDrawerOpen, setRoleDrawerOpen] = createSignal(false);
  const [configModalOpen, setConfigModalOpen] = createSignal(false);
  const [loadingInitial, setLoadingInitial] = createSignal(true);
  const [micActive, setMicActive] = createSignal(false);
  const [micMode, setMicMode] = createSignal<MicMode>(
    typeof localStorage !== 'undefined' && localStorage.getItem('assistant.micMode') === 'vad'
      ? 'vad'
      : 'ptt',
  );
  const [ttsMuted, setTtsMuted] = createSignal(false);
  const [runtimeSettings, setRuntimeSettings] = createSignal<AppRuntimeSettings>(DEFAULT_SETTINGS);
  const [voices, setVoices] = createSignal<VoiceCatalogResponse>({
    pocketVoices: [],
    kokoroVoices: [],
  });
  const [avatarHiddenLocally, setAvatarHiddenLocally] = createSignal(false);
  const [speakingState, setSpeakingState] = createSignal<{ active: boolean; amplitude: number }>({
    active: false,
    amplitude: 0,
  });
  const [latestAvatarCue, setLatestAvatarCue] = createSignal<
    (AvatarCuePayload & { seq: number }) | null
  >(null);

  let avatarCueSeq = 0;
  const pushAvatarCue = (cue: AvatarCuePayload) => {
    avatarCueSeq += 1;
    setLatestAvatarCue({ ...cue, seq: avatarCueSeq });
  };

  const audioPlayer = new AudioPlaybackQueue({
    onSpeakingAmplitude: (active, amplitude) => {
      setSpeakingState({ active, amplitude });
    },
  });
  let voiceSession: VoiceSessionClient | null = null;
  let activeAbort: AbortController | null = null;
  let messagesEndRef: HTMLDivElement | undefined;

  const activeConversation = createMemo(
    () => conversations().find((c) => c.id === activeConversationId()) ?? null,
  );

  const activeRole = createMemo(() => {
    const conv = activeConversation();
    if (!conv) return roles()[0] ?? null;
    return roles().find((r) => r.id === conv.roleId) ?? roles()[0] ?? null;
  });

  const activeRoleAvatar = createMemo(() => parseAvatarConfig(activeRole()?.avatarConfigJson));

  const showAvatarPanel = createMemo(() => {
    const globalAvatar = runtimeSettings().avatar;
    const roleAvatar = activeRoleAvatar();
    return Boolean(globalAvatar.enabled && roleAvatar?.enabled && !avatarHiddenLocally());
  });

  const isBusy = createMemo(
    () => status() === 'transcribing' || status() === 'thinking' || status() === 'speaking',
  );

  const streamingMessage = createMemo<Message | null>(() => {
    const text = streamingText();
    const convId = activeConversationId();
    if (!convId || (status() !== 'thinking' && text.length === 0)) {
      return null;
    }
    return {
      id: '__streaming__',
      conversationId: convId,
      sender: 'assistant',
      content: text || '...',
      audioUrl: null,
      isEdited: false,
      createdAt: Date.now(),
    };
  });

  // Initial bootstrap: load roles & conversations, create default conversation if empty.
  onSettled(() => {
    let cancelled = false;

    void (async () => {
      try {
        const [loadedRoles, loadedConvs] = await Promise.all([
          listRoles(),
          listConversations(),
        ]);
        if (cancelled) return;

        void fetchRuntimeSettings()
          .then((s) => {
            if (!cancelled) setRuntimeSettings(s);
          })
          .catch(() => {});
        void fetchVoices()
          .then((v) => {
            if (!cancelled) setVoices(v);
          })
          .catch(() => {});

        setRoles(loadedRoles);
        if (loadedConvs.length > 0) {
          setConversations(loadedConvs);
          setActiveConversationId(loadedConvs[0]!.id);
        } else if (loadedRoles.length > 0) {
          const initialConv = await createConversation({ roleId: loadedRoles[0]!.id });
          if (cancelled) return;
          setConversations([initialConv]);
          setActiveConversationId(initialConv.id);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error
              ? `Failed to connect to server: ${err.message}`
              : 'Failed to load initial data',
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingInitial(false);
        }
      }
    })();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isTextInput || configModalOpen() || roleDrawerOpen()) return;

      if (micMode() === 'ptt' && e.code === 'Space') {
        e.preventDefault();
        if (!micActive()) {
          void handleStartMic('ptt');
        }
      } else if (micMode() === 'vad' && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        void handleToggleMic();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (micMode() === 'ptt' && e.code === 'Space' && micActive()) {
        e.preventDefault();
        handleStopMic();
      }
    };

    const onWindowBlur = () => {
      if (micMode() === 'ptt' && micActive()) {
        handleStopMic();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      activeAbort?.abort();
      voiceSession?.disconnect();
      audioPlayer.dispose();
    };
  });

  // Load messages and connect WebSocket voice session whenever the active conversation changes.
  createEffect(
    () => activeConversationId(),
    (convId) => {
      voiceSession?.disconnect();
      voiceSession = null;
      setMicActive(false);
      setStreamingText('');
      setStatus('idle');
      audioPlayer.stop();

      if (!convId) {
        setMessages([]);
        return;
      }

      let cancelled = false;
      void (async () => {
        try {
          const loaded = await listMessages(convId);
          if (!cancelled) {
            setMessages(loaded);
          }
        } catch (err) {
          if (!cancelled) {
            setErrorBanner(err instanceof Error ? err.message : 'Failed to load messages');
          }
        }
      })();

      const client = new VoiceSessionClient(convId, {
        onStatus: (nextStatus) => {
          if (cancelled || activeConversationId() !== convId) return;
          setStatus(nextStatus);
        },
        onTranscriptFinal: (messageId, text) => {
          if (cancelled || activeConversationId() !== convId) return;
          setMessages((prev) => [
            ...prev,
            {
              id: messageId,
              conversationId: convId,
              sender: 'user',
              content: text,
              audioUrl: null,
              isEdited: false,
              createdAt: Date.now(),
            },
          ]);
          void refreshConversations();
        },
        onLlmToken: (_messageId, token) => {
          if (cancelled || activeConversationId() !== convId) return;
          setStreamingText((prev) => prev + token);
        },
        onAvatarCue: (cue) => {
          if (cancelled || activeConversationId() !== convId) return;
          pushAvatarCue(cue);
        },
        onLlmDone: (messageId, content) => {
          if (cancelled || activeConversationId() !== convId) return;
          const finalContent = content ?? streamingText();
          setStreamingText('');
          if (finalContent.length > 0) {
            setMessages((prev) =>
              prev.some((m) => m.id === messageId)
                ? prev
                : [
                    ...prev,
                    {
                      id: messageId,
                      conversationId: convId,
                      sender: 'assistant',
                      content: finalContent,
                      audioUrl: null,
                      isEdited: false,
                      createdAt: Date.now(),
                    },
                  ],
            );
          }
          void refreshConversations();
        },
        onCancelled: () => {
          if (cancelled || activeConversationId() !== convId) return;
          audioPlayer.stop();
          setStreamingText('');
        },
        onTtsAudio: (event) => {
          if (cancelled || activeConversationId() !== convId || ttsMuted()) return;
          audioPlayer.enqueueBase64(event.dataBase64, event.mimeType, event.sampleRate);
        },
        onError: (err) => {
          if (cancelled || activeConversationId() !== convId) return;
          setErrorBanner(`${err.code}: ${err.message}`);
        },
        onClose: () => {
          if (!cancelled && voiceSession === client) {
            setMicActive(false);
          }
        },
      });
      voiceSession = client;
      void client.connect().catch(() => {
        // WS may not be available in degraded mode; text SSE fallback remains usable.
      });

      return () => {
        cancelled = true;
        client.disconnect();
        if (voiceSession === client) {
          voiceSession = null;
        }
      };
    },
  );

  // Auto-scroll to bottom when messages or streaming tokens update.
  createEffect(
    () => [messages().length, streamingText()] as const,
    () => {
      messagesEndRef?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    },
  );

  const refreshConversations = async () => {
    const updated = await listConversations();
    setConversations(updated);
  };

  const runChatStream = async (convId: string, content?: string) => {
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;

    setErrorBanner(null);
    setStreamingText('');
    setStatus('thinking');

    try {
      await streamChat(
        convId,
        content !== undefined ? { content } : {},
        {
          onUserMessage: (msg) => {
            if (activeConversationId() === convId) {
              setMessages((prev) => [...prev, msg]);
            }
            void refreshConversations();
          },
          onToken: (_tempId, token) => {
            if (activeConversationId() === convId) {
              setStreamingText((prev) => prev + token);
            }
          },
          onAvatarCue: (cue) => {
            if (activeConversationId() === convId) {
              pushAvatarCue(cue);
            }
          },
          onDone: (_tempId, msg) => {
            if (activeConversationId() === convId) {
              setStreamingText('');
              setMessages((prev) => [...prev, msg]);
            }
            void refreshConversations();
          },
          onError: (err) => {
            if (activeConversationId() === convId) {
              setErrorBanner(`${err.code}: ${err.message}`);
            }
          },
        },
        controller.signal,
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // Reload from SQLite so any partial assistant response persisted on abort appears cleanly.
        if (activeConversationId() === convId) {
          const latest = await listMessages(convId).catch(() => null);
          if (latest && activeConversationId() === convId) {
            setMessages(latest);
          }
        }
      } else if (activeConversationId() === convId) {
        setErrorBanner(err instanceof Error ? err.message : 'Chat stream failed');
      }
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
        setStreamingText('');
        setStatus('idle');
      }
    }
  };

  const handleSend = async () => {
    const text = composer().trim();
    const convId = activeConversationId();
    if (!text || !convId || isBusy()) return;

    setComposer('');
    setErrorBanner(null);

    if (voiceSession?.isConnected) {
      setStreamingText('');
      voiceSession.sendText(text, !ttsMuted());
      return;
    }

    await runChatStream(convId, text);
  };

  const handleStop = () => {
    audioPlayer.stop();
    activeAbort?.abort();
    voiceSession?.cancel('user_stop');
    setStreamingText('');
  };

  const handleStartMic = async (mode: MicMode = micMode()) => {
    const convId = activeConversationId();
    if (!convId || micActive()) return;

    setErrorBanner(null);
    if (isBusy()) {
      audioPlayer.stop();
      activeAbort?.abort();
      voiceSession?.cancel('barge_in');
      setStreamingText('');
    }

    try {
      if (!voiceSession) {
        setErrorBanner('Voice session is not initialized yet');
        return;
      }
      await voiceSession.startMic(!ttsMuted(), mode);
      setMicActive(true);
    } catch (err) {
      setMicActive(false);
      setErrorBanner(
        err instanceof Error ? `Microphone error: ${err.message}` : 'Failed to start microphone',
      );
    }
  };

  const handleStopMic = () => {
    voiceSession?.stopMic();
    setMicActive(false);
  };

  const handleToggleMic = async () => {
    if (micActive()) {
      handleStopMic();
      return;
    }
    await handleStartMic(micMode());
  };

  const handleSetMicMode = (nextMode: MicMode) => {
    if (micActive()) {
      handleStopMic();
    }
    setMicMode(nextMode);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('assistant.micMode', nextMode);
    }
  };

  const handleToggleMuteTts = () => {
    const nextMuted = !ttsMuted();
    setTtsMuted(nextMuted);
    if (nextMuted) {
      audioPlayer.stop();
    }
    voiceSession?.setTtsEnabled(!nextMuted);
  };

  const handleSelectConversation = (id: string) => {
    if (id === activeConversationId()) return;
    activeAbort?.abort();
    setErrorBanner(null);
    setActiveConversationId(id);
  };

  const handleNewChat = async () => {
    const roleId = activeRole()?.id ?? roles()[0]?.id;
    if (!roleId) return;
    activeAbort?.abort();
    setErrorBanner(null);
    try {
      const created = await createConversation({ roleId });
      setConversations((prev) => [created, ...prev]);
      setActiveConversationId(created.id);
      setMessages([]);
      setSidebarOpen(false);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to create conversation');
    }
  };

  const handleDeleteConversation = async (id: string) => {
    if (activeConversationId() === id) {
      activeAbort?.abort();
    }
    setErrorBanner(null);
    try {
      await deleteConversation(id);
      const remaining = conversations().filter((c) => c.id !== id);
      setConversations(remaining);
      if (activeConversationId() === id) {
        if (remaining.length > 0) {
          setActiveConversationId(remaining[0]!.id);
        } else {
          setActiveConversationId(null);
          setMessages([]);
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to delete conversation');
    }
  };

  const handleSaveEdit = async (id: string, content: string, regenerateAfter: boolean) => {
    const convId = activeConversationId();
    if (!convId) return;

    setErrorBanner(null);
    try {
      const updated = await updateMessage(id, content);
      setMessages((prev) => prev.map((m) => (m.id === id ? updated : m)));

      if (regenerateAfter) {
        await truncateAfterMessage(id, false);
        const refreshed = await listMessages(convId);
        setMessages(refreshed);
        if (voiceSession?.isConnected) {
          setStreamingText('');
          voiceSession.regenerate(!ttsMuted());
        } else {
          void runChatStream(convId);
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to update message');
      throw err;
    }
  };

  const handleRegenerate = async (id: string) => {
    const convId = activeConversationId();
    if (!convId || isBusy()) return;

    setErrorBanner(null);
    try {
      await truncateAfterMessage(id, true);
      const refreshed = await listMessages(convId);
      setMessages(refreshed);
      if (voiceSession?.isConnected) {
        setStreamingText('');
        voiceSession.regenerate(!ttsMuted());
      } else {
        await runChatStream(convId);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to regenerate message');
    }
  };

  const handleDeleteMessage = async (id: string) => {
    setErrorBanner(null);
    try {
      await deleteMessage(id);
      setMessages((prev) => prev.filter((m) => m.id !== id));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to delete message');
    }
  };

  const handleSelectRole = async (roleId: string) => {
    setErrorBanner(null);
    try {
      const conv = activeConversation();
      if (!conv) {
        const created = await createConversation({ roleId });
        setConversations((prev) => [created, ...prev]);
        setActiveConversationId(created.id);
        return;
      }
      const updated = await updateConversation(conv.id, { roleId });
      setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to switch role');
    }
  };

  const handleCreateRole = async (input: CreateRoleInput) => {
    const created = await createRole(input);
    setRoles((prev) => [...prev, created]);
    return created;
  };

  const handleUpdateRole = async (id: string, input: UpdateRoleInput) => {
    const updated = await updateRole(id, input);
    setRoles((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    return updated;
  };

  const handleDeleteRole = async (id: string) => {
    await deleteRole(id);
    setRoles((prev) => prev.filter((r) => r.id !== id));
  };

  return (
    <div class="flex h-screen w-screen overflow-hidden bg-zinc-950 text-zinc-100">
      <ConversationSidebar
        conversations={conversations()}
        activeConversationId={activeConversationId()}
        roles={roles()}
        isOpen={sidebarOpen()}
        onSelect={handleSelectConversation}
        onNewChat={() => void handleNewChat()}
        onDelete={(id) => void handleDeleteConversation(id)}
        onClose={() => setSidebarOpen(false)}
      />

      <div class="flex min-w-0 flex-1 flex-col">
        <header class="flex items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-950/90 px-4 py-3">
          <div class="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              class="rounded-lg border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900 lg:hidden cursor-pointer"
            >
              Chats
            </button>
            <div class="min-w-0">
              <h1 class="truncate text-sm font-semibold text-zinc-100">
                {activeConversation()?.title ?? 'Local Voice & Text Assistant'}
              </h1>
              <Show when={activeRole()}>
                {(role) => (
                  <p class="truncate text-xs text-zinc-400">
                    Role: <span class="text-zinc-200">{role().name}</span> · {role().mode} (
                    {role().brevityLevel})
                  </p>
                )}
              </Show>
            </div>
          </div>

          <div class="flex items-center gap-2.5">
            <span
              class={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium capitalize ${statusBadgeStyle(status()).pill}`}
            >
              <span class={`h-2 w-2 rounded-full ${statusBadgeStyle(status()).dot}`} />
              {status()}
            </span>

            <button
              type="button"
              onClick={handleToggleMuteTts}
              title={ttsMuted() ? 'Unmute spoken TTS replies' : 'Mute spoken TTS replies'}
              class={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                ttsMuted()
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {ttsMuted() ? 'TTS Muted' : 'TTS On'}
            </button>

            <Show when={runtimeSettings().avatar.enabled && activeRoleAvatar()?.enabled}>
              <button
                type="button"
                onClick={() => setAvatarHiddenLocally((prev) => !prev)}
                class={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  avatarHiddenLocally()
                    ? 'border-zinc-700 bg-zinc-900 text-zinc-400 hover:bg-zinc-800'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200 hover:bg-rose-500/20'
                }`}
              >
                {avatarHiddenLocally() ? 'Show Avatar' : 'Avatar On'}
              </button>
            </Show>

            <button
              type="button"
              onClick={() => setConfigModalOpen(true)}
              class="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              Config
            </button>

            <button
              type="button"
              onClick={() => setRoleDrawerOpen(true)}
              class="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              Roles
            </button>
          </div>
        </header>

        <Show when={errorBanner()}>
          {(msg) => (
            <div class="flex items-center justify-between gap-3 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
              <span>{msg()}</span>
              <button
                type="button"
                onClick={() => setErrorBanner(null)}
                class="text-rose-200 hover:text-white cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </Show>

        <div class="flex min-h-0 flex-1 overflow-hidden">
          <Show when={showAvatarPanel()}>
            <div class="hidden min-w-0 flex-1 items-center justify-center p-4 md:flex">
              <div class="h-full max-h-[68vh] min-h-[340px] w-full max-w-2xl overflow-hidden rounded-2xl border border-zinc-800/90 bg-zinc-900/35 shadow-xl">
                <AvatarPanel
                  avatarBaseUrl={runtimeSettings().avatar.url}
                  characterId={
                    activeRoleAvatar()?.characterId ?? runtimeSettings().avatar.defaultCharacterId
                  }
                  status={status()}
                  speaking={speakingState()}
                  latestCue={latestAvatarCue()}
                  enableExpressions={
                    runtimeSettings().avatar.enableExpressions &&
                    activeRoleAvatar()?.enableExpressions !== false
                  }
                  enableLipSync={
                    runtimeSettings().avatar.enableLipSync &&
                    activeRoleAvatar()?.enableLipSync !== false
                  }
                  onHide={() => setAvatarHiddenLocally(true)}
                />
              </div>
            </div>
          </Show>

          <main
            class={`min-h-0 overflow-y-auto px-4 py-5 ${
              showAvatarPanel()
                ? 'flex-1 md:w-96 md:flex-none md:shrink-0 md:border-l md:border-zinc-800 xl:w-[27rem]'
                : 'flex-1'
            }`}
          >
            <div
              class={`flex flex-col gap-4 ${
                showAvatarPanel() ? 'w-full' : 'mx-auto w-full max-w-3xl'
              }`}
            >
              <Show
                when={!loadingInitial()}
                fallback={
                  <p class="py-12 text-center text-sm text-zinc-500">Loading workspace...</p>
                }
              >
                <Show
                  when={activeConversationId()}
                  fallback={
                    <div class="py-16 text-center">
                      <p class="text-sm text-zinc-400">No active conversation.</p>
                      <button
                        type="button"
                        onClick={() => void handleNewChat()}
                        class="mt-3 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 cursor-pointer"
                      >
                        Start New Conversation
                      </button>
                    </div>
                  }
                >
                  <Show
                    when={messages().length > 0 || streamingMessage() !== null}
                    fallback={
                      <div class="py-16 text-center text-sm text-zinc-500">
                        Send a message below to start chatting with{' '}
                        <span class="text-zinc-300">{activeRole()?.name ?? 'your assistant'}</span>.
                      </div>
                    }
                  >
                    <For each={messages()}>
                      {(msg) => (
                        <MessageItem
                          message={msg}
                          disabled={isBusy()}
                          onSaveEdit={handleSaveEdit}
                          onRegenerate={handleRegenerate}
                          onDelete={handleDeleteMessage}
                        />
                      )}
                    </For>

                    <Show when={streamingMessage()}>
                      {(streamMsg) => (
                        <MessageItem
                          message={streamMsg()}
                          isStreaming={true}
                          disabled={true}
                          onSaveEdit={handleSaveEdit}
                          onRegenerate={handleRegenerate}
                          onDelete={handleDeleteMessage}
                        />
                      )}
                    </Show>
                  </Show>
                </Show>
              </Show>
              <div ref={messagesEndRef} />
            </div>
          </main>
        </div>

        <footer class="border-t border-zinc-800 bg-zinc-950/90 px-4 py-3">
          <div class="mx-auto flex w-full max-w-3xl items-end gap-2">
            <div class="flex flex-col gap-1.5">
              <div class="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5 text-[10px] font-medium">
                <button
                  type="button"
                  onClick={() => handleSetMicMode('ptt')}
                  title="Push-to-Talk: hold Space or hold button"
                  class={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                    micMode() === 'ptt'
                      ? 'bg-emerald-600/80 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  PTT
                </button>
                <button
                  type="button"
                  onClick={() => handleSetMicMode('vad')}
                  title="Hands-Free VAD: press M or click to toggle"
                  class={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                    micMode() === 'vad'
                      ? 'bg-emerald-600/80 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  VAD
                </button>
              </div>

              <Show
                when={micMode() === 'ptt'}
                fallback={
                  <button
                    type="button"
                    disabled={!activeConversationId()}
                    onClick={() => void handleToggleMic()}
                    title={micActive() ? 'Turn microphone off (M)' : 'Turn microphone on (M)'}
                    class={`whitespace-nowrap rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                      micActive()
                        ? 'border-rose-500/60 bg-rose-600 text-white hover:bg-rose-500'
                        : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                    }`}
                  >
                    {micActive() ? 'Mic On (M)' : 'Mic Off (M)'}
                  </button>
                }
              >
                <button
                  type="button"
                  disabled={!activeConversationId()}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    void handleStartMic('ptt');
                  }}
                  onPointerUp={() => handleStopMic()}
                  onPointerLeave={() => {
                    if (micActive()) handleStopMic();
                  }}
                  onPointerCancel={() => {
                    if (micActive()) handleStopMic();
                  }}
                  title="Hold Space or hold this button to talk"
                  class={`whitespace-nowrap rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 select-none ${
                    micActive()
                      ? 'animate-pulse border-rose-500/60 bg-rose-600 text-white'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                  }`}
                >
                  {micActive() ? 'Recording...' : 'Hold Space'}
                </button>
              </Show>
            </div>

            <textarea
              rows={2}
              value={composer()}
              disabled={!activeConversationId() || isBusy()}
              onInput={(e) => setComposer(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="Type a message... (Enter to send, Shift+Enter for newline)"
              class="flex-1 resize-none rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
            />

            <Show
              when={isBusy()}
              fallback={
                <button
                  type="button"
                  disabled={!activeConversationId() || !composer().trim()}
                  onClick={() => void handleSend()}
                  class="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-40 transition-colors cursor-pointer"
                >
                  Send
                </button>
              }
            >
              <button
                type="button"
                onClick={handleStop}
                class="rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-rose-500 transition-colors cursor-pointer"
              >
                Stop
              </button>
            </Show>
          </div>
        </footer>
      </div>

      <RoleManagerDrawer
        isOpen={roleDrawerOpen()}
        roles={roles()}
        activeRoleId={activeRole()?.id ?? null}
        voices={voices()}
        onClose={() => setRoleDrawerOpen(false)}
        onSelectRole={handleSelectRole}
        onCreateRole={handleCreateRole}
        onUpdateRole={handleUpdateRole}
        onDeleteRole={handleDeleteRole}
      />

      <ConfigModal
        isOpen={configModalOpen()}
        onClose={() => setConfigModalOpen(false)}
        settings={runtimeSettings()}
        onSettingsApplied={(next) => {
          setRuntimeSettings(next);
          if (next.avatar.enabled) {
            setAvatarHiddenLocally(false);
          }
        }}
        api={CONFIG_MODAL_API}
      />
    </div>
  );
}

export default App;
