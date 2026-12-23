// v53 — default profile guarantee for every account (real SQLite via fakeD1).
import { describe, expect, it } from "vitest";
import { fakeD1, fakeEnv } from "./helpers";
import { ensureDefaultProfile } from "../src/lib/profiles";

function seedUser(sqlite: ReturnType<typeof fakeD1>["sqlite"], id: string) {
  const now = Date.now();
  sqlite
    .prepare(
      "INSERT INTO users (id, provider, provider_uid, email, name, avatar_url, created_at, last_login_at) VALUES (?, 'password', ?, '', ?, '', ?, ?)",
    )
    .run(id, id, id, now, now);
}

describe("ensureDefaultProfile (v53)", () => {
  it("creates exactly one Main profile and is idempotent", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedUser(sqlite, "u1");

    const a = await ensureDefaultProfile(env, { id: "u1" });
    const b = await ensureDefaultProfile(env, { id: "u1" });
    expect(a).toBeTruthy();
    expect(b).toBe(a);
    const rows = sqlite.prepare("SELECT id, name, kind, is_kid FROM profiles WHERE user_id = ?").all("u1") as Record<string, unknown>[];
    expect(rows.length).toBe(1);
    expect(rows[0].name).toBe("Main");
    expect(rows[0].kind).toBe("adult");
    expect(Number(rows[0].is_kid)).toBe(0);
  });

  it("returns the oldest existing profile without creating another", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedUser(sqlite, "u1");
    sqlite
      .prepare("INSERT INTO profiles (id, user_id, name, kind, created_at) VALUES (?, ?, ?, ?, ?)")
      .run("p1", "u1", "First", "adult", 1000);

    const id = await ensureDefaultProfile(env, { id: "u1" });
    expect(id).toBe("p1");
    const n = sqlite.prepare("SELECT COUNT(*) AS n FROM profiles WHERE user_id = ?").get("u1") as { n: number };
    expect(Number(n.n)).toBe(1);
  });

  it("adopts legacy profile_id = '' rows into the new profile, same user only", async () => {
    const { db, sqlite } = fakeD1();
    const env = fakeEnv(db);
    seedUser(sqlite, "u1");
    seedUser(sqlite, "u2");
    sqlite.prepare("INSERT INTO favorites (id, user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?, ?)").run("f1", "u1", "", "tt1", 1);
    sqlite.prepare("INSERT INTO favorites (id, user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?, ?)").run("f2", "u2", "", "tt2", 1);
    sqlite.prepare("INSERT INTO watchlist (user_id, profile_id, title_id, added_at) VALUES (?, ?, ?, ?)").run("u1", "", "tt1", 1);

    const id = await ensureDefaultProfile(env, { id: "u1" });
    const fav1 = sqlite.prepare("SELECT profile_id FROM favorites WHERE id = 'f1'").get() as { profile_id: string };
    const fav2 = sqlite.prepare("SELECT profile_id FROM favorites WHERE id = 'f2'").get() as { profile_id: string };
    const wl = sqlite.prepare("SELECT profile_id FROM watchlist WHERE user_id = 'u1'").get() as { profile_id: string };
    expect(fav1.profile_id).toBe(id);
    expect(wl.profile_id).toBe(id);
    expect(fav2.profile_id).toBe(""); // another user's row is untouched
  });
});
