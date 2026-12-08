/*
 * Firstheld service worker (generated at build time from build/sw.template.js).
 * - Same-origin GET requests only: ledger, storage and identity traffic is never cached or touched.
 * - App shell is precached so the app opens offline; hashed assets are cache-first.
 * - A new version waits until the user taps "Update" (message 'skip-waiting').
 */
const VERSION = '__VERSION__';
const CACHE = `firstheld-${VERSION}`;
const PRECACHE = __PRECACHE__;
const INDEX = new URL('index.html', self.registration.scope).href;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('firstheld-') && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // network first, so an online user always gets the current page; offline falls back to the shell
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(INDEX, copy));
          }
          return res;
        })
        .catch(async () => (await caches.match(INDEX, { ignoreVary: true })) ?? Response.error()),
    );
    return;
  }

  // ignoreVary: static same-origin files, but some hosts send "Vary: Origin" and module scripts carry an Origin header
  event.respondWith(
    caches.match(req, { ignoreVary: true }).then(
      (hit) =>
        hit ??
        fetch(req).then((res) => {
          // hashed build assets never change: keep lazily loaded ones too (e.g. the identity module)
          if (res.ok && url.pathname.includes('/assets/')) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        }),
    ),
  );
});
