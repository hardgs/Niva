import { useState, useEffect } from "preact/hooks";
import { rpc } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Downloads() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    rpc("ListPendingDownloads", { profileId: activeProfile.value }).then((r) => {
      if (cancelled) return;
      setItems(r?.items || r?.downloads || []);
      setLoading(false);
    }).catch((e: any) => {
      if (cancelled) return;
      setErr(e?.message || "Failed");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  if (loading) return <div class="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load downloads" hint={err} />;

  return (
    <div>
      <div class="page-head">
        <div>
          <h1 class="page-title">Downloads</h1>
          <p class="page-sub">{items.length} download{items.length === 1 ? "" : "s"}.</p>
        </div>
      </div>
      {items.length === 0 ? <Empty icon="↓" title="No downloads" hint="Downloaded titles appear here for offline viewing." /> : null}
      <div class="flex flex-col gap-3">
        {items.map((d: any, i: number) => {
          return (
            <div key={i} class="card flex items-center gap-4">
              <div class="flex-1 min-w-0">
                <div class="font-semibold truncate">{d.name || d.title || "Download"}</div>
                <div class="text-sm text-[var(--muted)]">{d.reason || "pending"} · {d.createdAt ? new Date(d.createdAt).toLocaleDateString() : ""}</div>
              </div>
              <span class="badge">pending</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}