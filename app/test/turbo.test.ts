/** Turbo HTTP client: request shapes against a fake service (no network). */
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import { ArweaveTurboStorage } from '../src/adapters/storage/arweave';
import { toB64u } from '../src/core/bytes';

// Widely published documentation example key: public, holds nothing, never fund it.
const KEY = '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318' as const;
const ADDRESS = '0x2c7536E3605D9C16a7a3D7b1898e529396a65c23';
const MiB = 1024 * 1024;

interface Req {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

/** A fake Turbo: `routes` answers by "METHOD path" prefix; every request is recorded. */
function fakeTurbo(routes: (r: Req) => Response | undefined) {
  const log: Req[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body instanceof Uint8Array ? init.body : null;
    const req: Req = { method: init.method ?? 'GET', url: String(input), headers: Object.fromEntries(new Headers(init.headers).entries()), body };
    log.push(req);
    const res = routes(req);
    if (!res) throw new Error(`unexpected ${req.method} ${req.url}`);
    return res;
  }) as typeof fetch;
  const storage = new ArweaveTurboStorage(async () => KEY, { fetch: f, sleep: async () => {} });
  return { storage, log };
}

/** what the service answers for a posted data item: base64url(sha256(signature)) */
const idOf = (item: Uint8Array) => toB64u(sha256(item.slice(2, 67)));

