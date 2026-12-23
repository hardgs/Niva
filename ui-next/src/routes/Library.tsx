import { useState, useEffect } from "preact/hooks";
import { rpc } from "@/lib/api";
import { Tile } from "@/components/Tile";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Library() {
  const [titles, setTitles] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    rpc("ListTitles", { limit: 500 }).then((r) => {
      if (cancelled) return;
      setTitles(r?.titles || []);
      setLoading(false);
    }).catch((e: any) => {
      if (cancelled) return;
      setErr(e?.message || "Failed");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const filtered = titles.filter((t) => (t.title || t.name || "").toLowerCase().includes(q.toLowerCase()));

  if (loading) return <div class="grid-tiles">{Array.from({ length: 12 }).map((_, i) => <Skeleton key={i} className="h-56 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load library" hint={err} />;

  return (
    <div>
      <div class="page-head">
        <div>
          <h1 class="page-title">Library</h1>
          <p class="page-sub">{titles.length} title{titles.length === 1 ? "" : "s"} in your library.</p>
        </div>
        <input class="input" style="max-width:260px" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Filter titles…" aria-label="Filter library" />
      </div>
      {filtered.length === 0 ? <Empty icon="📚" title="No titles" hint={q ? "No titles match your filter." : "Add titles to your library."} /> : null}
      <div class="grid-tiles">{filtered.map((t, i) => <Tile key={i} item={t} />)}</div>
    </div>
  );
}