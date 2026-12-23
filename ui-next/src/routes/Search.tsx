import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc } from "@/lib/api";
import { Tile } from "@/components/Tile";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Search() {
  const { url, route } = useLocation();
  const q = new URLSearchParams(url.split("?")[1] || "").get("q") || "";
  const [query, setQuery] = useState(q);
  const [results, setResults] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  useEffect(() => {
    if (!q) { setResults([]); setSearched(false); return; }
    let cancelled = false;
    setLoading(true);
    setSearched(true);
    rpc("SearchTitles", { query: q }).then((r) => {
      if (cancelled) return;
      setResults(r?.releases || r?.items || r?.titles || []);
      setLoading(false);
    }).catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [q]);

  function submit(e: Event) {
    e.preventDefault();
    if (query.trim()) route("/search?q=" + encodeURIComponent(query.trim()));
  }

  return (
    <div>
      <div class="page-head">
        <div>
          <h1 class="page-title">Search</h1>
          <p class="page-sub">Find titles, people and genres.</p>
        </div>
      </div>
      <form onSubmit={submit} class="mb-6 flex gap-2 max-w-2xl">
        <input class="input" value={query} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} placeholder="Search…" aria-label="Search query" />
        <button class="btn btn-primary" type="submit">Search</button>
      </form>
      {loading && <div class="grid-tiles">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-56 w-full" />)}</div>}
      {!loading && searched && results.length === 0 && <Empty icon="🔍" title="No results" hint={`Nothing found for "${q}". Try a different term.`} />}
      {!loading && results.length > 0 && (
        <>
          <p class="text-sm text-[var(--muted)] mb-3">{results.length} result{results.length === 1 ? "" : "s"}</p>
          <div class="grid-tiles">{results.map((it, i) => <Tile key={i} item={it} />)}</div>
        </>
      )}
      {!searched && !loading && (
        <Empty icon="⌕" title="Start searching" hint="Type a title, person or genre above." />
      )}
    </div>
  );
}