import { readFileSync } from 'node:fs';
import type { HardwareStats } from '@assistant/shared';

const NVIDIA_SMI_TIMEOUT_MS = 2000;

const UNAVAILABLE_GPU: HardwareStats['gpu'] = {
  available: false,
  name: null,
  vramTotalMb: 0,
  vramUsedMb: 0,
  vramFreeMb: 0,
};

function parseNvidiaSmiCsv(output: string): HardwareStats['gpu'] {
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return { ...UNAVAILABLE_GPU };

  const parts = firstLine.split(',').map((part) => part.trim());
  if (parts.length < 4) return { ...UNAVAILABLE_GPU };

  const name = parts[0] || null;
  const vramTotalMb = Number.parseFloat(parts[1] ?? '');
  const vramUsedMb = Number.parseFloat(parts[2] ?? '');
  const vramFreeMb = Number.parseFloat(parts[3] ?? '');

  if (
    !Number.isFinite(vramTotalMb) ||
    !Number.isFinite(vramUsedMb) ||
    !Number.isFinite(vramFreeMb)
  ) {
    return { ...UNAVAILABLE_GPU };
  }

  return {
    available: true,
    name,
    vramTotalMb: Math.round(vramTotalMb),
    vramUsedMb: Math.round(vramUsedMb),
    vramFreeMb: Math.round(vramFreeMb),
  };
}

async function readGpuStats(): Promise<HardwareStats['gpu']> {
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  try {
    proc = Bun.spawn(
      [
        'nvidia-smi',
        '--query-gpu=name,memory.total,memory.used,memory.free',
        '--format=csv,noheader,nounits',
      ],
      { stdout: 'pipe', stderr: 'ignore' },
    );

    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          proc?.kill('SIGKILL');
        } catch {
          // Process may have already exited.
        }
        reject(new Error('nvidia-smi timed out'));
      }, NVIDIA_SMI_TIMEOUT_MS);
    });

    const exitCode = await Promise.race([proc.exited, timeoutPromise]);
    if (exitCode !== 0 || !proc.stdout || typeof proc.stdout === 'number') {
      return { ...UNAVAILABLE_GPU };
    }

    const stdoutText = await Promise.race([
      new Response(proc.stdout).text(),
      timeoutPromise,
    ]);
    if (timedOut) return { ...UNAVAILABLE_GPU };
    return parseNvidiaSmiCsv(stdoutText);
  } catch {
    return { ...UNAVAILABLE_GPU };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function readRamStats(): HardwareStats['ram'] {
  try {
    const content = readFileSync('/proc/meminfo', 'utf8');
    let totalKb = 0;
    let availableKb = 0;

    for (const line of content.split(/\r?\n/)) {
      if (line.startsWith('MemTotal:')) {
        const match = /(\d+)/.exec(line);
        if (match?.[1]) totalKb = Number.parseInt(match[1], 10);
      } else if (line.startsWith('MemAvailable:')) {
        const match = /(\d+)/.exec(line);
        if (match?.[1]) availableKb = Number.parseInt(match[1], 10);
      }
    }

    if (!Number.isFinite(totalKb) || totalKb <= 0) {
      return { totalMb: 0, availableMb: 0, usedMb: 0 };
    }

    const totalMb = Math.round(totalKb / 1024);
    const availableMb = Math.round(Math.max(0, availableKb) / 1024);
    const usedMb = Math.max(0, totalMb - availableMb);
    return { totalMb, availableMb, usedMb };
  } catch {
    return { totalMb: 0, availableMb: 0, usedMb: 0 };
  }
}

/**
 * Samples live GPU VRAM via `nvidia-smi` and host RAM via `/proc/meminfo`.
 * Gracefully degrades on systems without NVIDIA GPUs or Linux procfs.
 */
export async function readHardwareStats(): Promise<HardwareStats> {
  const [gpu, ram] = await Promise.all([readGpuStats(), Promise.resolve(readRamStats())]);
  return {
    gpu,
    ram,
    sampledAt: Date.now(),
  };
}
