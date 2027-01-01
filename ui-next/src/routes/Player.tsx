import { useState, useEffect, useRef } from "preact/hooks";
import { rpc } from "@/lib/api";
import { Empty } from "@/components/Empty";
import { Icon } from "@/components/Icon";

export function Player({ id }: { id?: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams((typeof location !== "undefined" ? location.search : "") || "");
        let file = params.get("file") || "";
        if (!file) {
          // Resolve a ready file from the library entry.
          try {
            const t = await rpc("GetTitle", { id });
            const releases = t?.releases || [];
            for (const r of releases) {
              if (r?.file) { file = r.file; break; }
              if (Array.isArray(r?.tracks)) {
                const v = r.tracks.find((tr: any) => tr?.kind === "video" || /\.(mp4|mkv|webm|m3u8)$/i.test(tr?.path || tr?.name || ""));
                if (v) { file = v.path || v.name; break; }
              }
            }
          } catch {}
        }
        if (!file) throw new Error("No playable file for this title");
        const r = await rpc("GetStreamToken", { titleId: id, file });
        const streamUrl = r?.url || r?.streamUrl || r?.tokenUrl;
        if (!streamUrl) throw new Error("No stream URL");
        const finalUrl = r?.token ? streamUrl + (streamUrl.includes("?") ? "&" : "?") + "t=" + encodeURIComponent(r.token) : streamUrl;
        if (!cancelled) { setSrc(finalUrl); setLoading(false); }
      } catch (e: any) {
        if (!cancelled) { setErr(e?.message || "Failed to load stream"); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !src) return;
    if (src.includes(".m3u8")) {
      import("hls.js").then(({ default: Hls }) => {
        if (Hls.isSupported()) {
          const hls = new Hls();
          hls.loadSource(src);
          hls.attachMedia(v);
        } else {
          v.src = src;
        }
      }).catch(() => { v.src = src; });
    } else {
      v.src = src;
    }
  }, [src]);

  if (loading) return <div class="grid place-items-center h-64"><span class="text-[var(--muted)]">Loading player…</span></div>;
  if (err) return <Empty icon="▶" title="Playback unavailable" hint={err} />;

  return (
    <div class="player-stage">
      <div class="player-bar">
        <button class="icon-btn" onClick={() => history.back()} aria-label="Back">
          <Icon name="back" size={18} />
        </button>
      </div>
      <video ref={videoRef} controls autoPlay playsInline />
    </div>
  );
}
