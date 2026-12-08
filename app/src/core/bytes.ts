/** Byte helpers. Framework-free; runs in browsers and Node ≥ 20. */

export type Bytes = Uint8Array<ArrayBuffer>;
export type Hex = `0x${string}`;

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

/** Copy into a fresh ArrayBuffer-backed view (Web Crypto rejects SharedArrayBuffer views). */
export function bytes(input: ArrayLike<number> | ArrayBufferLike | Uint8Array): Bytes {
  if (input instanceof Uint8Array) {
    const out = new Uint8Array(input.byteLength);
    out.set(input);
    return out;
  }
  if (input instanceof ArrayBuffer) return new Uint8Array(input.slice(0));
  return new Uint8Array(input as ArrayLike<number>);
}

export const utf8 = (s: string): Bytes => enc.encode(s) as Bytes;
export const fromUtf8 = (b: Uint8Array): string => dec.decode(b);

export function randomBytes(n: number): Bytes {
  const out = new Uint8Array(n);
  // getRandomValues is limited to 65,536 bytes per call
  for (let o = 0; o < n; o += 65536) crypto.getRandomValues(out.subarray(o, Math.min(o + 65536, n)));
  return out;
}

export function concat(...parts: Uint8Array[]): Bytes {
  const len = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

export function toHex(b: Uint8Array, prefix = true): string {
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return prefix ? `0x${s}` : s;
}

export function fromHex(h: string): Bytes {
  const s = h.startsWith('0x') || h.startsWith('0X') ? h.slice(2) : h;
  if (s.length % 2 !== 0 || /[^0-9a-fA-F]/.test(s)) throw new Error('invalid hex');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const hex32 = (b: Uint8Array): Hex => {
  if (b.byteLength !== 32) throw new Error(`expected 32 bytes, got ${b.byteLength}`);
  return toHex(b) as Hex;
};

export function toB64u(b: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(s: string): Bytes {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Constant-time comparison for equal-length inputs. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let d = 0;
  for (let i = 0; i < a.byteLength; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export function u32be(n: number): Bytes {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
}

export function u64be(n: number): Bytes {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('u64 out of range');
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), false);
  return out;
}

export function readU64be(b: Uint8Array, offset = 0): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(offset, false);
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('u64 too large');
  return Number(v);
}

/** Best-effort wipe of sensitive buffers (JS gives no hard guarantees). */
export function wipe(...bufs: (Uint8Array | undefined | null)[]): void {
  for (const b of bufs) b?.fill(0);
}
