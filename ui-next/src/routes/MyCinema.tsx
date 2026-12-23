import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Shelf } from "@/components/Shelf";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function MyCinema() {
  const { route } = useLocation();
  const [rows, setRows] = useState<any>(null);
  const [titles, setTitles] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [wanted, setWanted] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [r, t, j, w] = await Promise.all([
          rpc("ListHomeRows", { profileId: activeProfile.value }),
          rpc("ListTitles", { limit: 500 }),
          rpc("ListJobs", {}).catch(() => ({ jobs: [] })),
          rpc("ListWanted", {}).catch(() => ({ items: [] })),
        ]);
        if (cancelled) return;
        setRows(r || {});
        setTitles(t?.titles || []);
        setJobs(j?.jobs || []);
        setWanted((w as any)?.items || (w as any)?.wanted || []);
        setLoading(false);
      } catch (e: any) {
        if (cancelled) return;
        setErr(e?.message || "Failed");
        setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (loading) return <div class="grid-tiles">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load My Cinema" hint={err} />;

  const findTitle = (tid: string) => titles.find((t: any) => t.id === tid);
  const toTiles = (arr: any[]) => (arr || []).map((c: any) => findTitle(c.titleId) || c).filter(Boolean);

  const cw = rows?.continueWatching || [];
  const wn = rows?.watchNext || [];
  const rw = rows?.recentlyWatched || [];
  let hasContent = cw.length || wn.length || rw.length || titles.length || jobs.length;

  return (
    <div>
      <div class="page-head">
        <h1 class="page-title">My Cinema</h1>
        <p class="page-sub">Your personal viewing hub.</p>
      </div>
      {cw.length ? <Shelf title="Continue watching" items={toTiles(cw)} subtitle="Pick up where you left off" /> : null}
      {wn.length ? <Shelf title="Watch next" items={toTiles(wn)} /> : null}
      {rw.length ? <Shelf title="Recently watched" items={toTiles(rw)} /> : null}
      {wanted.length > 0 && <Shelf title="My watchlist" items={wanted.map((w: any) => ({ ...w, id: w.imdbId }))} />}
      {titles.length > 0 && <Shelf title="Recently added" items={titles.slice().sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 14)} />}
      {jobs.length > 0 && (
        <section class="card mb-4">
          <h3 class="font-semibold mb-2">Acquisition activity</h3>
          <div class="flex flex-col gap-2">
            {jobs.slice(0, 8).map((j: any, i: number) => (
              <div key={i} class="flex items-center gap-3 text-sm">
                <div class="flex-1 min-w-0">
                  <div class="font-semibold truncate">{j.titleName || j.title || j.id}</div>
                  <div class="text-xs text-[var(--muted)]">{j.status}{j.progress != null ? " · " + Math.round(j.progress * 100) + "%" : ""}</div>
                </div>
                {j.status === "failed" && <button class="btn btn-ghost btn-small" onClick={() => route("/jobs")}>Retry</button>}
              </div>
            ))}
          </div>
        </section>
      )}
      {!hasContent && <Empty icon="🎬" title="My Cinema is empty" hint="Start watching to build your personal hub." action={{ label: "Discover", onClick: () => route("/discover") }} />}
    </div>
  );
}