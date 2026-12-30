"""Pure-Python audio conversion, WAV framing, and sentence-splitting utilities."""

from array import array
import io
import math
import re
import sys
from typing import Any
import wave

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?…])\s+")


def is_wav_bytes(data: bytes) -> bool:
    """Return True if *data* begins with a standard RIFF/WAVE header."""
    return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE"


def decode_audio_to_pcm_s16le(
    data: bytes,
    default_sample_rate: int = 16000,
) -> tuple[bytes, int]:
    """Decode WAV or raw s16le PCM bytes into ``(pcm_s16le_bytes, sample_rate)``.

    Multi-channel WAV input is downmixed to mono by averaging channels.
    """
    if not data:
        raise ValueError("Audio payload must not be empty.")

    if not is_wav_bytes(data):
        if len(data) % 2 != 0:
            raise ValueError("Raw s16le PCM payload must have an even byte length.")
        return data, default_sample_rate

    try:
        with wave.open(io.BytesIO(data), "rb") as wf:
            channels = wf.getnchannels()
            sample_width = wf.getsampwidth()
            sample_rate = wf.getframerate()
            frames = wf.readframes(wf.getnframes())
    except wave.Error as exc:
        raise ValueError(f"Invalid WAV audio payload: {exc}") from exc

    if sample_width != 2:
        raise ValueError(
            f"Unsupported WAV sample width: {sample_width * 8}-bit (expected 16-bit PCM)."
        )
    if channels < 1:
        raise ValueError("WAV audio must contain at least 1 channel.")
    if channels == 1:
        return frames, sample_rate

    samples = array("h")
    samples.frombytes(frames)
    if sys.byteorder != "little":
        samples.byteswap()

    mono = array("h")
    total = len(samples)
    for idx in range(0, total - (total % channels), channels):
        avg = sum(samples[idx : idx + channels]) // channels
        mono.append(avg)

    if sys.byteorder != "little":
        mono.byteswap()
    return mono.tobytes(), sample_rate


def pcm_s16le_to_float_list(pcm_bytes: bytes) -> list[float]:
    """Convert 16-bit signed little-endian PCM bytes to normalized floats in [-1.0, 1.0]."""
    if len(pcm_bytes) % 2 != 0:
        raise ValueError("PCM s16le payload must have an even byte length.")
    samples = array("h")
    samples.frombytes(pcm_bytes)
    if sys.byteorder != "little":
        samples.byteswap()
    return [s / 32768.0 for s in samples]


def float_samples_to_pcm_s16le(samples: object) -> bytes:
    """Convert an iterable/sequence of floats in [-1.0, 1.0] to 16-bit s16le PCM bytes."""
    out = array("h")
    for val in samples:  # type: ignore[union-attr]
        fval = float(val)
        if fval > 1.0:
            fval = 1.0
        elif fval < -1.0:
            fval = -1.0
        out.append(int(round(fval * 32767.0)))
    if sys.byteorder != "little":
        out.byteswap()
    return out.tobytes()


