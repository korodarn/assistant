"""Pure-Python audio conversion, WAV framing, and sentence-splitting utilities."""

from array import array
import io
import re
import sys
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
