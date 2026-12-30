import asyncio
from collections.abc import AsyncIterator
import gc
import logging
import os
from pathlib import Path
import threading
from typing import Any

from app.audio import float_samples_to_pcm_s16le, split_sentences, trim_edge_silence_pcm
from app.providers.base import ProviderUnavailableError, TTSChunk, TTSProvider

logger = logging.getLogger(__name__)

KOKORO_HF_REPO = "hexgrad/Kokoro-82M"
KOKORO_SAMPLE_RATE = 24000
KOKORO_DEFAULT_VOICE = "af_heart"

# All 54 built-in Kokoro voices: (voice_id, display_name, gender, lang_code)
KOKORO_VOICES: tuple[tuple[str, str, str, str], ...] = (
    # American English female
    ("af_alloy", "Alloy", "female", "en"),
    ("af_aoede", "Aoede", "female", "en"),
    ("af_bella", "Bella", "female", "en"),
    ("af_heart", "Heart", "female", "en"),
    ("af_jessica", "Jessica", "female", "en"),
    ("af_kore", "Kore", "female", "en"),
    ("af_nicole", "Nicole", "female", "en"),
    ("af_nova", "Nova", "female", "en"),
    ("af_river", "River", "female", "en"),
    ("af_sarah", "Sarah", "female", "en"),
    ("af_sky", "Sky", "female", "en"),
    # American English male
    ("am_adam", "Adam", "male", "en"),
    ("am_echo", "Echo", "male", "en"),
    ("am_eric", "Eric", "male", "en"),
    ("am_fenrir", "Fenrir", "male", "en"),
    ("am_liam", "Liam", "male", "en"),
    ("am_michael", "Michael", "male", "en"),
    ("am_onyx", "Onyx", "male", "en"),
    ("am_puck", "Puck", "male", "en"),
    ("am_santa", "Santa", "male", "en"),
    # British English female
    ("bf_alice", "Alice", "female", "en"),
    ("bf_emma", "Emma", "female", "en"),
    ("bf_isabella", "Isabella", "female", "en"),
    ("bf_lily", "Lily", "female", "en"),
    # British English male
    ("bm_daniel", "Daniel", "male", "en"),
    ("bm_fable", "Fable", "male", "en"),
    ("bm_george", "George", "male", "en"),
    ("bm_lewis", "Lewis", "male", "en"),
    # Spanish
    ("ef_dora", "Dora", "female", "es"),
    ("em_alex", "Alex", "male", "es"),
    ("em_santa", "Santa", "male", "es"),
    # French
    ("ff_siwis", "Siwis", "female", "fr"),
    # Hindi
    ("hf_alpha", "Alpha", "female", "hi"),
    ("hf_beta", "Beta", "female", "hi"),
    ("hm_omega", "Omega", "male", "hi"),
    ("hm_psi", "Psi", "male", "hi"),
    # Italian
    ("if_sara", "Sara", "female", "it"),
    ("im_nicola", "Nicola", "male", "it"),
    # Japanese
    ("jf_alpha", "Alpha", "female", "ja"),
    ("jf_gongitsune", "Gongitsune", "female", "ja"),
    ("jf_nezumi", "Nezumi", "female", "ja"),
    ("jf_tebukuro", "Tebukuro", "female", "ja"),
    ("jm_kumo", "Kumo", "male", "ja"),
    # Portuguese
    ("pf_dora", "Dora", "female", "pt"),
    ("pm_alex", "Alex", "male", "pt"),
    ("pm_santa", "Santa", "male", "pt"),
    # Chinese female
    ("zf_xiaobei", "Xiaobei", "female", "zh"),
    ("zf_xiaoni", "Xiaoni", "female", "zh"),
    ("zf_xiaoxiao", "Xiaoxiao", "female", "zh"),
    ("zf_xiaoyi", "Xiaoyi", "female", "zh"),
    # Chinese male
    ("zm_yunjian", "Yunjian", "male", "zh"),
    ("zm_yunxi", "Yunxi", "male", "zh"),
    ("zm_yunxia", "Yunxia", "male", "zh"),
    ("zm_yunyang", "Yunyang", "male", "zh"),
)

