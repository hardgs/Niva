//! Minimal protobuf (proto3) wire codec for the `niva.v1.Api` service —
//! dependency-free, byte-compatible with the Worker's codec in
//! `backend/src/rpc/proto.ts`, driven by the SAME schema:
//! `proto/niva/v1/wire.json` (single source of truth, embedded here).
//!
//! Conventions (identical to the Worker codec)
//!   - camelCase JSON keys ↔ field numbers, exactly as the handlers emit them.
//!   - proto3: default values (0, "", false) are not serialized; missing
//!     fields decode to "absent".
//!   - enums travel as varints on the wire and as their VALUE NAMES in JSON
//!     ("JOB_STATUS_DONE"), matching the Connect-JSON shape.
//!   - "json" fields are arbitrary JSON documents carried as length-delimited
//!     UTF-8 (a proto `bytes` field).
//!   - Unknown fields are skipped on decode (forward compatibility).
//!   - Repeated fields encode EVERY element (including empty strings) —
//!     singular empty strings are skipped as proto3 defaults.

use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::sync::OnceLock;

const WIRE_JSON: &str = include_str!("../../proto/niva/v1/wire.json");

// `pub` (v16): `Wire::messages()` is a `pub fn` returning this type, so a
// private `WireField` tripped the `private_interfaces` lint during the
// release build. The fields stay private — callers only need the name.
#[derive(serde::Deserialize)]
pub struct WireField {
    n: u32,
    k: String,
    t: String,
}

#[derive(serde::Deserialize)]
struct WireDoc {
    enums: BTreeMap<String, BTreeMap<String, i64>>,
    messages: BTreeMap<String, Vec<WireField>>,
    methods: BTreeMap<String, Vec<String>>,
}

pub struct Wire {
    enums: BTreeMap<String, BTreeMap<String, i64>>,
    messages: BTreeMap<String, Vec<WireField>>,
    methods: BTreeMap<String, Vec<String>>,
}

impl Wire {
    fn load() -> Self {
        let doc: WireDoc = serde_json::from_str(WIRE_JSON)
            .expect("proto/niva/v1/wire.json must be a valid wire schema");
        Self {
            enums: doc.enums,
            messages: doc.messages,
            methods: doc.methods,
        }
    }

    pub fn messages(&self) -> &BTreeMap<String, Vec<WireField>> {
        &self.messages
    }

    pub fn enums(&self) -> &BTreeMap<String, BTreeMap<String, i64>> {
        &self.enums
    }

    /// `Method` → (request message, response message).
    pub fn method_schema(&self, method: &str) -> Option<(&str, &str)> {
        let pair = self.methods.get(method)?;
        Some((
            pair.first()?.as_str(),
            pair.get(1)?.as_str(),
        ))
    }
}

fn wire() -> &'static Wire {
    static WIRE: OnceLock<Wire> = OnceLock::new();
    WIRE.get_or_init(Wire::load)
}

/// `Method` → (request message, response message).
pub fn method_schema(method: &str) -> Option<(&'static str, &'static str)> {
    wire().method_schema(method)
}

// ------------------------------------------------------------------ writer

struct Writer {
    buf: Vec<u8>,
}

impl Writer {
    fn new() -> Self {
        Self { buf: Vec::new() }
    }

    fn varint(&mut self, v: u64) {
        let mut x = v;
        loop {
            if x < 0x80 {
                self.buf.push(x as u8);
                return;
            }
            self.buf.push(((x & 0x7f) | 0x80) as u8);
            x >>= 7;
        }
    }

    fn tag(&mut self, field: u32, wire_type: u8) {
        self.varint((field as u64) * 8 + wire_type as u64);
    }

    fn bytes(&mut self, b: &[u8]) {
        self.varint(b.len() as u64);
        self.buf.extend_from_slice(b);
    }

    fn double(&mut self, v: f64) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    fn float(&mut self, v: f32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }
}

// ------------------------------------------------------------------ reader

struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn eof(&self) -> bool {
        self.pos >= self.buf.len()
    }

    /// Full 64-bit varint (up to 10 bytes), accumulated in u64 — no f64
    /// precision loss (the JS codec needs the BigInt dance; Rust does not).
    fn varint(&mut self) -> Result<u64, String> {
        let mut out: u64 = 0;
        let mut shift: u32 = 0;
        loop {
            if self.pos >= self.buf.len() {
                return Err("truncated varint".into());
            }
            let b = self.buf[self.pos];
            self.pos += 1;
            out |= ((b & 0x7f) as u64) << shift;
            if b & 0x80 == 0 {
                return Ok(out);
            }
            shift += 7;
            if shift > 63 {
                return Err("varint too long".into());
            }
        }
    }

    fn tag(&mut self) -> Result<(u32, u8), String> {
        let key = self.varint()?;
        Ok(((key / 8) as u32, (key % 8) as u8))
    }

    fn slice(&mut self) -> Result<&'a [u8], String> {
        let n = self.varint()? as usize;
        // v47: checked arithmetic — a hostile/buggy server can encode a length
        // that overflows `pos + n` on 64-bit (n close to usize::MAX), which
        // made the old comparison pass and the slice panic on the client
        // thread. checked_add catches the overflow and reports truncation.
        let end = self
            .pos
            .checked_add(n)
            .filter(|end| *end <= self.buf.len())
            .ok_or("truncated field")?;
        let out = &self.buf[self.pos..end];
        self.pos = end;
        Ok(out)
    }

    fn skip(&mut self, wire_type: u8) -> Result<(), String> {
        match wire_type {
            0 => {
                self.varint()?;
                Ok(())
            }
            1 => {
                let end = self
                    .pos
                    .checked_add(8)
                    .filter(|end| *end <= self.buf.len())
                    .ok_or("truncated 64-bit")?;
                self.pos = end;
                Ok(())
            }
            2 => {
                let n = self.varint()? as usize;
                let end = self
                    .pos
                    .checked_add(n)
                    .filter(|end| *end <= self.buf.len())
                    .ok_or("truncated field")?;
                self.pos = end;
                Ok(())
            }
            5 => {
                let end = self
                    .pos
                    .checked_add(4)
                    .filter(|end| *end <= self.buf.len())
                    .ok_or("truncated 32-bit")?;
                self.pos = end;
                Ok(())
            }
            other => Err(format!("unsupported wire type {other}")),
        }
    }
}

// ------------------------------------------------------------------ encode helpers

/// Coerce a JSON value into a finite number (number or numeric string).
fn as_number(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => {
            let f = n.as_f64()?;
            if f.is_finite() {
                Some(f)
            } else {
                None
            }
        }
        Value::String(s) if !s.is_empty() => s.parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}

fn encode_field(w: &mut Writer, field: &WireField, value: &Value) -> Result<(), String> {
    if let Some(inner) = field.t.strip_prefix("repeated:") {
        let Some(items) = value.as_array() else {
            return Ok(()); // not an array — nothing to encode
        };
        // proto3 repeated: EVERY element is encoded, even empty strings
        // (one length-delimited element per item, or the list silently
        // shrinks on the other side).
        for item in items {
            encode_scalar(w, field.n, inner, item, true)?;
        }
        return Ok(());
    }
    encode_scalar(w, field.n, &field.t, value, false)
}

