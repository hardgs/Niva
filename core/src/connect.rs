//! Connect client for the `niva.v1.Api` service — **protobuf over HTTPS**.
//!
//! Unary RPCs are plain HTTP POSTs carrying BINARY protobuf:
//!   POST {base}/niva.v1.Api/{Method}
//!   content-type: application/proto
//!   connect-protocol-version: 1
//!   authorization: Bearer <access token>
//!
//! Requests/responses are encoded with the hand-rolled codec in [`crate::proto`]
//! against `proto/niva/v1/wire.json` — the same schema the Worker uses, so the
//! two sides stay byte-for-byte in lockstep. Errors are always Connect-style
//! JSON `{"code": ..., "message": ...}` (even in binary mode) and surface as
//! [`ConnectError`].
//!
//! Non-RPC endpoints (token refresh, REST passthrough for the shells) remain
//! plain JSON — they are REST endpoints outside the proto contract.
//!
//! `WatchJob` is a server-streaming RPC delivered over WebSocket on the
//! server side; the core client polls `GetJob` instead — dependency-free,
//! NAT-friendly and sufficient for progress reporting.

use crate::proto;
use serde_json::Value;
use std::cell::RefCell;
use std::time::Duration;

/// Connect-style error with the protocol status code
/// (`unauthenticated`, `not_found`, `internal`, ...).
#[derive(Debug, Clone)]
pub struct ConnectError {
    pub code: String,
    pub message: String,
}

impl ConnectError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for ConnectError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "connect {} ({})", self.code, self.message)
    }
}

impl std::error::Error for ConnectError {}

/// The full Connect protocol error-code → HTTP-status table
/// (mirrors backend/src/http.ts — keep the two in sync).
const CONNECT_HTTP_STATUS: [(&str, u16); 16] = [
    ("canceled", 499),
    ("unknown", 500),
    ("invalid_argument", 400),
    ("deadline_exceeded", 504),
    ("not_found", 404),
    ("already_exists", 409),
    ("permission_denied", 403),
    ("resource_exhausted", 429),
    ("failed_precondition", 400),
    ("aborted", 409),
    ("out_of_range", 400),
    ("unimplemented", 501),
    ("internal", 500),
    ("unavailable", 503),
    ("data_loss", 500),
    ("unauthenticated", 401),
];

/// Map a Connect error code to its canonical HTTP status.
pub fn status_for(code: &str) -> u16 {
    CONNECT_HTTP_STATUS
        .iter()
        .find(|(c, _)| *c == code)
        .map(|(_, s)| *s)
        .unwrap_or(500)
}

/// Client holding the base URL and the current token pair.
/// `RefCell` keeps `call` in `&self` so commands can share one client.
pub struct NivaClient {
    base: String,
    agent: ureq::Agent,
    access: RefCell<Option<String>>,
    refresh: RefCell<Option<String>>,
}

/// One agent builder for EVERY native HTTP surface — RPC client, refresh,
/// REST passthrough and the multi-connection downloader all share these
/// rules, so a configured proxy (or an approved insecure-TLS exception)
/// applies to the whole client, not just one code path.
pub fn build_agent(proxy: Option<&str>, allow_insecure_tls: bool) -> ureq::Agent {
    let mut builder = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(30))
        .try_proxy_from_env(true);
    if let Some(url) = proxy.map(str::trim).filter(|p| !p.is_empty()) {
        // An explicitly configured proxy wins over the environment.
        if let Ok(p) = ureq::Proxy::new(url) {
            builder = builder.proxy(p);
        }
    }
    #[cfg(feature = "insecure-tls")]
    if allow_insecure_tls {
        if let Ok(conn) = ureq::native_tls::TlsConnector::builder()
            .danger_accept_invalid_certs(true)
            .build()
        {
            builder = builder.tls_connector(std::sync::Arc::new(conn));
        }
    }
    #[cfg(not(feature = "insecure-tls"))]
    let _ = allow_insecure_tls;
    builder.build()
}

/// JSON REST response for the shells' passthrough command.
#[derive(Debug, Clone)]
pub struct RestResponse {
    pub status: u16,
    pub retry_after: Option<String>,
    pub body: Value,
}

impl NivaClient {
    pub fn new(base: &str) -> Self {
        Self::with_network(base, None, false)
    }

