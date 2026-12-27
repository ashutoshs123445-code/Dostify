/* Dostify Firebase Cloud Messaging Service Worker (background push alerts) */
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: 'AIzaSyAaqoZ8MyqMgOsfxBuKdVbvAAFqyXLZGmU',
  authDomain: 'dostify-fun.firebaseapp.com',
  projectId: 'dostify-fun',
  messagingSenderId: '1018690360513',
  appId: '1:1018690360513:web:d4375ca108282ae1113040',
  measurementId: 'G-VH8N2RVPRB',
};

firebase.initializeApp(firebaseConfig);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const data = payload?.data || {};
  const notif = payload?.notification || {};
  const title = notif.title || data.title || 'Dostify';
  const body = notif.body || data.body || 'New message on Dostify';
  const tag = data.tag || `dostify-${data.type || 'msg'}`;
  const link = data.link || './index.html#/chats';

  const isCall = data.type === 'call';
  self.registration.showNotification(title, {
    body,
    icon: './pwa-192x192.png',
    badge: './pwa-192x192.png',
    tag,
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [450, 200, 450, 200, 450, 200, 450] : [180, 100, 180],
    ...(isCall
      ? {
          actions: [
            { action: 'accept', title: 'Accept' },
            { action: 'decline', title: 'Decline' },
          ],
        }
      : {}),
    data: { link, type: data.type, chatId: data.chatId, callId: data.callId },
  });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification?.data?.link || './index.html#/chats';
  const targetUrl = new URL(target, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if ('focus' in client) {
          client.navigate(targetUrl).catch(() => {});
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
