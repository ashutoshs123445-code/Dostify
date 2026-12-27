/* ============================================================================
 * Dostify Frontend Config, Firebase Init & Shared Utilities
 * ========================================================================== */
import { html, render, useState, useEffect, useRef, useMemo, useCallback }
  from 'https://unpkg.com/htm@3.1.1/preact/standalone.module.js';
import { initializeApp }
  from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, initializeAuth, browserLocalPersistence, browserPopupRedirectResolver,
  indexedDBLocalPersistence, inMemoryPersistence, setPersistence,
  onAuthStateChanged, signInWithPopup, GoogleAuthProvider,
  signInWithCustomToken, signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, startAfter, onSnapshot,
  serverTimestamp, writeBatch, increment, arrayUnion, arrayRemove, Timestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export {
  html, render, useState, useEffect, useRef, useMemo, useCallback,
  onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signInWithCustomToken, signOut,
  collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, startAfter, onSnapshot,
  serverTimestamp, writeBatch, increment, arrayUnion, arrayRemove, Timestamp,
};

/* ---------- Firebase Web Config (unified-outrider-5k4jk) ---------- */
export const firebaseConfig = {
  projectId: 'unified-outrider-5k4jk',
  appId: '1:1096844459495:web:8070e66dacfc00dfb19142',
  apiKey: 'AIzaSyDrm_FpLVawxOzPs96JZ8qSt6Qc5mOduzE',
  authDomain: 'unified-outrider-5k4jk.firebaseapp.com',
  firestoreDatabaseId: 'ai-studio-quickinsightsai-1a94fb78-c604-4d27-8932-f3e6534d2acc',
  storageBucket: 'unified-outrider-5k4jk.firebasestorage.app',
  messagingSenderId: '1096844459495',
  measurementId: '',
};

/* ---------- Backend API URL & Optional FCM Web Push VAPID Key ---------- */
// Replace with your deployed Render / Railway / Vercel backend URL (NO trailing slash).
// Locally you can run: window.localStorage.setItem('dostify-api', 'http://localhost:4000')
const detectApiBase = () => {
  try {
    const override = localStorage.getItem('dostify-api');
    if (override) return override.replace(/\/+$/, '');
  } catch {}
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    return 'http://localhost:4000';
  }
  return 'https://YOUR-DOSTIFY-BACKEND.onrender.com';
};
export const API_BASE_URL = detectApiBase();

// Optional: paste your Firebase Cloud Messaging Web Push VAPID key from
// Firebase Console → Project Settings → Cloud Messaging → Web Push certificates.
export const FCM_VAPID_KEY = '';

/* ---------- Initialize Firebase Once ---------- */
export const app = initializeApp(firebaseConfig);

let authInstance;
try {
  authInstance = initializeAuth(app, {
    persistence: [browserLocalPersistence, indexedDBLocalPersistence, inMemoryPersistence],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(app);
}
export const auth = authInstance;

export async function signInWithGoogleSecure() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    return await signInWithPopup(auth, provider, browserPopupRedirectResolver);
  } catch (err) {
    const raw = String(err?.message || '');
    const code = String(err?.code || '');
    if (raw.includes('DB_TIMEOUT') || code === 'auth/internal-error') {
      try {
        await setPersistence(auth, browserLocalPersistence);
        return await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      } catch {
        await setPersistence(auth, inMemoryPersistence).catch(() => {});
        return await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      }
    }
    throw err;
  }
}

export const db = initializeFirestore(
  app,
  {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  },
  firebaseConfig.firestoreDatabaseId,
);

/* ---------- Theme & Routing ---------- */
export const getTheme = () => document.documentElement.dataset.theme || 'light';
export const toggleTheme = () => {
  const next = getTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', next === 'dark' ? '#111b21' : '#008069');
  try { localStorage.setItem('dostify-theme', next); } catch {}
  return next;
};
export const nav = (path) => {
  const target = '#' + (path.startsWith('/') ? path : '/' + path);
  if (location.hash !== target) location.hash = target;
};
export const pairId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
export const safeId = (s) => /^[a-zA-Z0-9_-]{1,128}$/.test(String(s || ''));

/* ---------- Toast Manager ---------- */
let toastHost = null;
export const toast = (msg, bad = false, duration = 3400) => {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toast-wrap';
    toastHost.setAttribute('role', 'status');
    toastHost.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastHost);
  }
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.textContent = String(msg || '');
  toastHost.appendChild(el);
  setTimeout(() => el.remove(), duration);
};

