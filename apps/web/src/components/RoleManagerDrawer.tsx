import { For, Show, createSignal } from 'solid-js';
import {
  parseAvatarConfig,
  type BrevityLevel,
  type CreateRoleInput,
  type RoleCard,
  type RoleMode,
  type UpdateRoleInput,
  type VoiceCatalogResponse,
} from '@assistant/shared';

interface RoleManagerDrawerProps {
  isOpen: boolean;
  roles: RoleCard[];
  activeRoleId: string | null;
  voices?: VoiceCatalogResponse;
  onClose: () => void;
  onSelectRole: (roleId: string) => Promise<void>;
  onCreateRole: (input: CreateRoleInput) => Promise<RoleCard>;
  onUpdateRole: (id: string, input: UpdateRoleInput) => Promise<RoleCard>;
  onDeleteRole: (id: string) => Promise<void>;
}

export function RoleManagerDrawer(props: RoleManagerDrawerProps) {
  const [editingId, setEditingId] = createSignal<string | 'new' | null>(null);
  const [name, setName] = createSignal('');
  const [mode, setMode] = createSignal<RoleMode>('assistant');
  const [brevityLevel, setBrevityLevel] = createSignal<BrevityLevel>('concise');
  const [systemPrompt, setSystemPrompt] = createSignal('');
  const [voiceId, setVoiceId] = createSignal('');
  const [avatarEnabled, setAvatarEnabled] = createSignal(false);
  const [avatarCharacterId, setAvatarCharacterId] = createSignal('ake:zhuang-fangyi');
  const [avatarExpressions, setAvatarExpressions] = createSignal(true);
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);

  const openNewForm = () => {
    setEditingId('new');
    setName('');
    setMode('assistant');
    setBrevityLevel('concise');
    setSystemPrompt('');
    setVoiceId('');
    setAvatarEnabled(false);
    setAvatarCharacterId('ake:zhuang-fangyi');
    setAvatarExpressions(true);
    setErrorMsg(null);
  };

  const openEditForm = (role: RoleCard) => {
    setEditingId(role.id);
    setName(role.name);
    setMode(role.mode);
    setBrevityLevel(role.brevityLevel);
    setSystemPrompt(role.systemPrompt);
    setVoiceId(role.voiceId ?? '');
    const parsedAvatar = parseAvatarConfig(role.avatarConfigJson);
    setAvatarEnabled(Boolean(parsedAvatar?.enabled));
    setAvatarCharacterId(parsedAvatar?.characterId ?? 'ake:zhuang-fangyi');
    setAvatarExpressions(parsedAvatar?.enableExpressions !== false);
    setErrorMsg(null);
  };

  const handleModeChange = (nextMode: RoleMode) => {
    setMode(nextMode);
    if (editingId() === 'new') {
      setBrevityLevel(nextMode === 'assistant' ? 'concise' : 'unrestricted');
    }
  };

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    const trimmedName = name().trim();
    if (!trimmedName) {
      setErrorMsg('Role name is required.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const targetId = editingId();
      const normalizedVoice = voiceId().trim() || null;
      const charId = avatarCharacterId().trim() || 'ake:zhuang-fangyi';
      const avatarConfigJson = avatarEnabled()
        ? JSON.stringify({
            enabled: true,
            characterId: charId,
            enableExpressions: avatarExpressions(),
            enableLipSync: true,
          })
        : null;

      if (targetId === 'new') {
        await props.onCreateRole({
          name: trimmedName,
          mode: mode(),
          brevityLevel: brevityLevel(),
          systemPrompt: systemPrompt(),
          voiceId: normalizedVoice,
          avatarConfigJson,
        });
      } else if (targetId) {
        await props.onUpdateRole(targetId, {
          name: trimmedName,
          mode: mode(),
          brevityLevel: brevityLevel(),
          systemPrompt: systemPrompt(),
          voiceId: normalizedVoice,
          avatarConfigJson,
        });
      }
      setEditingId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save role');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    setErrorMsg(null);
    try {
      await props.onDeleteRole(id);
      if (editingId() === id) {
        setEditingId(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete role');
    }
  };

  return (
    <Show when={props.isOpen}>
      <div class="fixed inset-0 z-40 flex justify-end">
        <div class="fixed inset-0 bg-black/60" onClick={() => props.onClose()} />

        <section class="relative z-50 flex h-full w-full max-w-md flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl">
          <header class="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
            <div>
              <h2 class="text-base font-semibold text-zinc-100">Role Manager</h2>
              <p class="text-xs text-zinc-400">
                Switch active role or edit plain-text Role Cards
              </p>
            </div>
            <div class="flex items-center gap-2">
              <button
                type="button"
                onClick={openNewForm}
                class="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 cursor-pointer"
              >
                + New Role
              </button>
              <button
                type="button"
                onClick={() => props.onClose()}
                class="rounded-lg border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 cursor-pointer"
              >
                Close
              </button>
            </div>
          </header>

          <Show when={errorMsg()}>
            {(msg) => (
              <div class="mx-5 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {msg()}
              </div>
            )}
          </Show>

          <div class="flex-1 overflow-y-auto p-5 space-y-4">
            <Show when={editingId() !== null}>
              <form
                onSubmit={(e) => void handleSubmit(e)}
                class="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/70 p-4"
              >
                <div class="flex items-center justify-between">
                  <h3 class="text-sm font-semibold text-zinc-100">
                    {editingId() === 'new' ? 'Create Role Card' : 'Edit Role Card'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    class="text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>

                <div>
                  <label class="block text-xs font-medium text-zinc-400 mb-1">Name</label>
                  <input
                    type="text"
                    value={name()}
                    onInput={(e) => setName(e.currentTarget.value)}
                    placeholder="e.g., Concise Assistant"
                    class="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <div class="grid grid-cols-2 gap-3">
                  <div>
                    <label class="block text-xs font-medium text-zinc-400 mb-1">Mode</label>
                    <select
                      value={mode()}
                      onChange={(e) => handleModeChange(e.currentTarget.value as RoleMode)}
                      class="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                    >
                      <option value="assistant">assistant</option>
                      <option value="rp">rp</option>
                    </select>
                  </div>

                  <div>
                    <label class="block text-xs font-medium text-zinc-400 mb-1">Brevity</label>
                    <select
                      value={brevityLevel()}
                      onChange={(e) => setBrevityLevel(e.currentTarget.value as BrevityLevel)}
                      class="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                    >
                      <option value="concise">concise</option>
                      <option value="balanced">balanced</option>
                      <option value="unrestricted">unrestricted</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label class="block text-xs font-medium text-zinc-400 mb-1">
                    Voice ID (optional)
                  </label>
                  <input
                    type="text"
                    list="role-voice-options"
                    value={voiceId()}
                    onInput={(e) => setVoiceId(e.currentTarget.value)}
                    placeholder="zhuang_fangyi/honorary_medal.wav or af_heart"
                    class="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <datalist id="role-voice-options">
                    <For each={props.voices?.pocketVoices ?? []}>
                      {(v) => <option value={v.id}>{v.label}</option>}
                    </For>
                    <For each={props.voices?.kokoroVoices ?? []}>
                      {(v) => <option value={v.id}>{v.label}</option>}
                    </For>
                  </datalist>
                </div>

                <div class="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                  <label class="flex items-center gap-2 text-xs font-medium text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={avatarEnabled()}
                      onChange={(e) => setAvatarEnabled(e.currentTarget.checked)}
                      class="rounded border-zinc-600 bg-zinc-900 text-emerald-500"
                    />
                    Enable 3D Avatar for this role
                  </label>
                  <Show when={avatarEnabled()}>
                    <div class="space-y-2 pt-1">
                      <div>
                        <label class="block text-[11px] font-medium text-zinc-400 mb-1">
                          Character ID
                        </label>
                        <input
                          type="text"
                          value={avatarCharacterId()}
                          onInput={(e) => setAvatarCharacterId(e.currentTarget.value)}
                          placeholder="ake:zhuang-fangyi"
                          class="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                        />
                      </div>
                      <label class="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={avatarExpressions()}
                          onChange={(e) => setAvatarExpressions(e.currentTarget.checked)}
                          class="rounded border-zinc-600 bg-zinc-900 text-emerald-500"
                        />
                        Allow LLM expression &amp; gesture cues
                      </label>
                    </div>
                  </Show>
                </div>

                <div>
                  <label class="block text-xs font-medium text-zinc-400 mb-1">
                    System Prompt (plain text)
                  </label>
                  <textarea
                    rows={5}
                    value={systemPrompt()}
                    onInput={(e) => setSystemPrompt(e.currentTarget.value)}
                    placeholder="Describe the assistant or character persona..."
                    class="w-full resize-y rounded-lg border border-zinc-700 bg-zinc-950 p-2.5 text-sm text-zinc-100 focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <div class="flex justify-end gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={submitting()}
                    class="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                  >
                    {submitting() ? 'Saving...' : 'Save Role'}
                  </button>
                </div>
              </form>
            </Show>

            <div class="space-y-2.5">
              <For each={props.roles}>
                {(role) => {
                  const isActive = () => role.id === props.activeRoleId;
                  return (
                    <div
                      class={`rounded-xl border p-3.5 transition-colors ${
                        isActive()
                          ? 'border-emerald-500/40 bg-emerald-950/20'
                          : 'border-zinc-800 bg-zinc-900/50'
                      }`}
                    >
                      <div class="flex items-start justify-between gap-2">
                        <div>
                          <div class="flex items-center gap-2">
                            <span class="text-sm font-semibold text-zinc-100">{role.name}</span>
                            <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] uppercase text-zinc-300">
                              {role.mode}
                            </span>
                            <span class="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                              {role.brevityLevel}
                            </span>
                          </div>
                          <p class="mt-1.5 line-clamp-3 text-xs text-zinc-400 whitespace-pre-wrap">
                            {role.systemPrompt || '(No system prompt)'}
                          </p>
                        </div>
                      </div>

                      <div class="mt-3 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={isActive()}
                          onClick={() => void props.onSelectRole(role.id)}
                          class={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                            isActive()
                              ? 'bg-emerald-500/20 text-emerald-300 cursor-default'
                              : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                          }`}
                        >
                          {isActive() ? 'Active Role' : 'Use Role'}
                        </button>

                        <div class="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditForm(role)}
                            class="rounded-lg px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(role.id)}
                            class="rounded-lg px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 cursor-pointer"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </div>
        </section>
      </div>
    </Show>
  );
}
