// Test helper: an in-memory fake D1 that understands the small set of SQL
// statements the kv/cache layers issue. Enough for unit tests — no SQL engine.

interface Row {
  value: string;
  updated_at: number;
}

export interface FakeD1 {
  db: D1Database;
  rows: Map<string, Row>;
}

export function fakeD1(): FakeD1 {
  const rows = new Map<string, Row>();

  const makeStmt = (sql: string): D1PreparedStatement => {
    let binds: unknown[] = [];
    const stmt: D1PreparedStatement = {
      bind(...args: unknown[]) {
        binds = args;
        return stmt;
      },
      async first<T>() {
        if (/SELECT value FROM kv WHERE key = \?/.test(sql)) {
          const row = rows.get(String(binds[0]));
          return (row ? { value: row.value } : undefined) as T | undefined;
        }
        return undefined as T | undefined;
      },
      async all<T>() {
        return { results: [] as T[], success: true, meta: {} } as D1Result<T>;
      },
      async run() {
        let changes = 0;
        if (/^INSERT INTO kv \(key, value, updated_at\) VALUES \(\?, \?, \?\) ON CONFLICT/.test(sql)) {
          const [key, value] = binds as [string, string];
          rows.set(key, { value: String(value), updated_at: Date.now() });
          changes = 1;
        } else if (/^INSERT INTO kv \(key, value, updated_at\) VALUES \(\?, '1', \?\)/.test(sql)) {
          // Stampede lock: INSERT … ON CONFLICT DO UPDATE … WHERE kv.updated_at < ?
          const [key, now, staleCutoff] = binds as [string, number, number];
          const existing = rows.get(key);
          if (!existing || existing.updated_at < staleCutoff) {
            rows.set(key, { value: "1", updated_at: Number(now) });
            changes = 1;
          } else {
            changes = 0;
          }
        } else if (/^DELETE FROM kv WHERE key = \?/.test(sql)) {
          changes = rows.delete(String(binds[0])) ? 1 : 0;
        } else if (/DELETE FROM kv WHERE key IN/.test(sql)) {
          // Sweep: delete expired envelope rows (the fake parses envelopes itself).
          for (const [key, row] of [...rows.entries()]) {
            try {
              const parsed = JSON.parse(row.value) as { exp?: number | null };
              if (parsed && typeof parsed === "object" && "v" in parsed && parsed.exp !== null && parsed.exp !== undefined) {
                if (parsed.exp <= Number(binds[0])) {
                  rows.delete(key);
                  changes++;
                }
              }
            } catch {
              /* raw row — never swept */
            }
          }
        }
        return { success: true, meta: { changes } } as D1Result;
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
    async dump() {
      return new ArrayBuffer(0);
    },
    async withSession() {
      throw new Error("not implemented in fake");
    },
  } as unknown as D1Database;

  return { db, rows };
}

export function fakeEnv(db: D1Database): import("../src/env").Env {
  return {
    DB: db,
    ASSETS: {} as Fetcher,
    JOB_HUB: {} as DurableObjectNamespace,
    JWT_SECRET: "test-secret",
    STREAM_HMAC_SECRET: "test-stream",
    INTERNAL_HMAC_SECRET: "test-internal",
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    github_repo: "org/repo",
  };
}
