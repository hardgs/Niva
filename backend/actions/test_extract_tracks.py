#!/usr/bin/env python3
"""Unit tests for UPDATE 13 — per-track extraction + manifest join (no ffmpeg
needed: only the pure helpers are covered; the end-to-end extraction is
exercised on the Actions runner itself)."""
import importlib.util
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))


def _load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


EX = _load("extract_tracks")
BM = _load("build_manifest")


def stream(kind, index, codec, language="", title=""):
    return {"index": index, "codec_type": kind, "codec_name": codec,
            "tags": ({"language": language, "title": title} if language or title else {})}


class EnglishPickTest(unittest.TestCase):
    """UPDATE 13: the transcription track — EN/English by title, else first."""

    def test_title_english_wins(self):
        streams = [stream("video", 0, "h264"),
                   stream("audio", 1, "aac", "fra", "French 5.1"),
                   stream("audio", 2, "ac3", "eng", "English 5.1")]
        assert EX.pick_transcribe_audio(streams) == 2

    def test_language_tag_en_wins_over_none(self):
        streams = [stream("video", 0, "h264"),
                   stream("audio", 1, "aac", "jpn", "Japanese"),
                   stream("audio", 2, "aac", "en-US", "Stereo")]
        assert EX.pick_transcribe_audio(streams) == 2

    def test_first_audio_when_no_match(self):
        streams = [stream("video", 0, "h264"),
                   stream("audio", 1, "ac3", "jpn", "Japanese 2.0"),
                   stream("audio", 2, "aac", "ger", "Deutsch")]
        assert EX.pick_transcribe_audio(streams) == 1

    def test_no_audio(self):
        assert EX.pick_transcribe_audio([stream("video", 0, "h264")]) == -1

    def test_english_score(self):
        assert EX.english_score("English 5.1", "") == 3
        assert EX.english_score("EN track", "") == 3
        assert EX.english_score("", "en") == 2
        assert EX.english_score("", "en-GB") == 2
        assert EX.english_score("French", "fr") == 0
        assert EX.english_score("Bengali commentary", "bn") == 0  # no false "en" hit inside words


class NamingTest(unittest.TestCase):
    def test_audio_names_carry_codec_and_language(self):
        assert EX.track_output_name("Movie", 1, stream("audio", 2, "ac3", "jpn", "Japanese"), "mka") \
            == "Movie.a01.jpn.ac3.mka"

    def test_und_language_is_dropped(self):
        assert EX.track_output_name("Movie", 0, stream("video", 0, "h264"), "mkv") == "Movie.v00.h264.mkv"

    def test_subtitle_names_skip_the_codec(self):
        assert EX.track_output_name("Movie", 2, stream("subtitle", 4, "subrip", "eng", "English"), "srt") \
            == "Movie.s02.eng.srt"


class ContainersTest(unittest.TestCase):
    def test_browser_playable_audio_set(self):
        for codec in ("aac", "mp3", "flac", "opus", "vorbis"):
            ext, mime, web = EX.AUDIO_CONTAINERS[codec]
            assert web, codec
        ext, mime, web = EX.FALLBACK_AUDIO
        assert ext == "mka" and not web

    def test_mov_text_gets_srt_rewrap(self):
        assert EX.SUBTITLE_OUT["mov_text"] == ("srt", "srt")

    def test_pgs_subs_are_known_skips(self):
        assert "hdmv_pgs_subtitle" in EX.SKIP_SUBTITLE


class ManifestJoinTest(unittest.TestCase):
    def test_join_uploads_into_tracks(self):
        manifest = {
            "media": "Movie.2020.mkv",
            "transcribeAudio": "Movie.a00.eng.aac.m4a",
            "tracks": [
                {"kind": "video", "index": 0, "ordinal": 0, "codec": "h264", "language": "", "title": "",
                 "file": "Movie.v00.h264.mkv", "mime": "video/x-matroska", "size": 149742, "web": False},
                {"kind": "audio", "index": 1, "ordinal": 0, "codec": "aac", "language": "eng", "title": "English 5.1",
                 "file": "Movie.a00.eng.aac.m4a", "mime": "audio/mp4", "size": 99525, "web": True},
                {"kind": "subtitle", "index": 3, "ordinal": 0, "codec": "subrip", "language": "eng", "title": "",
                 "file": None, "mime": "", "size": 0, "web": False, "note": "image-based, skipped"},
            ],
        }
        uploads = [
            {"name": "Movie.v00.h264.mkv", "driveId": "V", "size": 149742},
            {"name": "Movie.a00.eng.aac.m4a", "driveId": "A", "size": 99525},
        ]
        drive_manifest, release_tracks = BM.build(manifest, uploads)

        by_file = {t["file"]: t for t in drive_manifest["tracks"]}
        assert by_file["Movie.v00.h264.mkv"]["driveId"] == "V"
        assert by_file["Movie.a00.eng.aac.m4a"]["driveId"] == "A"
        assert drive_manifest["transcribeAudio"] == "Movie.a00.eng.aac.m4a"
        assert drive_manifest["files"] == uploads
        # slim release rows: no driveId, no mime, skipped track preserved
        assert all("driveId" not in r and "mime" not in r for r in release_tracks)
        assert any(r["file"] is None and "note" in r for r in release_tracks)
        assert len(release_tracks) == 3

    def test_read_jsonl_missing_file(self):
        assert BM.read_jsonl("/nonexistent/nope.jsonl") == []

    def test_read_jsonl_skips_blank_lines(self):
        import tempfile
        with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as f:
            f.write('{"name":"a"}\n\n{"name":"b"}\n')
            path = f.name
        try:
            assert [u["name"] for u in BM.read_jsonl(path)] == ["a", "b"]
        finally:
            os.unlink(path)


if __name__ == "__main__":
    unittest.main()
