import type { Env } from "../env";
import { getDriveAccessToken } from "./index";
import { parseEpisodes, canonicalSeries } from "../lib/episodes";
import { imdbSuggest } from "../lib/meta";

type DriveFile = { id: string; name: string; size?: string };

/** Make the library match what is in the user's Drive; returns the available title ids. */
export async function syncLibrary(env: Env, userId: string): Promise<string[]> {
  const token = await getDriveAccessToken(env, userId);
  const found: DriveFile[] = [];
  let page = "";
  do {
    const q = encodeURIComponent("trashed = false and mimeType != 'application/vnd.google-apps.folder'");
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&pageSize=1000&fields=nextPageToken,files(id,name,size)${page}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Drive list failed (${res.status})`); // never prune on a partial list
    const data = (await res.json()) as { files: DriveFile[]; nextPageToken?: string };
    found.push(...data.files);
    page = data.nextPageToken ? `&pageToken=${encodeURIComponent(data.nextPageToken)}` : "";
  } while (page);

  const ids = new Set(found.map((f) => f.id));
  const rows = (await env.DB.prepare("SELECT title_id, file, drive_id FROM drive_files WHERE owner = ?").bind(userId).all<{ title_id: string; file: string; drive_id: string }>()).results ?? [];
  for (const r of rows.filter((r) => !ids.has(r.drive_id))) {
    await env.DB.prepare("DELETE FROM drive_files WHERE title_id = ? AND file = ?").bind(r.title_id, r.file).run();
  }

  const known = new Set(rows.map((r) => r.drive_id));
  const fresh = found.filter((f) => !known.has(f.id) && /\.(mp4|mkv|webm|m4v)$/i.test(f.name) && !/\.[vas]\d\d\./.test(f.name)).slice(0, 15);
  for (const f of fresh) {
    const stem = f.name.replace(/\.[^.]+$/, "");
    const clean = stem.replace(/[._]+/g, " ");
    const ep = parseEpisodes(stem);
    const show = ep?.series ? await canonicalSeries(env, ep.series) : null;
    const name = show?.name ?? (clean.split(/\b(?:S\d{1,2}(?:E\d+)?|19\d\d|20\d\d|480p|720p|1080p|2160p)\b/i)[0].replace(/[([\s-]+$/, "").trim() || clean);
    const year = show ? show.year : Number(clean.match(/\b(19|20)\d\d\b/)?.[0] ?? 0);
    const kind = ep ? "series" : "movie";
    await env.DB.prepare("INSERT INTO titles (id, name, year, kind, releases, created_at) VALUES (?, ?, ?, ?, '[]', ?) ON CONFLICT(name, year) DO NOTHING").bind(crypto.randomUUID(), name, year, kind, Date.now()).run();
    const t = (await env.DB.prepare("SELECT id, releases FROM titles WHERE name = ? AND year = ?").bind(name, year).first<{ id: string; releases: string }>())!;
    const list = JSON.parse(t.releases || "[]") as { file?: string }[];
    if (!list.some((r) => r.file === f.name)) {
      list.push({ releaseName: stem, source: "drive", sizeBytes: Number(f.size ?? 0), seeders: 0, magnet: "", infohash: "", score: 0, reasons: [], file: f.name, hasSubtitle: false, runtimeMinutes: 0, tracks: [] } as { file: string });
      await env.DB.prepare("UPDATE titles SET releases = ? WHERE id = ?").bind(JSON.stringify(list), t.id).run();
    }
    await env.DB.prepare("INSERT OR REPLACE INTO drive_files (title_id, file, drive_id, size, owner, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(t.id, f.name, f.id, Number(f.size ?? 0), userId, Date.now()).run();
  }

  const mine = "SELECT title_id FROM drive_files WHERE (owner = ?1 OR owner IS NULL) AND (file LIKE '%.mp4' OR file LIKE '%.mkv' OR file LIKE '%.webm' OR file LIKE '%.m4v')";
  const bare = (await env.DB.prepare(`SELECT id, name FROM titles WHERE poster_url = '' AND id IN (${mine}) LIMIT 8`).bind(userId).all<{ id: string; name: string }>()).results ?? [];
  await regroup(env, mine, userId);
  for (const t of bare) {
    const hit = (await imdbSuggest(env, t.name)).find((s) => s.image);
    if (hit) await env.DB.prepare("UPDATE titles SET poster_url = ?, imdb_id = ? WHERE id = ?").bind(hit.image, hit.imdbId, t.id).run();
  }
  const have = await env.DB.prepare(`SELECT DISTINCT title_id FROM (${mine})`).bind(userId).all<{ title_id: string }>();
  return (have.results ?? []).map((r) => r.title_id);
}

/** Move episodes filed as their own titles into the series entry (a few per visit). */
async function regroup(env: Env, mine: string, userId: string): Promise<void> {
  const rows = (await env.DB.prepare(`SELECT id, releases FROM titles WHERE imdb_id = '' AND id IN (${mine}) LIMIT 40`).bind(userId).all<{ id: string; releases: string }>()).results ?? [];
  let moved = 0;
  for (const old of rows) {
    const list = JSON.parse(old.releases || "[]") as { releaseName: string }[];
    const ep = parseEpisodes(list[0]?.releaseName ?? "");
    if (!ep?.series || moved++ >= 5) continue;
    const c = await canonicalSeries(env, ep.series);
    if (!c.imdbId) continue;
    await env.DB.prepare("INSERT INTO titles (id, name, year, kind, releases, created_at) VALUES (?, ?, ?, 'series', '[]', ?) ON CONFLICT(name, year) DO NOTHING").bind(crypto.randomUUID(), c.name, c.year, Date.now()).run();
    const to = (await env.DB.prepare("SELECT id, releases FROM titles WHERE name = ? AND year = ?").bind(c.name, c.year).first<{ id: string; releases: string }>())!;
    await env.DB.prepare("UPDATE titles SET kind = 'series', imdb_id = ?, poster_url = ? WHERE id = ?").bind(c.imdbId, c.poster, to.id).run();
    if (to.id === old.id) continue;
    await env.DB.batch([
      env.DB.prepare("UPDATE titles SET releases = ? WHERE id = ?").bind(JSON.stringify([...JSON.parse(to.releases || "[]"), ...list]), to.id),
      env.DB.prepare("UPDATE OR REPLACE drive_files SET title_id = ? WHERE title_id = ?").bind(to.id, old.id),
      env.DB.prepare("DELETE FROM titles WHERE id = ?").bind(old.id),
    ]);
  }
}
