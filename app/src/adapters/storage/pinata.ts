/**
 * IPFS pinning via Pinata's REST API (no SDK needed).
 * Auth without a backend is impossible to do *safely* with an admin key, so two modes:
 *   - presignUrl: a deployer-run serverless endpoint returns { url } (Pinata signed upload URL);
 *   - jwt: the user's OWN Pinata key, stored only on their device (never in the app bundle).
 * Payloads are already encrypted, so the public IPFS network is used.
 * Reads go through the dedicated gateway (public gateways were unreliable at time of writing).
 */
import type { StorageAdapter, StorageInfo } from '../types';

export interface PinataConfig {
  gateway: string; // e.g. "example.mypinata.cloud"
  jwt?: string;
  presignUrl?: string;
}

export class PinataStorage implements StorageAdapter {
  readonly info: StorageInfo = {
    id: 'ipfs',
    label: 'IPFS (pinned via Pinata)',
    permanence: 'pinned',
    deletable: true,
    note: 'Unpinning removes Pinata’s copy; other IPFS nodes may have cached the encrypted file.',
  };

  constructor(private readonly cfg: PinataConfig) {
    if (!cfg.jwt && !cfg.presignUrl) throw new Error('Pinata needs either your own API key or a presign endpoint');
  }

  async put(ciphertext: Blob) {
    let url = 'https://uploads.pinata.cloud/v3/files';
    const headers: Record<string, string> = {};
    if (this.cfg.presignUrl) {
      const r = await fetch(this.cfg.presignUrl, { method: 'POST' });
      if (!r.ok) throw new Error(`Presign endpoint failed: HTTP ${r.status}`);
      url = ((await r.json()) as { url: string }).url;
    } else {
      headers.Authorization = `Bearer ${this.cfg.jwt}`;
    }
    const form = new FormData();
    form.append('file', new File([ciphertext], 'blob.bin', { type: 'application/octet-stream' }));
    form.append('network', 'public');
    const res = await fetch(url, { method: 'POST', headers, body: form });
    if (!res.ok) throw new Error(`Pinata upload failed: HTTP ${res.status}`);
    const { data } = (await res.json()) as { data: { id: string; cid: string } };
    return { ref: `ipfs://${data.cid}#${data.id}` };
  }

  async get(ref: string) {
    const cid = ref.replace(/^ipfs:\/\//, '').split('#')[0];
    const r = await fetch(`https://${this.cfg.gateway}/ipfs/${cid}`);
    if (!r.ok) throw new Error(`IPFS gateway: HTTP ${r.status}`);
    return r.blob();
  }

  async remove(ref: string) {
    const id = ref.split('#')[1];
    if (!id || !this.cfg.jwt) throw new Error('Unpinning needs your Pinata API key');
    const r = await fetch(`https://api.pinata.cloud/v3/files/public/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${this.cfg.jwt}` },
    });
    if (!r.ok) throw new Error(`Unpin failed: HTTP ${r.status}`);
  }
}