def pcm_s16le_to_wav(
    pcm_bytes: bytes,
    sample_rate: int = 24000,
    channels: int = 1,
) -> bytes:
    """Wrap 16-bit s16le PCM bytes in a standard RIFF/WAVE header."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


def split_sentences(text: str) -> list[str]:
    """Split text into trimmed, non-empty sentences for low-latency streaming TTS."""
    cleaned = " ".join(text.strip().split())
    if not cleaned:
        return []
    parts = _SENTENCE_SPLIT_RE.split(cleaned)
    return [part.strip() for part in parts if part.strip()]


def trim_edge_silence_pcm(
    pcm_bytes: bytes,
    sample_rate: int,
    threshold_db: float = -42.0,
    pad_ms: int = 60,
) -> bytes:
    """Trim leading and trailing silence from mono s16le PCM without cutting internal pauses."""
    if sample_rate <= 0:
        raise ValueError("sample_rate must be positive.")
    if len(pcm_bytes) % 2 != 0:
        raise ValueError("PCM s16le payload must have an even byte length.")
    if not pcm_bytes:
        return b""

    samples = array("h")
    samples.frombytes(pcm_bytes)
    if sys.byteorder != "little":
        samples.byteswap()

    total = len(samples)
    if total == 0:
        return b""

    threshold = 32768.0 * (10.0 ** (threshold_db / 20.0))
    first = -1
    for idx in range(total):
        if abs(samples[idx]) >= threshold:
            first = idx
            break

    if first == -1:
        return b""

    last = total - 1
    for idx in range(total - 1, first - 1, -1):
        if abs(samples[idx]) >= threshold:
            last = idx
            break

    pad_samples = max(0, int(round(sample_rate * pad_ms / 1000.0)))
    start = max(0, first - pad_samples)
    end = min(total, last + 1 + pad_samples)

    trimmed = samples[start:end]
    if sys.byteorder != "little":
        trimmed.byteswap()
    return trimmed.tobytes()


def resample_pcm_float32(samples: Any, src_sr: int, dst_sr: int) -> Any:
    """Linearly resample 1-D float PCM samples from *src_sr* to *dst_sr*.

    Returns a contiguous ``float32`` NumPy array when NumPy is available, or a
    plain ``list[float]`` fallback in pure-stdlib environments.
    """
    if src_sr <= 0 or dst_sr <= 0:
        raise ValueError("Sample rates must be positive.")

    try:
        import numpy as np
    except ImportError:
        seq = [float(v) for v in samples]
        if not seq or src_sr == dst_sr:
            return seq
        out_len = max(1, int(round(len(seq) * (dst_sr / src_sr))))
        if len(seq) == 1:
            return [seq[0]] * out_len
        ratio = src_sr / dst_sr
        max_idx = len(seq) - 1
        out: list[float] = []
        for i in range(out_len):
            pos = i * ratio
            if pos >= max_idx:
                out.append(seq[max_idx])
            else:
                lo = int(math.floor(pos))
                frac = pos - lo
                out.append(seq[lo] * (1.0 - frac) + seq[lo + 1] * frac)
        return out

    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0 or src_sr == dst_sr:
        return np.ascontiguousarray(arr, dtype=np.float32)

    out_len = max(1, int(round(arr.size * (dst_sr / src_sr))))
    if arr.size == 1:
        return np.full(out_len, arr[0], dtype=np.float32)

    src_pos = np.arange(out_len, dtype=np.float64) * (src_sr / dst_sr)
    src_pos = np.clip(src_pos, 0.0, float(arr.size - 1))
    src_indices = np.arange(arr.size, dtype=np.float64)
    resampled = np.interp(src_pos, src_indices, arr)
    return np.ascontiguousarray(resampled, dtype=np.float32)


def _find_quietest_boundary(
    samples: Any,
    lo: int,
    hi: int,
    frame_len: int,
) -> int:
    """Return sample index of the quietest frame center inside ``[lo, hi]``."""
    span = hi - lo
    if span <= 0:
        return lo
    effective_frame = max(1, min(frame_len, span))
    num_frames = span // effective_frame
    if num_frames <= 1:
        return (lo + hi) // 2

    trimmed_end = lo + num_frames * effective_frame
    # Fast vectorized path when samples supports NumPy-like reshape/mean.
    if hasattr(samples, "shape") and hasattr(samples, "dtype"):
        import numpy as np

        region = np.asarray(samples[lo:trimmed_end], dtype=np.float32)
        frames = region.reshape(num_frames, effective_frame)
        energies = np.mean(frames * frames, axis=1)
        min_idx = int(np.argmin(energies))
        return lo + min_idx * effective_frame + effective_frame // 2

    best_idx = 0
    best_energy = math.inf
    for idx in range(num_frames):
        f_start = lo + idx * effective_frame
        f_end = f_start + effective_frame
        total_sq = 0.0
        for s in samples[f_start:f_end]:
            val = float(s)
            total_sq += val * val
        energy = total_sq / effective_frame
        if energy < best_energy:
            best_energy = energy
            best_idx = idx
    return lo + best_idx * effective_frame + effective_frame // 2


def split_quiet_windows(
    samples: Any,
    sample_rate: int,
    window_s: float = 60.0,
    search_s: float = 8.0,
) -> list[tuple[int, int]]:
    """Split 1-D audio into windows of at most ~``window_s`` seconds at quiet boundaries.

    Each returned tuple is ``(start_idx, end_idx)`` covering the full input
    without gaps or overlaps.
    """
    if sample_rate <= 0:
        raise ValueError("sample_rate must be positive.")
    if window_s <= 0:
        raise ValueError("window_s must be positive.")
    if search_s < 0:
        raise ValueError("search_s must be non-negative.")

    total = len(samples)
    if total == 0:
        return []

    win_len = max(1, int(round(window_s * sample_rate)))
    if total <= win_len:
        return [(0, total)]

    search_len = max(1, int(round(search_s * sample_rate))) if search_s > 0 else 0
    frame_len = max(1, int(round(0.05 * sample_rate)))
    if search_len > 0:
        frame_len = min(frame_len, max(1, search_len // 4))

    windows: list[tuple[int, int]] = []
    start = 0
    while start + win_len < total:
        target = start + win_len
        if search_len == 0:
            cut = target
        else:
            lo = max(start + 1, target - search_len)
            hi = min(total - 1, target)
            cut = _find_quietest_boundary(samples, lo, hi, frame_len)
            if cut <= start:
                cut = target
        windows.append((start, cut))
        start = cut

    if start < total:
        windows.append((start, total))
    return windows