/* ---------- In-App Modal Confirm / Prompt (replaces window.confirm / prompt) ---------- */
export function showDialog({ title, message = '', input = false, initialValue = '', placeholder = '', confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const box = document.createElement('div');
    box.className = 'modal';

    const h = document.createElement('h3');
    h.textContent = title;
    box.appendChild(h);

    if (message) {
      const p = document.createElement('p');
      p.className = 'mut';
      p.style.marginTop = '8px';
      p.textContent = message;
      box.appendChild(p);
    }

    let field = null;
    if (input) {
      field = document.createElement('textarea');
      field.className = 'input';
      field.rows = 3;
      field.value = initialValue;
      field.placeholder = placeholder;
      field.style.marginTop = '12px';
      box.appendChild(field);
    }

    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn ghost sm';
    cancelBtn.textContent = 'Cancel';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn sm ' + (danger ? 'danger' : 'pri');
    okBtn.textContent = confirmLabel;

    const finish = (val) => {
      backdrop.remove();
      resolve(val);
    };

    cancelBtn.onclick = () => finish(input ? null : false);
    okBtn.onclick = () => finish(input ? field.value : true);
    backdrop.onclick = (e) => { if (e.target === backdrop) finish(input ? null : false); };

    actions.append(cancelBtn, okBtn);
    box.appendChild(actions);
    backdrop.appendChild(box);
    document.body.appendChild(backdrop);
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    } else {
      okBtn.focus();
    }
  });
}

/* ---------- Error Mapping ---------- */
export const errText = (e) => {
  const code = e?.code || '';
  const msg = e?.message || '';
  if (msg.includes('DB_TIMEOUT') || (code === 'auth/internal-error' && msg.includes('DB_TIMEOUT'))) {
    return 'Browser local database timed out. Storage switched to fast mode — please tap Continue with Google once more.';
  }
  const map = {
    'auth/popup-closed-by-user': 'Google sign-in was cancelled.',
    'auth/popup-blocked': 'Popup was blocked by your browser. Allow popups and try again.',
    'auth/too-many-requests': 'Too many attempts. Please wait a minute and try again.',
    'auth/unauthorized-domain': 'Add this domain in Firebase → Authentication → Settings → Authorized domains.',
    'auth/network-request-failed': 'Network error. Check your internet connection.',
    'permission-denied': 'Action blocked by Firestore Security Rules. Make sure the latest firestore.rules are published.',
    'failed-precondition': 'A Firestore index is being created or missing. Check the browser console link.',
  };
  return map[code] || msg || 'Something went wrong.';
};

/* ---------- Authenticated Backend Fetch Helper ---------- */
export async function apiFetch(path, options = {}, { authRequired = true } = {}) {
  if (API_BASE_URL.includes('YOUR-DOSTIFY-BACKEND')) {
    throw new Error('Set API_BASE_URL in frontend/js/config.js to your deployed backend URL.');
  }
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (authRequired) {
    const user = auth.currentUser;
    if (!user) throw new Error('Please sign in first.');
    const idToken = await user.getIdToken();
    headers.Authorization = `Bearer ${idToken}`;
  }
  const res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.retryAfterSec = data.retryAfterSec;
    throw err;
  }
  return data;
}

/* ---------- Push Notification Trigger (Fire-and-forget) ---------- */
export function sendPushNotify(payload) {
  if (!auth.currentUser || API_BASE_URL.includes('YOUR-DOSTIFY-BACKEND')) return;
  apiFetch('/api/notify', {
    method: 'POST',
    body: JSON.stringify(payload),
  }).catch(() => {});
}

/* ---------- Timestamp & Formatting Helpers ---------- */
export const toMillis = (t) => {
  if (!t) return 0;
  if (typeof t === 'number') return t;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (t.seconds) return t.seconds * 1000;
  return 0;
};

export const formatTime = (t) => {
  const ms = toMillis(t);
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

export const formatChatListTime = (t) => {
  const ms = toMillis(t);
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startToday) return formatTime(ms);
  if (ms >= startToday - 86400000) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
};

export const formatDateDivider = (ms) => {
  const d = new Date(ms);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startToday) return 'Today';
  if (ms >= startToday - 86400000) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
};