fn encode_scalar(
    w: &mut Writer,
    field_no: u32,
    ty: &str,
    value: &Value,
    in_repeated: bool,
) -> Result<(), String> {
    match ty {
        "string" => {
            let Some(s) = value.as_str() else { return Ok(()) };
            if s.is_empty() && !in_repeated {
                return Ok(()); // proto3 default (singular only)
            }
            w.tag(field_no, 2);
            w.bytes(s.as_bytes());
            Ok(())
        }
        "json" => {
            if value.is_null() {
                return Ok(());
            }
            let doc = serde_json::to_string(value)
                .map_err(|e| format!("json field serialize: {e}"))?;
            w.tag(field_no, 2);
            w.bytes(doc.as_bytes());
            Ok(())
        }
        "bool" => {
            if value.as_bool() != Some(true) {
                return Ok(()); // proto3 default false
            }
            w.tag(field_no, 0);
            w.varint(1);
            Ok(())
        }
        "int32" | "int64" | "uint32" => {
            let Some(n) = as_number(value) else { return Ok(()) };
            let int = n.trunc();
            if int == 0.0 {
                return Ok(()); // proto3 default 0
            }
            w.tag(field_no, 0);
            // Negative int32/int64 travel as sign-extended two's-complement
            // 64-bit varints (i64 as u64 wraps to exactly that).
            let raw = if ty == "uint32" {
                (int as u32) as u64
            } else {
                (int as i64) as u64
            };
            w.varint(raw);
            Ok(())
        }
        "double" => {
            let Some(n) = as_number(value) else { return Ok(()) };
            if n == 0.0 {
                return Ok(());
            }
            w.tag(field_no, 1);
            w.double(n);
            Ok(())
        }
        "float" => {
            let Some(n) = as_number(value) else { return Ok(()) };
            if n == 0.0 {
                return Ok(());
            }
            w.tag(field_no, 5);
            w.float(n as f32);
            Ok(())
        }
        other => {
            if let Some(enum_name) = other.strip_prefix("enum:") {
                let table = wire()
                    .enums()
                    .get(enum_name)
                    .ok_or_else(|| format!("unknown enum {enum_name}"))?;
                let num: i64 = match value {
                    Value::String(s) => table
                        .get(s)
                        .copied()
                        .ok_or_else(|| format!("unknown {enum_name} value {s:?}"))?,
                    Value::Number(n) => n
                        .as_i64()
                        .or_else(|| n.as_f64().map(|f| f as i64))
                        .ok_or_else(|| format!("bad enum number {n}"))?,
                    _ => return Ok(()), // absent / null — proto3 default 0
                };
                if num == 0 {
                    return Ok(());
                }
                w.tag(field_no, 0);
                w.varint(num as u64);
                return Ok(());
            }
            if let Some(msg_name) = other.strip_prefix("msg:") {
                let Some(obj) = value.as_object() else {
                    return Ok(()); // null / non-object — skip (default)
                };
                let body = encode_message(msg_name, &Value::Object(obj.clone()))?;
                if body.is_empty() {
                    return Ok(()); // empty sub-message = default, skip
                }
                w.tag(field_no, 2);
                w.bytes(&body);
                return Ok(());
            }
            Err(format!("unsupported field type {ty}"))
        }
    }
}

/// Encode a JSON object as the named protobuf message.
/// Keys not present in the wire schema are silently dropped — same behavior
/// as the Worker codec (the JSON handler response shape IS the contract).
pub fn encode_message(message: &str, obj: &Value) -> Result<Vec<u8>, String> {
    let fields = wire()
        .messages()
        .get(message)
        .ok_or_else(|| format!("unknown message {message}"))?;
    let mut w = Writer::new();
    let Some(map) = obj.as_object() else {
        if obj.is_null() {
            return Ok(Vec::new());
        }
        return Err(format!("message {message} expects an object"));
    };
    for field in fields {
        let Some(value) = map.get(&field.k) else { continue };
        if value.is_null() {
            continue;
        }
        encode_field(&mut w, field, value)?;
    }
    Ok(w.buf)
}

// ------------------------------------------------------------------ decode

