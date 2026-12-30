import struct
import unittest

from app.audio import (
    decode_audio_to_pcm_s16le,
    float_samples_to_pcm_s16le,
    is_wav_bytes,
    pcm_s16le_to_float_list,
    pcm_s16le_to_wav,
    resample_pcm_float32,
    split_quiet_windows,
    split_sentences,
    trim_edge_silence_pcm,
)


class AudioUtilsTests(unittest.TestCase):
    def test_pcm_roundtrip_and_wav_wrapping(self) -> None:
        pcm = struct.pack("<4h", -32768, -16384, 0, 32767)
        floats = pcm_s16le_to_float_list(pcm)
        self.assertEqual(len(floats), 4)
        self.assertAlmostEqual(floats[0], -1.0, places=4)
        self.assertAlmostEqual(floats[2], 0.0, places=4)
        self.assertGreater(floats[3], 0.99)

        wav = pcm_s16le_to_wav(pcm, sample_rate=16000)
        self.assertTrue(is_wav_bytes(wav))

        decoded_pcm, sr = decode_audio_to_pcm_s16le(wav)
        self.assertEqual(sr, 16000)
        self.assertEqual(decoded_pcm, pcm)

    def test_stereo_wav_downmix_to_mono(self) -> None:
        # 2 stereo frames: (1000, 3000) -> 2000; (-2000, 2000) -> 0
        stereo_pcm = struct.pack("<4h", 1000, 3000, -2000, 2000)
        wav = pcm_s16le_to_wav(stereo_pcm, sample_rate=24000, channels=2)
        mono_pcm, sr = decode_audio_to_pcm_s16le(wav)
        self.assertEqual(sr, 24000)
        self.assertEqual(struct.unpack("<2h", mono_pcm), (2000, 0))

    def test_float_samples_clamping(self) -> None:
        pcm = float_samples_to_pcm_s16le([-2.5, 0.0, 2.5])
        self.assertEqual(struct.unpack("<3h", pcm), (-32767, 0, 32767))

    def test_decode_rejects_empty_or_odd_pcm(self) -> None:
        with self.assertRaises(ValueError):
            decode_audio_to_pcm_s16le(b"")
        with self.assertRaises(ValueError):
            decode_audio_to_pcm_s16le(b"\x00\x01\x02")

    def test_split_sentences(self) -> None:
        sentences = split_sentences("Hello there! How are you doing today? Everything is fine.")
        self.assertEqual(
            sentences,
            ["Hello there!", "How are you doing today?", "Everything is fine."],
        )
        self.assertEqual(split_sentences("   "), [])

    def test_trim_edge_silence_preserves_internal_pause(self) -> None:
        sr = 1000
        lead = [0] * 300
        word1 = [12000] * 100
        gap = [0] * 500
        word2 = [-12000] * 100
        tail = [0] * 400
        pcm = struct.pack(f"<{len(lead) + len(word1) + len(gap) + len(word2) + len(tail)}h", *(lead + word1 + gap + word2 + tail))

        trimmed = trim_edge_silence_pcm(pcm, sample_rate=sr, threshold_db=-42.0, pad_ms=60)
        # Expect: 60 pad + 100 word1 + 500 gap + 100 word2 + 60 pad = 820 samples
        self.assertEqual(len(trimmed) // 2, 820)
        # All silence returns empty bytes
        self.assertEqual(trim_edge_silence_pcm(struct.pack("<100h", *([0] * 100)), sr), b"")

    def test_resample_pcm_float32(self) -> None:
        src = [0.0, 0.5, 1.0, 0.5, 0.0]
        same = resample_pcm_float32(src, 16000, 16000)
        self.assertEqual(len(same), 5)

        doubled = resample_pcm_float32([0.0, 1.0, 0.0], 8000, 16000)
        self.assertEqual(len(doubled), 6)
        self.assertAlmostEqual(float(doubled[0]), 0.0, places=4)
        self.assertAlmostEqual(float(doubled[2]), 1.0, places=4)

    def test_split_quiet_windows_picks_quiet_gap(self) -> None:
        sr = 100
        # 10s signal: loud everywhere except a quiet gap around 5.2s..5.8s
        samples = [0.8] * (10 * sr)
        for i in range(int(5.2 * sr), int(5.8 * sr)):
            samples[i] = 0.0

        windows = split_quiet_windows(samples, sample_rate=sr, window_s=6.0, search_s=1.5)
        self.assertEqual(len(windows), 2)
        self.assertEqual(windows[0][0], 0)
        self.assertEqual(windows[1][1], len(samples))
        cut = windows[0][1]
        self.assertEqual(cut, windows[1][0])
        self.assertGreaterEqual(cut, int(5.2 * sr))
        self.assertLessEqual(cut, int(5.8 * sr))

        # Short audio returns single window
        self.assertEqual(split_quiet_windows([0.1] * 50, sample_rate=sr, window_s=60.0), [(0, 50)])


if __name__ == "__main__":
    unittest.main()
