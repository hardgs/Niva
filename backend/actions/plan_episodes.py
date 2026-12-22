#!/usr/bin/env python3
"""Print the job matrix: one entry per video file of a season torrent."""
import glob, json, os, re, subprocess

p = json.loads(os.environ["P"])
eps = []
if (p.get("source") or "torrent") == "torrent" and not p.get("fileIndex"):
    # v47: the metadata round trip uses the same fast flags as the download
    # step (--disable-ipv6: GitHub runners often lack usable IPv6 and tracker
    # connects hung until the 600 s --stop ceiling for a metadata fetch that
    # resolves in seconds).
    subprocess.run(["aria2c", "--dir=meta", "--bt-metadata-only=true", "--bt-save-metadata=true",
                    "--follow-torrent=false", "--bt-stop-timeout=240", "--stop=600",
                    "--disable-ipv6=true", "--bt-enable-lpd=true",
                    "--connect-timeout=15", "--max-tries=5", "--retry-wait=8",
                    p["magnet"]], check=False)
    for t in glob.glob("meta/*.torrent"):
        out = subprocess.run(["aria2c", "--show-files", t], capture_output=True, text=True).stdout
        for idx, path in re.findall(r"^\s*(\d+)\|(.+)$", out, re.M):
            name = os.path.basename(path.strip())
            if re.search(r"\.(mkv|mp4|m4v|webm)$", name, re.I) and not re.search(r"sample|trailer", name, re.I):
                eps.append({"index": int(idx), "name": name})
show = p.get("titleName") or p.get("releaseName") or ""
for e in eps:
    stem = os.path.splitext(e["name"])[0]
    e["release"] = f"{show} - {stem}" if re.match(r"(?i)\s*(\d|s\d|e\d|ep|episode)", stem) else stem
if len(eps) < 2:
    eps = [{"index": 0, "name": "", "release": ""}]
print(json.dumps(eps[:200]))