fn decode_scalar(r: &mut Reader, ty: &str) -> Result<Value, String> {
    match ty {
        "string" => {
            let raw = r.slice()?;
            let s = std::str::from_utf8(raw)
                .map_err(|e| format!("invalid UTF-8 in string field: {e}"))?;
            Ok(Value::String(s.to_string()))
        }
        "json" => {
            let raw = r.slice()?;
            let s = std::str::from_utf8(raw)
                .map_err(|e| format!("invalid UTF-8 in json field: {e}"))?;
            serde_json::from_str(s).map_err(|e| format!("bad json field: {e}"))
        }
        "bool" => Ok(Value::Bool(r.varint()? != 0)),
        "int32" => {
            let raw = r.varint()?;
            // sign-extend the low 32 bits (negative int32 travels as a
            // 10-byte two's-complement 64-bit varint)
            let low32 = raw & 0xffff_ffff;
            let v = if low32 >= 0x8000_0000 {
                (low32 as i64) - 0x1_0000_0000
            } else {
                low32 as i64
            };
            Ok(Value::from(v))
        }
        "int64" => {
            let raw = r.varint()?;
            Ok(Value::from(raw as i64))
        }
        "uint32" => {
            let raw = r.varint()?;
            Ok(Value::from(raw as u32))
        }
        "double" => {
            if r.pos + 8 > r.buf.len() {
                return Err("truncated double".into());
            }
            let mut b = [0u8; 8];
            b.copy_from_slice(&r.buf[r.pos..r.pos + 8]);
            r.pos += 8;
            Ok(Value::from(f64::from_le_bytes(b)))
        }
        "float" => {
            if r.pos + 4 > r.buf.len() {
                return Err("truncated float".into());
            }
            let mut b = [0u8; 4];
            b.copy_from_slice(&r.buf[r.pos..r.pos + 4]);
            r.pos += 4;
            Ok(Value::from(f32::from_le_bytes(b) as f64))
        }
        other => {
            if let Some(enum_name) = other.strip_prefix("enum:") {
                let num = r.varint()? as i64;
                let name = wire()
                    .enums()
                    .get(enum_name)
                    .and_then(|t| t.iter().find(|(_, n)| **n == num))
                    .map(|(name, _)| name.clone());
                return Ok(name.map(Value::String).unwrap_or_else(|| Value::from(num)));
            }
            if let Some(msg_name) = other.strip_prefix("msg:") {
                let raw = r.slice()?;
                return decode_message(msg_name, raw);
            }
            Err(format!("unsupported field type {ty}"))
        }
    }
}

