/* Minimal service worker — enables PWA install. It caches nothing, so every
 * open of the app loads the latest deploy; old caches from earlier versions
 * are removed. */
const CACHE_VERSION = 'medassistant-v11';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .catch(() => undefined)
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  event.respondWith(fetch(event.request));
});
