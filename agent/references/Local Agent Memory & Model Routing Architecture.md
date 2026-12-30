# **Local Agent Memory & Model Routing Architecture**

Design notes for running a multi-model local voice and reasoning agent within 24 GB VRAM and 64 GB system RAM without locking up or crashing the host system.

## **1\. Dynamic Model Routing**

Route every model request through a single proxy that owns process lifecycles instead of letting the agent spawn or talk to separate servers directly:

> * **llama-swap (recommended for mixed model types):** Exposes one OpenAI-compatible /v1 endpoint and starts, health-checks, and stops separate backend processes on demand (llama-server, Strata, TTS, STT, or vision) with idle TTL unloads.  
> * **llama-server router mode (GGUF-only alternative):** Pass \--models-preset models.ini (or \--models-dir) and call POST /models/load and POST /models/unload when all models run under llama.cpp.

## **2\. Budget-Aware Admission Control**

Before asking the router to load a model, run a pre-flight memory check instead of relying on fixed model-count limits:

> 1. Estimate footprint: $VRAM\approx (parameters\times bytes\_per\_parameter)+KV\_cache+overhead$. Rough weight multipliers: 0.83 for Q6\_K, 0.73 for Q5\_K\_M, 0.64 for Q4\_K\_M, and 0.53 for Q3\_K\_S.  
> 2. Reserve fixed headroom: Subtract 1.5 to 2 GB VRAM for Wayland/compositor buffers and 8 to 12 GB system RAM for OS and agent state from live free memory (nvidia-smi and /proc/meminfo MemAvailable).  
> 3. Evict LRU by bytes, not count: Track last\_used timestamps per loaded model and unload least-recently-used idle models until the requested model fits, or fall back to CPU-only (ngl=0) for lightweight sidecar models.  
> 4. Quantize KV cache first: Use Q8 KV cache to roughly halve VRAM usage during long agent tool loops before dropping weight precision.

## **3\. Hard OS Guardrails (systemd Slice)**

Isolate all model runners inside a dedicated cgroup slice (/etc/systemd/system/ai-models.slice) and enable systemd-oomd with swap (sudo systemctl enable \--now systemd-oomd) so memory spikes kill only model processes rather than the desktop or agent orchestrator:  
`[Slice]`  
`MemoryHigh=46G`  
`MemoryMax=52G`  
`ManagedOOMMemoryPressure=kill`  
`ManagedOOMMemoryPressureLimit=50%`  
`ManagedOOMMemoryPressureDurationSec=20s`

> * **MemoryHigh (46G):** Throttles model processes and pushes aggressive page reclaim before hitting hard limits.  
> * **MemoryMax (52G):** Contains kernel OOM kills inside ai-models.slice on a 64 GB host.

## **4\. Where Strata Fits**

> * **Use Strata for Qwen4-35B-A3B:** Keeps dense layers, KV cache, and a hot cache of active MoE experts inside a capped VRAM budget, holds the full expert pool in page-locked system RAM, and streams the n-gram (engram) lookup table from SSD.  
> * **Keep orchestration separate:** Strata is an MoE inference engine, not a supervisor for Kokoro, STT, or a 3D avatar. Keep llama-swap or a small supervisor daemon in charge of priority-based start/stop decisions.

## **5\. Low-VRAM Experimental Qwen4 Builds**

> * **Sweet spot (UD-IQ3\_XXS):** About 17.2 GB trunk plus the 11.52 GB IQ4\_NL engram table on SSD/RAM. Keeps 92.8% top-1 token agreement with BF16 and edges out UD-IQ3\_S on MMLU-Pro and IFEval while leaving VRAM headroom.  
> * **Ultra-tight fallback (UD-IQ2\_M or ISTA IQ2\_S):** Roughly 13.4 to 15.1 GB trunk (91.2% top-1 agreement on UD-IQ2\_M). On UD-IQ2\_XXS or 1-bit builds, set min\_p=0.01 and presence\_penalty=1.5 to curb repetition loops.  
> * **Raw llama-server fallback:** Pass \-ot per\_layer\_token\_embd=CPU (plus \--ple \<table-file\> for ISTA builds) so the n-gram table stays off VRAM.

## **6\. Model Lineup & Eviction Priority**

| Tier | Component | Recommended Pick | Placement | Eviction Rule |
| :---- | :---- | :---- | :---- | :---- |
| 0 (Never dies) | Voice output (TTS) | Kokoro (emotion steering planned later) | CPU | Always resident |
| 0 (Never dies) | Speech-to-text (STT) | Parakeet TDT 0.6B v3 (int8 via sherpa-onnx / parakeet.cpp) | CPU (\~640 MB, 10 to 17x realtime) | Always resident |
| 1 (Core / Revive) | Ultra-light router LLM | Qwen3.5 4B (Q4\_K\_M, \~3.3 to 4.0 GB) | GPU (CPU fallback) | Survives evictions; revives first after OOM |
| 2 (On-demand heavy) | Main reasoning LLM | Qwen4-35B-A3B UD-IQ3\_XXS via Strata | Hybrid VRAM \+ pinned RAM \+ SSD | Unloads after idle TTL or memory pressure |
| 3 (Kill first) | 3D avatar | Separate browser or overlay process | GPU | Terminated first whenever Tier 2 spins up |

> * **Parakeet TDT 0.6B v3 rationale:** Beats Whisper Large v3 Turbo on English accuracy (7.03% vs. 8.68% WER on the Open ASR Leaderboard as of November 2026\) at \~640 MB on CPU and avoids pause hallucinations across English and 24 other European languages.  
> * **Router LLM rationale:** Qwen3.5 4B (MMLU-Pro 79.1, 256K context) handles basic queries and escalation decisions, fitting on CPU during transitions. Gemma 4 E2B (\~3 GB VRAM) is the main alternative if native image/audio input is needed inside the router.  
> * **Clean avatar teardown:** Isolate the avatar in its own sub-cgroup (ai-avatar.scope) with OOMScoreAdjust=800, send graceful SIGTERM before Strata allocates VRAM for Qwen4, and relaunch it once Qwen4 hits its idle TTL.