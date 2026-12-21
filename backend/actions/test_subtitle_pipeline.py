#!/usr/bin/env python3
"""Unit tests for the subtitle pipeline helpers (no network access needed)."""
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))


def load_module():
    spec = importlib.util.spec_from_file_location(
        "subtitle_pipeline", os.path.join(HERE, "subtitle_pipeline.py")
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


PIPE = load_module()

SAMPLE_SRT = """1
00:00:01,000 --> 00:00:03,500
Hello there.

2
00:00:04,250 --> 00:00:06,000
General Kenobi!
"""


class TimestampTests(unittest.TestCase):
    def test_ts_to_ms(self):
        self.assertEqual(PIPE.ts_to_ms("00:00:01,000"), 1000)
        self.assertEqual(PIPE.ts_to_ms("01:02:03.500"), 3_723_500)
        self.assertEqual(PIPE.ts_to_ms("00:00:00,001"), 1)

    def test_ms_to_ts(self):
        self.assertEqual(PIPE.ms_to_ts(1000), "00:00:01,000")
        self.assertEqual(PIPE.ms_to_ts(3_723_500), "01:02:03,500")
        self.assertEqual(PIPE.ms_to_ts(0), "00:00:00,000")

    def test_roundtrip(self):
        self.assertEqual(PIPE.ms_to_ts(PIPE.ts_to_ms("12:34:56,789")), "12:34:56,789")


class SrtTests(unittest.TestCase):
    def test_parse_srt_cues(self):
        cues = PIPE.parse_srt(SAMPLE_SRT)
        self.assertEqual(len(cues), 2)
        self.assertEqual(cues[0], (1000, 3500, "Hello there."))
        self.assertEqual(cues[1], (4250, 6000, "General Kenobi!"))

    def test_parse_srt_tolerates_crlf_and_blanks(self):
        cues = PIPE.parse_srt(SAMPLE_SRT.replace("\n", "\r\n") + "\r\n\r\n")
        self.assertEqual(len(cues), 2)

    def test_write_srt_renumbers_and_keeps_timings(self):
        import tempfile

        cues = PIPE.parse_srt(SAMPLE_SRT)
        path = os.path.join(tempfile.gettempdir(), "niva_test_out.srt")
        PIPE.write_srt(path, cues, ["Salut.", "General Kenobi !"])
        with open(path, encoding="utf-8") as f:
            text = f.read()
        self.assertIn("1\n00:00:01,000 --> 00:00:03,500\nSalut.", text)
        self.assertIn("2\n00:00:04,250 --> 00:00:06,000\nGeneral Kenobi !", text)
        os.unlink(path)





# ---------------------------------------------------------------- UPDATE 10/12

class TranscriptRowsTest(unittest.TestCase):
    """UPDATE 10 — one {time_ms, text} row per ~10-minute ASR chunk."""

    def test_chunk_transcript_rows_buckets_by_ten_minutes(self):
        cues = [
            (0, 2000, "hello"),          # chunk 0 (0-10 min)
            (5_000, 7000, "world"),
            (600_000, 602_000, "second"),  # chunk 1 (10-20 min)
            (605_000, 606_000, "minute"),
            (1_200_000, 1_202_000, "third"),  # chunk 2
        ]
        rows = PIPE.chunk_transcript_rows(cues)
        self.assertEqual([r["time_ms"] for r in rows], [0, 600_000, 1_200_000])
        self.assertEqual(rows[0]["text"], "hello world")
        self.assertEqual(rows[1]["text"], "second minute")

    def test_empty_cues_produce_no_rows(self):
        self.assertEqual(PIPE.chunk_transcript_rows([]), [])

    def test_write_orig_srt_matches_translated_timings(self):
        import tempfile, os
        cues = [(1000, 3000, "bonjour"), (4000, 6000, "monde")]
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "orig.srt")
            PIPE.write_orig_srt(p, cues)
            content = open(p, encoding="utf-8").read()
        self.assertIn("bonjour", content)
        self.assertIn("00:00:01,000 --> 00:00:03,000", content)


# ---------------------------------------------------------------- UPDATE 13

class AudioTrackPickTest(unittest.TestCase):
    """UPDATE 13 — WHICH audio stream gets transcribed: the one whose
    title/language says EN or English, else the first. ONE track only."""

    def test_english_track_score(self):
        self.assertEqual(PIPE.english_track_score("English 5.1", ""), 3)
        self.assertEqual(PIPE.english_track_score("EN", ""), 3)
        self.assertEqual(PIPE.english_track_score("", "en"), 2)
        self.assertEqual(PIPE.english_track_score("", "en-US"), 2)
        self.assertEqual(PIPE.english_track_score("French", "fr"), 0)
        self.assertEqual(PIPE.english_track_score("Bengali dub", "bn"), 0)

    def _fake_ffprobe(self, streams):
        import json
        import subprocess as sp
        import unittest.mock as mock
        payload = {"streams": streams}
        run = mock.Mock(return_value=mock.Mock(returncode=0, stdout=json.dumps(payload)))
        return mock.patch.object(sp, "run", run)

    def test_pick_english_by_title(self):
        streams = [
            {"index": 1, "tags": {"title": "Japanese 2.0", "language": "jpn"}},
            {"index": 2, "tags": {"title": "English 5.1", "language": "eng"}},
        ]
        with self._fake_ffprobe(streams):
            self.assertEqual(PIPE.pick_audio_stream("fake.mkv"), 1)

    def test_pick_first_without_a_match(self):
        streams = [
            {"index": 1, "tags": {"title": "Français", "language": "fr"}},
            {"index": 2, "tags": {"title": "Deutsch", "language": "de"}},
        ]
        with self._fake_ffprobe(streams):
            self.assertEqual(PIPE.pick_audio_stream("fake.mkv"), 0)

    def test_forced_map_overrides(self):
        streams = [{"index": 1}, {"index": 2}]
        with self._fake_ffprobe(streams):
            self.assertEqual(PIPE.pick_audio_stream("fake.mkv", 1), 1)

    def test_no_streams(self):
        with self._fake_ffprobe([]):
            self.assertEqual(PIPE.pick_audio_stream("fake.mkv"), -1)

    def test_garbage_probe_output(self):
        import subprocess as sp
        import unittest.mock as mock
        run = mock.Mock(return_value=mock.Mock(returncode=1, stdout=""))
        with mock.patch.object(sp, "run", run):
            self.assertEqual(PIPE.pick_audio_stream("fake.mkv"), -1)


if __name__ == "__main__":
    unittest.main()
