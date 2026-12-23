# Niva Download Verification

## Checks run

- `python3 -m py_compile backend/actions/plan_episodes.py` → pass.
- YAML inspection of `.github/workflows/acquire.yml` → structure intact
  (no yaml parser available in this environment).
- Backend typecheck + tests unchanged: `tsc --noEmit` pass, vitest 293 passed.
- The plan_episodes.py bencode parser was exercised mentally against the
  existing filelist.ts parser shape (info.files / single-file info.length).

## Not run

- No GitHub Actions run was triggered (no dispatch credentials in this env).
- No aria2 download was executed (no aria2 binary).
- No FFmpeg processing or Drive upload was exercised.

## Known limitations

- itorrents.org availability varies; the runner falls back to the magnet.
- Plan step still uses aria2 metadata-only as a last resort (300 s ceiling).
- Failure classes are reported but the UI has not been updated to render
  the new codes distinctly (it shows the error string).
