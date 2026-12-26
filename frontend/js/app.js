/* ============================================================================
 * Dostify Main App Entry — Router, WhatsApp Shell, Presence, FCM & PWA Install
 * Default tab: Chats. Supports Desktop Slim Rail & Mobile Bottom Tab Bar.
 * ========================================================================== */
import {
  html, render, useState, useEffect, useMemo,
  app, auth, db, doc, getDoc, updateDoc, collection, query, where, onSnapshot,
  onAuthStateChanged, serverTimestamp, arrayUnion,
  getTheme, toggleTheme, nav, toast, errText, primeUserCache, toMillis,
  Avatar, Icon, Skeleton, FCM_VAPID_KEY,
} from './config.js';
import { AuthScreen, Onboarding } from './auth.js';
import { ChatsView } from './chat.js';
import { StatusView } from './status.js';
import { CallsView, IncomingCallWatcher, ActiveCallScreen } from './calls.js';
import { FeedView, FriendsView, ProfileView } from './social.js';

/* ---------- PWA Install Hook ---------- */
function usePWAInstall() {
  const [deferred, setDeferred] = useState(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    setInstalled(standalone);
    const onPrompt = (e) => { e.preventDefault(); setDeferred(e); };
    const onInstalled = () => { setInstalled(true); setDeferred(null); };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferred) return;
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === 'accepted') {
      setInstalled(true);
      setDeferred(null);
    }
  };

  return { canInstall: Boolean(deferred) && !installed, install };
}

/* ---------- Register Service Worker & Optional FCM Push Token ---------- */
async function registerPush(uid) {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('./firebase-messaging-sw.js');
    if (!FCM_VAPID_KEY || !('Notification' in window)) return;
    const perm = Notification.permission === 'default'
      ? await Notification.requestPermission()
      : Notification.permission;
    if (perm !== 'granted') return;

    const { getMessaging, getToken, onMessage } = await import(
      'https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js'
    );
    const messaging = getMessaging(app);
    const token = await getToken(messaging, {
      vapidKey: FCM_VAPID_KEY,
      serviceWorkerRegistration: reg,
    });
    if (token) {
      await updateDoc(doc(db, 'users', uid), { fcmTokens: arrayUnion(token) }).catch(() => {});
    }
    onMessage(messaging, (payload) => {
      const title = payload?.notification?.title || 'Dostify';
      const body = payload?.notification?.body || '';
      toast(`${title}: ${body}`);
    });
  } catch {}
}

