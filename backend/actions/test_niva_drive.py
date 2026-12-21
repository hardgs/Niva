import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import niva_drive as d  # noqa: E402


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
