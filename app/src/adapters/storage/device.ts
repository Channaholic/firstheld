/** Ciphertext kept in this browser's IndexedDB. Default for demo mode; nothing leaves the device. */
import { randomBytes, toB64u } from '../../core/bytes';
import { createKv, type Kv } from '../kv';
import type { StorageAdapter, StorageInfo } from '../types';

export class DeviceStorage implements StorageAdapter {
  readonly info: StorageInfo = {
    id: 'device',
    label: 'This device only',
    permanence: 'this-device',
    deletable: true,
    note: 'Encrypted copy stays in this browser. Clearing site data deletes it — use Export for backups.',
  };

  constructor(private readonly kv: Kv = createKv('firstheld-device-blobs')) {}

  async put(ciphertext: Blob) {
    const id = toB64u(randomBytes(16));
    // Store bytes, not the Blob: Safari has had bugs persisting Blobs in IndexedDB.
    await this.kv.set(`blob:${id}`, new Uint8Array(await ciphertext.arrayBuffer()));
    return { ref: `device:${id}` };
  }

  async get(ref: string) {
    const data = await this.kv.get<Uint8Array>(`blob:${ref.replace(/^device:/, '')}`);
    if (!data) throw new Error('Encrypted copy not found on this device');
    return new Blob([new Uint8Array(data)]);
  }

  async remove(ref: string) {
    await this.kv.del(`blob:${ref.replace(/^device:/, '')}`);
  }
}
