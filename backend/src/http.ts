// HTTP helpers: JSON responses, Connect-style errors, CORS for API routes.

export type ConnectCode =
  | "canceled"
  | "unknown"
  | "invalid_argument"
  | "deadline_exceeded"
  | "not_found"
  | "already_exists"
  | "permission_denied"
  | "resource_exhausted"
  | "failed_precondition"
  | "aborted"
  | "out_of_range"
  | "unimplemented"
  | "internal"
  | "unavailable"
  | "data_loss"
  | "unauthenticated";

const HTTP_STATUS: Record<ConnectCode, number> = {
  canceled: 499,
  unknown: 500,
  invalid_argument: 400,
  deadline_exceeded: 504,
  not_found: 404,
  already_exists: 409,
  permission_denied: 403,
  resource_exhausted: 429,
  failed_precondition: 400,
  aborted: 409,
  out_of_range: 400,
  unimplemented: 501,
  internal: 500,
  unavailable: 503,
  data_loss: 500,
  unauthenticated: 401,
};

/** The HTTP status a ConnectCode maps to (connectErrorResponse + logging). */
export function connectHttpStatus(code: ConnectCode): number {
  return HTTP_STATUS[code];
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export class ConnectError extends Error {
  constructor(
    public code: ConnectCode,
    message: string,
  ) {
    super(message);
    this.name = "ConnectError";
  }
}

export function connectErrorResponse(code: ConnectCode, message: string): Response {
  // Connect error bodies: {"code": "...", "message": "..."}
  return json({ code, message }, HTTP_STATUS[code]);
}

export function withCors(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("access-control-allow-origin", "*");
  out.headers.set("access-control-expose-headers", "content-type, etag");
  return out;
}

export function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      // PUT is the documented native offline flush (PUT /api/watch-progress).
      "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
      "access-control-allow-headers":
        "authorization, content-type, connect-protocol-version, x-niva-signature, x-niva-client, x-niva-refresh, x-niva-admin",
      "access-control-max-age": "86400",
    },
  });
}
