// Connect-JSON unary dispatcher (https://connectrpc.com).
//
// Every RPC is POST /niva.v1.Api/<Method> with a JSON body and the
// connect-protocol-version header. Errors follow the Connect error schema
// with the standard HTTP status mapping — so a real Connect client
// (typescript-go-swift) can talk to this Worker unchanged, and `buf generate`
// can be introduced later without changing the wire format.

import type { Env, UserRow } from "../env";
import { ConnectError, connectErrorResponse, json, withCors } from "../http";
import { requireUser } from "../auth/session";
import type { JwtPayload } from "../auth/jwt";

const SERVICE_PREFIX = "/niva.v1.Api/";

// Session claims carried into every RPC handler.
export type SessionPayload = Pick<JwtPayload, "sub" | "email" | "name">;

export interface RpcContext {
  req: Request;
  url: URL;
  env: Env;
  execCtx: ExecutionContext;
  body: Record<string, unknown>;
  payload: SessionPayload;
  user: UserRow;
}

type Handler = (c: RpcContext) => Promise<unknown>;

const registry = new Map<string, Handler>();

export function unary(name: string, handler: Handler): void {
  registry.set(name, handler);
}

export async function handleConnect(
  req: Request,
  env: Env,
  url: URL,
  execCtx: ExecutionContext,
): Promise<Response> {
  const method = url.pathname.slice(SERVICE_PREFIX.length);
  if (!method || method.includes("/")) {
    return withCors(connectErrorResponse("not_found", "unknown service path"));
  }
  const handler = registry.get(method);
  if (!handler) {
    return withCors(connectErrorResponse("unimplemented", `unknown method niva.v1.Api/${method}`));
  }
  if (req.method !== "POST") {
    return withCors(connectErrorResponse("unimplemented", "Connect unary requires POST"));
  }

  let body: Record<string, unknown> = {};
  const raw = await req.text();
  if (raw.length > 0) {
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return withCors(connectErrorResponse("invalid_argument", "request body is not valid JSON"));
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return withCors(connectErrorResponse("invalid_argument", "request body must be a JSON object"));
    }
  }

  const { payload, user } = await requireUser(env, req);
  const result = await handler({ req, url, env, execCtx, body, payload, user });
  return withCors(json(result ?? {}));
}

// ---- argument helpers ------------------------------------------------------

/** Returns the first non-empty string among the given keys (camelCase or snake_case). */
export function str(body: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = body[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return "";
}

export function num(body: Record<string, unknown>, key: string, fallback: number): number {
  const v = body[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return fallback;
}

export function bool(body: Record<string, unknown>, ...keys: string[]): boolean {
  for (const k of keys) {
    if (body[k] === true) return true;
  }
  return false;
}
