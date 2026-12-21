//! Minimal Connect-JSON client for the `niva.v1.Api` service.
//!
//! Unary RPCs are plain HTTP POSTs carrying JSON:
//!   POST {base}/niva.v1.Api/{Method}
//!   content-type: application/json
//!   connect-protocol-version: 1
//!   authorization: Bearer <access token>
//!
//! The Worker answers in proto-JSON shape; any `{"code": ..., "message": ...}`
//! body is surfaced as a [`ConnectError`].
//!
//! `WatchJob` is a server-streaming RPC delivered over WebSocket on the
//! server side; the core client polls `GetJob` instead — dependency-free,
//! NAT-friendly and sufficient for progress reporting.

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

const CONNECT_HTTP_STATUS: [(&str, u16); 8] = [
    ("unauthenticated", 401),
    ("permission_denied", 403),
    ("not_found", 404),
    ("invalid_argument", 400),
    ("failed_precondition", 412),
    ("unavailable", 503),
    ("deadline_exceeded", 504),
    ("internal", 500),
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

impl NivaClient {
    pub fn new(base: &str) -> Self {
        Self {
            base: base.trim_end_matches('/').to_string(),
            agent: ureq::AgentBuilder::new()
                .timeout(Duration::from_secs(30))
                .build(),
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

    fn call_raw(&self, method: &str, body: &Value, token: Option<&str>) -> Result<Value, ConnectError> {
        let url = format!("{}/niva.v1.Api/{}", self.base, method);
        let mut req = self
            .agent
            .post(&url)
            .set("content-type", "application/json")
            .set("connect-protocol-version", "1");
        if let Some(t) = token {
            req = req.set("authorization", &format!("Bearer {t}"));
        }
        let resp = req.send_json(body).map_err(map_ureq_err)?;
        let status = resp.status();
        let text = resp.into_string().unwrap_or_default();

        if status >= 400 {
            let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let code = parsed
                .get("code")
                .and_then(|v| v.as_str())
                .unwrap_or("internal")
                .to_string();
            let message = parsed
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or(&text)
                .to_string();
            return Err(ConnectError { code, message });
        }
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| ConnectError::new("internal", format!("bad JSON: {e}")))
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
            // Refresh token rejected — drop both tokens.
            self.set_tokens(None, None);
            return Ok(false);
        }
        let body: Value = resp.into_json().map_err(|e| ConnectError::new("internal", format!("bad refresh JSON: {e}")))?;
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

    /// Poll `GetJob` until the job reaches DONE / FAILED / CANCELLED
    /// or `timeout_secs` elapse. Returns the last Job JSON object.
    pub fn wait_job(&self, job_id: &str, timeout_secs: u64) -> Result<Value, ConnectError> {
        let deadline = std::time::Instant::now() + Duration::from_secs(timeout_secs);
        loop {
            let last = self.call("GetJob", &serde_json::json!({ "id": job_id }))?;
            let status = last.get("status").and_then(|v| v.as_str()).unwrap_or("");
            if matches!(status, "JOB_STATUS_DONE" | "JOB_STATUS_FAILED" | "JOB_STATUS_CANCELLED") {
                return Ok(last);
            }
            if std::time::Instant::now() >= deadline {
                return Ok(last);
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
    /// Response: { url, token, mode, expiresAt }.
    pub fn stream_url(&self, title_id: &str, file: &str) -> Result<String, ConnectError> {
        let resp = self.call(
            "GetStreamToken",
            &serde_json::json!({ "titleId": title_id, "file": file }),
        )?;
        let path = resp.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let token = resp.get("token").and_then(|v| v.as_str()).unwrap_or("");
        Ok(format!("{}{}?t={}", self.base, path, token))
    }
}

fn map_ureq_err(e: ureq::Error) -> ConnectError {
    match e {
        ureq::Error::Status(code, resp) => {
            let text = resp.into_string().unwrap_or_default();
            let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let code_name = parsed
                .get("code")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .unwrap_or_else(|| http_to_connect(code));
            ConnectError {
                code: code_name,
                message: parsed
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&text)
                    .to_string(),
            }
        }
        other => ConnectError::new("unavailable", format!("transport: {other}")),
    }
}

fn http_to_connect(status: u16) -> String {
    CONNECT_HTTP_STATUS
        .iter()
        .find(|(_, s)| *s == status)
        .map(|(c, _)| (*c).to_string())
        .unwrap_or_else(|| "internal".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_mapping() {
        assert_eq!(status_for("unauthenticated"), 401);
        assert_eq!(status_for("not_found"), 404);
        assert_eq!(status_for("unknown_code"), 500);
        assert_eq!(http_to_connect(404), "not_found");
        assert_eq!(http_to_connect(418), "internal");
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
}
