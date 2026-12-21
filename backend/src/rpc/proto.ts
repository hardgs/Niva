// Minimal protobuf (proto3) wire codec, dependency-free.
//
// Encodes/decodes plain JSON objects against the wire schema in
// proto/niva/v1/wire.json (single source of truth, shared with the Rust core
// and the browser client). This gives the Worker a real binary Connect
// transport: content-type `application/proto` on POST /niva.v1.Api/<Method>.
//
// Conventions
//   - camelCase JSON keys ↔ field numbers, exactly as the handlers emit them.
//   - proto3: default values (0, "", false) are not serialized; missing
//     fields decode to "absent" (clients apply their own defaults).
//   - enums travel as varints on the wire and as their VALUE NAMES in JSON
//     ("JOB_STATUS_DONE"), matching the Connect-JSON shape the Worker has
//     always served.
//   - "json" fields are arbitrary JSON documents carried as length-delimited
//     UTF-8 (a proto `bytes` field): player-settings maps, notification
//     payloads, export rows, chapter lists — genuinely dynamic payloads.

import wire from "../../../proto/niva/v1/wire.json" with { type: "json" };

export interface WireField {
  n: number;
  k: string;
  t: string;
}

type WireSchema = typeof wire;

// ------------------------------------------------------------------ schema access

const MESSAGES = wire.messages as Record<string, WireField[]>;
const ENUMS = wire.enums as Record<string, Record<string, number>>;
const METHODS = wire.methods as unknown as Record<string, [string, string]>;

const enumNameToNum = new Map<string, Map<string, number>>();
const enumNumToName = new Map<string, Map<number, string>>();
for (const [name, values] of Object.entries(ENUMS)) {
  const fwd = new Map<string, number>();
  const rev = new Map<number, string>();
  for (const [vname, num] of Object.entries(values)) {
    fwd.set(vname, num);
    rev.set(num, vname);
  }
  enumNameToNum.set(name, fwd);
  enumNumToName.set(name, rev);
}

export function methodSchema(method: string): { request: string; response: string } | null {
  const pair = METHODS[method];
  return pair ? { request: pair[0], response: pair[1] } : null;
}

// ------------------------------------------------------------------ byte writer

class Writer {
  private buf: number[] = [];
  private text = new TextEncoder();

  varint(v: number): void {
    // Works for any non-negative integer < 2^53; negative int32/int64 are
    // pre-mangled by the caller into an unsigned 64-bit value.
    let x = v;
    for (;;) {
      if (x < 0x80) {
        this.buf.push(x);
        return;
      }
      this.buf.push((x & 0x7f) | 0x80);
      x = Math.floor(x / 128);
    }
  }

  varintBig(v: bigint): void {
    let x = v;
    for (;;) {
      const b = Number(x & 0x7fn);
      x >>= 7n;
      if (x === 0n) {
        this.buf.push(b);
        return;
      }
      this.buf.push(b | 0x80);
    }
  }

  tag(field: number, wireType: number): void {
    this.varint(field * 8 + wireType);
  }

  bytes(b: Uint8Array): void {
    this.varint(b.length);
    for (const x of b) this.buf.push(x);
  }

  str(s: string): void {
    this.bytes(this.text.encode(s));
  }

  double(v: number): void {
    const dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.buf.push(dv.getUint8(i));
  }

  float(v: number): void {
    const dv = new DataView(new ArrayBuffer(4));
    dv.setFloat32(0, v, true);
    for (let i = 0; i < 4; i++) this.buf.push(dv.getUint8(i));
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

// ------------------------------------------------------------------ byte reader

class Reader {
  private buf: Uint8Array;
  private pos = 0;
  private dv: DataView;
  private text = new TextDecoder();

  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get eof(): boolean {
    return this.pos >= this.buf.length;
  }

  varint(): number {
    let shift = 0;
    let out = 0;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error("truncated varint");
      const b = this.buf[this.pos++];
      out += (b & 0x7f) * Math.pow(2, shift);
      if ((b & 0x80) === 0) return out;
      shift += 7;
      if (shift > 56) return Number(this.varintBigRest(out, shift));
    }
  }

  /** Continues reading the remaining bytes of a >56-bit varint. */
  private varintBigRest(out: number, shift: number): bigint {
    let big = BigInt(Math.trunc(out));
    let bits = BigInt(shift);
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error("truncated varint");
      const b = this.buf[this.pos++];
      big += BigInt(b & 0x7f) << bits;
      if ((b & 0x80) === 0) return big;
      bits += 7n;
      if (bits > 63n) throw new Error("varint too long");
    }
  }

