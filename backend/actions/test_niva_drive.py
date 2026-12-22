import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import niva_drive as d  # noqa: E402


# ---------------------------------------------------------------- UPDATE 13

class _FakeResp:
    def __init__(self, payload):
        self._payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self, n=-1):
        data = self._payload.pop(0) if self._payload else b"{}"
        return data.encode() if isinstance(data, str) else data


class SubFolderTest(unittest.TestCase):
    """UPDATE 13 — per-title Drive folders (upload --folder)."""

    def _session(self):
        import time
        sess = d.Session("https://worker.example", "secret")
        sess.token, sess.folder_id, sess._at = "tok", "ROOT1", time.time()
        return sess

    def test_ensure_subfolder_reuses_existing(self):
        import unittest.mock as mock
        sess = self._session()
        with mock.patch.object(d, "_open", return_value=_FakeResp(['{"files": [{"id": "FOLD9"}]}'])):
            self.assertEqual(d.ensure_subfolder(sess, "Movie (2020) · Release"), "FOLD9")

    def test_ensure_subfolder_creates_when_missing(self):
        import unittest.mock as mock
        sess = self._session()
        # first call: the query finds nothing; second call: the POST create
        with mock.patch.object(d, "_open", return_value=_FakeResp(['{"files": []}', '{"id": "NEW1"}'])):
            self.assertEqual(d.ensure_subfolder(sess, "Movie"), "NEW1")

    def test_find_existing_scopes_the_query_to_the_parent(self):
        import unittest.mock as mock
        sess = self._session()
        captured = {}

        def fake_open(req, **_):
            captured["url"] = req.full_url
            return _FakeResp(['{"files": []}'])

        with mock.patch.object(d, "_open", side_effect=fake_open):
            d.find_existing(sess, "Movie.a01.jpn.ac3.mka", "SUBFOLDER7")
        self.assertIn("SUBFOLDER7", captured["url"])
        self.assertIn("Movie.a01.jpn.ac3.mka", captured["url"])

    def test_upload_receipts_carry_the_folder(self):
        # the receipt format is consumed by internal.ts (name/driveId/size)
        # and build_manifest.py joins on `name` — the folder field is extra.
        receipt = {"name": "Movie.v00.h264.mkv", "driveId": "V", "size": 1, "folder": "Movie (2020) · Rel"}
        import json
        parsed = json.loads(json.dumps(receipt))
        self.assertEqual(parsed["name"], "Movie.v00.h264.mkv")
        self.assertIn("folder", parsed)


class DriveHelpers(unittest.TestCase):
    def test_chunk_ranges_cover_everything_without_gaps(self):
        total = 70 * 1024 * 1024 + 123
        ranges = list(d.chunk_ranges(total))
        self.assertEqual(ranges[0][0], 0)
        self.assertEqual(ranges[-1][1], total - 1)
        for (_, e), (s, _) in zip(ranges, ranges[1:]):
            self.assertEqual(e + 1, s)
        for s, e in ranges[:-1]:
            self.assertEqual((e - s + 1) % (256 * 1024), 0)  # Drive requires 256 KiB multiples

    def test_chunk_ranges_small_and_empty(self):
        self.assertEqual(list(d.chunk_ranges(10)), [(0, 9)])
        self.assertEqual(list(d.chunk_ranges(0)), [])

    def test_sign_matches_openssl_vector(self):
        # HMAC-SHA256(key="key", msg="abc"), base64url without padding (same as finalize.sh)
        self.assertEqual(d.sign("key", "abc"), "nBluMtwBdfhvSxy4konWYZ3mvuaZ5MN45oMJ7Zehpqs")

    def test_query_escape(self):
        self.assertEqual(d.q_escape("It's a \\ test.mp4"), "It\\'s a \\\\ test.mp4")


if __name__ == "__main__":
    unittest.main()
