// One-time CONNECT TICKETS (v16) — the missing link that made "Connect to
// Google / GitHub" dead buttons in the native apps.
//
// The connect routes are top-level OAuth navigations: the provider page must
// be opened in a REAL browser, and the Worker identifies the user through
// cookies (web) — but the desktop / Android apps hold NO cookies. Their
// session lives as Bearer tokens inside the Rust core. So every native press
// of "Connect to …" hit /auth/… with no session and silently bounced back to
// the app ("it just backs me"), even for fully signed-in users.
//
// Tickets fix that without weakening anything:
//   1. The (authenticated, Bearer-based) app calls POST /api/connect/ticket
//      {service: "github" | "drive"} through the core → the Worker seals
//      {userId, service} in the D1 kv table under a random id, TTL 10 min.
//   2. The app opens `${origin}/auth/...?ticket=<id>` in the system browser.
//   3. The connect route consumes the ticket (SINGLE use, deleted on read),
//      resolves the user from it and proceeds with the normal OAuth flow.
//
// Tickets are one-shot, 10-minute, bound to one user and one service, and
// only grant "this user may START an OAuth connect" — nothing else.

import type { Env, UserRow } from "../env";
import { kvDel, kvGet, kvPut } from "../lib/kv";
import { randomToken } from "../util";

const TICKET_TTL_SECONDS = 600; // 10 minutes — plenty for a provider page
export type ConnectService = "github" | "drive";

function ticketKey(id: string): string {
  return `v1:connect_ticket:${id}`;
}

export const CONNECT_PATHS: Record<ConnectService, string> = {
  github: "/auth/github/connect",
  drive: "/auth/drive",
};

/** POST /api/connect/ticket { service } → { url } (absolute, opens in the
 * system browser). The signed-in user comes from requireUser — Bearer auth,
 * which the native core always has. */
export async function issueConnectTicket(env: Env, user: UserRow, service: ConnectService, origin: string): Promise<{ url: string }> {
  const id = randomToken(24);
  await kvPut(env, ticketKey(id), { userId: user.id, service }, { ttlSeconds: TICKET_TTL_SECONDS });
  return { url: `${origin}${CONNECT_PATHS[service]}?ticket=${encodeURIComponent(id)}` };
}

/** Consume a connect ticket: single-use, expiring, service-bound.
 * Returns the user when the ticket is valid for `service`, else null. */
export async function consumeConnectTicket(env: Env, ticketId: string, service: ConnectService): Promise<UserRow | null> {
  const cleaned = ticketId.trim();
  if (!cleaned || cleaned.length > 128) return null;
  const rec = await kvGet<{ userId: string; service: string }>(env, ticketKey(cleaned));
  if (!rec || rec.service !== service || !rec.userId) return null;
  await kvDel(env, ticketKey(cleaned)); // single use — burn before use
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(rec.userId).first<UserRow>();
  return user ?? null;
}