describe('Turbo HTTP client', () => {
  it('posts a small signed item in one request and checks the returned ID', async () => {
    const { storage, log } = fakeTurbo((r) =>
      r.method === 'POST' && r.url === 'https://upload.ardrive.io/v1/tx/ethereum' ? json(200, { id: idOf(r.body!) }) : undefined,
    );
    const progress: number[] = [];
    const { ref } = await storage.put(new Blob([new Uint8Array(1000).fill(7)]), { onProgress: (d) => progress.push(d) });
    expect(log).toHaveLength(1); // small items need no credit check
    expect(log[0]!.headers['content-type']).toBe('application/octet-stream');
    expect(log[0]!.body!.slice(0, 2)).toEqual(Uint8Array.of(3, 0));
    expect(ref).toBe(`ar://${idOf(log[0]!.body!)}`);
    expect(progress.at(-1)).toBe(log[0]!.body!.length);
  });

  it('rejects a service answer with a different ID', async () => {
    const { storage } = fakeTurbo(() => json(200, { id: 'not-the-item' }));
    await expect(storage.put(new Blob(['x']))).rejects.toThrow(/unexpected ID/);
  });

  it('refuses larger-than-free items before uploading when there is no credit', async () => {
    const { storage, log } = fakeTurbo((r) =>
      r.url === `https://payment.ardrive.io/v1/account/balance/ethereum?address=${ADDRESS}`
        ? new Response('User Not Found', { status: 404 })
        : undefined,
    );
    await expect(storage.put(new Blob([new Uint8Array(200_000)]))).rejects.toThrow(/free permanent-storage allowance/);
    expect(log.map((r) => r.method)).toEqual(['GET']);
  });

  it('maps "payment required" to the same message', async () => {
    const { storage } = fakeTurbo((r) => (r.method === 'POST' ? new Response('Insufficient balance', { status: 402 }) : undefined));
    await expect(storage.put(new Blob(['x']))).rejects.toThrow(/Add storage credit/);
  });

  it('retries server errors, not client errors', async () => {
    let n = 0;
    const { storage } = fakeTurbo((r) => (++n < 3 ? new Response('busy', { status: 503 }) : json(200, { id: idOf(r.body!) })));
    await expect(storage.put(new Blob(['x']))).resolves.toBeTruthy();
    expect(n).toBe(3);
    const bad = fakeTurbo(() => new Response('bad item', { status: 400 }));
    await expect(bad.storage.put(new Blob(['x']))).rejects.toThrow(/HTTP 400/);
    expect(bad.log).toHaveLength(1);
  });

  it('uploads items over 10 MiB in chunks, finalizes and waits for the receipt', async () => {
    const parts = new Map<number, Uint8Array>();
    let polls = 0;
    let itemId = '';
    const { storage, log } = fakeTurbo((r) => {
      const u = new URL(r.url);
      if (u.pathname === '/v1/account/balance/ethereum') return json(200, { winc: '123' });
      if (r.method === 'GET' && u.pathname === '/v1/chunks/ethereum/-1/-1') {
        expect(u.searchParams.get('chunkSize')).toBe(String(5 * MiB));
        return json(200, { id: 'up1', chunkSize: 5 * MiB });
      }
      const m = u.pathname.match(/^\/v1\/chunks\/ethereum\/up1\/(\d+|finalize|status)$/);
      if (!m) return undefined;
      if (m[1] !== 'status') expect(r.headers['x-chunking-version']).toBe('2');
      if (m[1] === 'finalize') {
        const all = new Uint8Array([...parts.entries()].sort((a, b) => a[0] - b[0]).flatMap(([, b]) => [...b]));
        itemId = idOf(all);
        return json(202, {});
      }
      if (m[1] === 'status') return json(200, ++polls < 2 ? { status: 'ASSEMBLING' } : { status: 'FINALIZED', receipt: { id: itemId } });
      parts.set(Number(m[1]), r.body!);
      return new Response('', { status: 200 });
    });
    const data = new Uint8Array(11 * MiB).map((_, i) => i & 255);
    const progress: number[] = [];
    const { ref } = await storage.put(new Blob([data]), { onProgress: (d) => progress.push(d) });
    expect([...parts.keys()].sort((a, b) => a - b)).toEqual([0, 5 * MiB, 10 * MiB]);
    expect(ref).toBe(`ar://${itemId}`);
    expect(polls).toBe(2);
    const total = [...parts.values()].reduce((n, b) => n + b.length, 0);
    expect(total).toBe(data.length + 150 + 40); // header (no target/anchor) + Content-Type tag
    expect(progress.at(-1)).toBe(total);
    expect(log.filter((r) => r.method === 'POST' && r.url.endsWith('/finalize'))).toHaveLength(1);
  });

  it('reports UNDERFUNDED chunked uploads as missing credit', async () => {
    const { storage } = fakeTurbo((r) => {
      const u = new URL(r.url);
      if (u.pathname.startsWith('/v1/account/balance')) return json(200, { winc: '1' });
      if (u.pathname.endsWith('/-1/-1')) return json(200, { id: 'up2', chunkSize: 5 * MiB });
      if (u.pathname.endsWith('/status')) return json(200, { status: 'UNDERFUNDED' });
      return json(200, {});
    });
    await expect(storage.put(new Blob([new Uint8Array(10 * MiB + 1)]))).rejects.toThrow(/Add storage credit/);
  });

  it('shows free allowance and credit', async () => {
    const { storage } = fakeTurbo((r) => {
      const u = new URL(r.url);
      expect(u.searchParams.get('address')).toBe(ADDRESS);
      if (u.pathname === '/v1/account/free') return json(200, { bytesRemaining: 10240 });
      if (u.pathname === '/v1/account/balance/ethereum') return json(200, { winc: '0' });
      return undefined;
    });
    expect(await storage.status()).toBe('10 KB of free storage left · No paid storage credit');
  });

  it('opens a hosted card checkout for the vault upload key, in cents', async () => {
    const { storage, log } = fakeTurbo(() =>
      json(200, { paymentSession: { url: 'https://checkout.stripe.com/c/pay/abc', id: 'cs_1' }, topUpQuote: { winstonCreditAmount: '1' } }),
    );
    expect(await storage.topUpUrl(5)).toBe('https://checkout.stripe.com/c/pay/abc');
    const u = new URL(log[0]!.url);
    expect(u.pathname).toBe(`/v1/top-up/checkout-session/${ADDRESS}/usd/500`);
    expect(u.searchParams.get('token')).toBe('ethereum');
    expect(u.searchParams.get('uiMode')).toBe('hosted');
  });
});
