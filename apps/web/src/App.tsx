import { createSignal } from 'solid-js';
import type { PipelineStatus } from '@assistant/shared';

export function App() {
  const [status] = createSignal<PipelineStatus>('idle');

  return (
    <main class="min-h-screen flex items-center justify-center p-6">
      <div class="w-full max-w-xl rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6 shadow-xl">
        <div class="flex items-center justify-between gap-4">
          <div>
            <h1 class="text-xl font-semibold tracking-tight text-zinc-100">
              Local Voice Assistant
            </h1>
            <p class="mt-1 text-sm text-zinc-400">
              Phase 1 scaffolding shell — SolidJS 2.0 + Tailwind CSS
            </p>
          </div>
          <span class="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
            <span class="h-2 w-2 rounded-full bg-emerald-400" />
            Status: {status()}
          </span>
        </div>
      </div>
    </main>
  );
}

export default App;