function App() {
  const [authUser, setAuthUser] = useState(undefined);
  const [profile, setProfile] = useState(undefined);
  const [route, setRoute] = useState(() => location.hash.slice(1) || '/chats');
  const [online, setOnline] = useState(navigator.onLine);
  const [theme, setTheme] = useState(getTheme());
  const [chats, setChats] = useState(null);
  const [activeCall, setActiveCall] = useState(null);
  const pwa = usePWAInstall();

  // Hash router & network status listeners
  useEffect(() => {
    const onHash = () => setRoute(location.hash.slice(1) || '/chats');
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('hashchange', onHash);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Auth readiness gate
  useEffect(() => onAuthStateChanged(auth, async (u) => {
    setProfile(undefined);
    setAuthUser(u);
    if (!u) { setChats(null); return; }
    try {
      const snap = await getDoc(doc(db, 'users', u.uid));
      if (snap.exists()) {
        const d = snap.data();
        primeUserCache(d);
        setProfile(d);
      } else {
        setProfile(null);
      }
    } catch (e) {
      toast(errText(e), true);
      setProfile(null);
    }
  }), []);

  // Presence heartbeat (online / lastSeen)
  useEffect(() => {
    if (!profile?.uid) return;
    const uref = doc(db, 'users', profile.uid);
    const setPresence = (state) => {
      updateDoc(uref, { online: state, lastSeen: serverTimestamp() }).catch(() => {});
    };
    setPresence(true);
    registerPush(profile.uid);

    const onVis = () => setPresence(!document.hidden);
    const onUnload = () => setPresence(false);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('beforeunload', onUnload);
      setPresence(false);
    };
  }, [profile?.uid]);

  // Global chats listener (powers unread badge across entire shell)
  useEffect(() => {
    if (!profile?.uid) return;
    const q = query(collection(db, 'chats'), where('members', 'array-contains', profile.uid));
    return onSnapshot(q, (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toMillis(b.lastAt) - toMillis(a.lastAt));
      setChats(list);

      // Mark delivered for double grey ticks (✓✓) when online
      list.forEach((c) => {
        const lastMs = toMillis(c.lastAt);
        const delivMs = toMillis(c.lastDelivered?.[profile.uid]);
        if (c.lastSender && c.lastSender !== profile.uid && lastMs > delivMs) {
          updateDoc(doc(db, 'chats', c.id), {
            [`lastDelivered.${profile.uid}`]: serverTimestamp(),
          }).catch(() => {});
        }
      });
    }, (e) => {
      toast(errText(e), true);
      setChats([]);
    });
  }, [profile?.uid]);

  const totalUnread = useMemo(() => {
    if (!chats || !profile?.uid) return 0;
    return chats.reduce((sum, c) => sum + Number(c.unreadCount?.[profile.uid] || 0), 0);
  }, [chats, profile?.uid]);

  const flipTheme = () => setTheme(toggleTheme());

  const parts = route.split('/').filter(Boolean);
  const tab = parts[0] || 'chats';
  const param = parts[1] || '';
  const inMobileChat = tab === 'chats' && Boolean(param);

  // Auth loading
  if (authUser === undefined || (authUser && profile === undefined)) {
    return html`
      <div class="auth-form-pane" style="min-height:100vh">
        <div class="auth-card"><${Skeleton} lines=${4} /></div>
      </div>
    `;
  }

  // Signed out → Gmail OTP + Google Auth
  if (!authUser) {
    return html`
      <div>
        ${!online && html`<div class="offline-bar" role="alert">You're offline. Reconnect to sign in.</div>`}
        <${AuthScreen} theme=${theme} onToggleTheme=${flipTheme} />
      </div>
    `;
  }

  // First-time user → Permanent @username onboarding
  if (profile === null) {
    return html`<${Onboarding} user=${authUser} onComplete=${(p) => { setProfile(p); nav('/chats'); }} />`;
  }

  const navItems = [
    { key: 'chats', icon: 'chat', label: 'Chats', path: '/chats', badge: totalUnread },
    { key: 'status', icon: 'status', label: 'Status', path: '/status' },
    { key: 'calls', icon: 'phone', label: 'Calls', path: '/calls' },
    { key: 'feed', icon: 'feed', label: 'Feed', path: '/feed' },
    { key: 'friends', icon: 'users', label: 'Friends', path: '/friends' },
  ];

  let mainView;
  if (tab === 'status') mainView = html`<${StatusView} profile=${profile} />`;
  else if (tab === 'calls') mainView = html`<${CallsView} profile=${profile} onActiveCall=${setActiveCall} />`;
  else if (tab === 'feed') mainView = html`<${FeedView} profile=${profile} />`;
  else if (tab === 'friends') mainView = html`<${FriendsView} profile=${profile} />`;
  else if (tab === 'profile') mainView = html`<${ProfileView} profile=${profile} setProfile=${setProfile} username=${param || profile.username} theme=${theme} onToggleTheme=${flipTheme} />`;
  else mainView = html`<${ChatsView} profile=${profile} activeChatId=${param} chats=${chats} onActiveCall=${setActiveCall} />`;

  return html`
    <div class=${'app-shell' + (inMobileChat ? ' in-chat' : '')}>
      ${!online && html`<div class="offline-bar" role="alert">You're offline. Changes will sync when reconnected.</div>`}

      <div class="shell-body">
        <nav class="rail" aria-label="Main navigation">
          <a href="#/chats" class="rail-logo" title="Dostify">
            <img src="./icon.svg" width="34" height="34" alt="Dostify" />
          </a>

          ${navItems.map((it) => html`
            <button key=${it.key} type="button"
              class=${'rail-btn' + (tab === it.key ? ' on' : '')}
              onClick=${() => nav(it.path)}
              title=${it.label} aria-label=${it.label}>
              ${Icon(it.icon, 21)}
              ${it.badge > 0 && html`<span class="badge">${it.badge > 99 ? '99+' : it.badge}</span>`}
            </button>
          `)}

          <span class="sp"></span>

          ${pwa.canInstall && html`
            <button type="button" class="rail-btn" onClick=${pwa.install}
              title="Install Dostify app" aria-label="Install app">
              ${Icon('download', 19)}
            </button>
          `}

          <button type="button" class="rail-btn" onClick=${flipTheme}
            title=${theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-label="Switch theme">
            ${Icon(theme === 'dark' ? 'sun' : 'moon', 20)}
          </button>

          <button type="button"
            class=${'rail-avatar' + (tab === 'profile' ? ' on' : '')}
            onClick=${() => nav('/profile/' + profile.username)}
            title="Your profile" aria-label="Your profile">
            <${Avatar} name=${profile.name} photo=${profile.photo} size=${34} />
          </button>
        </nav>

        <main class="shell-main">${mainView}</main>
      </div>

      <nav class="bottom-nav" aria-label="Mobile navigation">
        ${navItems.slice(0, 4).map((it) => html`
          <button key=${it.key} type="button"
            class=${'bn-btn' + (tab === it.key ? ' on' : '')}
            onClick=${() => nav(it.path)}>
            ${Icon(it.icon, 21)}
            <span>${it.label}</span>
            ${it.badge > 0 && html`<span class="badge">${it.badge > 99 ? '99+' : it.badge}</span>`}
          </button>
        `)}
        <button type="button"
          class=${'bn-btn' + (tab === 'friends' || tab === 'profile' ? ' on' : '')}
          onClick=${() => nav('/profile/' + profile.username)}>
          ${Icon('user', 21)}
          <span>Profile</span>
        </button>
      </nav>

      <${IncomingCallWatcher}
        profile=${profile}
        activeCall=${activeCall}
        onAccept=${setActiveCall}
      />

      ${activeCall && html`
        <${ActiveCallScreen}
          profile=${profile}
          call=${activeCall}
          onClose=${() => setActiveCall(null)}
        />
      `}
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
document.getElementById('boot')?.remove();