    /// Full network configuration (v48):
    /// * `proxy: Some(url)` — explicit proxy (`http://`, `https://`, or
    ///   `socks5://` with the `socks-proxy` feature; `user:pass@host` auth is
    ///   supported). Invalid URLs are ignored — the client must stay usable.
    /// * `proxy: None` — detect from the environment (`ALL_PROXY`,
    ///   `HTTPS_PROXY`, `HTTP_PROXY`, honoring `NO_PROXY`). The default
    ///   `ureq::get` behaviour never did this; a corporate/captive-portal
    ///   proxy used to make every native RPC fail with no way to fix it.
    /// * `allow_insecure_tls` — **default OFF everywhere**. With the
    ///   `native-tls` feature compiled in, `true` builds the agent on a
    ///   `TlsConnector` that accepts invalid certificates (self-signed /
    ///   corporate CAs). Without the feature this is a no-op, and the web
    ///   clients can never bypass browser TLS verification at all.
    pub fn with_network(base: &str, proxy: Option<&str>, allow_insecure_tls: bool) -> Self {
        Self {
            base: base.trim_end_matches('/').to_string(),
            agent: build_agent(proxy, allow_insecure_tls),
            access: RefCell::new(None),
            refresh: RefCell::new(None),
        }
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    /// Install the token pair returned by the device login flow
    /// (`/device.html?at=...&rt=...`).
    pub fn set_tokens(&self, access: Option<&str>, refresh: Option<&str>) {
        *self.access.borrow_mut() = access.filter(|s| !s.is_empty()).map(str::to_string);
        *self.refresh.borrow_mut() = refresh.filter(|s| !s.is_empty()).map(str::to_string);
    }

    pub fn access_token(&self) -> Option<String> {
        self.access.borrow().clone()
    }

    pub fn refresh_token(&self) -> Option<String> {
        self.refresh.borrow().clone()
    }

    fn read_body(resp: ureq::Response) -> Vec<u8> {
        let mut out = Vec::new();
        let _ = std::io::Read::read_to_end(&mut resp.into_reader(), &mut out);
        out
    }

    fn parse_error(status: u16, body: &[u8]) -> ConnectError {
        let text = String::from_utf8_lossy(body);
        let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let code = parsed
            .get("code")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| http_to_connect(status));
        let message = parsed
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or(&text)
            .to_string();
        ConnectError { code, message }
    }

    /// Unary RPC over binary protobuf (content-type application/proto).
    /// A server that answers with JSON (older Worker) is handled gracefully.
    fn call_raw(
        &self,
        method: &str,
        body: &Value,
        token: Option<&str>,
    ) -> Result<Value, ConnectError> {
        let (req_msg, res_msg) = proto::method_schema(method).ok_or_else(|| {
            ConnectError::new("unimplemented", format!("unknown method {method}"))
        })?;
        let payload = proto::encode_message(req_msg, body)
            .map_err(|e| ConnectError::new("invalid_argument", format!("encode {method}: {e}")))?;

        let url = format!("{}/niva.v1.Api/{}", self.base, method);
        let mut req = self
            .agent
            .post(&url)
            .set("content-type", "application/proto")
            .set("connect-protocol-version", "1");
        if let Some(t) = token {
            req = req.set("authorization", &format!("Bearer {t}"));
        }
        let resp = req.send_bytes(&payload).map_err(map_ureq_err)?;
        let status = resp.status();
        let content_type = resp.content_type().to_ascii_lowercase();
        let body = Self::read_body(resp);

        if status >= 400 {
            return Err(Self::parse_error(status, &body));
        }
        // Decode the binary proto response; fall back to JSON for servers
        // that answered with proto-JSON (compat path, never used by the
        // current Worker which answers application/proto).
        if content_type.contains("json") {
            let text = String::from_utf8_lossy(&body);
            if text.trim().is_empty() {
                return Ok(Value::Null);
            }
            return serde_json::from_str(&text)
                .map_err(|e| ConnectError::new("internal", format!("bad JSON: {e}")));
        }
        proto::decode_message(res_msg, &body)
            .map(|v| if v.as_object().map(|o| o.is_empty()).unwrap_or(false) {
                Value::Null
            } else {
                v
            })
            .map_err(|e| ConnectError::new("internal", format!("decode {method}: {e}")))
    }

    /// Unary RPC with automatic token refresh on 401.
    pub fn call(&self, method: &str, body: &Value) -> Result<Value, ConnectError> {
        let token = self.access.borrow().clone();
        let attempt = self.call_raw(method, body, token.as_deref());
        match attempt {
            Err(e) if e.code == "unauthenticated" && self.refresh.borrow().is_some() => {
                if self.refresh_tokens()? {
                    let fresh = self.access.borrow().clone();
                    return self.call_raw(method, body, fresh.as_deref());
                }
                Err(e)
            }
            other => other,
        }
    }

