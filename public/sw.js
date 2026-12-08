/* Service worker: makes the app installable and shows eHealth AI alerts (push notifications).
 * It caches nothing, so every open of the app loads the latest deploy; old caches from earlier
 * versions are removed. */
const CACHE_VERSION = 'medassistant-v12';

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

// ---------- Push alerts ----------

function tagFor(id) {
  return `eh-${id}`;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'eHealth AI', body: event.data ? event.data.text() : '' };
  }

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Tell open copies of the app: they play the eHealth sound and show the alert themselves.
      windows.forEach((c) => c.postMessage({ type: 'eh-push', payload: data }));

      if (data.type === 'cancel') {
        // Opened on another device: stop alerting here.
        const shown = await self.registration.getNotifications({ tag: tagFor(data.id) });
        shown.forEach((n) => n.close());
        return;
      }
      const appVisible = windows.some((c) => c.visibilityState === 'visible' && c.focused);
      if (appVisible) return;

      const ring = data.ring === true;
      await self.registration.showNotification(data.title || 'eHealth AI', {
        body: data.body || '',
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: tagFor(data.id || Date.now()),
        renotify: true, // alert again (sound/vibration) when the ring repeats
        requireInteraction: ring,
        silent: false,
        vibrate: ring ? [800, 400, 800, 400, 800, 400, 800] : [200, 100, 200],
        timestamp: data.createdAt ? Date.parse(data.createdAt) : Date.now(),
        data: { id: data.id, screen: data.screen || '', kind: data.kind || '', ring },
        actions: ring ? [{ action: 'open', title: 'View visit' }] : [],
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  const d = n.data || {};
  n.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((c) => new URL(c.url).origin === self.location.origin);
      if (open) {
        open.postMessage({ type: 'eh-open', id: d.id, screen: d.screen, kind: d.kind, ring: d.ring });
        return open.focus();
      }
      const qs = new URLSearchParams({ notif: d.id || '', screen: d.screen || '', kind: d.kind || '', ring: d.ring ? '1' : '0' });
      return self.clients.openWindow(`/?${qs}`);
    })()
  );
});
