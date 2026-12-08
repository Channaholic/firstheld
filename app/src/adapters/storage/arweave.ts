/**
 * Permanent storage on Arweave via ArDrive Turbo (Irys no longer bundles to Arweave since
 * 2026-11-01 — see docs/VERIFICATION.md).
 *
 * - No SDK: data items are built and signed by ./ans104.ts and sent with fetch to Turbo's
 *   documented HTTP API (the same endpoints @ardrive/turbo-sdk 2.2.0 calls):
 *     upload  POST {upload}/v1/tx/ethereum                       (items ≤ 10 MiB)
 *             GET  {upload}/v1/chunks/ethereum/-1/-1?chunkSize=… (larger items, chunking v2)
 *             POST {upload}/v1/chunks/ethereum/{id}/{offset}, …/{id}/finalize, GET …/{id}/status
 *     credit  GET  {payment}/v1/account/balance/ethereum?address=…, …/account/free?address=…
 *             GET  {payment}/v1/top-up/checkout-session/{address}/usd/{cents}?token=ethereum
 * - Data items are signed with a per-vault secp256k1 key derived from the VMK, so Turbo
 *   credits bought for it are recoverable with the vault. Trade-off: all of a vault's uploads
 *   share one public signer address (linkable on Arweave). See THREAT_MODEL.md.
 * - No identifying tags (no App-Name): uploads are only `application/octet-stream`.
 * - Free tier (live 2026-12-07): ≤ 107,520 bytes per item, 10 MiB lifetime per signer AND per
 *   subnet. Larger files need credit (card top-up via Turbo checkout) or `paidBy` sharing.
 * STATUS: request shapes unit-tested against a mocked fetch; the item format is pinned to an
 * arbundles-generated vector. One live single-request upload was made from the browser on
 * 2026-12-07 (docs/VERIFICATION.md §4). The chunked path and paid uploads are not exercised live.
 */
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from '../../core/bytes';
import type { StorageAdapter, StorageInfo } from '../types';
import { createSignedDataItem, type SignedDataItem, type Tag } from './ans104';

export const TURBO_FREE_MAX_ITEM_BYTES = 107_520;

const TAGS: Tag[] = [{ name: 'Content-Type', value: 'application/octet-stream' }];
const CHUNK_BYTES = 5 * 1024 * 1024; // Turbo's minimum (and the SDK's default) chunk size
const SINGLE_REQUEST_MAX = 2 * CHUNK_BYTES; // the SDK's "auto" rule: chunk above two chunks
const CHUNK_CONCURRENCY = 3;
const CHUNKING = { 'x-chunking-version': '2' };
const FAILED_STATUSES = ['INVALID', 'APPROVAL_FAILED', 'REVOKE_FAILED'];

