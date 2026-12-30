# Phase 1.5 Track 1A — CPU Audio Stack & Zhuang Fangyi Voice Kit

- **Status:** Done
- **Parent:** [phase-1.5-enhanced-poc.md](phase-1.5-enhanced-poc.md)

## Goal
Add fast CPU-only TTS/STT providers directly to `services/inference` (`pocket-tts`, `kokoro`, `parakeet`), add runtime provider hot-swap/unload/voice-catalog endpoints, and curate/master Zhuang Fangyi's voice reference kit under `data/voices/zhuang_fangyi/`.

## Scope & Non-Goals
- **In scope:** `services/inference/**`, `data/voices/zhuang_fangyi/**`, this tracker.
- **Out of scope:** `apps/server`, `apps/web`, `packages/shared`, `gacha-models`, Voicebox HTTP proxy.

## Checklist
- [x] Curate & master Zhuang Fangyi voice kit in `data/voices/zhuang_fangyi/` (`honorary_medal.wav`, `onboarding_tianshi.wav`, `drop_in_ocean_calm.wav`, `proper_ceremony_warm.wav`, `cup_of_tea_short.wav`, `voices.json`).
- [x] Add `trim_edge_silence_pcm`, `resample_pcm_float32`, and `split_quiet_windows` to `services/inference/app/audio.py`.
- [x] Add `is_loaded` and `unload()` to `VADProvider`, `STTProvider`, `TTSProvider` and implement on existing providers (`silero_vad.py`, `faster_whisper_stt.py`, `omnivoice_tts.py`).
- [x] Implement `PocketTTSProvider` (`services/inference/app/providers/pocket_tts.py`) with decode presets (`1`/`4`/`8`), `.safetensors` voice-state caching, voice path resolution, and true streaming + `stop_event` cancellation.
- [x] Implement `KokoroTTSProvider` (`services/inference/app/providers/kokoro_tts.py`) with preset voices, comma blending, custom `.pt` packs, edge silence trimming, and CPU thread management.
- [x] Implement `ParakeetONNXSTTProvider` (`services/inference/app/providers/parakeet_stt.py`) with int8 ONNX CPU inference and quiet-window splitting (>60s).
- [x] Update `pyproject.toml`, `app/config.py`, `app/providers/registry.py`, and `app/main.py` (`GET /health` extended, `GET /voices`, `POST /providers/configure`, `POST /providers/unload`).
- [x] Add offline unit & ASGI endpoint tests in `services/inference/tests/` and verify with `uv run --no-sync python -m unittest discover -s tests -v`.
- [x] Run `uv sync --extra ml` (synced outside sandbox by coordinator; installed `pocket-tts==4.0.1`, `kokoro==0.9.4`, `misaki==0.9.4`, `en-core-web-sm==3.8.0`, `onnx-asr==0.13.0`).

## Decisions & Notes
- **Voice kit mastering:** All 3 preview WAVs (`slice_vocals_40.60_49.30.wav`, `slice_vocals_104.60_113.00.wav`, `slice_vocals_7.50_11.00.wav`) were already mono 48kHz 16-bit PCM, so `ffmpeg` used `highpass=f=85,afftdn=nf=-30:tn=1,loudnorm=I=-16:TP=-1.5:LRA=11` (`-ar 48000 -ac 1 -c:a pcm_s16le`). Measured durations: `honorary_medal.wav` `11.8s`, `onboarding_tianshi.wav` `19.9s`, `drop_in_ocean_calm.wav` `8.7s`, `proper_ceremony_warm.wav` `8.4s`, `cup_of_tea_short.wav` `3.5s`.
- **Quiet-boundary splitter:** Implemented `split_quiet_windows` directly in `app/audio.py` (supports both NumPy vectorized path and pure-Python fallback) rather than porting Voicebox's broken `quiet_cut_bounds` import.
- **CPU thread isolation:** `SileroVADProvider` saves/restores `torch.get_num_threads()` around CPU init and inference under `self._lock` (instead of permanently clamping to 1). `KokoroTTSProvider` temporarily bumps CPU threads to `max(4, (os.cpu_count() or 4) // 2)` and restores in `finally`.
- **Provider hot-swap:** `ProviderManager` validates provider names and `tts_pocket_decode_steps` before unloading anything; unchanged slots stay warm, and hot-updating `tts_default_voice` / `vad_threshold` / `stt_language` mutates in place without unloading the model. `POST /providers/configure` accepts both `snake_case` and `camelCase` keys via Pydantic `AliasChoices`.
- **Voice catalog:** `GET /voices` scans `voices_dir` manifests + loose WAVs, appends PocketTTS built-ins (`alba`, `marius`, `javert`, `cosette`, `jean`, `fantine`), and returns 54 Kokoro built-ins plus any custom `.pt` files in `kokoro_voices_dir`.
- **Test gotcha caught:** Initial `PocketTTSProvider` cancel test yielded all mock chunks synchronously before `aclose()` ran, so `stop_seen` stayed false; added realistic 10ms per-frame delay in the mock generator to verify `stop_event` aborts active streaming mid-utterance.
- **2026-12-29 `VAD_ERROR: ECONNRESET` hardening:** Switched CPU `SileroVADProvider` to `load_silero_vad(onnx=True)` (isolated single-threaded `onnxruntime` session; removed per-request global `torch.set_num_threads()` mutation and TorchScript JIT on CPU, keeping JIT fallback), added one-shot `Connection: close` retry + structured error logging on transient socket resets in `HttpInferenceProvider`, increased `uvicorn --timeout-keep-alive 65` in `start.sh`, and isolated `test_registry_builds_real_and_stub_providers` with `InferenceSettings(_env_file=None)`.

## Verification
- `ffmpeg` mastering + WAV header verification: all 5 files under `data/voices/zhuang_fangyi/` are mono, 16-bit s16le, 48kHz with matching `voices.json`.
- `cd services/inference && uv run --no-sync python -m unittest discover -s tests -v` → **`Ran 24 tests in 0.446s — OK`**.
- `GET /voices` smoke check against live `data/voices/zhuang_fangyi/` → `status: 200`, `11` `pocketVoices` (5 Zhuang Fangyi + 6 built-in), `54` `kokoroVoices`.
- `cd services/inference && uv sync --extra ml` (run outside sandbox) → exit 0 (`pocket-tts==4.0.1`, `kokoro==0.9.4`, `misaki==0.9.4`, `en-core-web-sm==3.8.0`, `onnx-asr==0.13.0` installed cleanly with zero conflicts).
- `HF_HUB_OFFLINE=1 uv run --no-sync python ...` smoke test → `PocketTTS OK: chunks=8 bytes=72960 sr=24000 ttfa=5.03s total=5.42s cloning=True`; `Kokoro OK: bytes=43698 sr=24000 total=4.00s`; `onnx_asr OK: version=0.13.0`.
