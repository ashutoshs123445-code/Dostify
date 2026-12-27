import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  DEFAULT_SETTINGS,
  type AuthUser,
  type BroadcastItem,
  type CallKind,
  type CallLogEntry,
  type ChatThread,
  type CommunityItem,
  type DirectoryUser,
  type EventItem,
  type FeedPost,
  type Msg,
  type ScheduledCallItem,
  type StarredItem,
  type StatusItem,
  type UserSettings,
} from './types';

export interface FriendRequestEntry {
  id: string;
  from: string;
  to: string;
  user: DirectoryUser;
  createdAt: number;
}

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export function pairId(a: string, b: string): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

export function hueFromId(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return h;
}

function toMillis(t: unknown): number {
  if (!t) return 0;
  if (typeof t === 'number') return t;
  const ts = t as Timestamp;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof (t as { seconds?: number }).seconds === 'number') {
    return (t as { seconds: number }).seconds * 1000;
  }
  return 0;
}

function formatClock(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function mapDocToDirectoryUser(id: string, d: Record<string, unknown>, avatarUrl?: string): DirectoryUser {
  const httpsPhoto = typeof d.photo === 'string' && d.photo.startsWith('https://') ? d.photo : '';
  return {
    id: String(d.uid || id),
    name: String(d.name || d.username || 'Dostify User'),
    username: String(d.username || ''),
    about: String(d.about || d.bio || ''),
    photoUrl: avatarUrl || httpsPhoto || undefined,
    avatarHue: hueFromId(String(d.uid || id)),
    online: Boolean(d.online),
    lastSeen: toMillis(d.lastSeen),
  };
}

function mapDocToAuthUser(id: string, email: string, d: Record<string, unknown>, avatarUrl?: string): AuthUser {
  const httpsPhoto = typeof d.photo === 'string' && d.photo.startsWith('https://') ? d.photo : '';
  return {
    id: String(d.uid || id),
    email,
    name: String(d.name || ''),
    username: String(d.username || ''),
    about: String(d.about || d.bio || 'Hey there! I am using Dostify.'),
    photoUrl: avatarUrl || httpsPhoto || undefined,
    avatarHue: hueFromId(String(d.uid || id)),
    online: Boolean(d.online),
    lastSeen: toMillis(d.lastSeen),
  };
}

const userProfileCache = new Map<string, { user: DirectoryUser; at: number }>();
const avatarCache = new Map<string, { url: string; at: number }>();

export async function fetchAvatarDataUrl(uid: string, force = false): Promise<string> {
  if (!uid) return '';
  const hit = avatarCache.get(uid);
  if (!force && hit && Date.now() - hit.at < 300_000) return hit.url;
  try {
    const snap = await getDoc(doc(db, 'avatars', uid));
    const url = snap.exists() ? String(snap.data().dataUrl || '') : '';
    avatarCache.set(uid, { url, at: Date.now() });
    return url;
  } catch {
    return hit?.url || '';
  }
}

export async function saveUserAvatar(uid: string, dataUrl: string): Promise<void> {
  const path = `avatars/${uid}`;
  try {
    await setDoc(doc(db, 'avatars', uid), {
      dataUrl,
      updatedAt: serverTimestamp(),
    });
    avatarCache.set(uid, { url: dataUrl, at: Date.now() });
    userProfileCache.delete(uid);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeUserAvatar(uid: string): Promise<void> {
  const path = `avatars/${uid}`;
  try {
    await deleteDoc(doc(db, 'avatars', uid));
    await updateDoc(doc(db, 'users', uid), { photo: '' }).catch(() => {});
    avatarCache.set(uid, { url: '', at: Date.now() });
    userProfileCache.delete(uid);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchUserById(uid: string, force = false): Promise<DirectoryUser | null> {
  if (!uid) return null;
  const hit = userProfileCache.get(uid);
  if (!force && hit && Date.now() - hit.at < 120_000) return hit.user;
  const path = `users/${uid}`;
  try {
    const [snap, avatarUrl] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      fetchAvatarDataUrl(uid, force),
    ]);
    if (!snap.exists()) return null;
    const mapped = mapDocToDirectoryUser(snap.id, snap.data() as Record<string, unknown>, avatarUrl);
    userProfileCache.set(uid, { user: mapped, at: Date.now() });
    return mapped;
  } catch (err) {
    console.warn(`fetchUserById(${path}) failed`, err);
    return hit?.user || null;
  }
}

export async function fetchOwnProfile(uid: string, email: string): Promise<AuthUser | null> {
  const path = `users/${uid}`;
  try {
    const [snap, avatarUrl] = await Promise.all([
      getDoc(doc(db, 'users', uid)),
      fetchAvatarDataUrl(uid, true),
    ]);
    if (!snap.exists()) return null;
    return mapDocToAuthUser(snap.id, email, snap.data() as Record<string, unknown>, avatarUrl);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function createOrUpdateUserProfile(params: {
  uid: string;
  email: string;
  name: string;
  username: string;
  about: string;
  photoUrl?: string;
  isNew: boolean;
}): Promise<AuthUser> {
  const cleanName = params.name.trim().slice(0, 50);
  const cleanUsername = params.username.trim().toLowerCase().replace(/^@/, '');
  const cleanAbout = params.about.trim().slice(0, 200) || 'Hey there! I am using Dostify.';

  if (cleanName.length < 1) throw new Error('Enter your display name.');
  if (!USERNAME_RE.test(cleanUsername)) {
    throw new Error('Username must be 3–20 chars: lowercase letters, numbers, or underscore.');
  }

  const safePhoto =
    params.photoUrl && params.photoUrl.startsWith('https://') ? params.photoUrl.slice(0, 600) : '';

  if (params.isNew) {
    const unameRef = doc(db, 'usernames', cleanUsername);
    const userRef = doc(db, 'users', params.uid);
    let existsSnap;
    let existingUserSnap;
    try {
      [existsSnap, existingUserSnap] = await Promise.all([getDoc(unameRef), getDoc(userRef)]);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `usernames/${cleanUsername}`);
    }

    if (existsSnap.exists() && String(existsSnap.data()?.uid || '') !== params.uid) {
      throw new Error(`@${cleanUsername} is already taken. Try another ID.`);
    }

    if (existingUserSnap.exists()) {
      try {
        await updateDoc(userRef, {
          name: cleanName,
          about: cleanAbout,
          bio: cleanAbout,
          ...(safePhoto ? { photo: safePhoto } : {}),
          online: true,
          lastSeen: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${params.uid}`);
      }
      const existingData = existingUserSnap.data() as Record<string, unknown>;
      const recoveredUsername = String(existingData.username || cleanUsername);
      const recovered: AuthUser = {
        id: params.uid,
        email: params.email,
        name: cleanName,
        username: recoveredUsername,
        about: cleanAbout,
        photoUrl: safePhoto || (typeof existingData.photo === 'string' && existingData.photo.startsWith('https://') ? existingData.photo : undefined),
        avatarHue: hueFromId(params.uid),
        online: true,
        lastSeen: Date.now(),
      };
      userProfileCache.set(params.uid, {
        user: { ...recovered, online: true, lastSeen: Date.now() },
        at: Date.now(),
      });
      return recovered;
    }

    const batch = writeBatch(db);
    if (!existsSnap.exists()) {
      batch.set(unameRef, { uid: params.uid, createdAt: serverTimestamp() });
    }
    batch.set(userRef, {
      uid: params.uid,
      username: cleanUsername,
      name: cleanName,
      about: cleanAbout,
      bio: cleanAbout,
      photo: safePhoto,
      online: true,
      lastSeen: serverTimestamp(),
      fcmTokens: [],
      createdAt: serverTimestamp(),
    });
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${params.uid}`);
    }
    const created: AuthUser = {
      id: params.uid,
      email: params.email,
      name: cleanName,
      username: cleanUsername,
      about: cleanAbout,
      photoUrl: safePhoto || undefined,
      avatarHue: hueFromId(params.uid),
      online: true,
      lastSeen: Date.now(),
    };
    userProfileCache.set(params.uid, {
      user: { ...created, online: true, lastSeen: Date.now() },
      at: Date.now(),
    });
    return created;
  }

  const path = `users/${params.uid}`;
  try {
    await updateDoc(doc(db, 'users', params.uid), {
      name: cleanName,
      about: cleanAbout,
      bio: cleanAbout,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  const updated: AuthUser = {
    id: params.uid,
    email: params.email,
    name: cleanName,
    username: cleanUsername,
    about: cleanAbout,
    avatarHue: hueFromId(params.uid),
    online: true,
    lastSeen: Date.now(),
  };
  userProfileCache.set(params.uid, {
    user: { ...updated, online: true, lastSeen: Date.now() },
    at: Date.now(),
  });
  return updated;
}

export async function setPresenceOnline(uid: string, online: boolean): Promise<void> {
  if (!uid) return;
  try {
    await updateDoc(doc(db, 'users', uid), {
      online,
      lastSeen: serverTimestamp(),
    });
  } catch {
    // Non-fatal on unload/sign-out
  }
}

/* ============================================================================
 * Unified Email -> Canonical Permanent UID Mapping
 * Uses SHA-256(email) as doc ID (no raw emails stored, no listing allowed).
 * Ensures Google Sign-In and Gmail 6-digit OTP ALWAYS open the exact same account.
 * ========================================================================== */
export async function emailAccountHash(email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return '';
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const bytes = new TextEncoder().encode(normalized);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return '';
}

export async function registerEmailAccountLink(email: string, uid: string): Promise<void> {
  if (!email || !uid) return;
  try {
    const hash = await emailAccountHash(email);
    if (!hash) return;
    const ref = doc(db, 'email_accounts', hash);
    const snap = await getDoc(ref);
    if (snap.exists()) return; // Immutable: never overwrite an existing account binding
    await setDoc(ref, { uid, updatedAt: serverTimestamp() });
  } catch (err) {
    console.warn('registerEmailAccountLink non-fatal error:', err);
  }
}

export async function resolveCanonicalUidForEmail(
  email: string,
  fallbackUid: string,
  bindIfMissing = true,
): Promise<{ uid: string; profileExists: boolean }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !fallbackUid) return { uid: fallbackUid, profileExists: false };
  try {
    const hash = await emailAccountHash(cleanEmail);
    if (hash) {
      const linkSnap = await getDoc(doc(db, 'email_accounts', hash));
      if (linkSnap.exists()) {
        const linkedUid = String(linkSnap.data()?.uid || '');
        if (linkedUid && /^[a-zA-Z0-9_-]{1,128}$/.test(linkedUid)) {
          const userSnap = await getDoc(doc(db, 'users', linkedUid)).catch(() => null);
          return { uid: linkedUid, profileExists: Boolean(userSnap?.exists()) };
        }
      }
    }

    const ownSnap = await getDoc(doc(db, 'users', fallbackUid)).catch(() => null);
    const exists = Boolean(ownSnap?.exists());
    if (bindIfMissing && exists && hash) {
      await setDoc(doc(db, 'email_accounts', hash), {
        uid: fallbackUid,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
    return { uid: fallbackUid, profileExists: exists };
  } catch (err) {
    console.warn('resolveCanonicalUidForEmail fallback:', err);
    return { uid: fallbackUid, profileExists: false };
  }
}

/* ============================================================================
 * Instagram-style EXACT User ID Lookup (NO listing, NO suggestions!)
 * ========================================================================== */
export interface ExactUserLookupResult {
  status: 'found' | 'self' | 'not_found' | 'invalid';
  user: DirectoryUser | null;
}

export async function lookupExactUserResult(
  rawInput: string,
  myUid: string,
): Promise<ExactUserLookupResult> {
  const uname = rawInput.trim().toLowerCase().replace(/^@/, '');
  if (!USERNAME_RE.test(uname)) return { status: 'invalid', user: null };
  const path = `usernames/${uname}`;
  try {
    const unameSnap = await getDoc(doc(db, 'usernames', uname));
    if (!unameSnap.exists()) return { status: 'not_found', user: null };
    const uid = String(unameSnap.data().uid || '');
    if (!uid) return { status: 'not_found', user: null };
    if (uid === myUid) return { status: 'self', user: null };
    const user = await fetchUserById(uid, true);
    if (!user) return { status: 'not_found', user: null };
    return { status: 'found', user };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function lookupExactUserByUsername(
  rawInput: string,
  myUid: string,
): Promise<DirectoryUser | null> {
  const res = await lookupExactUserResult(rawInput, myUid);
  return res.status === 'found' ? res.user : null;
}

export interface FriendRequestMeta {
  fromName?: string;
  fromUsername?: string;
  toName?: string;
  toUsername?: string;
}

export type SendFriendRequestResult = 'sent' | 'accepted' | 'already_friends';

function buildFallbackUser(uid: string, name?: string, username?: string): DirectoryUser {
  const cleanName = (name || '').trim();
  const cleanUsername = (username || '').trim();
  return {
    id: uid,
    name: cleanName || (cleanUsername ? `@${cleanUsername}` : 'Dostify User'),
    username: cleanUsername || uid.slice(0, 8),
    about: '',
    avatarHue: hueFromId(uid),
    online: false,
    lastSeen: 0,
  };
}

export async function sendFriendRequest(
  fromUid: string,
  toUid: string,
  meta?: FriendRequestMeta,
): Promise<SendFriendRequestResult> {
  if (!fromUid || !toUid) throw new Error('Missing user ID.');
  if (fromUid === toUid) throw new Error('You cannot send a request to yourself.');

  const fid = pairId(fromUid, toUid);
  const reverseReqId = `${toUid}_${fromUid}`;
  const reqId = `${fromUid}_${toUid}`;
  const path = `requests/${reqId}`;

  try {
    const [frSnap, reverseSnap] = await Promise.all([
      getDoc(doc(db, 'friendships', fid)),
      getDoc(doc(db, 'requests', reverseReqId)),
    ]);
    if (frSnap.exists()) return 'already_friends';
    if (reverseSnap.exists()) {
      await acceptFriendRequest(fromUid, toUid);
      return 'accepted';
    }

    const payload: Record<string, unknown> = {
      from: fromUid,
      to: toUid,
      createdAt: serverTimestamp(),
    };
    if (meta?.fromName) payload.fromName = meta.fromName.trim().slice(0, 60);
    if (meta?.fromUsername) payload.fromUsername = meta.fromUsername.trim().toLowerCase().replace(/^@/, '').slice(0, 24);
    if (meta?.toName) payload.toName = meta.toName.trim().slice(0, 60);
    if (meta?.toUsername) payload.toUsername = meta.toUsername.trim().toLowerCase().replace(/^@/, '').slice(0, 24);

    await setDoc(doc(db, 'requests', reqId), payload);
    return 'sent';
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function cancelFriendRequest(fromUid: string, toUid: string): Promise<void> {
  if (!fromUid || !toUid) return;
  const reqId = `${fromUid}_${toUid}`;
  const path = `requests/${reqId}`;
  try {
    await deleteDoc(doc(db, 'requests', reqId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function acceptFriendRequest(myUid: string, fromUid: string): Promise<void> {
  if (!myUid || !fromUid || myUid === fromUid) return;
  const fid = pairId(myUid, fromUid);
  const reqId = `${fromUid}_${myUid}`;
  const reverseReqId = `${myUid}_${fromUid}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'friendships', fid), {
    members: [myUid, fromUid],
    createdAt: serverTimestamp(),
  });
  batch.delete(doc(db, 'requests', reqId));
  batch.delete(doc(db, 'requests', reverseReqId));
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `friendships/${fid}`);
  }
}

export async function declineFriendRequest(myUid: string, fromUid: string): Promise<void> {
  if (!myUid || !fromUid) return;
  const reqId = `${fromUid}_${myUid}`;
  try {
    await deleteDoc(doc(db, 'requests', reqId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `requests/${reqId}`);
  }
}

export async function removeFriendship(myUid: string, otherUid: string): Promise<void> {
  if (!myUid || !otherUid) return;
  const fid = pairId(myUid, otherUid);
  try {
    await deleteDoc(doc(db, 'friendships', fid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `friendships/${fid}`);
  }
}

export function subscribeIncomingRequests(
  myUid: string,
  cb: (items: FriendRequestEntry[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'requests'), where('to', '==', myUid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      void Promise.all(
        snap.docs.map(async (d) => {
          const data = d.data() as {
            from: string;
            to: string;
            fromName?: string;
            fromUsername?: string;
            createdAt?: unknown;
          };
          const user = (await fetchUserById(data.from)) || buildFallbackUser(data.from, data.fromName, data.fromUsername);
          return {
            id: d.id,
            from: data.from,
            to: data.to,
            user,
            createdAt: toMillis(data.createdAt),
          };
        }),
      ).then((rows) => {
        rows.sort((a, b) => b.createdAt - a.createdAt);
        cb(rows);
      });
    },
    (err) => {
      console.error('subscribeIncomingRequests error:', err);
      onError?.(err);
      cb([]);
    },
  );
}

export function subscribeOutgoingRequests(
  myUid: string,
  cb: (items: FriendRequestEntry[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'requests'), where('from', '==', myUid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      void Promise.all(
        snap.docs.map(async (d) => {
          const data = d.data() as {
            from: string;
            to: string;
            toName?: string;
            toUsername?: string;
            createdAt?: unknown;
          };
          const user = (await fetchUserById(data.to)) || buildFallbackUser(data.to, data.toName, data.toUsername);
          return {
            id: d.id,
            from: data.from,
            to: data.to,
            user,
            createdAt: toMillis(data.createdAt),
          };
        }),
      ).then((rows) => {
        rows.sort((a, b) => b.createdAt - a.createdAt);
        cb(rows);
      });
    },
    (err) => {
      console.error('subscribeOutgoingRequests error:', err);
      onError?.(err);
      cb([]);
    },
  );
}

export function subscribeFriends(
  myUid: string,
  cb: (friends: DirectoryUser[]) => void,
  onError?: (err: unknown) => void,
): Unsubscribe {
  const q = query(collection(db, 'friendships'), where('members', 'array-contains', myUid), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      void Promise.all(
        snap.docs.map(async (d) => {
          const members = (d.data().members || []) as string[];
          const otherUid = members.find((m) => m !== myUid);
          if (!otherUid) return null;
          return (await fetchUserById(otherUid)) || buildFallbackUser(otherUid);
        }),
      ).then((rows) => cb(rows.filter((x): x is DirectoryUser => x !== null)));
    },
    (err) => {
      console.error('subscribeFriends error:', err);
      onError?.(err);
      cb([]);
    },
  );
}

/* ============================================================================
 * Permanent Chats & Messages
 * ========================================================================== */
export async function ensureDirectChat(myUid: string, otherUid: string): Promise<string> {
  const cid = pairId(myUid, otherUid);
  const ref = doc(db, 'chats', cid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        type: 'direct',
        members: [myUid, otherUid],
        createdBy: myUid,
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
        unreadCount: { [myUid]: 0, [otherUid]: 0 },
      });
    }
    return cid;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `chats/${cid}`);
  }
}

export async function createGroupChatDoc(
  myUid: string,
  name: string,
  memberIds: string[],
): Promise<string> {
  const cleanName = name.trim().slice(0, 60);
  const members = Array.from(new Set([myUid, ...memberIds])).slice(0, 100);
  if (members.length < 2) {
    throw new Error('Select at least 1 friend to create a group.');
  }
  const chatId = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const unreadCount: Record<string, number> = {};
  for (const m of members) unreadCount[m] = 0;

  try {
    await setDoc(doc(db, 'chats', chatId), {
      type: 'group',
      name: cleanName,
      description: '',
      photo: '',
      members,
      admins: [myUid],
      createdBy: myUid,
      createdAt: serverTimestamp(),
      lastAt: serverTimestamp(),
      lastMessage: `Group "${cleanName}" created`,
      lastMessageType: 'system',
      lastMessageId: '',
      lastSender: myUid,
      lastRead: {},
      lastDelivered: {},
      typing: {},
      recording: {},
      unreadCount,
    });
    return chatId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `chats/${chatId}`);
  }
}

export function subscribeChats(
  myUid: string,
  cb: (chats: ChatThread[]) => void,
): Unsubscribe {
  let stopped = false;
  let fallbackUnsub: Unsubscribe | null = null;

  const mapChatDocs = async (docs: Array<{ id: string; data: () => Record<string, unknown> }>) => {
    const mapped = await Promise.all(
      docs.map(async (d) => {
        const data = d.data();
        const members = (data.members || []) as string[];
        const unreadMap = (data.unreadCount || {}) as Record<string, number>;
        const lastAtMs = toMillis(data.lastAt);
        const type = data.type === 'group' ? 'group' : 'direct';
        if (type === 'direct') {
          const otherUid = members.find((m) => m !== myUid) || myUid;
          const other = await fetchUserById(otherUid);
          return {
            sortAt: lastAtMs,
            thread: {
              id: d.id,
              type: 'direct' as const,
              name: other?.name || other?.username || 'Dostify User',
              username: other?.username || '',
              otherUserId: otherUid,
              photoUrl: other?.photoUrl,
              online: other?.online || false,
              lastSeen: other?.lastSeen || 0,
              members,
              unread: Number(unreadMap[myUid] || 0),
              lastMessage: String(data.lastMessage || ''),
              lastTime: formatClock(lastAtMs),
              hue: other?.avatarHue ?? hueFromId(otherUid),
              messages: [],
            },
          };
        }
        return {
          sortAt: lastAtMs,
          thread: {
            id: d.id,
            type: 'group' as const,
            name: String(data.name || 'Group'),
            members,
            memberCount: members.length,
            unread: Number(unreadMap[myUid] || 0),
            lastMessage: String(data.lastMessage || ''),
            lastTime: formatClock(lastAtMs),
            hue: hueFromId(d.id),
            messages: [],
          },
        };
      }),
    );
    mapped.sort((a, b) => b.sortAt - a.sortAt);
    if (!stopped) cb(mapped.map((m) => m.thread));
  };

  const q = query(
    collection(db, 'chats'),
    where('members', 'array-contains', myUid),
    orderBy('lastAt', 'desc'),
    limit(50),
  );
  const primaryUnsub = onSnapshot(
    q,
    (snap) => {
      void mapChatDocs(snap.docs.map((d) => ({ id: d.id, data: () => d.data() as Record<string, unknown> })));
    },
    (err) => {
      console.warn('subscribeChats primary query failed, falling back to unordered query:', err);
      if (stopped || fallbackUnsub) return;
      const fq = query(collection(db, 'chats'), where('members', 'array-contains', myUid), limit(50));
      fallbackUnsub = onSnapshot(
        fq,
        (fsnap) => {
          void mapChatDocs(fsnap.docs.map((d) => ({ id: d.id, data: () => d.data() as Record<string, unknown> })));
        },
        (ferr) => {
          console.error('subscribeChats fallback error:', ferr);
          if (!stopped) cb([]);
        },
      );
    },
  );

  return () => {
    stopped = true;
    primaryUnsub();
    fallbackUnsub?.();
  };
}

export function subscribeChatMessages(
  chatId: string,
  myUid: string,
  cb: (msgs: Msg[]) => void,
): Unsubscribe {
  const q = query(
    collection(db, 'chats', chatId, 'messages'),
    orderBy('createdAt', 'asc'),
    limit(200),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: Msg[] = [];
      for (const d of snap.docs) {
        const m = d.data() as Record<string, unknown>;
        const deletedFor = (m.deletedFor || []) as string[];
        if (deletedFor.includes(myUid)) continue;
        const reactionsMap = (m.reactions || {}) as Record<string, string>;
        const starredBy = (m.starredBy || []) as string[];
        const rawType = String(m.type || 'text');
        const type: Msg['type'] =
          rawType === 'audio' ? 'audio' : rawType === 'image' ? 'image' : rawType === 'call' ? 'call' : rawType === 'file' ? 'doc' : 'text';
        const replyObj = m.replyTo as { preview?: string } | null | undefined;
        list.push({
          id: d.id,
          sender: m.senderId === myUid ? 'me' : 'other',
          senderId: String(m.senderId || ''),
          senderName: String(m.senderName || ''),
          text: m.deleted ? 'This message was deleted' : String(m.text || ''),
          time: formatClock(toMillis(m.createdAt)),
          type,
          imageUrl: rawType === 'image' ? String(m.mediaUrl || '') : undefined,
          audioUrl: rawType === 'audio' ? String(m.mediaUrl || '') : undefined,
          fileName: m.fileName ? String(m.fileName) : undefined,
          reactions: Object.values(reactionsMap).filter(Boolean),
          replyPreview: replyObj?.preview || undefined,
          edited: Boolean(m.edited),
          starred: starredBy.includes(myUid),
        });
      }
      cb(list);
    },
    (err) => {
      console.error('subscribeChatMessages error:', err);
      cb([]);
    },
  );
}

export async function sendChatMessageDoc(params: {
  chatId: string;
  senderId: string;
  senderName: string;
  text: string;
  replyTo?: Msg | null;
  chatMembers: string[];
}): Promise<string> {
  const cleanText = params.text.trim().slice(0, 4000);
  if (!cleanText) throw new Error('Message is empty.');
  const msgId = `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const msgRef = doc(db, 'chats', params.chatId, 'messages', msgId);
  const chatRef = doc(db, 'chats', params.chatId);
  const batch = writeBatch(db);
  batch.set(msgRef, {
    senderId: params.senderId,
    senderName: params.senderName.slice(0, 60),
    type: 'text',
    text: cleanText,
    replyTo: params.replyTo
      ? {
          id: params.replyTo.id,
          senderId: params.replyTo.senderId || params.senderId,
          senderName: (params.replyTo.senderName || '').slice(0, 60),
          type: params.replyTo.type || 'text',
          preview: params.replyTo.text.slice(0, 200),
        }
      : null,
    reactions: {},
    starredBy: [],
    deletedFor: [],
    deleted: false,
    edited: false,
    createdAt: serverTimestamp(),
  });
  const unreadPatch: Record<string, unknown> = {
    lastMessage: cleanText.slice(0, 200),
    lastAt: serverTimestamp(),
    lastSender: params.senderId,
    lastMessageType: 'text',
    lastMessageId: msgId,
  };
  for (const memberUid of params.chatMembers) {
    if (memberUid !== params.senderId) {
      unreadPatch[`unreadCount.${memberUid}`] = increment(1);
    }
  }
  batch.update(chatRef, unreadPatch);
  try {
    await batch.commit();
    return msgId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `chats/${params.chatId}/messages/${msgId}`);
  }
}

export async function clearChatUnread(chatId: string, myUid: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'chats', chatId), {
      [`unreadCount.${myUid}`]: 0,
    });
  } catch {
    // Non-fatal
  }
}

export async function editChatMessageDoc(chatId: string, msgId: string, text: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'chats', chatId, 'messages', msgId), {
      text: text.trim().slice(0, 4000),
      edited: true,
      editedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `chats/${chatId}/messages/${msgId}`);
  }
}

export async function softDeleteChatMessageDoc(chatId: string, msgId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'chats', chatId, 'messages', msgId), {
      deleted: true,
      text: '',
      reactions: {},
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `chats/${chatId}/messages/${msgId}`);
  }
}

export async function toggleReactionDoc(
  chatId: string,
  msgId: string,
  myUid: string,
  emoji: string,
): Promise<void> {
  try {
    const snap = await getDoc(doc(db, 'chats', chatId, 'messages', msgId));
    const current = ((snap.data()?.reactions || {}) as Record<string, string>)[myUid] || '';
    await updateDoc(doc(db, 'chats', chatId, 'messages', msgId), {
      [`reactions.${myUid}`]: current === emoji ? '' : emoji,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `chats/${chatId}/messages/${msgId}`);
  }
}

/* ============================================================================
 * Calls, Statuses, Posts, Communities, Events, Broadcasts, Scheduled, Starred, Settings
 * ========================================================================== */
export async function logCallToFirestore(params: {
  callerUid: string;
  callerName: string;
  calleeUid: string;
  calleeName: string;
  memberUids: string[];
  chatId: string;
  chatType: 'direct' | 'group';
  kind: CallKind;
  status: 'ended' | 'missed' | 'rejected';
  roomName: string;
  durationSec: number;
}): Promise<void> {
  if (!params.chatId || params.memberUids.length < 2) return;
  const callId = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    await setDoc(doc(db, 'calls', callId), {
      callerUid: params.callerUid,
      callerName: params.callerName.slice(0, 60),
      calleeUid: params.calleeUid,
      calleeName: params.calleeName.slice(0, 60),
      memberUids: params.memberUids.slice(0, 20),
      chatId: params.chatId,
      chatType: params.chatType,
      kind: params.kind,
      status: 'ringing',
      roomName: params.roomName.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120) || 'dostify_call',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'calls', callId), {
      status: params.status,
      duration: Math.max(0, Math.round(params.durationSec)),
      endedBy: params.callerUid,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('logCallToFirestore non-fatal error:', err);
  }
}

export function subscribeCalls(myUid: string, cb: (logs: CallLogEntry[]) => void): Unsubscribe {
  let stopped = false;
  let fallbackUnsub: Unsubscribe | null = null;

  const mapCallDocs = (docs: Array<{ id: string; data: () => Record<string, unknown> }>) => {
    const logs: CallLogEntry[] = docs.map((d) => {
      const c = d.data();
      const isCaller = c.callerUid === myUid;
      const direction: CallLogEntry['direction'] =
        c.status === 'missed' || c.status === 'rejected' ? 'missed' : isCaller ? 'out' : 'in';
      const ms = toMillis(c.createdAt);
      return {
        id: d.id,
        roomId: String(c.chatId || ''),
        peerName: isCaller ? String(c.calleeName || 'Dostify User') : String(c.callerName || 'Dostify User'),
        kind: c.kind === 'video' ? 'video' : 'audio',
        direction,
        durationSec: Number(c.duration || 0),
        time: formatClock(ms),
        createdAt: ms,
      };
    });
    logs.sort((a, b) => b.createdAt - a.createdAt);
    if (!stopped) cb(logs);
  };

  const q = query(
    collection(db, 'calls'),
    where('memberUids', 'array-contains', myUid),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  const primaryUnsub = onSnapshot(
    q,
    (snap) => mapCallDocs(snap.docs.map((d) => ({ id: d.id, data: () => d.data() as Record<string, unknown> }))),
    (err) => {
      console.warn('subscribeCalls primary query failed, falling back to unordered query:', err);
      if (stopped || fallbackUnsub) return;
      const fq = query(collection(db, 'calls'), where('memberUids', 'array-contains', myUid), limit(50));
      fallbackUnsub = onSnapshot(
        fq,
        (fsnap) => mapCallDocs(fsnap.docs.map((d) => ({ id: d.id, data: () => d.data() as Record<string, unknown> }))),
        () => {
          if (!stopped) cb([]);
        },
      );
    },
  );

  return () => {
    stopped = true;
    primaryUnsub();
    fallbackUnsub?.();
  };
}

export async function postStatusToFirestore(user: AuthUser, text: string, bg: string): Promise<void> {
  const sid = `st_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  try {
    await setDoc(doc(db, 'statuses', sid), {
      uid: user.id,
      username: user.username,
      name: user.name.slice(0, 50) || user.username,
      photo: '',
      type: 'text',
      text: text.trim().slice(0, 700),
      bgColor: bg.slice(0, 40),
      createdAt: serverTimestamp(),
      expiresAt,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `statuses/${sid}`);
  }
}

export function subscribeStatuses(cb: (items: StatusItem[]) => void): Unsubscribe {
  const now = new Date();
  const q = query(collection(db, 'statuses'), where('expiresAt', '>', now), orderBy('expiresAt', 'desc'), limit(40));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const s = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            userId: String(s.uid || ''),
            userName: String(s.name || s.username || 'User'),
            username: String(s.username || ''),
            text: String(s.text || ''),
            bg: String(s.bgColor || '#008069'),
            createdAt: toMillis(s.createdAt),
            expiresAt: toMillis(s.expiresAt),
            viewers: [],
          };
        }),
      );
    },
    () => cb([]),
  );
}

export async function createPostToFirestore(user: AuthUser, text: string): Promise<void> {
  const pid = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'posts', pid), {
      uid: user.id,
      username: user.username,
      name: user.name.slice(0, 50) || user.username,
      photo: '',
      text: text.trim().slice(0, 2000),
      mediaUrl: '',
      mediaType: '',
      likeCount: 0,
      commentCount: 0,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `posts/${pid}`);
  }
}

export async function togglePostLike(postId: string, myUid: string, currentlyLiked: boolean): Promise<void> {
  const batch = writeBatch(db);
  const likeRef = doc(db, 'posts', postId, 'likes', myUid);
  const postRef = doc(db, 'posts', postId);
  if (currentlyLiked) {
    batch.delete(likeRef);
    batch.update(postRef, { likeCount: increment(-1) });
  } else {
    batch.set(likeRef, { at: serverTimestamp() });
    batch.update(postRef, { likeCount: increment(1) });
  }
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `posts/${postId}`);
  }
}

export function subscribePosts(myUid: string, cb: (items: FeedPost[]) => void): Unsubscribe {
  const q = query(collection(db, 'posts'), orderBy('createdAt', 'desc'), limit(40));
  return onSnapshot(
    q,
    (snap) => {
      void Promise.all(
        snap.docs.map(async (d) => {
          const p = d.data() as Record<string, unknown>;
          const likeSnap = await getDoc(doc(db, 'posts', d.id, 'likes', myUid)).catch(() => null);
          const count = Number(p.likeCount || 0);
          return {
            id: d.id,
            userId: String(p.uid || ''),
            userName: String(p.name || p.username || 'User'),
            username: String(p.username || ''),
            text: String(p.text || ''),
            likes: likeSnap?.exists()
              ? [myUid, ...Array.from({ length: Math.max(0, count - 1) }, (_, i) => `l${i}`)]
              : Array.from({ length: Math.max(0, count) }, (_, i) => `l${i}`),
            createdAt: toMillis(p.createdAt),
          };
        }),
      ).then(cb);
    },
    () => cb([]),
  );
}

export async function createCommunityDoc(user: AuthUser, name: string, description: string): Promise<void> {
  const cid = `com_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'communities', cid), {
      name: name.trim().slice(0, 60),
      description: description.trim().slice(0, 240),
      createdBy: user.id,
      createdByName: (user.name || user.username).slice(0, 50),
      members: [user.id],
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `communities/${cid}`);
  }
}

export async function toggleCommunityMember(communityId: string, myUid: string, joined: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'communities', communityId), {
      members: joined ? arrayRemove(myUid) : arrayUnion(myUid),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `communities/${communityId}`);
  }
}

export function subscribeCommunities(cb: (items: CommunityItem[]) => void): Unsubscribe {
  const q = query(collection(db, 'communities'), orderBy('createdAt', 'desc'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const c = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            name: String(c.name || ''),
            description: String(c.description || ''),
            createdBy: String(c.createdBy || ''),
            createdByName: String(c.createdByName || ''),
            members: (c.members || []) as string[],
            createdAt: toMillis(c.createdAt),
          };
        }),
      );
    },
    () => cb([]),
  );
}

export async function createEventDoc(
  user: AuthUser,
  title: string,
  dateTime: string,
  location: string,
  notes: string,
): Promise<void> {
  const eid = `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'events', eid), {
      title: title.trim().slice(0, 80),
      dateTime: dateTime.trim().slice(0, 40),
      location: location.trim().slice(0, 100),
      notes: notes.trim().slice(0, 300),
      createdBy: user.id,
      createdByName: (user.name || user.username).slice(0, 50),
      goingIds: [user.id],
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `events/${eid}`);
  }
}

export async function toggleEventRsvpDoc(eventId: string, myUid: string, going: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'events', eventId), {
      goingIds: going ? arrayRemove(myUid) : arrayUnion(myUid),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `events/${eventId}`);
  }
}

export async function deleteEventDoc(eventId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'events', eventId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `events/${eventId}`);
  }
}

export function subscribeEvents(cb: (items: EventItem[]) => void): Unsubscribe {
  const q = query(collection(db, 'events'), orderBy('createdAt', 'desc'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const e = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            title: String(e.title || ''),
            dateTime: String(e.dateTime || ''),
            location: String(e.location || ''),
            notes: String(e.notes || ''),
            createdBy: String(e.createdBy || ''),
            createdByName: String(e.createdByName || ''),
            goingIds: (e.goingIds || []) as string[],
            createdAt: toMillis(e.createdAt),
          };
        }),
      );
    },
    () => cb([]),
  );
}

export async function createBroadcastDoc(myUid: string, name: string, recipientIds: string[]): Promise<void> {
  const bid = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'broadcasts', bid), {
      name: name.trim().slice(0, 60),
      ownerId: myUid,
      recipientIds: recipientIds.slice(0, 100),
      lastSentText: '',
      lastSentAt: 0,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `broadcasts/${bid}`);
  }
}

export async function updateBroadcastSentDoc(bid: string, text: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'broadcasts', bid), {
      lastSentText: text.trim().slice(0, 400),
      lastSentAt: Date.now(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `broadcasts/${bid}`);
  }
}

export async function deleteBroadcastDoc(bid: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'broadcasts', bid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `broadcasts/${bid}`);
  }
}

export function subscribeBroadcasts(myUid: string, cb: (items: BroadcastItem[]) => void): Unsubscribe {
  const q = query(collection(db, 'broadcasts'), where('ownerId', '==', myUid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const b = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            name: String(b.name || ''),
            ownerId: String(b.ownerId || ''),
            recipientIds: (b.recipientIds || []) as string[],
            lastSentText: String(b.lastSentText || ''),
            lastSentAt: Number(b.lastSentAt || 0),
            createdAt: toMillis(b.createdAt),
          };
        }),
      );
    },
    () => cb([]),
  );
}

export async function createScheduledCallDoc(
  user: AuthUser,
  title: string,
  scheduledFor: string,
  kind: CallKind,
): Promise<void> {
  const sid = `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const roomId = `room_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await setDoc(doc(db, 'scheduled_calls', sid), {
      title: title.trim().slice(0, 80),
      roomId,
      kind,
      scheduledFor: scheduledFor.trim().slice(0, 40),
      createdBy: user.id,
      createdByName: (user.name || user.username).slice(0, 50),
      participantUids: [user.id],
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `scheduled_calls/${sid}`);
  }
}

export function subscribeScheduledCalls(myUid: string, cb: (items: ScheduledCallItem[]) => void): Unsubscribe {
  const q = query(collection(db, 'scheduled_calls'), where('participantUids', 'array-contains', myUid), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const sc = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            title: String(sc.title || ''),
            roomId: String(sc.roomId || ''),
            kind: sc.kind === 'audio' ? 'audio' : 'video',
            scheduledFor: String(sc.scheduledFor || ''),
            createdBy: String(sc.createdBy || ''),
            createdByName: String(sc.createdByName || ''),
            createdAt: toMillis(sc.createdAt),
          };
        }),
      );
    },
    () => cb([]),
  );
}

export async function loadSettingsFromFirestore(myUid: string): Promise<UserSettings> {
  try {
    const snap = await getDoc(doc(db, 'users', myUid, 'settings', 'prefs'));
    if (!snap.exists()) return DEFAULT_SETTINGS;
    const data = snap.data() as Partial<UserSettings>;
    return { ...DEFAULT_SETTINGS, ...data };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettingsToFirestore(myUid: string, next: UserSettings): Promise<void> {
  try {
    await setDoc(doc(db, 'users', myUid, 'settings', 'prefs'), {
      lastSeenVisible: next.lastSeenVisible,
      readReceipts: next.readReceipts,
      disappearingHours: next.disappearingHours,
      callAlerts: next.callAlerts,
      messageAlerts: next.messageAlerts,
      vibrate: next.vibrate,
      enterToSend: next.enterToSend,
      wallpaper: next.wallpaper,
      fontSize: next.fontSize,
      highContrast: next.highContrast,
      reduceMotion: next.reduceMotion,
      language: next.language,
      blockedIds: next.blockedIds.slice(0, 100),
      favoriteChatIds: next.favoriteChatIds.slice(0, 100),
      mutedChatIds: next.mutedChatIds.slice(0, 100),
      pinnedChatIds: next.pinnedChatIds.slice(0, 100),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${myUid}/settings/prefs`);
  }
}

export async function addStarredToFirestore(myUid: string, item: Omit<StarredItem, 'createdAt'>): Promise<void> {
  const starId = item.msgId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100) || `s_${Date.now()}`;
  try {
    await setDoc(doc(db, 'users', myUid, 'starred', starId), {
      msgId: item.msgId.slice(0, 128),
      roomId: item.roomId.slice(0, 128),
      roomName: item.roomName.slice(0, 60),
      senderName: item.senderName.slice(0, 60),
      text: item.text.slice(0, 1000),
      time: item.time.slice(0, 20),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `users/${myUid}/starred/${starId}`);
  }
}

export async function removeStarredFromFirestore(myUid: string, msgId: string): Promise<void> {
  const starId = msgId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 100);
  try {
    await deleteDoc(doc(db, 'users', myUid, 'starred', starId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${myUid}/starred/${starId}`);
  }
}

export function subscribeStarred(myUid: string, cb: (items: StarredItem[]) => void): Unsubscribe {
  const q = query(collection(db, 'users', myUid, 'starred'), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      cb(
        snap.docs.map((d) => {
          const s = d.data() as Record<string, unknown>;
          return {
            msgId: String(s.msgId || d.id),
            roomId: String(s.roomId || ''),
            roomName: String(s.roomName || ''),
            senderName: String(s.senderName || ''),
            text: String(s.text || ''),
            time: String(s.time || ''),
            createdAt: toMillis(s.createdAt),
          };
        }),
      );
    },
    () => cb([]),
  );
}

export async function checkAllConnectionsLoaded(myUid: string): Promise<number> {
  const snap = await getDocs(query(collection(db, 'friendships'), where('members', 'array-contains', myUid), limit(100)));
  return snap.size;
}
