/**
 * Installable web app: service worker registration, "new version" signal, install prompt and
 * persistent storage. The worker itself is generated at build time (vite.config.ts).
 */
import { useSyncExternalStore } from 'react';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const state: { waiting: ServiceWorker | null; installPrompt: InstallPromptEvent | null; installed: boolean } = {
  waiting: null,
  installPrompt: null,
  installed: false,
};
let updating = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const isStandalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

export const isIOS = () =>
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export function initPwa() {
  if (typeof window === 'undefined') return;
  state.installed = isStandalone();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own install button instead of the browser's banner
    state.installPrompt = e as InstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    state.installed = true;
    emit();
  });

  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating) location.reload(); // only after the user chose "Update"
  });
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then((reg) => {
      const offer = (w: ServiceWorker | null) => {
        if (w && navigator.serviceWorker.controller) {
          state.waiting = w;
          emit();
        }
      };
      offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => w.state === 'installed' && offer(w));
      });
      const check = () => document.visibilityState === 'visible' && reg.update().catch(() => {});
      document.addEventListener('visibilitychange', check);
      setInterval(check, 60 * 60 * 1000);
    })
    .catch((e) => console.warn('Service worker registration failed', e));
}

/** Activates the waiting version; the page reloads once it has taken over. */
export function applyUpdate() {
  updating = true;
  state.waiting?.postMessage('skip-waiting');
}

export const useUpdateReady = () => useSyncExternalStore(subscribe, () => !!state.waiting);

export type InstallMode = 'installed' | 'prompt' | 'ios' | 'manual';
const installMode = (): InstallMode => (state.installed ? 'installed' : state.installPrompt ? 'prompt' : isIOS() ? 'ios' : 'manual');
export const useInstallMode = () => useSyncExternalStore(subscribe, installMode);

/** Shows the browser's install dialog (Chrome, Edge, Android). */
export async function promptInstall(): Promise<boolean> {
  const p = state.installPrompt;
  if (!p) return false;
  await p.prompt();
  const { outcome } = await p.userChoice;
  state.installPrompt = null;
  emit();
  return outcome === 'accepted';
}

/** Asks the browser not to evict this site's storage (keys, device backups) under pressure. */
export function requestPersistentStorage() {
  navigator.storage?.persist?.().catch(() => {});
}
