/* Dostify Service Worker — Offline Shell + Background Call & Message Push Notifications */
const CACHE_NAME = 'dostify-shell-v2';
const SHELL_ASSETS = [
  '/',
  '/manifest.json',
  '/icon.svg',
  '/dostify-logo.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS).catch(() => {})),
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          return resp;
        })
        .catch(() => caches.match('/') || Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        if (resp && resp.status === 200 && resp.type === 'basic') {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return resp;
      });
    }),
  );
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: 'Dostify', body: event.data ? event.data.text() : 'New notification' };
  }

  const isCall = payload.type === 'call';
  const title = payload.title || (isCall ? 'Incoming Dostify call' : 'Dostify');
  const body = payload.body || (isCall ? 'Tap to answer' : 'New message');
  const roomId = payload.roomId || '';
  const callId = payload.callId || '';
  const kind = payload.kind === 'video' ? 'video' : 'audio';
  const tag = payload.tag || (isCall ? `dostify-call-${callId || roomId}` : `dostify-msg-${roomId || 'chat'}`);

  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [450, 200, 450, 200, 450, 200, 450] : [180, 100, 180],
    silent: false,
    timestamp: Date.now(),
    data: {
      type: payload.type || 'message',
      roomId,
      callId,
      kind,
      url: payload.url || (roomId ? `/?room=${encodeURIComponent(roomId)}${isCall ? `&call=${encodeURIComponent(callId)}&kind=${kind}` : ''}` : '/'),
    },
    ...(isCall
      ? {
          actions: [
            { action: 'accept', title: 'Accept' },
            { action: 'decline', title: 'Decline' },
          ],
        }
      : {
          actions: [{ action: 'open', title: 'Open chat' }],
        }),
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification?.data || {};
  const action = event.action || 'open';

  if (action === 'decline') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
        for (const client of clientsArr) {
          client.postMessage({ type: 'dostify-call-action', action: 'decline', callId: data.callId, roomId: data.roomId });
        }
      }),
    );
    return;
  }

  let targetPath = data.url || '/';
  if (action === 'accept' && data.roomId) {
    targetPath = `/?room=${encodeURIComponent(data.roomId)}&call=${encodeURIComponent(data.callId || '')}&kind=${encodeURIComponent(data.kind || 'audio')}&autoAccept=1`;
  }
  const targetUrl = new URL(targetPath, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ('focus' in client) {
          client.postMessage({
            type: data.type === 'call' ? 'dostify-call-action' : 'dostify-open-room',
            action,
            callId: data.callId,
            roomId: data.roomId,
            kind: data.kind,
          });
          if ('navigate' in client && !client.focused) {
            client.navigate(targetUrl).catch(() => {});
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
