import { useState, useEffect } from "preact/hooks";
import { rpc } from "@/lib/api";
import { activeProfile } from "@/lib/state";
import { Empty } from "@/components/Empty";
import { Skeleton } from "@/components/Skeleton";

export function Playlists() {
  const [playlists, setPlaylists] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  async function load() {
    try {
      const r = await rpc("ListPlaylists", { profileId: activeProfile.value });
      setPlaylists(r?.playlists || r?.items || []);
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
      await rpc("CreatePlaylist", { profileId: activeProfile.value, name: name.trim() });
      setName("");
      await load();
    } catch (e: any) { /* ignore */ }
    setCreating(false);
  }

  async function remove(id: string) {
    try {
      await rpc("DeletePlaylist", { id });
      await load();
    } catch {}
  }

  if (loading) return <div class="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  if (err) return <Empty icon="⚠" title="Could not load playlists" hint={err} />;

  return (
    <div>
      <div class="page-head">
        <h1 class="page-title">Playlists</h1>
        <p class="page-sub">{playlists.length} playlist{playlists.length === 1 ? "" : "s"}.</p>
      </div>
      <form onSubmit={create} class="mb-4 flex gap-2 max-w-md">
        <input class="input" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="New playlist name…" aria-label="Playlist name" />
        <button class="btn btn-primary" type="submit" disabled={creating}>{creating ? "Creating…" : "Create"}</button>
      </form>
      {playlists.length === 0 ? <Empty icon="▶" title="No playlists" hint="Create one to organize titles." /> : null}
      <div class="flex flex-col gap-2">
        {playlists.map((p: any, i: number) => (
          <div key={i} class="card flex items-center gap-4">
            <div class="flex-1 min-w-0">
              <div class="font-semibold truncate">{p.name || p.title}</div>
              <div class="text-xs text-[var(--muted)]">{p.itemCount ?? p.items?.length ?? 0} items</div>
            </div>
            <button class="btn btn-ghost btn-small" onClick={() => remove(p.id)}>Delete</button>
          </div>
        ))}
      </div>
    </div>
  );
}