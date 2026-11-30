import struct
import unittest

from app.audio import (
    decode_audio_to_pcm_s16le,
    float_samples_to_pcm_s16le,
    is_wav_bytes,
    pcm_s16le_to_float_list,
    pcm_s16le_to_wav,
    split_sentences,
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


if __name__ == "__main__":
    unittest.main()
