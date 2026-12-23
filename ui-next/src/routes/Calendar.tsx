import { useState, useEffect } from "preact/hooks";
import { restJson } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Calendar() {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    restJson("/api/calendar?profile_id=" + encodeURIComponent(activeProfile.value) + "&month=" + month).then((r) => {
      if (cancelled) return;
      setItems(r?.items || []);
      setLoading(false);
    }).catch((e: any) => {
      if (cancelled) return;
      setErr(e?.message || "Failed");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [month]);

  function shift(delta: number) {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }

  if (loading) return <div class="space-y-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load calendar" hint={err} />;

  return (
    <div>
      <div class="page-head">
        <div>
          <h1 class="page-title">Calendar</h1>
          <p class="page-sub">Upcoming episodes for your followed titles.</p>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-ghost btn-small" onClick={() => shift(-1)}>← Prev</button>
          <span class="btn btn-ghost btn-small" aria-disabled="true">{month}</span>
          <button class="btn btn-ghost btn-small" onClick={() => shift(1)}>Next →</button>
        </div>
      </div>
      {items.length === 0 ? <Empty icon="📅" title="Nothing airing" hint="Follow titles to populate your calendar." /> : null}
      <div class="flex flex-col gap-2">
        {items.map((it: any, i: number) => (
          <div key={i} class="card flex items-center gap-4">
            <div class="text-sm font-semibold tabular-nums w-28">{it.airDateLocal || (it.airedAt ? new Date(it.airedAt).toLocaleDateString() : "")}</div>
            <div class="flex-1 min-w-0">
              <div class="font-semibold truncate">{it.title}</div>
              <div class="text-xs text-[var(--muted)]">S{it.season}E{it.episode}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}