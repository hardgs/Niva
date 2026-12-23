import { useState, useEffect } from "preact/hooks";
import { useLocation } from "preact-iso";
import { rpc } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Profiles() {
  const { route } = useLocation();
  const [profiles, setProfiles] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  async function load() {
    try {
      const r = await rpc("ListProfiles", {});
      setProfiles(r?.profiles || r?.items || []);
      setLoading(false);
    } catch (e: any) {
      setErr(e?.message || "Failed");
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function create(e: Event) {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    try {
      await rpc("CreateProfile", { name: name.trim() });
      setName("");
      await load();
    } catch {}
    setCreating(false);
  }

  async function switchTo(id: string) {
    try {
      await rpc("SwitchProfile", { profileId: id });
      (activeProfile as any).value = id;
      try { localStorage.setItem("niva.profile", id); } catch {}
      route("/home");
    } catch {}
  }

  async function remove(id: string) {
    try {
      await rpc("DeleteProfile", { id });
      await load();
    } catch {}
  }

  if (loading) return <div class="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load profiles" hint={err} />;

  return (
    <div>
      <div class="page-head">
        <h1 class="page-title">Profiles</h1>
        <p class="page-sub">Each profile keeps its own progress, lists and parental limits.</p>
      </div>
      <form onSubmit={create} class="mb-4 flex gap-2 max-w-md">
        <input class="input" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="New profile name…" aria-label="Profile name" />
        <button class="btn btn-primary" type="submit" disabled={creating}>{creating ? "Creating…" : "Create"}</button>
      </form>
      {profiles.length === 0 ? <Empty icon="👤" title="No profiles" hint="Create one to get started." /> : null}
      <div class="flex flex-col gap-2">
        {profiles.map((p: any, i: number) => {
          const active = activeProfile.value === p.id;
          return (
            <div key={i} class={"card flex items-center gap-4 " + (active ? "ring-2 ring-[var(--accent)]" : "")}>
              <div class="flex-1 min-w-0">
                <div class="font-semibold truncate">{p.name || p.label}</div>
                <div class="text-xs text-[var(--muted)]">{p.kind || "adult"}{active ? " · active" : ""}</div>
              </div>
              {!active && <button class="btn btn-ghost btn-small" onClick={() => switchTo(p.id)}>Switch</button>}
              <button class="btn btn-ghost btn-small" onClick={() => remove(p.id)}>Delete</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}