import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i++) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(standalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = async (): Promise<boolean> => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

export async function registerDostifyServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return reg;
  } catch {
    return null;
  }
}

export async function enableBackgroundPush(authToken: string): Promise<{ ok: boolean; error?: string }> {
  if (!authToken) return { ok: false, error: 'Sign in first.' };
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('Notification' in window)) {
    return { ok: false, error: 'Notifications are not supported on this browser.' };
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      return { ok: false, error: 'Notification permission was denied.' };
    }
    const reg = (await navigator.serviceWorker.getRegistration('/')) || (await registerDostifyServiceWorker());
    if (!reg) return { ok: false, error: 'Service worker could not register.' };

    if (!('pushManager' in reg)) {
      return { ok: true };
    }

    const keyRes = await fetch('/api/push/public-key');
    if (!keyRes.ok) return { ok: false, error: 'Push service unavailable.' };
    const { publicKey } = (await keyRes.json()) as { publicKey?: string };
    if (!publicKey) return { ok: false, error: 'Missing push key.' };

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }

    const saveRes = await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(sub.toJSON()),
    });
    if (!saveRes.ok) {
      return { ok: false, error: 'Could not save notification subscription.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not enable background push notifications.' };
  }
}

export async function showLocalBackgroundNotification(
  title: string,
  body: string,
  opts: { type?: 'call' | 'message'; roomId?: string; callId?: string; kind?: 'audio' | 'video' } = {},
): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    if (reg && 'showNotification' in reg) {
      const isCall = opts.type === 'call';
      await reg.showNotification(title, {
        body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: isCall ? `dostify-call-${opts.callId || opts.roomId}` : `dostify-msg-${opts.roomId || 'chat'}`,
        renotify: true,
        requireInteraction: isCall,
        vibrate: isCall ? [450, 200, 450, 200, 450] : [180, 100, 180],
        ...(isCall
          ? {
              actions: [
                { action: 'accept', title: 'Accept' },
                { action: 'decline', title: 'Decline' },
              ],
            }
          : {}),
        data: {
          type: opts.type || 'message',
          roomId: opts.roomId || '',
          callId: opts.callId || '',
          kind: opts.kind || 'audio',
          url: opts.roomId ? `/?room=${encodeURIComponent(opts.roomId)}` : '/',
        },
      } as NotificationOptions);
    }
  } catch {
    // Non-fatal
  }
}

export async function checkForAppUpdate(): Promise<'updated' | 'latest' | 'unsupported'> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return 'unsupported';
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) return 'unsupported';
    await reg.update();
    if (reg.waiting) {
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      return 'updated';
    }
    return 'latest';
  } catch {
    return 'unsupported';
  }
}
