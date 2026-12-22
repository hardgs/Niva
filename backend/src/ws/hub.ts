// /ws/jobs — live job progress hub.
//
// Protocol: WebSocket, JSON frames.
//   server -> client: {type:"hello"} | {type:"jobs", jobs:[...]} | {type:"pong"}
//   client -> server: {type:"ping"}
//
// Auth: ?token=<access JWT> (browsers cannot set headers on WS) or the
// Authorization header. The hub snapshots the user's jobs from D1 every 2s
// and pushes only when the snapshot changed. Phase 4+ upgrades this to a
// Durable Object fan-out fed by /internal/job-update.

import type { Env } from "../env";
import { json } from "../http";
import { verifyJwt } from "../auth/jwt";
import { sleep } from "../util";
import { jobRowToProtoJSON } from "../rpc/api";

const POLL_INTERVAL_MS = 2000;
const MAX_LIFETIME_MS = 3600_000; // recycle the connection after 1h

export async function handleJobsWs(req: Request, env: Env, execCtx: ExecutionContext): Promise<Response> {
  const upgrade = req.headers.get("upgrade")?.toLowerCase();
  if (upgrade !== "websocket") {
    return json({ code: "failed_precondition", message: "websocket upgrade required" }, 426);
  }

  const url = new URL(req.url);
  const token =
    url.searchParams.get("token") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ??
    "";
  const payload = token ? await verifyJwt(token, env.JWT_SECRET) : null;
  if (!payload) {
    return json({ code: "unauthenticated", message: "invalid or expired token" }, 401);
  }

  const pair = new WebSocketPair();
  const server = pair[1];
  const client = pair[0];
  server.accept();

  let closed = false;
  server.addEventListener("close", () => {
    closed = true;
  });
  server.addEventListener("error", () => {
    closed = true;
  });
  server.addEventListener("message", (event: any) => {
    try {
      const msg = JSON.parse(String(event.data)) as { type?: string };
      if (msg.type === "ping") server.send(JSON.stringify({ type: "pong", t: Date.now() }));
    } catch {
      /* ignore malformed frames */
    }
  });

  const push = async (): Promise<void> => {
    const startedAt = Date.now();
    let lastSnapshot = "";
    try {
      server.send(JSON.stringify({ type: "hello", userId: payload.sub, t: Date.now() }));
      while (!closed && Date.now() - startedAt < MAX_LIFETIME_MS) {
        const res = await env.DB.prepare(
          "SELECT id, user_id, kind, status, stage, progress, detail, error, title_id, release_name, payload, created_at, updated_at FROM jobs WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100",
        )
          .bind(payload.sub)
          .all();
        // v12: emit the SAME camelCase shape as the ListJobs RPC — raw D1
        // rows broke the PWA jobs page (cancellable/releaseName/updatedAt).
        const jobs = (res.results ?? []).map((r) => jobRowToProtoJSON(r as Record<string, unknown>));
        // v12 fix: compare the STABLE part only — stamping t: Date.now() into
        // the compared snapshot made every poll "changed" and defeated the
        // suppression entirely. Serialize {type:"jobs", jobs} for comparison,
        // stamp t only when actually sending.
        const snapshot = JSON.stringify({ type: "jobs", jobs });
        if (snapshot !== lastSnapshot) {
          lastSnapshot = snapshot;
          server.send(JSON.stringify({ type: "jobs", jobs, t: Date.now() }));
        }
        await sleep(POLL_INTERVAL_MS);
      }
    } catch {
      /* connection dropped or DB hiccup — just stop */
    }
    try {
      server.close(1000, "hub stopping");
    } catch {
      /* already closed */
    }
  };

  execCtx.waitUntil(push());
  return new Response(null, { status: 101, webSocket: client });
}
