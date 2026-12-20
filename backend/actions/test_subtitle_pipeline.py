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
        path = os.path.join(tempfile.gettempdir(), "nova_test_out.srt")
        PIPE.write_srt(path, cues, ["Salut.", "General Kenobi !"])
        with open(path, encoding="utf-8") as f:
            text = f.read()
        self.assertIn("1\n00:00:01,000 --> 00:00:03,500\nSalut.", text)
        self.assertIn("2\n00:00:04,250 --> 00:00:06,000\nGeneral Kenobi !", text)
        os.unlink(path)


if __name__ == "__main__":
    unittest.main()