  /** Reads a full 64-bit varint (up to 10 bytes) as an unsigned BigInt. */
  varintU64(): bigint {
    let big = 0n;
    let bits = 0n;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error("truncated varint");
      const b = this.buf[this.pos++];
      big += BigInt(b & 0x7f) << bits;
      if ((b & 0x80) === 0) return big;
      bits += 7n;
      if (bits > 63n) throw new Error("varint too long");
    }
  }

  tag(): { field: number; wireType: number } {
    const key = this.varint();
    return { field: Math.floor(key / 8), wireType: key % 8 };
  }

  len(): number {
    const n = this.varint();
    if (n < 0 || this.pos + n > this.buf.length) throw new Error("truncated field");
    return n;
  }

  slice(): Uint8Array {
    const n = this.len();
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  str(): string {
    return this.text.decode(this.slice());
  }

  double(): number {
    if (this.pos + 8 > this.buf.length) throw new Error("truncated double");
    const v = this.dv.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  float(): number {
    if (this.pos + 4 > this.buf.length) throw new Error("truncated float");
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        this.varint();
        return;
      case 1:
        this.pos += 8;
        return;
      case 2: {
        // NOTE: `this.pos += this.len()` would be WRONG — the left operand is
        // read before len() advances pos, silently losing the length byte.
        const n = this.len();
        this.pos += n;
        return;
      }
      case 5:
        this.pos += 4;
        return;
      default:
        throw new Error(`unsupported wire type ${wireType}`);
    }
  }
}

// ------------------------------------------------------------------ helpers

const TWO_64 = 1n << 64n;

function int64Varint(w: Writer, v: number): void {
  if (Number.isInteger(v) && v >= 0 && v < Number.MAX_SAFE_INTEGER) {
    w.varint(v);
    return;
  }
  // Negative or > 2^53: go through BigInt (sign-extended two's complement).
  let big = BigInt(Math.trunc(v));
  if (big < 0n) big += TWO_64;
  w.varintBig(big);
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.length > 0) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

// ------------------------------------------------------------------ encode

function encodeField(w: Writer, field: WireField, value: unknown): void {
  const t = field.t;
  if (t.startsWith("repeated:")) {
    const inner = t.slice("repeated:".length);
    if (!Array.isArray(value)) return;
    // proto3 repeated: EVERY element is encoded, even empty strings —
    // skipping them would silently shrink the list on the peer.
    for (const item of value) encodeScalar(w, field.n, inner, item, true);
    return;
  }
  encodeScalar(w, field.n, t, value, false);
}

function encodeScalar(w: Writer, fieldNo: number, type: string, value: unknown, inRepeated = false): void {
  switch (type) {
    case "string": {
      if (typeof value !== "string" || (value === "" && !inRepeated)) return;
      w.tag(fieldNo, 2);
      w.str(value);
      return;
    }
    case "bytes": {
      if (!(value instanceof Uint8Array) || value.length === 0) return;
      w.tag(fieldNo, 2);
      w.bytes(value);
      return;
    }
    case "json": {
      if (value === undefined || value === null) return;
      w.tag(fieldNo, 2);
      w.str(JSON.stringify(value));
      return;
    }
    case "bool": {
      if (value !== true) return;
      w.tag(fieldNo, 0);
      w.varint(1);
      return;
    }
    case "int32":
    case "int64":
    case "uint32": {
      const n = asNumber(value);
      if (n === null || Math.trunc(n) === 0) return;
      w.tag(fieldNo, 0);
      int64Varint(w, Math.trunc(n));
      return;
    }
    case "double": {
      const n = asNumber(value);
      if (n === null || n === 0) return;
      w.tag(fieldNo, 1);
      w.double(n);
      return;
    }
    case "float": {
      const n = asNumber(value);
      if (n === null || n === 0) return;
      w.tag(fieldNo, 5);
      w.float(n);
      return;
    }
    default: {
      if (type.startsWith("enum:")) {
        const enumName = type.slice("enum:".length);
        const table = enumNameToNum.get(enumName);
        if (!table) throw new Error(`unknown enum ${enumName}`);
        let num: number | null = null;
        if (typeof value === "string") num = table.get(value) ?? null;
        else if (typeof value === "number") num = value;
        if (num === null || num === 0) return;
        w.tag(fieldNo, 0);
        int64Varint(w, num);
        return;
      }
      if (type.startsWith("msg:")) {
        const msgName = type.slice("msg:".length);
        if (value === null || value === undefined || typeof value !== "object") return;
        const body = encodeMessage(msgName, value as Record<string, unknown>);
        if (body.length === 0) return; // empty sub-message = default, skip
        w.tag(fieldNo, 2);
        w.bytes(body);
        return;
      }
      throw new Error(`unsupported field type ${type}`);
    }
  }
}

