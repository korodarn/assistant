import { For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import type {
  Conversation,
  CreateRoleInput,
  Message,
  PipelineStatus,
  RoleCard,
  UpdateRoleInput,
} from '@assistant/shared';
import { ConversationSidebar } from './components/ConversationSidebar.tsx';
import { MessageItem } from './components/MessageItem.tsx';
import { RoleManagerDrawer } from './components/RoleManagerDrawer.tsx';
import { AudioPlaybackQueue } from './lib/audio-player.ts';
import {
  createConversation,
  createRole,
  deleteConversation,
  deleteMessage,
  deleteRole,
  listConversations,
  listMessages,
  listRoles,
  streamChat,
  truncateAfterMessage,
  updateConversation,
  updateMessage,
  updateRole,
} from './lib/api.ts';
import { VoiceSessionClient } from './lib/voice-session.ts';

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
  const [loadingInitial, setLoadingInitial] = createSignal(true);
  const [micActive, setMicActive] = createSignal(false);
  const [ttsMuted, setTtsMuted] = createSignal(false);

  const audioPlayer = new AudioPlaybackQueue();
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

    return () => {
      cancelled = true;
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

  const handleToggleMic = async () => {
    const convId = activeConversationId();
    if (!convId) return;

    if (micActive()) {
      voiceSession?.stopMic();
      setMicActive(false);
      return;
    }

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
      await voiceSession.startMic(!ttsMuted());
      setMicActive(true);
    } catch (err) {
      setMicActive(false);
      setErrorBanner(
        err instanceof Error ? `Microphone error: ${err.message}` : 'Failed to start microphone',
      );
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
        void runChatStream(convId);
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
      await runChatStream(convId);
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

        <main class="flex-1 overflow-y-auto px-4 py-6">
          <div class="mx-auto flex w-full max-w-3xl flex-col gap-4">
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

        <footer class="border-t border-zinc-800 bg-zinc-950/90 px-4 py-3">
          <div class="mx-auto flex w-full max-w-3xl items-end gap-2">
            <button
              type="button"
              disabled={!activeConversationId()}
              onClick={() => void handleToggleMic()}
              title={micActive() ? 'Turn microphone off' : 'Turn microphone on'}
              class={`rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                micActive()
                  ? 'border-rose-500/60 bg-rose-600 text-white hover:bg-rose-500'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
              }`}
            >
              {micActive() ? 'Mic On' : 'Mic Off'}
            </button>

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
        onClose={() => setRoleDrawerOpen(false)}
        onSelectRole={handleSelectRole}
        onCreateRole={handleCreateRole}
        onUpdateRole={handleUpdateRole}
        onDeleteRole={handleDeleteRole}
      />
    </div>
  );
}

export default App;
