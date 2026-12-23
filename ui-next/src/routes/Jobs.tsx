import { useState, useEffect } from "preact/hooks";
import { rpc } from "@/lib/api";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Jobs() {
  const [jobs, setJobs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  async function load() {
    try {
      const r = await rpc("ListJobs", {});
      setJobs(r?.jobs || r?.items || []);
      setLoading(false);
    } catch (e: any) {
      setErr(e?.message || "Failed");
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function retry(id: string) { try { await rpc("RetryJob", { id }); await load(); } catch {} }
  async function cancel(id: string) { try { await rpc("CancelJob", { id }); await load(); } catch {} }
  async function remove(id: string) { try { await rpc("DeleteJob", { id }); await load(); } catch {} }

  if (loading) return <div class="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load jobs" hint={err} />;

  return (
    <div>
      <div class="page-head">
        <h1 class="page-title">Jobs</h1>
        <p class="page-sub">{jobs.length} job{jobs.length === 1 ? "" : "s"}.</p>
      </div>
      {jobs.length === 0 ? <Empty icon="⚙" title="No jobs" hint="Acquisition and subtitle jobs appear here." /> : null}
      <div class="flex flex-col gap-2">
        {jobs.map((j: any, i: number) => {
          const pct = j.progress != null ? Math.round(j.progress * 100) : null;
          return (
            <div key={i} class="card">
              <div class="flex items-center gap-3">
                <div class="flex-1 min-w-0">
                  <div class="font-semibold truncate">{j.titleName || j.title || j.releaseName || j.id}</div>
                  <div class="text-xs text-[var(--muted)]">{j.status}{j.stage ? " · " + j.stage : ""}{pct != null ? " · " + pct + "%" : ""}</div>
                  {j.error && <div class="text-xs text-[var(--danger)] mt-1">{j.error}</div>}
                  {pct != null && (
                    <div class="mt-2 h-1.5 rounded-full bg-[var(--panel-3)] overflow-hidden">
                      <div class="h-full bg-[var(--accent)] transition-all" style={`width:${pct}%`} />
                    </div>
                  )}
                </div>
                <div class="flex gap-1">
                  {j.status === "failed" && <button class="btn btn-ghost btn-small" onClick={() => retry(j.id)}>Retry</button>}
                  {(j.status === "queued" || j.status === "running") && <button class="btn btn-ghost btn-small" onClick={() => cancel(j.id)}>Cancel</button>}
                  <button class="btn btn-ghost btn-small" onClick={() => remove(j.id)}>Delete</button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}