export function encodeMessage(message: string, obj: unknown): Uint8Array {
  const fields = MESSAGES[message];
  if (!fields) throw new Error(`unknown message ${message}`);
  if (obj === null || obj === undefined) return new Uint8Array(0);
  if (typeof obj !== "object") throw new Error(`message ${message} expects an object`);
  const w = new Writer();
  for (const field of fields) {
    const value = (obj as Record<string, unknown>)[field.k];
    if (value === undefined || value === null) continue;
    encodeField(w, field, value);
  }
  return w.finish();
}

// ------------------------------------------------------------------ decode

function push(arr: unknown[] | undefined, item: unknown): unknown[] {
  const list = arr ?? [];
  list.push(item);
  return list;
}

function decodeScalar(r: Reader, type: string, wireType: number): unknown {
  switch (type) {
    case "string":
      return r.str();
    case "bytes":
      return r.slice();
    case "json":
      return JSON.parse(r.str());
    case "bool":
      return r.varint() !== 0;
    case "int32":
    case "int64":
    case "uint32": {
      const raw = r.varintU64();
      let v: number;
      if (type === "int32") {
        // sign-extend the low 32 bits (negative int32 travels as a 10-byte
        // two's-complement 64-bit varint)
        const low32 = raw & 0xffffffffn;
        v = low32 >= 0x80000000n ? Number(low32 - 0x100000000n) : Number(low32);
      } else if (type === "int64") {
        const signed = raw >= 1n << 63n ? raw - (1n << 64n) : raw;
        v = Number(signed);
      } else {
        v = Number(raw);
      }
      return v;
    }
    case "double":
      return r.double();
    case "float":
      return r.float();
    default: {
      if (type.startsWith("enum:")) {
        const num = r.varint();
        const name = enumNumToName.get(type.slice("enum:".length))?.get(num);
        return name ?? num;
      }
      if (type.startsWith("msg:")) {
        return decodeMessage(type.slice("msg:".length), r.slice());
      }
      throw new Error(`unsupported field type ${type} (wire ${wireType})`);
    }
  }
}

export function decodeMessage(message: string, data: Uint8Array): Record<string, unknown> {
  const fields = MESSAGES[message];
  if (!fields) throw new Error(`unknown message ${message}`);
  if (data.length === 0) return {};
  const byNum = new Map<number, WireField>();
  for (const f of fields) byNum.set(f.n, f);

  const out: Record<string, unknown> = {};
  const r = new Reader(data);
  while (!r.eof) {
    const { field: fieldNo, wireType } = r.tag();
    const field = byNum.get(fieldNo);
    if (!field) {
      r.skip(wireType); // unknown field — preserve forward compatibility
      continue;
    }
    const isRepeated = field.t.startsWith("repeated:");
    if (wireType === 2 && (field.t === "bytes" || isRepeated && field.t === "repeated:bytes")) {
      // (not used by the schema, kept for completeness)
      const v = decodeScalar(r, "bytes", wireType);
      out[field.k] = isRepeated ? push(out[field.k] as unknown[] | undefined, v) : v;
      continue;
    }
    if (isRepeated) {
      const inner = field.t.slice("repeated:".length);
      const v = decodeScalar(r, inner, wireType);
      out[field.k] = push(out[field.k] as unknown[] | undefined, v);
    } else {
      out[field.k] = decodeScalar(r, field.t, wireType);
    }
  }
  return out;
}