export interface TurboOptions {
  uploadUrl?: string;
  paymentUrl?: string;
  gateways?: string[];
  /** addresses that approved paying for this signer's uploads */
  paidBy?: string[];
  /** injectable for tests */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export class TurboHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const fmtSize = (n: number) =>
  n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(0, Math.round(n / 1024))} KB`;

const NO_CREDIT = 'This file is larger than the free permanent-storage allowance. Add storage credit in Settings, or choose another storage option.';

export class ArweaveTurboStorage implements StorageAdapter {
  readonly info: StorageInfo = {
    id: 'arweave',
    label: 'Arweave (permanent)',
    permanence: 'permanent',
    deletable: false,
    note: 'Encrypted copies on Arweave can never be deleted — by anyone, including you.',
  };
  private readonly upload: string;
  private readonly payment: string;
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly signerKey: () => Promise<Hex>,
    private readonly opts: TurboOptions = {},
  ) {
    this.upload = `${opts.uploadUrl ?? 'https://upload.ardrive.io'}/v1`;
    this.payment = `${opts.paymentUrl ?? 'https://payment.ardrive.io'}/v1`;
    this.fetch = opts.fetch ?? ((...a) => fetch(...a));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async address(): Promise<Hex> {
    return privateKeyToAccount(await this.signerKey()).address as Hex;
  }

  /** fetch + status check + JSON; retries network errors and 5xx (signed items are idempotent). */
  private async call<T>(url: string, init: RequestInit = {}, ok = [200], attempts = 3): Promise<T> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await this.sleep(1000 * 2 ** (i - 1));
      try {
        const r = await this.fetch(url, init);
        if (ok.includes(r.status)) {
          const text = await r.text();
          return (text && (r.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text) as T;
        }
        const err = new TurboHttpError(`Storage service: HTTP ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`.trim(), r.status);
        if (r.status < 500 && r.status !== 429) throw err;
        last = err;
      } catch (e) {
        if (e instanceof TurboHttpError && e.status < 500 && e.status !== 429) throw e;
        last = e;
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  private paidByHeader(): Record<string, string> {
    return this.opts.paidBy?.length ? { 'x-paid-by': this.opts.paidBy.join(',') } : {};
  }

  async balanceWinc(address?: Hex): Promise<bigint> {
    const a = address ?? (await this.address());
    const r = await this.call<{ winc?: string } | string>(
      `${this.payment}/account/balance/ethereum?address=${encodeURIComponent(a)}`,
      {},
      [200, 404],
    );
    return typeof r === 'object' && r?.winc ? BigInt(r.winc) : 0n;
  }

  /** Free-tier bytes left for this signer; null = no limit reported. */
  async freeBytesRemaining(address?: Hex): Promise<number | null> {
    const a = address ?? (await this.address());
    const r = await this.call<{ bytesRemaining?: number | null } | string>(
      `${this.payment}/account/free?address=${encodeURIComponent(a)}`,
      {},
      [200, 404],
    );
    return typeof r === 'object' && typeof r?.bytesRemaining === 'number' ? r.bytesRemaining : null;
  }

  async put(ciphertext: Blob, o: { onProgress?: (done: number, total: number) => void } = {}) {
    const item = await createSignedDataItem({ privateKey: await this.signerKey(), data: ciphertext, tags: TAGS });
    if (item.size > TURBO_FREE_MAX_ITEM_BYTES && !this.opts.paidBy?.length) {
      // Larger than a free item: fail early with a clear message instead of a provider error.
      if ((await this.balanceWinc(item.address)) === 0n) throw new Error(NO_CREDIT);
    }
    o.onProgress?.(0, item.size);
    const id = item.size > SINGLE_REQUEST_MAX ? await this.putChunked(item, o.onProgress) : await this.putSingle(item);
    if (id !== item.id) throw new Error(`Storage service returned an unexpected ID (${id}, expected ${item.id})`);
    o.onProgress?.(item.size, item.size);
    return { ref: `ar://${item.id}` };
  }

  private async putSingle(item: SignedDataItem): Promise<string> {
    try {
      const r = await this.call<{ id?: string }>(
        `${this.upload}/tx/ethereum`,
        { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...this.paidByHeader() }, body: item.item },
        [200, 202],
      );
      if (!r?.id) throw new Error('Storage service did not confirm the upload');
      return r.id;
    } catch (e) {
      if (e instanceof TurboHttpError && e.status === 402) throw new Error(NO_CREDIT);
      throw e;
    }
  }

  private async putChunked(item: SignedDataItem, onProgress?: (done: number, total: number) => void): Promise<string> {
    const base = `${this.upload}/chunks/ethereum`;
    const init = await this.call<{ id: string; chunkSize?: number }>(`${base}/-1/-1?chunkSize=${CHUNK_BYTES}`, { headers: CHUNKING });
    const chunk = init.chunkSize ?? CHUNK_BYTES;
    const offsets: number[] = [];
    for (let off = 0; off < item.size; off += chunk) offsets.push(off);

    let done = 0;
    let next = 0;
    const worker = async () => {
      while (next < offsets.length) {
        const off = offsets[next++] as number;
        const body = item.item.slice(off, off + chunk);
        await this.call(
          `${base}/${init.id}/${off}`,
          { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...CHUNKING }, body },
          [200, 202],
        );
        done += body.size;
        onProgress?.(done, item.size);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, offsets.length) }, worker));

    await this.call(
      `${base}/${init.id}/finalize`,
      { method: 'POST', headers: { 'content-type': 'application/octet-stream', ...this.paidByHeader(), ...CHUNKING }, body: new Uint8Array(0) },
      [200, 201, 202],
    );
    // Same pacing as the SDK: 2 s steps (4 s above 100 MiB), 2.5 minutes per started GiB.
    const step = item.size < 100 * 1024 * 1024 ? 2000 : 4000;
    const deadline = Date.now() + Math.ceil(item.size / 1024 ** 3) * 150_000;
    while (Date.now() < deadline) {
      await this.sleep(step);
      const s = await this.call<{ status: string; receipt?: { id?: string } }>(`${base}/${init.id}/status`);
      if (s.status === 'FINALIZED') return s.receipt?.id ?? item.id;
      if (s.status === 'UNDERFUNDED') throw new Error(NO_CREDIT);
      if (FAILED_STATUSES.includes(s.status)) throw new Error(`The storage service rejected the upload (${s.status}).`);
    }
    throw new Error('The storage service did not confirm the upload in time. Try again later.');
  }

  async get(ref: string) {
    const id = ref.replace(/^ar:\/\//, '');
    const gateways = this.opts.gateways ?? ['https://turbo-gateway.com', 'https://arweave.net'];
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      for (const g of gateways) {
        try {
          const r = await this.fetch(`${g}/raw/${id}`, { redirect: 'follow' });
          if (r.ok) return await r.blob();
          lastErr = new Error(`${g}: HTTP ${r.status}`);
        } catch (e) {
          lastErr = e;
        }
      }
      await this.sleep(1500 * (attempt + 1));
    }
    throw new Error(`Could not fetch from Arweave gateways (${String(lastErr)})`);
  }

  async status() {
    try {
      const address = await this.address();
      const [free, winc] = await Promise.all([this.freeBytesRemaining(address), this.balanceWinc(address)]);
      const freeText = free !== null ? `${fmtSize(free)} of free storage left` : '';
      return [freeText, winc > 0n ? 'Paid storage credit available' : 'No paid storage credit'].filter(Boolean).join(' · ');
    } catch (e) {
      return `Status unavailable (${e instanceof Error ? e.message : String(e)})`;
    }
  }

  /** Card top-up for this vault's upload key (opens Turbo's Stripe checkout). */
  async topUpUrl(usd: number): Promise<string> {
    if (!Number.isFinite(usd) || usd <= 0) throw new Error('Invalid amount');
    const cents = Math.round(usd * 100);
    const q = new URLSearchParams({ token: 'ethereum', uiMode: 'hosted' });
    const r = await this.call<{ paymentSession?: { url?: string | null } }>(
      `${this.payment}/top-up/checkout-session/${await this.address()}/usd/${cents}?${q}`,
    );
    const url = r?.paymentSession?.url;
    if (!url?.startsWith('https://')) throw new Error('Checkout unavailable');
    return url;
  }
}
