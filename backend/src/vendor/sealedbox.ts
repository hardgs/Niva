// libsodium "sealed box" (what GitHub requires for Actions secrets).
import nacl from "./nacl.cjs";

const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n];
const S = ["0123456789abcdef", "ea489fd61c02b753", "b8c052fdae367194", "7931dcbe265a40f8", "905724afe1bc683d", "2c6a0b834d75fe19", "c51fed4a0763928b", "db7ec13950f4862a", "6fe9b308c2d714a5", "a2847615fb9e3cd0"];
const M = (1n << 64n) - 1n;
const rot = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & M;

/** BLAKE2b for one block (input up to 128 bytes), no key. */
export function blake2b(input: Uint8Array, outLen: number): Uint8Array {
  const m = Array.from({ length: 16 }, () => 0n);
  input.forEach((b, i) => { m[i >> 3] |= BigInt(b) << BigInt(8 * (i % 8)); });
  const h = [...IV];
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const v = [...h, ...IV];
  v[12] ^= BigInt(input.length);
  v[14] ^= M;
  const g = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
    v[a] = (v[a] + v[b] + x) & M; v[d] = rot(v[d] ^ v[a], 32n);
    v[c] = (v[c] + v[d]) & M; v[b] = rot(v[b] ^ v[c], 24n);
    v[a] = (v[a] + v[b] + y) & M; v[d] = rot(v[d] ^ v[a], 16n);
    v[c] = (v[c] + v[d]) & M; v[b] = rot(v[b] ^ v[c], 63n);
  };
  for (let r = 0; r < 12; r++) {
    const s = [...S[r % 10]].map((c) => m[parseInt(c, 16)]);
    g(0, 4, 8, 12, s[0], s[1]); g(1, 5, 9, 13, s[2], s[3]); g(2, 6, 10, 14, s[4], s[5]); g(3, 7, 11, 15, s[6], s[7]);
    g(0, 5, 10, 15, s[8], s[9]); g(1, 6, 11, 12, s[10], s[11]); g(2, 7, 8, 13, s[12], s[13]); g(3, 4, 9, 14, s[14], s[15]);
  }
  return Uint8Array.from({ length: outLen }, (_, i) => Number(((h[i >> 3] ^ v[i >> 3] ^ v[(i >> 3) + 8]) >> BigInt(8 * (i % 8))) & 255n));
}

export function seal(message: Uint8Array, publicKey: Uint8Array): Uint8Array {
  const eph = nacl.box.keyPair();
  const both = new Uint8Array(64);
  both.set(eph.publicKey);
  both.set(publicKey, 32);
  const boxed = nacl.box(message, blake2b(both, 24), publicKey, eph.secretKey);
  const out = new Uint8Array(32 + boxed.length);
  out.set(eph.publicKey);
  out.set(boxed, 32);
  return out;
}