/// Decode protobuf bytes into the named message's JSON shape (camelCase keys,
/// enum value names, "json" fields re-parsed — byte-compatible with the
/// Worker codec's output).
pub fn decode_message(message: &str, data: &[u8]) -> Result<Value, String> {
    let fields = wire()
        .messages()
        .get(message)
        .ok_or_else(|| format!("unknown message {message}"))?;
    let mut out = Map::new();
    if data.is_empty() {
        return Ok(Value::Object(out));
    }
    let mut r = Reader { buf: data, pos: 0 };
    while !r.eof() {
        let (field_no, wire_type) = r.tag()?;
        let Some(field) = fields.iter().find(|f| f.n == field_no) else {
            r.skip(wire_type)?; // unknown field — forward compatibility
            continue;
        };
        if let Some(inner) = field.t.strip_prefix("repeated:") {
            let v = decode_scalar(&mut r, inner)?;
            let arr = out
                .entry(field.k.clone())
                .or_insert_with(|| Value::Array(Vec::new()));
            if let Value::Array(list) = arr {
                list.push(v);
            }
        } else {
            let v = decode_scalar(&mut r, &field.t)?;
            out.insert(field.k.clone(), v);
        }
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn wire_schema_loaded() {
        let (req, res) = method_schema("GetStreamToken").expect("GetStreamToken in wire.json");
        assert_eq!(req, "GetStreamTokenRequest");
        assert_eq!(res, "StreamToken");
        assert!(method_schema("NoSuchMethod").is_none());
    }

    #[test]
    fn varint_roundtrip() {
        let mut w = Writer::new();
        w.varint(0);
        assert_eq!(w.buf, vec![0u8]);
        w.buf.clear();
        w.varint(300);
        assert_eq!(w.buf, vec![0xac, 0x02]);
        w.buf.clear();
        w.varint(u64::MAX);
        let mut r = Reader { buf: &w.buf, pos: 0 };
        assert_eq!(r.varint().unwrap(), u64::MAX);
    }

    #[test]
    fn stream_token_roundtrip() {
        let body = json!({ "titleId": "tt0111161", "file": "movie.mkv" });
        let (req, res) = method_schema("GetStreamToken").unwrap();
        assert_eq!(res, "StreamToken");
        let bytes = encode_message(req, &body).unwrap();
        assert!(!bytes.is_empty());
        let decoded = decode_message(req, &bytes).unwrap();
        assert_eq!(decoded, body);

        // A response with all interesting types roundtrips.
        let resp = json!({
            "url": "/stream/tt0111161/movie.mkv",
            "token": "abc.def",
            "mode": "STREAM_MODE_DIRECT",
            "expiresAt": 1_700_000_000_000i64,
        });
        let bytes = encode_message(res, &resp).unwrap();
        let decoded = decode_message(res, &bytes).unwrap();
        assert_eq!(decoded, resp);
    }

    #[test]
    fn repeated_encodes_every_element() {
        // Release.reasons: repeated:string — empty strings must survive
        // (proto3 requires one length-delimited element per item).
        let body = json!({ "reasons": ["", "hevc"] });
        let bytes = encode_message("Release", &body).unwrap();
        let decoded = decode_message("Release", &bytes).unwrap();
        assert_eq!(decoded.get("reasons").unwrap(), &json!(["", "hevc"]));
    }

    #[test]
    fn negative_int32_sign_extension() {
        // Find a message with an int32 field — use UpdateWatchPositionRequest.
        let fields = wire().messages().get("UpdateWatchPositionRequest").unwrap();
        let off = fields.iter().find(|f| f.k == "season")
            .expect("season int32 in UpdateWatchPositionRequest");
        assert_eq!(off.t, "int32");
        let mut w = Writer::new();
        encode_scalar(&mut w, off.n, &off.t, &json!(-1500), false).unwrap();
        let mut r = Reader { buf: &w.buf, pos: 0 };
        r.tag().unwrap(); // consume the field tag first
        let v = decode_scalar(&mut r, "int32").unwrap();
        assert_eq!(v, json!(-1500));
    }

    #[test]
    fn unknown_fields_are_skipped() {
        let mut bytes = encode_message("GetStreamTokenRequest", &json!({ "titleId": "tt1" })).unwrap();
        // Append a valid unknown field: tag for field 99, wire type 0, varint 5.
        bytes.push((99u32 * 8 + 0) as u8);
        bytes.push(5);
        let decoded = decode_message("GetStreamTokenRequest", &bytes).unwrap();
        assert_eq!(decoded, json!({ "titleId": "tt1" }));
    }

    #[test]
    fn json_field_roundtrip() {
        // PlayerSettings uses a "json" field for the settings map/document.
        let fields = wire().messages().get("PlayerSettingsResult").unwrap();
        let js = fields.iter().find(|f| f.t == "json").expect("json field");
        let body = json!({ js.k.clone(): { "volume": 0.8, "autoNext": true } });
        let bytes = encode_message("PlayerSettingsResult", &body).unwrap();
        let decoded = decode_message("PlayerSettingsResult", &bytes).unwrap();
        assert_eq!(decoded, body);
    }

    #[test]
    fn cross_worker_codec_update_watch_position() {
        // Request/response pair the desktop offline-flush uses; must match the
        // Worker codec byte-for-byte (verified against backend/src/rpc/proto.ts).
        let req = json!({
            "profileId": "p1",
            "titleId": "tt0111161",
            "season": 1,
            "episode": 3,
            "positionSeconds": 1234.5,
            "durationSeconds": 7200.0,
            "eventAt": 1_700_000_000_000i64,
            "eventId": "e-1",
            "deviceId": "d-1",
        });
        let bytes = encode_message("UpdateWatchPositionRequest", &req).unwrap();
        let decoded = decode_message("UpdateWatchPositionRequest", &bytes).unwrap();
        assert_eq!(decoded, req);
        let res = json!({ "row": { "titleId": "tt0111161", "progressFraction": 0.17 }, "deduplicated": true });
        let bytes = encode_message("WatchPositionResult", &res).unwrap();
        let decoded = decode_message("WatchPositionResult", &bytes).unwrap();
        assert_eq!(decoded, res);
    }

    /// Byte-for-byte parity with the Worker codec: the same fixtures are
    /// encoded by backend/src/rpc/proto.ts (see scripts/proto-cross.mjs);
    /// these are the hex strings that run produced. Update BOTH sides
    /// together if a fixture ever changes.
    #[test]
    fn cross_worker_hex() {
        let cases: Vec<(&str, Value, &str)> = vec![
            (
                "GetStreamTokenRequest",
                json!({ "titleId": "tt0111161", "file": "movie.mkv" }),
                "0a0974743031313131363112096d6f7669652e6d6b76",
            ),
            (
                "StreamToken",
                json!({
                    "url": "/stream/tt0111161/movie.mkv",
                    "token": "abc.def",
                    "mode": "STREAM_MODE_DIRECT",
                    "expiresAt": 1_700_000_000_000i64,
                }),
                "0a1b2f73747265616d2f7474303131313136312f6d6f7669652e6d6b7612076162632e64656618012080d095ffbc31",
            ),
            (
                "UpdateWatchPositionRequest",
                json!({
                    "profileId": "p1",
                    "titleId": "tt0111161",
                    "season": 1,
                    "episode": 3,
                    "positionSeconds": 1234.5,
                    "durationSeconds": 7200.0,
                    "eventAt": 1_700_000_000_000i64,
                    "eventId": "e-1",
                    "deviceId": "d-1",
                }),
                "0a0270311209747430313131313631180120032900000000004a934031000000000020bc403880d095ffbc314203652d314a03642d31",
            ),
            (
                "WatchPositionResult",
                json!({ "row": { "titleId": "tt0111161", "progressFraction": 0.17 }, "deduplicated": true }),
                "0a140a0974743031313131363131c3f5285c8fc2c53f1801",
            ),
            (
                "Release",
                json!({ "reasons": ["", "hevc"], "sizeBytes": 2147483648i64, "seeders": 42, "title": "Show S01E01 1080p" }),
                "188080808008202a4200420468657663",
            ),
            (
                "PlayerSettingsResult",
                json!({ "settings": { "volume": 0.8, "autoNext": true } }),
                "0a1e7b22766f6c756d65223a302e382c226175746f4e657874223a747275657d",
            ),
            // v14 smart episode search — pins the new request fields
            // (season=2, episode=5) and the Release episode metadata on the
            // Rust side; scripts/proto-cross.mjs pins the same bytes on the
            // Worker side. Both codecs are schema-driven off wire.json.
            (
                "SearchTitlesRequest",
                json!({ "query": "the matrix", "season": 2, "episode": 5 }),
                "0a0a746865206d617472697810021805",
            ),
            (
                "Release",
                json!({ "releaseName": "Show.S01E05.1080p", "season": 1, "episode": 5, "match": "exact" }),
                "0a1153686f772e5330314530352e3130383070680170057a056578616374",
            ),
            // v15 — pins CatalogDetails.trailerId + CatalogEpisode.imageFull
            // (the hi-DPI srcset partner) and the WantedItem poster/kind
            // enrichment. Hex produced by scripts/proto-cross.mjs (Worker
            // codec); both codecs are schema-driven off wire.json.
            (
                "CatalogDetails",
                json!({
                    "imdbId": "tt0903747", "title": "Breaking Bad", "year": 2008, "kind": "series",
                    "poster": "p.jpg", "posterFull": "p_full.jpg", "plot": "A chemistry teacher.",
                    "imdbRating": 9.5, "totalSeasons": 1, "trailerId": "HhesaQXLuRY",
                    "seasons": [{ "season": 1, "episodes": [{ "episode": 1, "name": "Pilot", "image": "m.jpg", "imageFull": "o.jpg", "season": 1 }] }],
                }),
                "0a09747430393033373437120c427265616b696e672042616418d80f22067365726965732a05702e6a7067320a705f66756c6c2e6a70674a1441206368656d697374727920746561636865722e6900000000000023408001018a011d080112190801120550696c6f7432056d2e6a706740014a056f2e6a70679a010b486865736151584c755259",
            ),
            (
                "WantedItem",
                json!({ "imdbId": "tt0903747", "title": "Breaking Bad", "year": 2008, "addedAt": 1_700_000_000_000i64, "poster": "p.jpg", "kind": "series" }),
                "0a09747430393033373437120c427265616b696e672042616418d80f2080d095ffbc312a05702e6a70673206736572696573",
            ),
        ];
        for (msg, obj, expected_hex) in cases {
            let bytes = encode_message(msg, &obj)
                .unwrap_or_else(|e| panic!("encode {msg}: {e}"));
            let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
            assert_eq!(hex, expected_hex, "encode mismatch for {msg}");
            // And the decoded JSON must round-trip (title dropped where the
            // schema has no such field — same as the Worker codec).
            let decoded = decode_message(msg, &bytes).unwrap();
            for (k, v) in obj.as_object().unwrap() {
                if wire().messages().get(msg).unwrap().iter().any(|f| &f.k == k) {
                    assert_eq!(decoded.get(k), Some(v), "decode mismatch for {msg}.{k}");
                }
            }
        }
    }
}
