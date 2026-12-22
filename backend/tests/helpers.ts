// Test helper — an in-memory D1 backed by REAL SQLite (node:sqlite), with the
// actual migration files applied. Replaces the hand-written statement
// regexes: new backend SQL (taste profiles, onboarding, snapshots, recs)
// works in tests without per-statement fake logic.
//
// v49: fakeD1() keeps its old { db, rows } shape (rows = live kv table
// contents) so existing kv/cache tests keep passing unchanged.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

function applyMigrations(sqlite: DatabaseSync): void {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const raw = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const stmt of splitSqlStatements(raw)) {
      sqlite.exec(stmt);
    }
  }
}

/** Splits an SQL file into statements, respecting string literals and
 *  BEGIN…END trigger bodies (naive `;` splitting breaks on migration
 *  0008's FTS triggers). Depth tracks only trigger bodies: `BEGIN` after a
 *  CREATE TRIGGER statement opens, its matching `END;` closes. */
function splitSqlStatements(raw: string): string[] {
  const text = raw
    .split(/\r?\n/)
    .filter((l) => !/^\s*--/.test(l))
    .join("\n");
  const out: string[] = [];
  let stmt = "";
  let inString: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; ) {
    const ch = text[i];
    if (inString) {
      stmt += ch;
      if (ch === inString) inString = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      inString = ch;
      stmt += ch;
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < text.length && /[A-Za-z_0-9]/.test(text[j])) j++;
      const word = text.slice(i, j);
      const upper = word.toUpperCase();
      const recent = stmt.slice(-300).toUpperCase();
      if (upper === "BEGIN" && /CREATE\s+TRIGGER\b[\s\S]*$/.test(recent)) depth++;
      else if (upper === "END" && depth > 0) depth--;
      stmt += word;
      i = j;
      continue;
    }
    if (ch === ";" && depth === 0) {
      const s = stmt.trim();
      if (s) out.push(s);
      stmt = "";
      i++;
      continue;
    }
    stmt += ch;
    i++;
  }
  const tail = stmt.trim();
  if (tail) out.push(tail);
  return out;
}


export interface FakeD1 {
  db: D1Database;
  /** Direct SQLite handle — tests can seed rows without D1 SQL. */
  sqlite: DatabaseSync;
  /** Live kv rows (legacy compat: key -> raw value string). */
  rows: Map<string, { value: string; updated_at: number }>;
}

export function fakeD1(): FakeD1 {
  const sqlite = new DatabaseSync(":memory:");
  applyMigrations(sqlite);

  const makeStmt = (sql: string): D1PreparedStatement => {
    let binds: unknown[] = [];
    const stmt: D1PreparedStatement = {
      bind(...args: unknown[]) {
        binds = args;
        return stmt;
      },
      async first<T>() {
        const all = await stmt.all<T>();
        return (all.results && all.results[0]) as T | undefined;
      },
      async all<T>() {
        const started = Date.now();
        try {
          const result = sqlite.prepare(sql).all(...(binds as never[])) as Record<string, unknown>[];
          return {
            results: (result ?? []) as T[],
            success: true,
            meta: { changes: 0, rows_read: result?.length ?? 0, rows_written: 0, duration_ms: Date.now() - started },
          } as unknown as D1Result<T>;
        } catch (err) {
          throw new Error(`fakeD1 all() failed: ${sql.slice(0, 120)} :: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
      async run() {
        const started = Date.now();
        try {
          const info = sqlite.prepare(sql).run(...(binds as never[]));
          return {
            success: true,
            meta: { changes: Number(info?.changes ?? 0), last_row_id: Number(info?.lastInsertRowid ?? 0), duration_ms: Date.now() - started },
          } as unknown as D1Result;
        } catch (err) {
          throw new Error(`fakeD1 run() failed: ${sql.slice(0, 120)} :: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
      async toJSON() {
        return {} as unknown;
      },
      raw() {
        throw new Error("not implemented in fake");
      },
    } as unknown as D1PreparedStatement;
    return stmt;
  };

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    async batch(statements: D1PreparedStatement[]) {
      const out: D1Result[] = [];
      for (const s of statements) out.push(await s.run());
      return out;
    },
    async exec(sqlStr: string) {
      sqlite.exec(sqlStr);
      return {};
    },
    async dump() {
      return new ArrayBuffer(0);
    },
    async withSession() {
      throw new Error("not implemented in fake");
    },
  } as unknown as D1Database;

  // Legacy `rows` view over the kv table — LIVE, backed by SQLite, so both
  // `rows.set("legacy", …)` seeding and `rows.has(...)` assertions reflect
  // the real state after kvPut/kvDel/sweep. Typed as a Map for compat.
  const kvRows = new Map<string, { value: string; updated_at: number }>();
  const kvSelect = sqlite.prepare("SELECT value, updated_at FROM kv WHERE key = ?");
  const kvUp = sqlite.prepare("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
  const kvDelSql = sqlite.prepare("DELETE FROM kv WHERE key = ?");
  type Row = { value: string; updated_at: number };
  interface RowMap {
    has(key: string): boolean;
    get(key: string): Row | undefined;
    set(key: string, r: Row): RowMap;
    delete(key: string): boolean;
  }
  const liveRows: RowMap = {
    has(key: string): boolean {
      return kvSelect.get(key) !== undefined;
    },
    get(key: string): { value: string; updated_at: number } | undefined {
      const row = kvSelect.get(key) as { value: string; updated_at: number } | undefined;
      return row ? { value: String(row.value), updated_at: Number(row.updated_at) } : undefined;
    },
    set(key: string, r: { value: string; updated_at: number }): typeof liveRows {
      kvUp.run(key, r.value, r.updated_at);
      return liveRows;
    },
    delete(key: string): boolean {
      const before = kvSelect.get(key) !== undefined;
      kvDelSql.run(key);
      return before;
    },
  };
  void kvRows;

  return { db, sqlite, rows: liveRows as unknown as Map<string, { value: string; updated_at: number }> };
}

export function fakeEnv(db: D1Database): import("../src/env").Env {
  return {
    DB: db,
    ASSETS: {} as Fetcher,
    JOB_HUB: {} as DurableObjectNamespace,
    // KV intentionally UNBOUND: the two-tier kv layer must degrade to D1.
    JWT_SECRET: "test-secret",
    STREAM_HMAC_SECRET: "test-stream",
    INTERNAL_HMAC_SECRET: "test-internal",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    github_repo: "org/repo",
  } as import("../src/env").Env;
}
