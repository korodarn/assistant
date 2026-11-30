import { For, Show } from 'solid-js';
import type { Conversation, RoleCard } from '@assistant/shared';

interface ConversationSidebarProps {
  conversations: Conversation[];
  activeConversationId: string | null;
  roles: RoleCard[];
  isOpen: boolean;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export function ConversationSidebar(props: ConversationSidebarProps) {
  const roleNameFor = (roleId: string) =>
    props.roles.find((r) => r.id === roleId)?.name ?? 'Unknown Role';

  return (
    <>
      <Show when={props.isOpen}>
        <div
          class="fixed inset-0 z-20 bg-black/50 lg:hidden"
          onClick={() => props.onClose()}
        />
      </Show>

      <aside
        class={`fixed inset-y-0 left-0 z-30 flex w-72 flex-col border-r border-zinc-800 bg-zinc-950 transition-transform duration-200 lg:static lg:translate-x-0 ${
          props.isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div class="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
          <span class="text-sm font-semibold tracking-tight text-zinc-100">
            Conversations
          </span>
          <button
            type="button"
            onClick={() => props.onNewChat()}
            class="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 transition-colors cursor-pointer"
          >
            + New Chat
          </button>
        </div>

        <div class="flex-1 overflow-y-auto p-2 space-y-1">
          <Show
            when={props.conversations.length > 0}
            fallback={
              <p class="px-3 py-6 text-center text-xs text-zinc-500">
                No conversations yet. Start a new chat!
              </p>
            }
          >
            <For each={props.conversations}>
              {(conv) => {
                const isActive = () => conv.id === props.activeConversationId;
                return (
                  <div
                    class={`group flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                      isActive()
                        ? 'bg-zinc-800/90 text-zinc-100'
                        : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        props.onSelect(conv.id);
                        props.onClose();
                      }}
                      class="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div class="truncate text-sm font-medium">{conv.title}</div>
                      <div class="truncate text-[11px] text-zinc-500">
                        {roleNameFor(conv.roleId)}
                      </div>
                    </button>
                    <button
                      type="button"
                      title="Delete conversation"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onDelete(conv.id);
                      }}
                      class="opacity-0 group-hover:opacity-100 rounded p-1 text-xs text-zinc-500 hover:bg-zinc-700 hover:text-rose-400 transition-opacity cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                );
              }}
            </For>
          </Show>
        </div>
      </aside>
    </>
  );
}