export const formatLastSeen = (online, lastSeen) => {
  if (online) return 'online';
  const ms = toMillis(lastSeen);
  if (!ms) return 'offline';
  const d = new Date(ms);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (ms >= startToday) return `last seen today at ${time}`;
  if (ms >= startToday - 86400000) return `last seen yesterday at ${time}`;
  return `last seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
};

export const formatAgo = (t) => {
  const ms = toMillis(t);
  if (!ms) return 'just now';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' });
};

export const formatDuration = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
};

export const formatBytes = (bytes) => {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

/* ---------- Web Audio API Synthesized Chimes & Ringtone ---------- */
let audioCtx = null;
const getAudioCtx = () => {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch {
    return null;
  }
};

export const playChime = (kind = 'in') => {
  const ctx = getAudioCtx();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    if (kind === 'out') {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(680, now + 0.08);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.13);
    } else {
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.09);
      gain.gain.setValueAtTime(0.055, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.26);
    }
  } catch {}
};

export const startRingtone = () => {
  let stopped = false;
  const playBurst = () => {
    if (stopped) return;
    const ctx = getAudioCtx();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      [440, 554.37, 659.25].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.45);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.48);
      });
    } catch {}
  };
  playBurst();
  const id = setInterval(playBurst, 2400);
  return () => {
    stopped = true;
    clearInterval(id);
  };
};

/* ---------- User Cache with TTL (avoids stale names/photos) ---------- */
const userCache = new Map();
const USER_TTL_MS = 2 * 60 * 1000;

export const primeUserCache = (u) => {
  if (u?.uid) userCache.set(u.uid, { data: u, at: Date.now() });
};

export const invalidateUserCache = (uid) => {
  if (uid) userCache.delete(uid);
};

export async function getUser(uid, force = false) {
  if (!uid) return null;
  const hit = userCache.get(uid);
  if (!force && hit && Date.now() - hit.at < USER_TTL_MS) return hit.data;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    const data = snap.exists() ? { ...snap.data() } : null;
    if (data && !data.photo) {
      try {
        const avSnap = await getDoc(doc(db, 'avatars', uid));
        if (avSnap.exists()) {
          const avUrl = avSnap.data()?.dataUrl;
          if (typeof avUrl === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(avUrl)) {
            data.photo = avUrl;
          }
        }
      } catch {}
    }
    if (data) userCache.set(uid, { data, at: Date.now() });
    return data;
  } catch {
    return hit?.data || null;
  }
}

export const getUsers = (uids) => Promise.all((uids || []).map((id) => getUser(id)));

export function useUser(uid, live = false) {
  const [user, setUser] = useState(() => (uid && userCache.get(uid)?.data) || null);
  useEffect(() => {
    if (!uid) { setUser(null); return; }
    if (live) {
      return onSnapshot(doc(db, 'users', uid), async (snap) => {
        const d = snap.exists() ? { ...snap.data() } : null;
        if (d && !d.photo) {
          try {
            const avSnap = await getDoc(doc(db, 'avatars', uid));
            if (avSnap.exists()) {
              const avUrl = avSnap.data()?.dataUrl;
              if (typeof avUrl === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(avUrl)) {
                d.photo = avUrl;
              }
            }
          } catch {}
        }
        if (d) userCache.set(uid, { data: d, at: Date.now() });
        setUser(d);
      }, () => {});
    }
    let active = true;
    getUser(uid).then((d) => { if (active) setUser(d); });
    return () => { active = false; };
  }, [uid, live]);
  return user;
}

/* ---------- Consistent Sender Color for Group Chats ---------- */
const SENDER_COLORS = ['#008069', '#0284c7', '#c2410c', '#7e22ce', '#be123c', '#0f766e', '#a16207', '#4338ca'];
export const senderColor = (uid) => {
  const sum = [...String(uid || '')].reduce((a, ch) => a + ch.charCodeAt(0), 0);
  return SENDER_COLORS[sum % SENDER_COLORS.length];
};

/* ---------- Crisp SVG Icon Set ---------- */
const PATHS = {
  chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
  status: '<circle cx="12" cy="12" r="9" stroke-dasharray="16 5"/><circle cx="12" cy="12" r="4"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
  phoneOff: '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="1" y1="1" x2="23" y2="23"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
  videoOff: '<path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/>',
  mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
  micOff: '<line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
  feed: '<rect x="3" y="3" width="18" height="18" rx="3"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  back: '<polyline points="15 18 9 12 15 6"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  clip: '<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  heart: '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  edit: '<path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"/>',
  reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  forward: '<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  chevDown: '<polyline points="6 9 12 15 18 9"/>',
  play: '<polygon points="5 3 19 12 5 21 5 3"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  checks: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
  sun: '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  flipCam: '<path d="M20 7h-3l-2-3H9L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2z"/><path d="M9 13a3 3 0 0 1 5.12-2.12L15 12"/><path d="M15 14a3 3 0 0 1-5.12 2.12L9 15"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  group: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  inArrow: '<polyline points="17 7 7 17"/><polyline points="17 17 7 17 7 7"/>',
  outArrow: '<polyline points="7 17 17 7"/><polyline points="7 7 17 7 17 17"/>',
  ban: '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
  zoom: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/>',
};

export const Icon = (name, size = 20) => html`
  <svg width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
    dangerouslySetInnerHTML=${{ __html: PATHS[name] || '' }} />
`;

/* ---------- Reusable Avatar & Skeleton ---------- */
export function Avatar({ name, photo, size = 40, online = false }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [photo]);
  const hue = [...String(name || '?')].reduce((a, x) => a + x.charCodeAt(0), 0) % 360;
  const initial = (String(name || '?').trim()[0] || '?').toUpperCase();
  const validPhoto = photo && (
    photo.startsWith('https://') || /^data:image\/(jpeg|png|webp);base64,/.test(photo)
  ) && !broken;

  return html`
    <span class="av-wrap" style=${{ width: size + 'px', height: size + 'px' }}>
      ${validPhoto
        ? html`<img class="av" src=${photo} alt=${(name || 'User') + ' avatar'}
            referrerPolicy="no-referrer"
            onError=${() => setBroken(true)}
            style=${{ width: size + 'px', height: size + 'px' }} />`
        : html`<span class="av" aria-hidden="true" style=${{
            width: size + 'px',
            height: size + 'px',
            fontSize: Math.round(size * 0.4) + 'px',
            background: `linear-gradient(135deg, hsl(${hue} 58% 48%), hsl(${(hue + 28) % 360} 58% 36%))`,
          }}>${initial}</span>`}
      ${online && html`<span class="online-dot" title="Online"></span>`}
    </span>
  `;
}

export const Skeleton = ({ lines = 3 }) => html`
  <div>
    ${Array.from({ length: lines }).map((_, i) => html`
      <div class="sk" key=${i} style=${{ width: i === 0 ? '58%' : i === lines - 1 ? '76%' : '100%' }}></div>
    `)}
  </div>
`;

/* ---------- Open / Create Direct Chat Helper ---------- */
export async function openDirectChat(meUid, otherUid) {
  if (!otherUid || otherUid === meUid) return;
  const cid = pairId(meUid, otherUid);
  const ref = doc(db, 'chats', cid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        type: 'direct',
        members: [meUid, otherUid],
        createdBy: meUid,
        createdAt: serverTimestamp(),
        lastAt: serverTimestamp(),
        lastMessage: '',
        lastMessageType: 'text',
        lastMessageId: '',
        lastSender: '',
        lastRead: {},
        lastDelivered: {},
        typing: {},
        recording: {},
        unreadCount: { [meUid]: 0, [otherUid]: 0 },
      });
    }
    nav('/chats/' + cid);
  } catch (e) {
    toast(errText(e), true);
  }
}

/* ---------- Safe URL Linking inside Message Text ---------- */
export function renderRichText(text) {
  const s = String(text || '');
  const parts = s.split(/(https?:\/\/[^\s<]+)/gi);
  return parts.map((part, i) => {
    if (/^https?:\/\//i.test(part)) {
      return html`<a key=${i} href=${part} target="_blank" rel="noopener noreferrer">${part}</a>`;
    }
    return part;
  });
}

export const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '🙏', '👍'];
export const EMOJI_LIST = [
  '😀','😃','😄','😁','😆','😂','🤣','😊','😇','🙂','😉','😍','🥰','😘','😋',
  '😎','🤩','🥳','😏','🤔','🤗','🤭','😴','😮','😲','😢','😭','😤','😡','🙏',
  '👍','👎','👏','🙌','🤝','✌️','🤞','🫶','❤️','🧡','💛','💚','💙','💜','🔥',
  '✨','🎉','💯','✅','☕','🍕','📚','🎓','💻','🎵','🎧','📸','🚀','⭐','🌙',
];
