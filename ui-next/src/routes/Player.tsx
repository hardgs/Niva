import { useState, useEffect, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc } from "@/lib/api";
import { Empty } from "@/components/Empty";

export function Player({ id }: { id?: string }) {
  const { route } = useLocation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await rpc("GetStreamToken", { titleId: id });
        const url = r?.url || r?.streamUrl || r?.tokenUrl;
        if (!url) throw new Error("No stream URL");
        if (!cancelled) { setSrc(url); setLoading(false); }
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
    <div class="w-full">
      <button class="btn btn-ghost btn-small mb-3" onClick={() => route("/home")}>← Back</button>
      <div class="rounded-[var(--radius-lg)] overflow-hidden bg-black border border-[var(--hairline)] shadow-[var(--shadow-lg)]">
        <video ref={videoRef} class="w-full aspect-video bg-black" controls autoPlay playsInline />
      </div>
    </div>
  );
}