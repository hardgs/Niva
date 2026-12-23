import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc } from "@/lib/api";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function TitleDetail({ id }: { id?: string }) {
  const { route } = useLocation();
  const [item, setItem] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await rpc("GetCatalogDetails", { id });
        if (!cancelled) { setItem(r); setLoading(false); }
      } catch (e: any) {
        if (!cancelled) { setErr(e?.message || "Failed"); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  if (loading) return <Skeleton className="h-72 w-full" />;
  if (err) return <Empty icon="⚠" title="Could not load title" hint={err} />;
  if (!item) return <Empty icon="🎬" title="Not found" hint="This title may have been removed." />;

  const title = item.title || item.name || "Untitled";
  const backdrop = item.backdrop || item.backdropUrl || item.poster;

  return (
    <div>
      <button class="btn btn-ghost btn-small mb-4" onClick={() => history.back()}>← Back</button>
      <section class="hero mb-6">
        {backdrop && <img class="backdrop" src={backdrop} alt="" />}
        <div class="scrim" />
        <div class="content">
          <h1 class="hero-title">{title}</h1>
          <div class="flex gap-2 flex-wrap mt-2">
            {item.year && <span class="badge">{item.year}</span>}
            {item.runtimeMinutes && <span class="badge">{item.runtimeMinutes} min</span>}
            {item.mpaa && <span class="badge badge-accent">{item.mpaa}</span>}
            {item.status && <span class="badge">{item.status}</span>}
          </div>
          {item.overview && <p class="text-sm text-[var(--muted)] mt-3 max-w-2xl">{item.overview}</p>}
          <div class="flex gap-2 mt-4 flex-wrap">
            <button class="btn btn-primary" onClick={() => route("/play/" + id)}>▶ Play</button>
            <button class="btn btn-ghost" onClick={() => route("/search?q=" + encodeURIComponent(title))}>Find releases</button>
          </div>
        </div>
      </section>
      {item.genres?.length ? (
        <div class="flex gap-2 flex-wrap mb-4">
          {item.genres.map((g: string) => <span key={g} class="badge">{g}</span>)}
        </div>
      ) : null}
      {item.cast?.length ? (
        <div class="card">
          <h3 class="font-semibold mb-2">Cast</h3>
          <p class="text-sm text-[var(--muted)]">{item.cast.slice(0, 16).join(", ")}</p>
        </div>
      ) : null}
    </div>
  );
}