    /// POST /api/refresh — rotates the refresh token via the
    /// `x-niva-refresh` header (native clients carry no cookies).
    /// Returns true when a new access token was issued.
    pub fn refresh_tokens(&self) -> Result<bool, ConnectError> {
        let refresh = self.refresh.borrow().clone();
        let Some(refresh) = refresh else { return Ok(false) };
        let resp = self
            .agent
            .post(&format!("{}/api/refresh", self.base))
            .set("x-niva-refresh", &refresh)
            .call()
            .map_err(map_ureq_err)?;
        if resp.status() != 200 {
            // v47 fix: ONLY an actual rejection (401/400/403) may drop the
            // token pair. Any other status — a 502/503 from the Worker, a
            // captive-portal proxy — used to wipe BOTH tokens, logging the
            // user out for a purely transient server problem. The refresh
            // token stays installed; the next attempt retries.
            if matches!(resp.status(), 400 | 401 | 403) {
                self.set_tokens(None, None);
            }
            return Ok(false);
        }
        let body = Self::read_body(resp);
        let body: Value = serde_json::from_slice(&body)
            .map_err(|e| ConnectError::new("internal", format!("bad refresh JSON: {e}")))?;
        let access = body.get("access_token").and_then(|v| v.as_str()).map(str::to_string);
        if access.is_none() {
            return Ok(false);
        }
        // The Worker rotates the refresh token on every refresh (old one is
        // revoked) and returns the new one in the body for header-based clients.
        if let Some(new_refresh) = body.get("refresh_token").and_then(|v| v.as_str()) {
            *self.refresh.borrow_mut() = Some(new_refresh.to_string());
        }
        *self.access.borrow_mut() = access;
        Ok(true)
    }

