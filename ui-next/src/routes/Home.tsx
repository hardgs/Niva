import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Hero } from "@/components/Hero";
import { Shelf } from "@/components/Shelf";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Home() {
  const { route } = useLocation();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const results = await Promise.all([
          rpc("BrowseCatalog", { profileId: activeProfile.value }),
          rpc("ListTitles", { limit: 200 }),
          rpc("ListHomeRows", { profileId: activeProfile.value }),
        ]);
        if (cancelled) return;
        setData({
          titles: results[1]?.titles || [],
          rows: results[2] || {},
          catalogRows: results[0]?.rows || [],
        });
        setLoading(false);
      } catch (e: any) {
        if (cancelled) return;
        setErr(e?.message || "Failed to load");
        setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (loading) {
    return (
      <div class="space-y-6">
        <Skeleton className="h-72 w-full" />
        <div class="grid-tiles">{Array.from({ length: 10 }).map((_, i) => <Skeleton key={i} className="h-56 w-full" />)}</div>
      </div>
    );
  }
  if (err) return <Empty icon="⚠" title="Could not load Home" hint={err} action={{ label: "Retry", onClick: () => location.reload() }} />;
  if (!data) return null;

  const titles = data.titles || [];
  const rows = data.rows || {};
  const catalogRows = data.catalogRows || [];
  const toTiles = (arr: any[]) => (arr || []).map((c: any) => titles.find((t: any) => t.id === c.titleId) || c).filter(Boolean);
  const findRow = (id: string) => catalogRows.find((r: any) => r.id === id);

  const heroItem = (rows.continueWatching && rows.continueWatching[0])
    ? (titles.find((t: any) => t.id === rows.continueWatching[0].titleId) || rows.continueWatching[0])
    : (findRow("vitrin")?.items?.[0] || catalogRows[0]?.items?.[0]);

  const allCatalog = catalogRows.reduce((acc: any[], r: any) => acc.concat(r.items || []), []);

  return (
    <div>
      <Hero item={heroItem} onPlay={() => heroItem && route("/title/" + heroItem.id)} onDetails={() => heroItem && route("/title/" + heroItem.id)} />
      {rows.continueWatching?.length ? <Shelf title="Continue watching" items={toTiles(rows.continueWatching)} subtitle="Pick up where you left off" /> : null}
      {findRow("best_movies") && <Shelf title="Top movies" items={(findRow("best_movies").items || []).slice(0, 12)} />}
      {findRow("vitrin") && <Shelf title="Featured" items={findRow("vitrin").items || []} />}
      {findRow("new") && <Shelf title="New this week" items={findRow("new").items || []} />}
      {rows.watchNext?.length ? <Shelf title="Watch next" items={toTiles(rows.watchNext)} /> : null}
      {rows.recentlyWatched?.length ? <Shelf title="Recently watched" items={toTiles(rows.recentlyWatched)} /> : null}
      <Shelf title="Recently added" items={titles.slice().sort((a: any, b: any) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 16)} />
      {allCatalog.length === 0 && titles.length === 0 && <Empty icon="🎬" title="Nothing here yet" hint="Add titles to your library to get started." />}
    </div>
  );
}