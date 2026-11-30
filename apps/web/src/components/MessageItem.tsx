import { Show, createSignal } from 'solid-js';
import type { Message } from '@assistant/shared';

interface MessageItemProps {
  message: Message;
  isStreaming?: boolean;
  disabled?: boolean;
  onSaveEdit: (id: string, content: string, regenerateAfter: boolean) => Promise<void>;
  onRegenerate: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function MessageItem(props: MessageItemProps) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const [saving, setSaving] = createSignal(false);

  const startEdit = () => {
    setDraft(props.message.content);
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
  };

  const handleSave = async (regenerateAfter: boolean) => {
    const trimmed = draft().trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await props.onSaveEdit(props.message.id, trimmed, regenerateAfter);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const isUser = () => props.message.sender === 'user';

  return (
    <div
      class={`group flex flex-col gap-1.5 rounded-xl border px-4 py-3 transition-colors ${
        isUser()
          ? 'ml-auto max-w-[85%] border-emerald-500/20 bg-emerald-950/30 text-zinc-100'
          : 'mr-auto max-w-[90%] border-zinc-800 bg-zinc-900/70 text-zinc-100'
      }`}
    >
      <div class="flex items-center justify-between gap-4 text-xs text-zinc-400">
        <div class="flex items-center gap-2">
          <span
            class={`font-semibold uppercase tracking-wider text-[11px] ${
              isUser() ? 'text-emerald-400' : 'text-sky-400'
            }`}
          >
            {props.message.sender}
          </span>
          <Show when={props.message.isEdited}>
            <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
              edited
            </span>
          </Show>
          <Show when={props.isStreaming}>
            <span class="inline-flex items-center gap-1 text-[11px] text-sky-400">
              <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
              streaming
            </span>
          </Show>
        </div>

        <Show when={!props.isStreaming && !editing()}>
          <div class="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            <button
              type="button"
              disabled={props.disabled}
              onClick={startEdit}
              class="rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40 cursor-pointer"
            >
              Edit
            </button>
            <Show when={!isUser()}>
              <button
                type="button"
                disabled={props.disabled}
                onClick={() => void props.onRegenerate(props.message.id)}
                class="rounded px-1.5 py-0.5 text-[11px] text-sky-400 hover:bg-zinc-800 hover:text-sky-300 disabled:opacity-40 cursor-pointer"
              >
                Regenerate
              </button>
            </Show>
            <button
              type="button"
              disabled={props.disabled}
              onClick={() => void props.onDelete(props.message.id)}
              class="rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
            >
              Delete
            </button>
          </div>
        </Show>
      </div>

      <Show
        when={editing()}
        fallback={
          <div class="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100">
            {props.message.content}
          </div>
        }
      >
        <div class="flex flex-col gap-2 pt-1">
          <textarea
            value={draft()}
            onInput={(e) => setDraft(e.currentTarget.value)}
            rows={3}
            class="w-full resize-y rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
          />
          <div class="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={saving()}
              onClick={cancelEdit}
              class="rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving() || !draft().trim()}
              onClick={() => void handleSave(false)}
              class="rounded-lg bg-zinc-700 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-600 disabled:opacity-50 cursor-pointer"
            >
              Save
            </button>
            <Show when={isUser()}>
              <button
                type="button"
                disabled={saving() || !draft().trim()}
                onClick={() => void handleSave(true)}
                class="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                Save & Regenerate
              </button>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
