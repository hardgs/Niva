// JobHub Durable Object (UPDATE 8) — replaces 2 s D1 polling for /ws/jobs.
//
//  - One instance per user (idFromName(user_id)).
//  - In-memory state only: connected WebSockets + last snapshot. On DO restart
//    it re-hydrates from D1 — D1 stays the source of truth, which keeps JobHub
//    compatible with SQLite-backed DOs on the Workers Free plan (no KV-backed
//    storage used).
//  - /internal/job-update ALSO posts to /notify after its D1 write; the DO
//    re-reads the snapshot from D1 and fans out to connected clients.
//  - Client protocol unchanged: {type:"hello"} then {type:"jobs", jobs:[…]}
//    snapshot + deltas, JSON frames.

import type { Env } from "../env";
import { jobRowToProtoJSON } from "../rpc/api";

interface JobRow {
  id: string;
  user_id: string;
  kind: string;
  status: string;
  stage: string;
  progress: number;
  detail: string;
  error: string;
  title_id: string;
  release_name: string;
  created_at: number;
  updated_at: number;
}

export class JobHub implements DurableObject {
  private sockets = new Set<WebSocket>();
  private lastSnapshot = "";
  private hydrating: Promise<void> | null = null;

  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {}

  private userId(): string {
    // Named DO: idFromName(user_id) — the name is the user id.
    return this.state.id.name ?? "";
  }

  /** D1 is the source of truth; the DO only caches the latest snapshot.
   *  v12: mapped to the ListJobs RPC shape (same as ws/hub.ts) so every
   *  client sees JOB_STATUS_* names and camelCase keys. */
  private async snapshotJobs(): Promise<Record<string, unknown>[]> {
    const res = await this.env.DB.prepare(
      "SELECT id, user_id, kind, status, stage, progress, detail, error, title_id, release_name, payload, created_at, updated_at FROM jobs WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100",
    )
      .bind(this.userId())
      .all<JobRow>();
    return (res.results ?? []).map((r) => jobRowToProtoJSON(r as unknown as Record<string, unknown>));
  }

  private async pushSnapshot(force = false): Promise<void> {
    if (this.sockets.size === 0) return;
    const jobs = await this.snapshotJobs();
    // v47 fix: the timestamp moved OUT of the compared string — embedding
    // `t: Date.now()` made every snapshot differ, so the change-suppression
    // guard never suppressed anything and every /notify re-sent identical
    // payloads to every socket (the exact bug ws/hub.ts fixed long ago).
    const snapshot = JSON.stringify({ type: "jobs", jobs });
    if (!force && snapshot === this.lastSnapshot) return;
    this.lastSnapshot = snapshot;
    for (const ws of this.sockets) {
      try {
        ws.send(snapshot);
      } catch {
        this.sockets.delete(ws);
      }
    }
  }

  /** Warm the snapshot once per DO lifetime (re-hydration after restart). */
  private hydrate(): Promise<void> {
    if (!this.hydrating) {
      this.hydrating = this.snapshotJobs().then((jobs) => {
        this.lastSnapshot = JSON.stringify({ type: "jobs", jobs });
      });
    }
    return this.hydrating;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/notify" && req.method === "POST") {
      // Runner update landed in D1 — fan out the fresh snapshot.
      await this.pushSnapshot(true).catch(() => {
        /* a failed fan-out must not fail the runner callback */
      });
      return new Response(JSON.stringify({ ok: true, sockets: this.sockets.size }), {
        headers: { "content-type": "application/json" },
      });
    }

    if (path === "/broadcast" && req.method === "POST") {
      // Generic push frame (e.g. handoff_claimed from UPDATE 11).
      const body = await req.text();
      for (const ws of this.sockets) {
        try {
          ws.send(body);
        } catch {
          this.sockets.delete(ws);
        }
      }
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } });
    }

    if (path === "/ws" || path === "/ws/jobs") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response(JSON.stringify({ code: "failed_precondition", message: "websocket upgrade required" }), {
          status: 426,
          headers: { "content-type": "application/json" },
        });
      }
      const pair = new WebSocketPair();
      const server = pair[1];
      server.accept();
      this.sockets.add(server);
      const close = () => this.sockets.delete(server);
      server.addEventListener("close", close);
      server.addEventListener("error", close);
      server.addEventListener("message", (event: unknown) => {
        try {
          const msg = JSON.parse(String((event as MessageEvent).data)) as { type?: string };
          if (msg.type === "ping") server.send(JSON.stringify({ type: "pong", t: Date.now() }));
        } catch {
          /* ignore malformed frames */
        }
      });
      // Initial hello + snapshot (D1 backfill — same shape the old hub sent).
      server.send(JSON.stringify({ type: "hello", userId: this.userId(), t: Date.now() }));
      this.hydrate()
        .then(() => {
          if (this.lastSnapshot) {
            try {
              server.send(this.lastSnapshot);
            } catch {
              /* dropped */
            }
          }
        })
        .catch(() => {
          /* D1 hiccup — client falls back to /api/jobs polling */
        });
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    return new Response(JSON.stringify({ code: "not_found", message: "unknown JobHub route" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
}