_VOICE_PREFIXES = (
    "af_", "am_", "bf_", "bm_", "ef_", "em_", "ff_",
    "hf_", "hm_", "if_", "im_", "jf_", "jm_", "pf_",
    "pm_", "zf_", "zm_",
)

LANG_CODE_MAP: dict[str, str] = {
    "en": "a",
    "es": "e",
    "fr": "f",
    "hi": "h",
    "it": "i",
    "pt": "p",
    "ja": "j",
    "zh": "z",
}


def list_custom_kokoro_voices(kokoro_voices_dir: str | Path) -> list[tuple[str, str, str, str]]:
    """Discover custom ``*.pt`` Kokoro voicepacks in *kokoro_voices_dir*."""
    voices_dir = Path(kokoro_voices_dir)
    if not voices_dir.is_dir():
        return []

    builtin_ids = {vid for vid, *_ in KOKORO_VOICES}
    found: list[tuple[str, str, str, str]] = []
    for pt_path in sorted(voices_dir.glob("*.pt")):
        voice_id = pt_path.stem
        if voice_id in builtin_ids:
            continue
        display_name = voice_id
        for prefix in _VOICE_PREFIXES:
            if display_name.startswith(prefix):
                display_name = display_name[len(prefix) :]
                break
        display_name = f"{display_name.replace('_', ' ').title()} (Custom)"
        gender = "male" if len(voice_id) > 2 and voice_id[1] == "m" and voice_id[2] == "_" else "female"
        found.append((voice_id, display_name, gender, "en"))
    return found


def _chunk_to_float_list(chunk: Any) -> list[float]:
    if hasattr(chunk, "detach"):
        chunk = chunk.detach().cpu()
    if hasattr(chunk, "float"):
        chunk = chunk.float()
    if hasattr(chunk, "numpy"):
        chunk = chunk.numpy()
    if hasattr(chunk, "reshape"):
        chunk = chunk.reshape(-1)
    if hasattr(chunk, "tolist"):
        vals = chunk.tolist()
        return vals if isinstance(vals, list) else [float(vals)]
    return [float(v) for v in chunk]