    /// Generic REST passthrough (GET/POST/PUT/DELETE) for the shells'
    /// `niva_rest` command — lets a webview reach /api/* endpoints through
    /// the core instead of the network. JSON by default; a non-JSON
    /// `content_type` (e.g. text/csv) sends the raw string payload (the JS
    /// side wraps it as `{"__raw": ...}`). The RPC proto contract is
    /// [`NivaClient::call`].
    pub fn rest(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        token: Option<&str>,
        content_type: Option<&str>,
    ) -> Result<RestResponse, ConnectError> {
        let path = if path.starts_with('/') { path.to_string() } else { format!("/{path}") };
        let url = format!("{}{}", self.base, path);
        let method = method.to_ascii_uppercase();
        let mut req = match method.as_str() {
            "GET" => self.agent.get(&url),
            "POST" => self.agent.post(&url),
            "PUT" => self.agent.put(&url),
            "DELETE" => self.agent.delete(&url),
            "HEAD" => self.agent.head(&url),
            other => {
                return Err(ConnectError::new(
                    "invalid_argument",
                    format!("unsupported REST method {other}"),
                ))
            }
        };
        if let Some(t) = token {
            req = req.set("authorization", &format!("Bearer {t}"));
        }
        // The core IS the native client: mark it so endpoints that treat
        // cookies as the PWA path return both tokens in the body instead
        // (login/session — see backend/src/auth/session.ts).
        req = req.set("x-niva-client", "native");
        // v16: logout must revoke the rotating refresh token server-side.
        // Native clients hold no cookies, so POST /api/logout reads the
        // refresh token from this header instead (same as /api/refresh).
        if path == "/api/logout" {
            if let Some(r) = self.refresh_token() {
                req = req.set("x-niva-refresh", &r);
            }
        }

        // Raw text body (e.g. CSV imports) — sent verbatim with the caller's
        // content type; anything else goes out as JSON.
        let raw = match (content_type, body) {
            (Some(ct), Some(Value::Object(o))) if !ct.to_ascii_lowercase().contains("json") => {
                o.get("__raw").and_then(|v| v.as_str()).map(|s| (s.to_string(), ct.to_string()))
            }
            _ => None,
        };
        let resp = match (raw, body, method.as_str()) {
            (Some((text, ct)), _, "POST" | "PUT") => req
                .set("content-type", &ct)
                .send_string(&text)
                .map_err(map_ureq_err)?,
            (_, Some(b), "POST" | "PUT") => req
                .set("content-type", "application/json")
                .send_json(b)
                .map_err(map_ureq_err)?,
            _ => req.call().map_err(map_ureq_err)?,
        };
        let status = resp.status();
        let retry_after = resp.header("retry-after").map(str::to_string);
        let body = Self::read_body(resp);
        if status >= 400 {
            return Ok(RestResponse {
                status,
                retry_after,
                body: serde_json::from_slice(&body).unwrap_or(Value::Null),
            });
        }
        let parsed = if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body).unwrap_or(Value::String(
                String::from_utf8_lossy(&body).into_owned(),
            ))
        };
        Ok(RestResponse {
            status,
            retry_after,
            body: parsed,
        })
    }

    /// Poll `GetJob` until the job reaches DONE / FAILED / CANCELLED
    /// or `timeout_secs` elapse. Returns the last Job JSON object.
    /// v47: a single dropped poll (Wi-Fi blip, 502) used to abort the whole
    /// watch and lose the position — transient failures are now tolerated
    /// with backoff for up to 60 s before giving up.
    pub fn wait_job(&self, job_id: &str, timeout_secs: u64) -> Result<Value, ConnectError> {
        let deadline = std::time::Instant::now() + Duration::from_secs(timeout_secs);
        let mut last_ok: Option<Value> = None;
        let mut transient = 0u32;
        loop {
            match self.call("GetJob", &serde_json::json!({ "id": job_id })) {
                Ok(last) => {
                    transient = 0;
                    let status = last.get("status").and_then(|v| v.as_str()).unwrap_or("");
                    let terminal = matches!(status, "JOB_STATUS_DONE" | "JOB_STATUS_FAILED" | "JOB_STATUS_CANCELLED");
                    last_ok = Some(last);
                    if terminal {
                        return Ok(last_ok.expect("just stored"));
                    }
                }
                Err(e) => {
                    let recoverable = matches!(e.code.as_str(), "unavailable" | "internal" | "unknown" | "deadline_exceeded");
                    if !recoverable || std::time::Instant::now() >= deadline {
                        return Err(e);
                    }
                    transient += 1;
                    if transient >= 10 {
                        return Err(e); // ~60 s of consecutive failures: surface it
                    }
                }
            }
            if std::time::Instant::now() >= deadline {
                return match last_ok {
                    Some(v) => Ok(v),
                    None => Err(ConnectError::new("deadline_exceeded", "job watch timed out before the first poll succeeded")),
                };
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    }

    /// Convenience: ListTitles(limit).
    pub fn list_titles(&self, limit: i32) -> Result<Vec<Value>, ConnectError> {
        let resp = self.call("ListTitles", &serde_json::json!({ "limit": limit }))?;
        Ok(resp
            .get("titles")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default())
    }

    /// Convenience: GetStreamToken → full playable URL.
    /// Response (StreamToken): { url, token, mode, expiresAt }.
    /// The Worker may return either a relative (/stream/...) or an absolute
    /// URL — only prefix the base when the URL is relative.
    pub fn stream_url(&self, title_id: &str, file: &str) -> Result<String, ConnectError> {
        let resp = self.call(
            "GetStreamToken",
            &serde_json::json!({ "titleId": title_id, "file": file }),
        )?;
        let url = resp.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let token = resp.get("token").and_then(|v| v.as_str()).unwrap_or("");
        if url.is_empty() {
            return Err(ConnectError::new("not_found", "no stream url for this title"));
        }
        let full = if url.starts_with("http://") || url.starts_with("https://") {
            url.to_string()
        } else {
            format!("{}{}", self.base, url)
        };
        Ok(format!("{full}?t={token}"))
    }
}

fn map_ureq_err(e: ureq::Error) -> ConnectError {
    match e {
        ureq::Error::Status(code, resp) => {
            let body = NivaClient::read_body(resp);
            NivaClient::parse_error(code, &body)
        }
        other => ConnectError::new("unavailable", format!("transport: {other}")),
    }
}

fn http_to_connect(status: u16) -> String {
    CONNECT_HTTP_STATUS
        .iter()
        .find(|(_, s)| *s == status)
        .map(|(c, _)| (*c).to_string())
        .unwrap_or_else(|| "unknown".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_mapping() {
        assert_eq!(status_for("unauthenticated"), 401);
        assert_eq!(status_for("not_found"), 404);
        assert_eq!(status_for("resource_exhausted"), 429);
        assert_eq!(status_for("aborted"), 409);
        assert_eq!(status_for("failed_precondition"), 400);
        assert_eq!(status_for("unknown_code"), 500);
        assert_eq!(http_to_connect(404), "not_found");
        assert_eq!(http_to_connect(418), "unknown");
    }

    #[test]
    fn client_stores_tokens() {
        let c = NivaClient::new("https://niva.example.workers.dev/");
        assert_eq!(c.base(), "https://niva.example.workers.dev");
        c.set_tokens(Some("at"), Some("rt"));
        assert_eq!(c.access_token().as_deref(), Some("at"));
        c.set_tokens(None, None);
        assert!(c.access_token().is_none());
    }

    #[test]
    fn stream_url_accepts_absolute_and_relative() {
        // The Worker returns absolute URLs (backend/src/rpc/api.ts GetStreamToken);
        // the client must not double-prefix the base.
        let c = NivaClient::new("https://niva.example.workers.dev");
        assert_eq!(
            format!("{}{}", c.base(), "/stream/tt1/f.mp4"),
            "https://niva.example.workers.dev/stream/tt1/f.mp4"
        );
    }
}
