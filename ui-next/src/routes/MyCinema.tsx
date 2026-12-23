import { useState, useEffect } from "preact/hooks";
import { rpc } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Shelf } from "@/components/Shelf";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function MyCinema() {
  const [rows, setRows] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await rpc("ListHomeRows", { profileId: activeProfile.value });
        if (!cancelled) { setRows(r || {}); setLoading(false); }
      } catch (e: any) {
        if (!cancelled) { setErr(e?.message || "Failed"); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (loading) return <div class="grid-tiles">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load My Cinema" hint={err} />;

  const cw = rows?.continueWatching || [];
  const wn = rows?.watchNext || [];
  const rw = rows?.recentlyWatched || [];
  if (!cw.length && !wn.length && !rw.length) {
    return <Empty icon="🎬" title="My Cinema is empty" hint="Start watching to build your personal hub." />;
  }
  return (
    <div>
      <div class="page-head">
        <div>
          <h1 class="page-title">My Cinema</h1>
          <p class="page-sub">Your personal viewing hub.</p>
        </div>
      </div>
      {cw.length ? <Shelf title="Continue watching" items={cw} subtitle="Pick up where you left off" /> : null}
      {wn.length ? <Shelf title="Watch next" items={wn} /> : null}
      {rw.length ? <Shelf title="Recently watched" items={rw} /> : null}
    </div>
  );
}