class KokoroTTSProvider(TTSProvider):
    """Kokoro-82M TTS provider supporting preset voices, comma blending, and custom .pt packs."""

    def __init__(
        self,
        model_id: str = KOKORO_HF_REPO,
        device: str = "cpu",
        sample_rate: int = KOKORO_SAMPLE_RATE,
        default_voice: str = KOKORO_DEFAULT_VOICE,
        kokoro_voices_dir: str = "../../data/kokoro_voices",
        language: str = "en",
    ) -> None:
        self.name = "kokoro"
        self.model_id = model_id or KOKORO_HF_REPO
        self.device = device or "cpu"
        self.sample_rate = sample_rate
        self.default_voice = default_voice or KOKORO_DEFAULT_VOICE
        self.kokoro_voices_dir = kokoro_voices_dir
        self.language = language or "en"
        self._model: Any = None
        self._torch: Any = None
        self._pipelines: dict[str, Any] = {}
        self._custom_voice_cache: dict[str, Any] = {}
        self._lock = threading.Lock()

    @property
    def model(self) -> str:
        return self.model_id

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def descriptor_extra(self) -> dict[str, object]:
        return {
            "default_voice": self.default_voice,
            "custom_voice_count": len(list_custom_kokoro_voices(self.kokoro_voices_dir)),
        }

    def unload(self) -> None:
        with self._lock:
            torch_mod = self._torch
            had_model = self._model is not None
            self._model = None
            self._torch = None
            self._pipelines.clear()
            self._custom_voice_cache.clear()
        if had_model:
            gc.collect()
            if (
                self.device != "cpu"
                and torch_mod is not None
                and hasattr(torch_mod, "cuda")
                and torch_mod.cuda.is_available()
            ):
                torch_mod.cuda.empty_cache()

    def _ensure_model(self) -> tuple[Any, Any]:
        if self._model is not None and self._torch is not None:
            return self._model, self._torch

        with self._lock:
            if self._model is not None and self._torch is not None:
                return self._model, self._torch

            try:
                import torch
                from kokoro import KModel
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "Kokoro TTS requires 'kokoro', 'misaki[en]', and 'torch'. "
                    "Install with: uv sync --extra ml"
                ) from exc

            model = KModel(repo_id=self.model_id).to(self.device).eval()
            self._torch = torch
            self._model = model
            return self._model, self._torch

    def _get_pipeline(self, lang_code: str) -> Any:
        kokoro_lang = LANG_CODE_MAP.get(lang_code, "a")
        if kokoro_lang not in self._pipelines:
            try:
                from kokoro import KPipeline
            except ImportError as exc:
                raise ProviderUnavailableError(
                    "Kokoro TTS requires 'kokoro' and 'misaki[en]'. Install with: uv sync --extra ml"
                ) from exc
            self._pipelines[kokoro_lang] = KPipeline(
                lang_code=kokoro_lang,
                repo_id=self.model_id,
                model=self._model,
            )
        return self._pipelines[kokoro_lang]

    def _resolve_voice_arg(self, voice_id: str | None) -> Any:
        voice_name = (voice_id if voice_id is not None else self.default_voice).strip()
        if not voice_name or voice_name == "default":
            return KOKORO_DEFAULT_VOICE

        # Native comma-blending (e.g. "af_bella,af_jessica") is handled by KPipeline.
        if "," in voice_name:
            return voice_name

        custom_path = Path(self.kokoro_voices_dir) / f"{voice_name}.pt"
        if custom_path.is_file():
            mtime_key = f"{voice_name}:{custom_path.stat().st_mtime_ns}"
            if mtime_key not in self._custom_voice_cache:
                torch_mod = self._torch
                if torch_mod is None:
                    import torch as torch_mod
                self._custom_voice_cache[mtime_key] = torch_mod.load(
                    str(custom_path),
                    map_location="cpu",
                    weights_only=True,
                )
            return self._custom_voice_cache[mtime_key]

        return voice_name

    def _synthesize_sentence_sync(self, sentence: str, voice_id: str | None) -> bytes:
        _model, torch_mod = self._ensure_model()

        with self._lock:
            prev_threads: int | None = None
            if self.device == "cpu" and hasattr(torch_mod, "get_num_threads"):
                prev_threads = torch_mod.get_num_threads()
                target_threads = max(4, (os.cpu_count() or 4) // 2)
                torch_mod.set_num_threads(target_threads)

            try:
                pipeline = self._get_pipeline(self.language)
                voice_arg = self._resolve_voice_arg(voice_id)
                samples: list[float] = []
                with torch_mod.inference_mode():
                    for result in pipeline(sentence, voice=voice_arg, speed=1.0):
                        audio = getattr(result, "audio", None)
                        if audio is not None:
                            samples.extend(_chunk_to_float_list(audio))
            finally:
                if prev_threads is not None:
                    torch_mod.set_num_threads(prev_threads)

        if not samples:
            return b""

        raw_pcm = float_samples_to_pcm_s16le(samples)
        return trim_edge_silence_pcm(raw_pcm, sample_rate=self.sample_rate)

    async def synthesize_stream(
        self,
        text: str,
        voice_id: str | None = None,
    ) -> AsyncIterator[TTSChunk]:
        sentences = split_sentences(text)
        for seq, sentence in enumerate(sentences):
            pcm_bytes = await asyncio.to_thread(
                self._synthesize_sentence_sync,
                sentence,
                voice_id,
            )
            yield TTSChunk(
                audio_bytes=pcm_bytes,
                sample_rate=self.sample_rate,
                sentence=sentence,
                seq=seq,
            )
