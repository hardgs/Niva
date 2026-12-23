import { useState, useEffect } from "preact/hooks";
import { restJson } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Shelf } from "@/components/Shelf";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Discover() {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    restJson("/api/discover?profile_id=" + encodeURIComponent(activeProfile.value)).then((r) => {
      if (cancelled) return;
      const list = r?.rows || (r?.items ? [r] : []);
      setRows(list);
      setLoading(false);
    }).catch((e: any) => {
      if (cancelled) return;
      setErr(e?.message || "Failed to load");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  if (loading) return <div class="space-y-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-48 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load Discover" hint={err} />;

  const validRows = rows.filter((r: any) => r?.items?.length);
  return (
    <div>
      <div class="page-head">
        <div>
          <h1 class="page-title">Discover</h1>
          <p class="page-sub">Browse curated rows and trending picks.</p>
        </div>
      </div>
      {validRows.length === 0 && <Empty icon="🧭" title="Nothing to discover" hint="Discovery rows will appear here." />}
      {validRows.map((r: any, i: number) => (
        <Shelf key={i} title={r.title || r.name || "Row"} items={r.items} />
      ))}
    </div>
  );
}