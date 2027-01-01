import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc, restJson } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";
import { Shelf } from "@/components/Shelf";
import { Icon } from "@/components/Icon";

export function TitleDetail({ id }: { id?: string }) {
  const { route } = useLocation();
  const [item, setItem] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [wanted, setWanted] = useState(false);
  const [parents, setParents] = useState<any>(null);
  const [screenwise, setScreenwise] = useState<any>(null);
  const [similar, setSimilar] = useState<any[]>([]);
  const [season, setSeason] = useState<number | null>(null);
  const [showAllEps, setShowAllEps] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true); setErr("");
    (async () => {
      try {
        const params: any = /^tt\d+$/.test(id) ? { imdbId: id } : { id };
        const r = await rpc("GetCatalogTitle", params);
        if (cancelled) return;
        setItem(r);
        setWanted(!!r?.wanted);
        if (r?.seasons?.length) setSeason(r.seasons[0].season);
        setLoading(false);
        // parents + screenwise
        if (r?.imdbId) {
          Promise.allSettled([
            restJson("/api/parents/" + encodeURIComponent(r.imdbId)).catch(() => null),
            restJson("/api/screenwise/" + encodeURIComponent(r.imdbId)).catch(() => null),
          ]).then(([p, s]) => {
            if (cancelled) return;
            if (p.status === "fulfilled") setParents(p.value);
            if (s.status === "fulfilled") setScreenwise(s.value);
          });
        }
        // similar
        try {
          const cat = await rpc("BrowseCatalog", { profileId: activeProfile.value });
          const all = (cat?.rows || []).reduce((acc: any[], rw: any) => acc.concat(rw.items || []), []);
          const sim = all.filter((x: any) => x.imdbId !== r.imdbId && (x.kind === r.kind)).slice(0, 12);
          if (!cancelled) setSimilar(sim);
        } catch {}
      } catch (e: any) {
        if (!cancelled) { setErr(e?.message || "Failed"); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  if (loading) return <Skeleton className="h-96 w-full" />;
  if (err) return <Empty icon="⚠" title="Could not load title" hint={err} />;
  if (!item) return <Empty icon="🎬" title="Not found" hint="This title may have been removed." />;

  const title = item.title || item.name || "Untitled";
  const backdrop = item.backdrop || item.backdropUrl || item.poster;
  const local = item.local || null;
  const localFile = local && local.readyFile;
  const seasons = item.seasons || [];
  const currentSeason = seasons.find((s: any) => s.season === season) || seasons[0];
  const eps = currentSeason?.episodes || [];
  const visibleEps = showAllEps ? eps : eps.slice(0, 24);

  async function toggleWanted() {
    const next = !wanted;
    try {
      const r = await rpc("SetWanted", { imdbId: item.imdbId, on: next, title, year: item.year || 0 });
      setWanted(!!r?.on);
    } catch (e: any) { /* ignore */ }
  }

  const LEVELS = ["none", "mild", "moderate", "severe"];
  const PL: Record<string, string> = { nudity: "Nudity", sex: "Sexual content", violence: "Violence", gore: "Gore", language: "Language", drugs: "Drugs & alcohol", frightening: "Frightening scenes" };

  return (
    <div>
      <section class="meta-hero mb-6">
        {backdrop && <img class="backdrop" src={backdrop} alt="" loading="eager" decoding="async" />}
        <div class="scrim" />
        <div class="meta-hero-inner">
          <div class="meta-poster">
            {item.poster
              ? <img src={item.poster} alt={title} loading="eager" decoding="async" />
              : <div class="meta-poster-fallback">{title}</div>}
          </div>
          <div class="meta-info">
            <div class="meta-top">
              <button class="icon-btn" onClick={() => history.back()} aria-label="Back">
                <Icon name="back" size={18} />
              </button>
              <h1 class="meta-title">{title}</h1>
              {item.year ? <span class="meta-year">({item.year})</span> : null}
            </div>
            <div class="hero-meta">
              {item.kind && <span class="badge badge-accent">{item.kind === "series" ? "Series" : "Movie"}</span>}
              {item.imdbRating ? <span class="badge">IMDb {Number(item.imdbRating).toFixed(1)}</span> : null}
              {item.runtimeMinutes ? <span>{item.runtimeMinutes} min</span> : null}
              {item.mpaa ? <span class="badge">{item.mpaa}</span> : null}
              {(item.genres || []).slice(0, 3).map((g: string) => <span key={g} class="badge">{g}</span>)}
              {item.rank ? <span class="badge">IMDb #{item.rank}</span> : null}
              {item.status ? <span class="badge">{item.status}</span> : null}
              {item.nextAirDate ? <span class="badge badge-accent">Next {item.nextAirDate}</span> : null}
              {local?.releaseCount ? <span class="badge badge-accent">In your library</span> : null}
            </div>
            {item.plot && <p class="meta-overview">{item.plot}</p>}
            {item.stars && <p class="meta-stars">{item.stars}</p>}
            <div class="meta-actions">
              {localFile ? (
                <button class="btn btn-primary btn-lg" onClick={() => route("/play/" + local.titleId + "?file=" + encodeURIComponent(localFile))}>
                  <Icon name="play" size={20} /> Watch
                </button>
              ) : (
                <button class="btn btn-primary btn-lg" onClick={() => route("/search?q=" + encodeURIComponent(title + (item.kind === "series" ? " s01e01" : (item.year ? " " + item.year : ""))))}>
                  <Icon name="play" size={20} /> Watch
                </button>
              )}
              {item.trailerId && (
                <button class="btn btn-secondary" onClick={() => setTrailerOpen(true)}>Trailer</button>
              )}
              {item.kind !== "series" && (
                <button class="btn btn-secondary" onClick={() => route("/search?q=" + encodeURIComponent(title + (item.year ? " " + item.year : "")))}>Find releases</button>
              )}
              <button class={"btn " + (wanted ? "btn-primary" : "btn-secondary")} onClick={toggleWanted}>
                {wanted ? "✓ In library" : "+ My list"}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* About */}
      <section class="card mb-4">
        <h2 class="font-semibold mb-2">About</h2>
        {item.plot ? <p class="text-sm text-[var(--muted)] mb-3">{item.plot}</p> : <p class="text-sm text-[var(--muted)] mb-3">Plot metadata is not configured.</p>}
        <dl class="grid grid-cols-2 sm:grid-cols-3 gap-3 text-sm">
          <div><dt class="text-[var(--faint)]">Type</dt><dd>{item.kind === "series" ? "Series" : "Movie"}</dd></div>
          {item.year ? <div><dt class="text-[var(--faint)]">Year</dt><dd>{item.year}</dd></div> : null}
          {item.runtimeMinutes ? <div><dt class="text-[var(--faint)]">Runtime</dt><dd>{item.runtimeMinutes} min</dd></div> : null}
          {item.mpaa ? <div><dt class="text-[var(--faint)]">Rated</dt><dd>{item.mpaa}</dd></div> : null}
          {item.imdbRating ? <div><dt class="text-[var(--faint)]">IMDb</dt><dd>{Number(item.imdbRating).toFixed(1)}/10</dd></div> : null}
          {item.genres?.length ? <div class="col-span-2 sm:col-span-3"><dt class="text-[var(--faint)]">Genres</dt><dd>{item.genres.join(", ")}</dd></div> : null}
          {item.director ? <div class="col-span-2 sm:col-span-3"><dt class="text-[var(--faint)]">Director</dt><dd>{item.director}</dd></div> : null}
          {item.cast?.length ? <div class="col-span-2 sm:col-span-3"><dt class="text-[var(--faint)]">Cast</dt><dd>{item.cast.slice(0, 16).join(", ")}</dd></div> : null}
          <div><dt class="text-[var(--faint)]">IMDb id</dt><dd>{item.imdbId}</dd></div>
        </dl>
      </section>

      {/* Videos / episodes */}
      {item.kind === "series" && seasons.length > 0 && (
        <section class="card mb-4">
          <h2 class="font-semibold mb-2">Episodes</h2>
          <div class="flex gap-2 flex-wrap mb-3">
            {seasons.map((sn: any) => (
              <button key={sn.season} class={"btn btn-small " + (sn.season === season ? "btn-primary" : "btn-secondary")} onClick={() => { setSeason(sn.season); setShowAllEps(false); }}>Season {sn.season}</button>
            ))}
          </div>
          <div class="flex flex-col gap-2">
            {visibleEps.map((ep: any, i: number) => (
              <div key={i} class="flex items-center gap-3 p-2 rounded-[var(--radius-sm)] hover:bg-[var(--panel-2)]">
                {ep.image && <img src={ep.image} alt="" class="w-28 h-16 object-cover rounded-[6px]" loading="lazy" />}
                <div class="flex-1 min-w-0">
                  <div class="font-semibold text-sm truncate">S{ep.season}E{ep.episode} · {ep.name}</div>
                  <div class="text-xs text-[var(--faint)]">{ep.airdate || ""}{ep.runtimeMinutes ? " · " + ep.runtimeMinutes + " min" : ""}{ep.rating ? " · ★ " + ep.rating : ""}</div>
                  {ep.summary && <div class="text-xs text-[var(--muted)] line-clamp-2 mt-1">{ep.summary}</div>}
                </div>
                <button class="btn btn-small btn-secondary" onClick={() => route("/search?q=" + encodeURIComponent(title + " s" + String(ep.season).padStart(2, "0") + "e" + String(ep.episode).padStart(2, "0")))}>Find</button>
              </div>
            ))}
          </div>
          {eps.length > 24 && !showAllEps && (
            <button class="btn btn-secondary btn-small mt-2" onClick={() => setShowAllEps(true)}>Show all {eps.length} episodes</button>
          )}
        </section>
      )}

      {/* Parents guide */}
      <section class="card mb-4">
        <h2 class="font-semibold mb-2">Parents guide</h2>
        {parents || screenwise ? (
          <div class="grid gap-4 md:grid-cols-2">
            <div>
              <ul class="space-y-2">
                {Object.keys(PL).map((k) => {
                  const cats = (parents?.categories) || {};
                  const raw = String(cats[k] || "unknown").toLowerCase();
                  const sev = LEVELS.includes(raw) ? raw : "unknown";
                  const rank = sev === "none" ? 0 : sev === "mild" ? 1 : sev === "moderate" ? 2 : sev === "severe" ? 3 : -1;
                  return (
                    <li key={k} class="flex items-center gap-2 text-sm">
                      <span class="w-32 text-[var(--muted)]">{PL[k]}</span>
                      <span class="flex gap-0.5">
                        {[0,1,2,3].map((i) => <span key={i} class={"inline-block w-3 h-1.5 rounded-sm " + (rank > i ? "bg-[var(--accent)]" : "bg-[var(--panel-3)]")} />)}
                      </span>
                      <span class="text-xs">{sev === "unknown" ? "No data" : sev}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
            {screenwise && (
              <div class="space-y-2 text-sm">
                <div class="flex items-center gap-2"><span class="text-[var(--muted)] w-24">Safety</span><div class="flex-1 h-1.5 rounded-full bg-[var(--panel-3)] overflow-hidden"><div class="h-full bg-[var(--accent)]" style={`width:${Math.max(0, Math.min(100, screenwise.safe || 0))}%`} /></div><b>{screenwise.safe ?? "—"}</b></div>
                <div class="flex items-center gap-2"><span class="text-[var(--muted)] w-24">Wholesome</span><div class="flex-1 h-1.5 rounded-full bg-[var(--panel-3)] overflow-hidden"><div class="h-full bg-[var(--accent)]" style={`width:${Math.max(0, Math.min(100, screenwise.wholesome || 0))}%`} /></div><b>{screenwise.wholesome ?? "—"}</b></div>
                {screenwise.recommendedAge != null && <div><span class="text-[var(--muted)]">Recommended age: </span><b>{screenwise.recommendedAge}+</b></div>}
              </div>
            )}
          </div>
        ) : (
          <p class="text-sm text-[var(--muted)]">Loading advisories… or no data available.</p>
        )}
      </section>

      {/* Similar */}
      {similar.length > 0 && (
        <Shelf title="More like this" items={similar.map((x: any) => ({ ...x, id: x.imdbId }))} />
      )}

      {/* Trailer modal */}
      {trailerOpen && item.trailerId && (
        <div class="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" onClick={() => setTrailerOpen(false)}>
          <div class="w-full max-w-3xl aspect-video bg-black rounded-[var(--radius-lg)] overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <iframe class="w-full h-full" src={"https://www.youtube.com/embed/" + item.trailerId + "?autoplay=1"} title="Trailer" allow="autoplay; encrypted-media" allowFullScreen />
          </div>
        </div>
      )}
    </div>
  );
}
