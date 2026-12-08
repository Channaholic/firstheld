/** Small UI utilities: hash routing, async actions, formatting, downloads, vault context. */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AppConfig, UserSettings } from '../config';
import type { VaultSession } from '../vault/session';

// ------------------------------------------------------------------ routing (hash based)

const parseHash = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);

export function useHashRoute(): string[] {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const go = (path: string) => {
  location.hash = `#/${path}`;
};

// ------------------------------------------------------------------ async actions

export const errMsg = (e: unknown) => {
  if (e instanceof DOMException && e.name === 'NotAllowedError') return 'The passkey prompt was cancelled or timed out.';
  return e instanceof Error ? e.message : String(e);
};

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      console.error(e);
      if (alive.current) setError(errMsg(e));
      return undefined;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Runs `fn` when any of `deps` changes (or on reload()); `fn` itself is a fresh closure each render. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: callers list what `fn` depends on in `deps`
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn().then(
      (data) => live && setState({ data, loading: false }),
      (e) => live && setState({ error: errMsg(e), loading: false }),
    );
    return () => {
      live = false;
    };
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

// ------------------------------------------------------------------ formatting

export function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

/** seconds since epoch → local date + time */
export const fmtTime = (sec: number) => new Date(sec * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** milliseconds since epoch → medium date */
export const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });

export const fmtUtc = (sec: number) => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');

export const short = (h: string, n = 6) => (h.length > n * 2 + 4 ? `${h.slice(0, n + 2)}…${h.slice(-4)}` : h);

// ------------------------------------------------------------------ downloads

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const saveJson = (obj: unknown, name: string) => saveBlob(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }), name);

export const safeFileName = (s: string) => s.replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'file';

// ------------------------------------------------------------------ vault context

export interface Vault {
  config: AppConfig;
  settings: UserSettings;
  updateSettings(s: UserSettings): void;
  session: VaultSession;
  replaceSession(s: VaultSession): void;
  lock(): void;
  /** bumps after any change, so lists reload */
  version: number;
  changed(): void;
}

export const VaultContext = createContext<Vault | null>(null);

export function useVault(): Vault {
  const v = useContext(VaultContext);
  if (!v) throw new Error('Vault is locked');
  return v;
}
