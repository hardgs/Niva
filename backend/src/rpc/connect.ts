// Connect unary dispatcher (https://connectrpc.com) — dual transport.
//
// Every RPC is POST /niva.v1.Api/<Method>. Two request formats are accepted:
//   - content-type: application/json        → Connect-JSON (browser PWA, curl)
//   - content-type: application/proto        → binary protobuf (native clients)
// Both carry `connect-protocol-version: 1` and `authorization: Bearer …`.
// The response mirrors the request format. Per the Connect spec, ERROR
// responses are always JSON `{"code": ..., "message": ...}` with the standard
// HTTP status mapping — regardless of the request content type.
//
// The binary path uses the hand-rolled proto3 wire codec in ./proto.ts, driven
// by the wire schema in proto/niva/v1/wire.json (shared with the Rust core
// and the browser client, so all three agree byte-for-byte).
//
// WatchJob is declared in the .proto as a server-streaming RPC and is
// delivered over WebSocket frames at /ws/jobs — it is NOT a unary method here.

import type { Env, UserRow } from "../env";
import { ConnectError, connectErrorResponse, json, withCors } from "../http";
import { requireUser } from "../auth/session";
import type { JwtPayload } from "../auth/jwt";
import { decodeMessage, encodeMessage, methodSchema } from "./proto";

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

function wantsProto(req: Request): boolean {
  const ct = req.headers.get("content-type") ?? "";
  return /proto/i.test(ct) && !/json/i.test(ct);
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

  const proto = wantsProto(req);
  const schema = proto ? methodSchema(method) : null;
  if (proto && !schema) {
    return withCors(connectErrorResponse("unimplemented", `method niva.v1.Api/${method} has no binary schema (JSON only)`));
  }

  let body: Record<string, unknown> = {};
  if (proto) {
    try {
      const raw = new Uint8Array(await req.arrayBuffer());
      body = raw.length > 0 ? decodeMessage(schema!.request, raw) : {};
    } catch (err) {
      return withCors(
        connectErrorResponse("invalid_argument", `request body is not a valid ${schema!.request} protobuf message (${String(err).slice(0, 120)})`),
      );
    }
  } else {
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
  }

  const { payload, user } = await requireUser(env, req);
  const result = await handler({ req, url, env, execCtx, body, payload, user });

  if (!proto) {
    return withCors(json(result ?? {}));
  }
  const bytes = encodeMessage(schema!.response, result ?? {});
  return withCors(
    new Response(bytes, {
      status: 200,
      headers: { "content-type": "application/proto", "content-length": String(bytes.length) },
    }),
  );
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
