// Nova Worker entry — routing for auth, RPC, WebSocket, streaming, internal.
// Static assets (the official website) are served by the ASSETS binding for
// every path that is not an API route.

import type { Env } from "./env";
import { ConnectError, connectErrorResponse, json, preflight, withCors } from "./http";
import { beginOAuth, oauthCallback, type Provider } from "./auth/providers";
import { handleLogout, handleRefresh, handleSession } from "./auth/session";
import { handleConnect } from "./rpc/connect";
import "./rpc/api"; // registers the 17 unary RPCs
import { handleJobsWs } from "./ws/hub";
import { handleStream } from "./stream";
import { handleInternalUpdate } from "./internal";

const PROVIDERS: Provider[] = ["google", "github"];

async function serveAsset(req: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(req);
  if (res.status !== 404) return res;
  // SPA fallback: unknown extension-less paths get the app shell.
  const url = new URL(req.url);
  if (!url.pathname.includes(".") && (req.method === "GET" || req.method === "HEAD")) {
    return env.ASSETS.fetch(new Request(`${url.origin}/index.html`));
  }
  return res;
}

export default {
  async fetch(req: Request, env: Env, execCtx: ExecutionContext): Promise<Response> {
    if (req.method === "OPTIONS") return preflight();

    const url = new URL(req.url);
    const path = url.pathname;

    try {
      // Liveness probe.
      if (path === "/healthz") return json({ status: "ok", t: Date.now() });

      // ---- OAuth click-auth ----------------------------------------------
      if (path === "/auth/google" || path === "/auth/github") {
        const provider = path === "/auth/google" ? "google" : "github";
        return withCors(beginOAuth(provider, env, url));
      }
      for (const provider of PROVIDERS) {
        if (path === `/auth/${provider}/callback`) {
          return withCors(await oauthCallback(provider, req, env, url));
        }
      }

      // ---- session REST ----------------------------------------------------
      if (path === "/api/session" && (req.method === "GET" || req.method === "POST")) {
        return withCors(await handleSession(req, env));
      }
      if (path === "/api/refresh" && req.method === "POST") {
        return withCors(await handleRefresh(req, env));
      }
      if (path === "/api/logout" && req.method === "POST") {
        return withCors(await handleLogout(req, env));
      }

      // ---- Connect-JSON RPC ------------------------------------------------
      if (path.startsWith("/nova.v1.Api/")) {
        return await handleConnect(req, env, url, execCtx);
      }

      // ---- WebSocket job hub ------------------------------------------------
      if (path === "/ws/jobs") {
        return handleJobsWs(req, env, execCtx);
      }

      // ---- R2 streaming (HMAC token + Range) ---------------------------------
      if (path.startsWith("/stream/")) {
        return await handleStream(req, env, url);
      }

      // ---- runner callbacks (HMAC) ------------------------------------------
      if (path === "/internal/job-update") {
        return await handleInternalUpdate(req, env);
      }

      // ---- static website ----------------------------------------------------
      if (req.method === "GET" || req.method === "HEAD") {
        return await serveAsset(req, env);
      }

      return connectErrorResponse("not_found", "route not found");
    } catch (err) {
      if (err instanceof ConnectError) {
        return withCors(connectErrorResponse(err.code, err.message));
      }
      console.error("unhandled:", err);
      return json({ code: "internal", message: "internal error" }, 500);
    }
  },
};

export type { Env };
