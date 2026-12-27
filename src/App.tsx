import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell, BellOff, Calendar, Camera, Check, CheckCheck, ChevronLeft,
  CircleDashed, Copy, Download, Edit3, Heart, Lock,
  MessageCircle, MessageSquarePlus, Mic, Moon, MoreVertical, Paperclip, Pause,
  Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, Pin, Play, Plus,
  Reply, Search, Send, Settings, Smile, Star, Sun, Trash2, UserCheck, UserPlus, Users,
  Video, WifiOff, X,
} from 'lucide-react';
import { CallOverlay, IncomingCallCard } from './components/CallOverlay';
import { SettingsView } from './components/SettingsView';
import { compressImageToAvatarDataUrl } from './lib/avatar';
import {
  auth,
  friendlyFirebaseError,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCustomToken,
  signInWithGoogleSecure,
  signOut,
  testConnection,
} from './lib/firebase';
import {
  acceptFriendRequest,
  addStarredToFirestore,
  cancelFriendRequest,
  clearChatUnread,
  createBroadcastDoc,
  createCommunityDoc,
  createEventDoc,
  createGroupChatDoc,
  createOrUpdateUserProfile,
  createPostToFirestore,
  createScheduledCallDoc,
  declineFriendRequest,
  deleteBroadcastDoc,
  deleteEventDoc,
  editChatMessageDoc,
  ensureDirectChat,
  fetchOwnProfile,
  loadSettingsFromFirestore,
  logCallToFirestore,
  lookupExactUserResult,
  postStatusToFirestore,
  registerEmailAccountLink,
  removeFriendship,
  removeStarredFromFirestore,
  removeUserAvatar,
  resolveCanonicalUidForEmail,
  saveSettingsToFirestore,
  saveUserAvatar,
  sendChatMessageDoc,
  sendFriendRequest,
  setPresenceOnline,
  softDeleteChatMessageDoc,
  subscribeBroadcasts,
  subscribeCalls,
  subscribeChatMessages,
  subscribeChats,
  subscribeCommunities,
  subscribeEvents,
  subscribeFriends,
  subscribeIncomingRequests,
  subscribeOutgoingRequests,
  subscribePosts,
  subscribeScheduledCalls,
  subscribeStarred,
  subscribeStatuses,
  toggleCommunityMember,
  toggleEventRsvpDoc,
  togglePostLike,
  toggleReactionDoc,
  updateBroadcastSentDoc,
  type FriendRequestEntry,
} from './lib/firestoreStore';
import {
  checkForAppUpdate,
  enableBackgroundPush,
  registerDostifyServiceWorker,
  showLocalBackgroundNotification,
  useOnlineStatus,
  usePWAInstall,
} from './lib/pwa';
import {
  DEFAULT_SETTINGS,
  type ActiveCallSession,
  type AuthUser,
  type BroadcastItem,
  type CallKind,
  type CallLogEntry,
  type ChatThread,
  type CommunityItem,
  type DeviceSession,
  type DirectoryUser,
  type EventItem,
  type FeedPost,
  type Msg,
  type PeerSummary,
  type RtcConfigResponse,
  type ScheduledCallItem,
  type SettingsSection,
  type StarredItem,
  type StatusItem,
  type Tab,
  type UserSettings,
} from './lib/types';
import {
  buildWsUrl,
  fetchRtcConfig,
  formatDuration,
  LiveKitCallEngine,
  requestLiveKitToken,
  startRingtone,
  WebRTCCallEngine,
} from './lib/webrtc';

const QUICK_EMOJIS = ['😀', '😂', '❤️', '👍', '🙏', '🔥', '🎉', '😊', '🤝', '✨'];
const STATUS_PALETTE = ['#008069', '#1d4ed8', '#334155', '#6d28d9', '#be123c', '#0f766e'];
const AVATAR_SWATCHES = ['#0f766e', '#1d4ed8', '#475569', '#6d28d9', '#0369a1', '#b45309', '#be123c', '#047857'];

function getUrlParams() {
  try {
    const p = new URLSearchParams(window.location.search);
    const room = p.get('room') || '';
    const tabRaw = p.get('tab') || '';
    return {
      room: /^[a-zA-Z0-9_-]{1,60}$/.test(room) ? room : null,
      tab: ['chats', 'updates', 'communities', 'calls', 'settings'].includes(tabRaw) ? (tabRaw as Tab) : null,
      callId: p.get('call') || '',
      kind: p.get('kind') === 'video' ? ('video' as CallKind) : ('audio' as CallKind),
      autoAccept: p.get('autoAccept') === '1',
    };
  } catch {
    return { room: null, tab: null, callId: '', kind: 'audio' as CallKind, autoAccept: false };
  }
}

function AvatarCircle({
  name,
  hue,
  photoUrl,
  size = 44,
  online = false,
}: {
  name: string;
  hue: number;
  photoUrl?: string;
  size?: number;
  online?: boolean;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [photoUrl]);
  const initial = (name.trim()[0] || '?').toUpperCase();
  const bg = AVATAR_SWATCHES[Math.abs(Math.round(hue)) % AVATAR_SWATCHES.length];
  const showImg = Boolean(photoUrl && !broken);
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      {showImg ? (
        <img
          src={photoUrl}
          alt={name || 'DP'}
          onError={() => setBroken(true)}
          className="h-full w-full rounded-full object-cover select-none"
        />
      ) : (
        <span
          className="flex h-full w-full items-center justify-center rounded-full font-semibold text-white select-none"
          style={{ fontSize: Math.round(size * 0.4), backgroundColor: bg }}
        >
          {initial}
        </span>
      )}
      {online && (
        <span className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#00a884] dark:border-[#0b141a]" />
      )}
    </span>
  );
}

function VoiceBubble({ src, duration }: { src: string; duration: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 1.5 | 2>(1);
  const [pct, setPct] = useState(0);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) el.pause();
    else el.play().catch(() => {});
  };

  const cycleSpeed = () => {
    const next: 1 | 1.5 | 2 = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1;
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  return (
    <div className="flex min-w-[210px] items-center gap-2.5 py-0.5">
      <audio
        ref={audioRef}
        src={src}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setPct(0);
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          if (el.duration > 0) setPct(Math.min(100, (el.currentTime / el.duration) * 100));
        }}
      />
      <button
        type="button"
        onClick={toggle}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#008069] text-white dark:bg-[#00a884] dark:text-[#0b141a]"
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
      >
        {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
      </button>
      <div className="flex-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/15 dark:bg-white/20">
          <div className="h-full rounded-full bg-[#008069] transition-all dark:bg-[#00a884]" style={{ width: `${pct || 4}%` }} />
        </div>
        <div className="mt-1 flex items-center justify-between text-[11px] opacity-75 tabular-nums">
          <span>{duration}</span>
          <button type="button" onClick={cycleSpeed} className="rounded px-1 font-semibold hover:bg-black/10 dark:hover:bg-white/10">
            {speed}x
          </button>
        </div>
      </div>
    </div>
  );
}

const SESSION_STORAGE_KEY = 'dostify_session_v2';

interface PersistedSession {
  uid: string;
  email: string;
  method: 'google' | 'otp';
  user?: AuthUser;
  token?: string;
  savedAt?: number;
}

function readPersistedSession(): PersistedSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedSession>;
      if (parsed?.uid && parsed?.email) {
        return {
          uid: String(parsed.uid),
          email: String(parsed.email).trim().toLowerCase(),
          method: parsed.method === 'google' ? 'google' : 'otp',
          user: parsed.user,
          token: parsed.token || localStorage.getItem('dostify_token') || undefined,
          savedAt: Number(parsed.savedAt || Date.now()),
        };
      }
    }
    // Backwards compatibility with sessions created before this update (never log users out!)
    const legacyRaw = localStorage.getItem('dostify_otp_session');
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as { uid?: string; email?: string };
      if (legacy?.uid && legacy?.email) {
        return {
          uid: String(legacy.uid),
          email: String(legacy.email).trim().toLowerCase(),
          method: 'otp',
          token: localStorage.getItem('dostify_token') || undefined,
          savedAt: Date.now(),
        };
      }
    }
  } catch {
    // Ignore malformed local cache
  }
  return null;
}

function writePersistedSession(session: PersistedSession): void {
  if (typeof window === 'undefined') return;
  try {
    // Never store massive data URLs inside localStorage session snapshot
    const safeUser = session.user
      ? {
          ...session.user,
          photoUrl:
            session.user.photoUrl && session.user.photoUrl.startsWith('data:')
              ? undefined
              : session.user.photoUrl,
        }
      : undefined;
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ ...session, user: safeUser, savedAt: Date.now() }),
    );
    localStorage.setItem('dostify_otp_session', JSON.stringify({ uid: session.uid, email: session.email }));
    if (session.token) localStorage.setItem('dostify_token', session.token);
  } catch {
    // Non-fatal if storage quota is full
  }
}

function clearPersistedSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem('dostify_otp_session');
    localStorage.removeItem('dostify_token');
  } catch {
    // Ignore
  }
}

export default function App() {
  const urlParams = useMemo(() => getUrlParams(), []);
  const initialSession = useMemo(() => readPersistedSession(), []);
  const initialHasProfile = Boolean(initialSession?.user?.name && initialSession?.user?.username);

  const [dark, setDark] = useState(true);
  const [tab, setTab] = useState<Tab>(urlParams.tab || 'chats');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('root');
  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  // Persistent Auth + Firestore state (instant hydration on refresh — zero flash, zero forced logout)
  const [authToken, setAuthToken] = useState(() => initialSession?.token || (typeof window !== 'undefined' ? localStorage.getItem('dostify_token') || '' : ''));
  const [authReady, setAuthReady] = useState(() => Boolean(initialHasProfile));
  const [fbUid, setFbUid] = useState(() => initialSession?.uid || '');
  const [fbEmail, setFbEmail] = useState(() => initialSession?.email || '');
  const [fbPhoto, setFbPhoto] = useState(() => initialSession?.user?.photoUrl || '');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => (initialHasProfile ? initialSession?.user || null : null));
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  // Brevo Gmail 6-digit OTP state + Google Sign-In
  const [otpStep, setOtpStep] = useState<'email' | 'otp'>('email');
  const [emailInput, setEmailInput] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [authBusy, setAuthBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authInfo, setAuthInfo] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  // Onboarding
  const [profileName, setProfileName] = useState('');
  const [profileUsername, setProfileUsername] = useState('');
  const [profileAbout, setProfileAbout] = useState('Hey there! I am using Dostify.');
  const [onboardingDpDataUrl, setOnboardingDpDataUrl] = useState('');
  const [profileError, setProfileError] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);
  const onboardingDpInputRef = useRef<HTMLInputElement | null>(null);

  // Push Notifications
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  );
  const [pushCount, setPushCount] = useState(0);
  const [devices, setDevices] = useState<DeviceSession[]>([]);

  // Settings
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);

  // Real data stores (ZERO dummy data, permanently synced with Firestore dostify-fun)
  const [rtcConfig, setRtcConfig] = useState<RtcConfigResponse | null>(null);
  const [chats, setChats] = useState<ChatThread[]>([]);
  const [activeId, setActiveId] = useState('');
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'favorites' | 'groups'>('all');
  const [chatSearch, setChatSearch] = useState('');
  const [inChatSearch, setInChatSearch] = useState('');
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [editingMsg, setEditingMsg] = useState<Msg | null>(null);
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [typingPeer, setTypingPeer] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Instagram-style Exact User ID Search + Requests (ZERO random suggestions!)
  const [exactLookupQuery, setExactLookupQuery] = useState('');
  const [exactLookupBusy, setExactLookupBusy] = useState(false);
  const [exactLookupAttempted, setExactLookupAttempted] = useState(false);
  const [exactLookupResult, setExactLookupResult] = useState<DirectoryUser | null>(null);
  const [exactLookupError, setExactLookupError] = useState('');
  const [incomingRequests, setIncomingRequests] = useState<FriendRequestEntry[]>([]);
  const [outgoingRequests, setOutgoingRequests] = useState<FriendRequestEntry[]>([]);
  const [friends, setFriends] = useState<DirectoryUser[]>([]);
  const [requestBusyId, setRequestBusyId] = useState<string | null>(null);
  const [requestsError, setRequestsError] = useState('');

  // Menus & Modals
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [showChatMenu, setShowChatMenu] = useState(false);
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [showNewGroupModal, setShowNewGroupModal] = useState(false);
  const [showNewCommunityModal, setShowNewCommunityModal] = useState(false);
  const [showScheduleCallModal, setShowScheduleCallModal] = useState(false);
  const [showJoinRoomModal, setShowJoinRoomModal] = useState(false);
  const [showIOSInstallModal, setShowIOSInstallModal] = useState(false);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [selectedGroupMembers, setSelectedGroupMembers] = useState<string[]>([]);
  const [communityNameInput, setCommunityNameInput] = useState('');
  const [communityDescInput, setCommunityDescInput] = useState('');
  const [schedTitle, setSchedTitle] = useState('');
  const [schedWhen, setSchedWhen] = useState('');
  const [schedKind, setSchedKind] = useState<CallKind>('video');
  const [customRoomInput, setCustomRoomInput] = useState('');

  // Voice recording & Attachments
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Secondary entities
  const [onlinePeers, setOnlinePeers] = useState<PeerSummary[]>([]);
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
  const [scheduledCalls, setScheduledCalls] = useState<ScheduledCallItem[]>([]);
  const [statuses, setStatuses] = useState<StatusItem[]>([]);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [communities, setCommunities] = useState<CommunityItem[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [broadcasts, setBroadcasts] = useState<BroadcastItem[]>([]);
  const [starred, setStarred] = useState<StarredItem[]>([]);
  const [updatesSubTab, setUpdatesSubTab] = useState<'status' | 'feed'>('status');
  const [statusDraft, setStatusDraft] = useState('');
  const [statusBg, setStatusBg] = useState(STATUS_PALETTE[0]);
  const [showStatusComposer, setShowStatusComposer] = useState(false);
  const [viewingStatus, setViewingStatus] = useState<StatusItem | null>(null);
  const [postDraft, setPostDraft] = useState('');

  // Call State
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [incomingCall, setIncomingCall] = useState<{
    callId: string;
    from: string;
    fromName: string;
    kind: CallKind;
    roomId: string;
  } | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [connState, setConnState] = useState('new');
  const [callNotice, setCallNotice] = useState('');
  const [callSeconds, setCallSeconds] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const rtcRef = useRef<WebRTCCallEngine | null>(null);
  const lkRef = useRef<LiveKitCallEngine | null>(null);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const incomingRef = useRef<typeof incomingCall>(null);
  const ringStopRef = useRef<(() => void) | null>(null);
  const activeIdRef = useRef(activeId);
  const callSecondsRef = useRef(0);
  const startingCallRef = useRef(false);

  activeCallRef.current = activeCall;
  incomingRef.current = incomingCall;
  activeIdRef.current = activeId;
  callSecondsRef.current = callSeconds;

  const showToast = useCallback((text: string) => {
    setToastMsg(text);
    window.setTimeout(() => setToastMsg((c) => (c === text ? null : c)), 3200);
  }, []);

  const apiFetch = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const headers: Record<string, string> = {
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        ...((init.headers as Record<string, string>) || {}),
      };
      return fetch(path, { ...init, headers });
    },
    [authToken],
  );

  // Dark mode + register Service Worker on mount
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    fetchRtcConfig().then(setRtcConfig);
    void registerDostifyServiceWorker();
    void testConnection();
  }, []);

  // Listen to Firebase Auth + keep existing local session intact across refreshes & offline states
  useEffect(() => {
    let cancelled = false;

    const hydrateUidProfile = async (
      uid: string,
      email: string,
      method: 'google' | 'otp',
      fallbackDisplayName = '',
      fallbackPhoto = '',
      token?: string,
    ) => {
      if (cancelled) return;
      setFbUid(uid);
      setFbEmail(email);
      if (fallbackPhoto) setFbPhoto(fallbackPhoto);
      if (token) setAuthToken(token);

      const profile = await fetchOwnProfile(uid, email);
      if (cancelled) return;

      if (profile) {
        setCurrentUser(profile);
        setProfileName(profile.name);
        setProfileUsername(profile.username);
        setProfileAbout(profile.about);
        setNeedsOnboarding(false);
        writePersistedSession({ uid, email, method, user: profile, token });
        void registerEmailAccountLink(email, uid);
        void setPresenceOnline(uid, true);
        const savedSettings = await loadSettingsFromFirestore(uid);
        if (!cancelled) setSettings(savedSettings);
      } else {
        const draftUser: AuthUser = {
          id: uid,
          email,
          name: fallbackDisplayName,
          username: '',
          about: 'Hey there! I am using Dostify.',
          photoUrl: fallbackPhoto || undefined,
          avatarHue: 1,
        };
        setCurrentUser(draftUser);
        setProfileName(fallbackDisplayName);
        setProfileUsername('');
        setNeedsOnboarding(true);
        writePersistedSession({ uid, email, method, user: draftUser, token });
      }
      setAuthReady(true);
    };

    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        const saved = readPersistedSession();
        const storedToken = saved?.token || localStorage.getItem('dostify_token') || '';

        // 1. Try refreshing existing persisted session directly from Firestore (survives server restarts & refreshes!)
        if (saved?.uid && saved?.email) {
          try {
            const resolved = await resolveCanonicalUidForEmail(saved.email, saved.uid, true);
            await hydrateUidProfile(
              resolved.uid,
              saved.email,
              saved.method,
              saved.user?.name || '',
              saved.user?.photoUrl || '',
              storedToken || undefined,
            );
            return;
          } catch (err) {
            console.warn('Background session refresh failed — keeping existing session active:', err);
            if (saved.user?.name && saved.user?.username && !cancelled) {
              setFbUid(saved.uid);
              setFbEmail(saved.email);
              if (storedToken) setAuthToken(storedToken);
              setCurrentUser(saved.user);
              setNeedsOnboarding(false);
              setAuthReady(true);
              return;
            }
          }
        }

        // 2. Fallback: legacy backend OTP token
        if (storedToken) {
          try {
            const meRes = await fetch('/api/auth/me', {
              headers: { Authorization: `Bearer ${storedToken}` },
            });
            const meData = (await meRes.json().catch(() => ({}))) as {
              ok?: boolean;
              user?: AuthUser;
              needsOnboarding?: boolean;
            };
            if (meRes.ok && meData.user) {
              const otpEmail = (meData.user.email || '').trim().toLowerCase();
              const resolved = await resolveCanonicalUidForEmail(otpEmail, meData.user.id, true);
              await hydrateUidProfile(
                resolved.uid,
                otpEmail,
                'otp',
                meData.user.name || '',
                '',
                storedToken,
              );
              return;
            }
          } catch {
            // Keep UI clean if backend is temporarily unreachable
          }
        }

        // Only show login screen if there is truly no active session on this device
        if (!saved && !cancelled) {
          setFbUid('');
          setFbEmail('');
          setFbPhoto('');
          setCurrentUser(null);
          setNeedsOnboarding(false);
        }
        if (!cancelled) setAuthReady(true);
        return;
      }

      // Google / Firebase Auth user is active — map Gmail to its ONE permanent canonical UID
      const googleEmail = (fbUser.email || '').trim().toLowerCase();
      try {
        const resolved = await resolveCanonicalUidForEmail(googleEmail, fbUser.uid, true);
        await hydrateUidProfile(
          resolved.uid,
          googleEmail,
          'google',
          fbUser.displayName || '',
          fbUser.photoURL || '',
        );
      } catch (err) {
        if (!cancelled) {
          setAuthError(friendlyFirebaseError(err));
          setAuthReady(true);
        }
      }
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setInterval(() => setResendCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [resendCooldown]);

  // Listen to Service Worker push notification actions (Accept / Decline / Open room)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const handler = (event: MessageEvent) => {
      const d = event.data as { type?: string; action?: string; roomId?: string; callId?: string } | null;
      if (!d) return;
      if (d.roomId) {
        setActiveId(d.roomId);
        setTab('chats');
        setMobileChatOpen(true);
      }
      if (d.type === 'dostify-call-action' && d.action === 'decline' && incomingRef.current) {
        setIncomingCall(null);
      }
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, []);

  // Permanent live Firestore subscriptions (NEVER wiped on logout/restart/push)
  useEffect(() => {
    const activeUid = fbUid || currentUser?.id || '';
    if (!activeUid || !currentUser || needsOnboarding) return;
    setRequestsError('');
    const onReqErr = (err: unknown) => setRequestsError(friendlyFirebaseError(err));
    const unsubs = [
      subscribeChats(activeUid, (rows) => {
        setChats((prev) => {
          const prevMap = new Map(prev.map((c) => [c.id, c]));
          return rows.map((r) => ({
            ...r,
            messages: prevMap.get(r.id)?.messages || [],
          }));
        });
      }),
      subscribeIncomingRequests(
        activeUid,
        (items) => {
          setRequestsError('');
          setIncomingRequests(items);
        },
        onReqErr,
      ),
      subscribeOutgoingRequests(activeUid, setOutgoingRequests, onReqErr),
      subscribeFriends(activeUid, setFriends, onReqErr),
      subscribeCalls(activeUid, setCallLogs),
      subscribeStatuses(setStatuses),
      subscribePosts(activeUid, setPosts),
      subscribeCommunities(setCommunities),
      subscribeEvents(setEvents),
      subscribeBroadcasts(activeUid, setBroadcasts),
      subscribeScheduledCalls(activeUid, setScheduledCalls),
      subscribeStarred(activeUid, setStarred),
    ];

    setDevices([
      {
        id: 'current-browser',
        device: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 70) : 'Web browser',
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      },
    ]);

    if (urlParams.room) {
      setActiveId(urlParams.room);
      setMobileChatOpen(true);
    }

    const handleBeforeUnload = () => {
      void setPresenceOnline(activeUid, false);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      unsubs.forEach((u) => u());
    };
  }, [fbUid, currentUser?.id, needsOnboarding, urlParams.room]);

  const updateSettings = async (patch: Partial<UserSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    if (!fbUid) return;
    try {
      await saveSettingsToFirestore(fbUid, next);
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const handleEnablePush = async () => {
    const res = await enableBackgroundPush(authToken);
    if (typeof window !== 'undefined' && 'Notification' in window) setPushPermission(Notification.permission);
    if (res.ok) {
      setPushCount((n) => Math.max(1, n));
      showToast('Background call & message alerts enabled.');
    } else {
      showToast(res.error || 'Could not enable notifications.');
    }
  };

  const handleTestPush = async () => {
    try {
      const r = await apiFetch('/api/push/test', { method: 'POST' });
      const d = (await r.json().catch(() => ({}))) as { sent?: number };
      if (r.ok && (d.sent || 0) > 0) {
        showToast('Test call notification sent.');
      } else {
        await showLocalBackgroundNotification('Dostify test call alert', 'Call notifications are active on this device.', { type: 'call', kind: 'video' });
        showToast('Local test notification triggered.');
      }
    } catch {
      showToast('Enable notifications first.');
    }
  };

  // OTP Auth handlers
  const otpString = otpDigits.join('');

  const handleOtpBoxChange = (idx: number, raw: string) => {
    const cleaned = raw.replace(/\D/g, '');
    if (cleaned.length > 1) {
      const next = [...otpDigits];
      for (let i = 0; i < 6; i++) next[i] = cleaned[i] || '';
      setOtpDigits(next);
      otpInputRefs.current[Math.min(5, cleaned.length - 1)]?.focus();
      return;
    }
    const next = [...otpDigits];
    next[idx] = cleaned;
    setOtpDigits(next);
    if (cleaned && idx < 5) otpInputRefs.current[idx + 1]?.focus();
  };

  const handleOtpKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
      otpInputRefs.current[idx - 1]?.focus();
    }
  };

  const handleSendOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setAuthError('');
    setAuthInfo('');
    const email = emailInput.trim().toLowerCase();
    if (!email) return;
    setAuthBusy(true);
    try {
      const r = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const d = (await r.json().catch(() => ({}))) as { error?: string; message?: string; resendCooldownSec?: number };
      if (!r.ok) {
        setAuthError(d.error || 'Could not send code.');
        return;
      }
      setOtpStep('otp');
      setOtpDigits(['', '', '', '', '', '']);
      setAuthInfo(d.message || 'A 6-digit code was sent to your Gmail.');
      setResendCooldown(d.resendCooldownSec || 60);
      window.setTimeout(() => otpInputRefs.current[0]?.focus(), 80);
    } catch {
      setAuthError('Network error. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthError('');
    setGoogleBusy(true);
    try {
      await signInWithGoogleSecure();
    } catch (err) {
      setAuthError(friendlyFirebaseError(err));
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setAuthBusy(true);
    try {
      const r = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailInput.trim().toLowerCase(), otp: otpString }),
      });
      const d = (await r.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        token?: string;
        customToken?: string;
        uid?: string;
        email?: string;
        user?: AuthUser;
        needsOnboarding?: boolean;
      };
      if (!r.ok) {
        setAuthError(d.error || 'Invalid verification code.');
        return;
      }

      if (d.customToken) {
        await signInWithCustomToken(auth, d.customToken).catch(() => {});
      }

      const activeToken = d.token || d.customToken || '';
      if (activeToken) {
        setAuthToken(activeToken);
        localStorage.setItem('dostify_token', activeToken);
      }

      const verifiedEmail = (d.user?.email || d.email || emailInput.trim()).toLowerCase();
      const serverUid = d.user?.id || d.uid || `u_${verifiedEmail.replace(/[^a-zA-Z0-9]/g, '_')}`;

      // Resolve canonical UID by email so OTP & Google Sign-In ALWAYS open the exact same account!
      const resolved = await resolveCanonicalUidForEmail(verifiedEmail, serverUid, true);
      const canonicalUid = resolved.uid;

      // Avoid uid mismatch only if a DIFFERENT Firebase Auth Google account was signed in
      const currentAuthEmail = (auth.currentUser?.email || '').trim().toLowerCase();
      if (!d.customToken && auth.currentUser && currentAuthEmail && currentAuthEmail !== verifiedEmail) {
        await signOut(auth).catch(() => {});
      }

      let firestoreProfile: AuthUser | null = null;
      try {
        firestoreProfile = await fetchOwnProfile(canonicalUid, verifiedEmail);
      } catch (err) {
        console.warn('Could not load OTP profile from Firestore:', err);
      }

      if (firestoreProfile) {
        setCurrentUser(firestoreProfile);
        setFbUid(canonicalUid);
        setFbEmail(verifiedEmail);
        setProfileName(firestoreProfile.name);
        setProfileUsername(firestoreProfile.username);
        setProfileAbout(firestoreProfile.about);
        setNeedsOnboarding(false);
        writePersistedSession({
          uid: canonicalUid,
          email: verifiedEmail,
          method: 'otp',
          user: firestoreProfile,
          token: activeToken || undefined,
        });
        void registerEmailAccountLink(verifiedEmail, canonicalUid);
        void setPresenceOnline(canonicalUid, true);
        const savedSettings = await loadSettingsFromFirestore(canonicalUid);
        setSettings(savedSettings);
        showToast(`Welcome back, @${firestoreProfile.username}!`);
      } else {
        const resolvedUser: AuthUser = {
          ...(d.user || {
            name: '',
            username: '',
            about: 'Hey there! I am using Dostify.',
            avatarHue: 1,
          }),
          id: canonicalUid,
          email: verifiedEmail,
        };
        setCurrentUser(resolvedUser);
        setFbUid(canonicalUid);
        setFbEmail(verifiedEmail);
        setProfileName(resolvedUser.name || '');
        setProfileUsername(resolvedUser.username || '');
        setProfileAbout(resolvedUser.about || '');
        setNeedsOnboarding(Boolean(d.needsOnboarding || !resolvedUser.name || !resolvedUser.username));
        writePersistedSession({
          uid: canonicalUid,
          email: verifiedEmail,
          method: 'otp',
          user: resolvedUser,
          token: activeToken || undefined,
        });
        showToast('Signed in successfully.');
      }

      setOtpDigits(['', '', '', '', '', '']);
      setOtpStep('email');
      setAuthError('');
      setAuthInfo('');
    } catch {
      setAuthError('Verification failed. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const saveProfileRequest = async (name: string, username: string, about: string): Promise<string | null> => {
    const uid = fbUid || currentUser?.id;
    const email = (fbEmail || currentUser?.email || '').trim().toLowerCase();
    if (!uid) return 'Please sign in first.';

    try {
      const saved = await createOrUpdateUserProfile({
        uid,
        email,
        name,
        username,
        about,
        photoUrl: fbPhoto || currentUser?.photoUrl,
        isNew: needsOnboarding,
      });
      if (needsOnboarding && onboardingDpDataUrl) {
        await saveUserAvatar(uid, onboardingDpDataUrl).catch(() => {});
        saved.photoUrl = onboardingDpDataUrl;
        setOnboardingDpDataUrl('');
      } else if (currentUser?.photoUrl && !needsOnboarding) {
        saved.photoUrl = currentUser.photoUrl;
      }

      // Permanently bind this Gmail address to its canonical UID (immutable first-owner win)
      if (email) {
        void registerEmailAccountLink(email, uid);
      }

      const prevSession = readPersistedSession();
      writePersistedSession({
        uid,
        email,
        method: prevSession?.method || (auth.currentUser ? 'google' : 'otp'),
        user: saved,
        token: authToken || prevSession?.token,
      });

      // Sync with server backend when session token exists (non-blocking)
      if (authToken) {
        void fetch('/api/users/profile', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ name: saved.name, username: saved.username, about: saved.about }),
        }).catch(() => {});
      }

      setCurrentUser(saved);
      setNeedsOnboarding(false);
      return null;
    } catch (err) {
      return friendlyFirebaseError(err);
    }
  };

  const handleUploadAvatar = async (file: File): Promise<string | null> => {
    const uid = fbUid || currentUser?.id;
    if (!uid) return 'Please sign in first.';
    try {
      const dataUrl = await compressImageToAvatarDataUrl(file);
      await saveUserAvatar(uid, dataUrl);
      setCurrentUser((prev) => (prev ? { ...prev, photoUrl: dataUrl } : prev));
      return null;
    } catch (err) {
      return friendlyFirebaseError(err);
    }
  };

  const handleRemoveAvatar = async (): Promise<string | null> => {
    const uid = fbUid || currentUser?.id;
    if (!uid) return 'Please sign in first.';
    try {
      await removeUserAvatar(uid);
      setCurrentUser((prev) => (prev ? { ...prev, photoUrl: undefined } : prev));
      return null;
    } catch (err) {
      return friendlyFirebaseError(err);
    }
  };

  const handleOnboardingSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError('');
    setProfileSaving(true);
    const err = await saveProfileRequest(
      profileName.trim(),
      profileUsername.trim().toLowerCase().replace(/^@/, ''),
      profileAbout.trim(),
    );
    setProfileSaving(false);
    if (err) setProfileError(err);
    else showToast('Welcome to Dostify! Your data is saved permanently.');
  };

  const handleSignOut = async () => {
    cleanupCall();
    wsRef.current?.close();
    wsRef.current = null;
    if (fbUid) {
      await setPresenceOnline(fbUid, false);
    }
    await signOut(auth).catch(() => {});
    clearPersistedSession();
    setAuthToken('');
    setFbUid('');
    setFbEmail('');
    setFbPhoto('');
    setCurrentUser(null);
    setNeedsOnboarding(false);
    setChats([]);
    setActiveId('');
    setIncomingRequests([]);
    setOutgoingRequests([]);
    setFriends([]);
    setRequestsError('');
    setRequestBusyId(null);
    setExactLookupResult(null);
    setExactLookupAttempted(false);
    setExactLookupQuery('');
    setExactLookupError('');
    setOtpStep('email');
    setOtpDigits(['', '', '', '', '', '']);
    setAuthError('');
    setAuthInfo('');
    setTab('chats');
    setSettingsSection('root');
  };

  // Real-time signaling + calls
  const sendSignal = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
  }, []);

  const persistCallLog = useCallback(
    async (payload: { roomId: string; peerName: string; kind: CallKind; direction: 'in' | 'out' | 'missed'; durationSec: number }) => {
      if (!fbUid || !currentUser) return;
      const chat = chats.find((c) => c.id === payload.roomId);
      const members = chat?.members && chat.members.length >= 2 ? chat.members : [];
      if (members.length < 2) return;
      const calleeUid = members.find((m) => m !== fbUid) || fbUid;
      await logCallToFirestore({
        callerUid: fbUid,
        callerName: currentUser.name || currentUser.username,
        calleeUid,
        calleeName: payload.peerName,
        memberUids: members,
        chatId: payload.roomId,
        chatType: chat?.type || 'direct',
        kind: payload.kind,
        status: payload.direction === 'missed' ? 'missed' : 'ended',
        roomName: payload.roomId,
        durationSec: payload.durationSec,
      });
    },
    [fbUid, currentUser, chats],
  );

  const getOrCreateEngine = useCallback(() => {
    if (rtcRef.current) return rtcRef.current;
    const servers = rtcConfig?.iceServers || [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
    const engine = new WebRTCCallEngine(servers, {
      onSignal: sendSignal,
      onLocalStream: setLocalStream,
      onRemoteStream: setRemoteStream,
      onConnectionState: (state) => {
        setConnState(state);
        if (state === 'connected') setActiveCall((prev) => (prev ? { ...prev, phase: 'connected' } : prev));
      },
      onNotice: (msg) => setCallNotice(msg),
    });
    rtcRef.current = engine;
    return engine;
  }, [rtcConfig?.iceServers, sendSignal]);

  const cleanupCall = useCallback(
    (logDirection?: 'in' | 'out' | 'missed') => {
      const current = activeCallRef.current;
      const dur = callSecondsRef.current;
      if (ringStopRef.current) {
        ringStopRef.current();
        ringStopRef.current = null;
      }
      rtcRef.current?.destroy();
      rtcRef.current = null;
      lkRef.current?.destroy();
      lkRef.current = null;
      activeCallRef.current = null;
      setActiveCall(null);
      setLocalStream(null);
      setRemoteStream(null);
      setConnState('new');
      setCallNotice('');
      setCallSeconds(0);
      if (current && logDirection) {
        void persistCallLog({
          roomId: current.roomId,
          peerName: current.peerName,
          kind: current.kind,
          direction: logDirection,
          durationSec: logDirection === 'missed' ? 0 : dur,
        });
      }
    },
    [persistCallLog],
  );

  // Live Firestore message history for active chat
  useEffect(() => {
    if (!activeId || !fbUid || needsOnboarding) return;
    void clearChatUnread(activeId, fbUid);
    const unsub = subscribeChatMessages(activeId, fbUid, (msgs) => {
      setChats((prev) => prev.map((c) => (c.id === activeId ? { ...c, messages: msgs, unread: 0 } : c)));
    });
    return () => unsub();
  }, [activeId, fbUid, needsOnboarding]);

  // WebSocket signaling
  useEffect(() => {
    if (!currentUser || needsOnboarding || !activeId) return;
    let closed = false;
    let reconnectTimer: number | null = null;
    const wsPath = rtcConfig?.wsPath || '/ws/rtc';

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(buildWsUrl(wsPath));
      wsRef.current = ws;

      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'join', roomId: activeId, peerId: currentUser.id, name: currentUser.name || currentUser.username }));
      };

      ws.onmessage = async (event) => {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = String(data.type || '');

        if (type === 'room-joined' || type === 'peer-joined' || type === 'peer-left') {
          setOnlinePeers(Array.isArray(data.peers) ? (data.peers as PeerSummary[]) : []);
          return;
        }
        if (type === 'chat-typing') {
          if (String(data.peerId || '') !== currentUser.id) setTypingPeer(data.active ? String(data.name || 'typing…') : null);
          return;
        }
        if (type === 'chat-message') {
          const msg = data.message as { id: string; roomId: string; senderId: string; senderName: string; text: string; time: string; replyPreview?: string };
          if (!msg?.id) return;
          setTypingPeer(null);
          const converted: Msg = {
            id: msg.id,
            sender: msg.senderId === currentUser.id ? 'me' : 'other',
            senderId: msg.senderId,
            senderName: msg.senderName,
            text: msg.text,
            time: msg.time,
            replyPreview: msg.replyPreview,
          };
          setChats((prev) =>
            prev.map((c) => {
              if (c.id !== msg.roomId || c.messages.some((x) => x.id === converted.id)) return c;
              return {
                ...c,
                lastMessage: converted.text,
                lastTime: converted.time,
                unread: msg.roomId === activeIdRef.current && !document.hidden ? 0 : c.unread + 1,
                messages: [...c.messages, converted],
              };
            }),
          );
          if (msg.senderId !== currentUser.id && (document.hidden || msg.roomId !== activeIdRef.current)) {
            void showLocalBackgroundNotification(msg.senderName, msg.text.slice(0, 120), { type: 'message', roomId: msg.roomId });
          }
          return;
        }
        if (type === 'chat-edit') {
          const roomId = String(data.roomId || '');
          const msgId = String(data.msgId || '');
          const text = String(data.text || '');
          setChats((prev) =>
            prev.map((c) =>
              c.id !== roomId ? c : { ...c, messages: c.messages.map((m) => (m.id === msgId ? { ...m, text, edited: true } : m)) },
            ),
          );
          return;
        }
        if (type === 'chat-delete') {
          const roomId = String(data.roomId || '');
          const msgId = String(data.msgId || '');
          setChats((prev) => prev.map((c) => (c.id !== roomId ? c : { ...c, messages: c.messages.filter((m) => m.id !== msgId) })));
          return;
        }
        if (type === 'chat-react') {
          const roomId = String(data.roomId || '');
          const msgId = String(data.msgId || '');
          const reactions = Object.keys((data.reactions as Record<string, string[]>) || {});
          setChats((prev) => prev.map((c) => (c.id !== roomId ? c : { ...c, messages: c.messages.map((m) => (m.id === msgId ? { ...m, reactions } : m)) })));
          return;
        }
        if (type === 'call-invite') {
          if (activeCallRef.current || incomingRef.current) return;
          const inc = {
            callId: String(data.callId || `call-${Date.now()}`),
            from: String(data.from || ''),
            fromName: String(data.fromName || 'Dostify User'),
            kind: (data.kind === 'video' ? 'video' : 'audio') as CallKind,
            roomId: String(data.roomId || activeIdRef.current),
          };
          setIncomingCall(inc);
          if (document.hidden) {
            void showLocalBackgroundNotification(`Incoming ${inc.kind} call`, `${inc.fromName} is calling you on Dostify`, {
              type: 'call',
              roomId: inc.roomId,
              callId: inc.callId,
              kind: inc.kind,
            });
          }
          return;
        }
        if (type === 'call-accept') {
          const cur = activeCallRef.current;
          const from = String(data.from || '');
          if (!cur || cur.role !== 'caller') return;
          setActiveCall((prev) => (prev ? { ...prev, peerId: from || prev.peerId, phase: 'connecting' } : prev));
          if (lkRef.current) return;
          try {
            const engine = getOrCreateEngine();
            await engine.createOffer(from, cur.callId, cur.kind);
          } catch {
            setCallNotice('Could not start media stream.');
          }
          return;
        }
        if (type === 'call-reject') {
          if (activeCallRef.current) {
            showToast(`${activeCallRef.current.peerName} declined the call.`);
            cleanupCall('missed');
          }
          return;
        }
        if (type === 'call-end') {
          if (incomingRef.current && incomingRef.current.callId === String(data.callId || '')) {
            setIncomingCall(null);
            return;
          }
          if (activeCallRef.current) cleanupCall(activeCallRef.current.role === 'caller' ? 'out' : 'in');
          return;
        }
        if (type === 'rtc-offer') {
          const from = String(data.from || '');
          const callId = String(data.callId || '');
          const kind = data.kind === 'video' ? 'video' : 'audio';
          const sdp = data.sdp as RTCSessionDescriptionInit | undefined;
          if (!from || !sdp) return;
          try {
            const engine = getOrCreateEngine();
            await engine.handleOffer(from, callId, kind, sdp);
          } catch {
            setCallNotice('Could not answer call.');
          }
          return;
        }
        if (type === 'rtc-answer') {
          const sdp = data.sdp as RTCSessionDescriptionInit | undefined;
          if (sdp) await rtcRef.current?.handleAnswer(sdp).catch(() => {});
          return;
        }
        if (type === 'rtc-ice') {
          const candidate = data.candidate as RTCIceCandidateInit | undefined;
          if (candidate) await rtcRef.current?.addIceCandidate(candidate);
        }
      };

      ws.onclose = () => {
        if (!closed) reconnectTimer = window.setTimeout(connect, 2200);
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [currentUser, needsOnboarding, activeId, rtcConfig?.wsPath, getOrCreateEngine, cleanupCall, showToast]);

  useEffect(() => {
    if (incomingCall && !activeCall) {
      ringStopRef.current = startRingtone();
      return () => {
        if (ringStopRef.current) {
          ringStopRef.current();
          ringStopRef.current = null;
        }
      };
    }
  }, [incomingCall, activeCall]);

  useEffect(() => {
    if (!activeCall || (activeCall.phase !== 'connected' && connState !== 'connected')) return;
    const t = window.setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [activeCall, connState]);

  const activeChat = useMemo(() => chats.find((c) => c.id === activeId) || null, [chats, activeId]);
  const otherOnlinePeers = useMemo(() => onlinePeers.filter((p) => p.peerId !== currentUser?.id), [onlinePeers, currentUser?.id]);
  const totalUnread = useMemo(() => chats.reduce((s, c) => s + c.unread, 0), [chats]);

  const filteredChats = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    const list = chats.filter((c) => {
      if (filter === 'unread' && c.unread === 0) return false;
      if (filter === 'favorites' && !settings.favoriteChatIds.includes(c.id)) return false;
      if (filter === 'groups' && c.type !== 'group') return false;
      if (q && !c.name.toLowerCase().includes(q) && !(c.username || '').includes(q) && !c.lastMessage.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      const pa = settings.pinnedChatIds.includes(a.id) ? 1 : 0;
      const pb = settings.pinnedChatIds.includes(b.id) ? 1 : 0;
      return pb - pa;
    });
  }, [chats, filter, chatSearch, settings.favoriteChatIds, settings.pinnedChatIds]);

  const visibleMessages = useMemo(() => {
    if (!activeChat) return [];
    const q = inChatSearch.trim().toLowerCase();
    if (!q) return activeChat.messages;
    return activeChat.messages.filter((m) => m.text.toLowerCase().includes(q));
  }, [activeChat, inChatSearch]);

  const inviteUrl = useMemo(() => {
    const url = new URL(window.location.href);
    url.search = '';
    const room = activeCall?.roomId || activeId;
    if (room) url.searchParams.set('room', room);
    return url.toString();
  }, [activeCall?.roomId, activeId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: settings.reduceMotion ? 'auto' : 'smooth' });
  }, [activeChat?.messages.length, activeId, settings.reduceMotion]);

  const copyInviteLink = async (roomOverride?: string) => {
    try {
      const url = new URL(window.location.href);
      url.search = '';
      if (roomOverride) url.searchParams.set('room', roomOverride);
      else if (activeId) url.searchParams.set('room', activeId);
      await navigator.clipboard.writeText(url.toString());
      showToast('Invite link copied.');
    } catch {
      showToast('Could not copy link.');
    }
  };

  // Call start / accept / decline / hangup
  const startOutgoingCall = async (kind: CallKind, targetRoom?: string, targetName?: string, targetHue?: number) => {
    const roomId = targetRoom || activeChat?.id || '';
    if (!roomId || !currentUser || startingCallRef.current || activeCallRef.current) return;
    startingCallRef.current = true;
    const callId = `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const peerTarget = otherOnlinePeers[0];
    const session: ActiveCallSession = {
      callId,
      roomId,
      peerId: peerTarget?.peerId || '',
      peerName: peerTarget?.name || targetName || activeChat?.name || roomId,
      kind,
      role: 'caller',
      hue: targetHue ?? activeChat?.hue ?? 0,
      phase: 'outgoing',
    };
    activeCallRef.current = session;
    setActiveCall(session);
    setCallSeconds(0);
    setCallNotice(peerTarget ? '' : 'Ringing… push notification sent if enabled.');

    try {
      let connectedViaLiveKit = false;
      if (rtcConfig?.livekitConfigured) {
        const tok = await requestLiveKitToken({ roomName: roomId, identity: currentUser.id, participantName: currentUser.name || currentUser.username, kind });
        if (activeCallRef.current?.callId !== callId) return;
        if (tok.ok && tok.url && tok.token) {
          lkRef.current?.destroy();
          const lk = new LiveKitCallEngine({
            onLocalStream: setLocalStream,
            onRemoteStream: setRemoteStream,
            onConnectionState: (state) => {
              if (activeCallRef.current?.callId !== callId) return;
              setConnState(state);
              if (state === 'connected') setActiveCall((prev) => (prev ? { ...prev, phase: 'connected' } : prev));
            },
            onNotice: (msg) => {
              if (activeCallRef.current?.callId === callId) setCallNotice(msg);
            },
          });
          lkRef.current = lk;
          try {
            await lk.connect({ url: tok.url, token: tok.token, kind });
            if (activeCallRef.current?.callId !== callId) {
              lk.destroy();
              if (lkRef.current === lk) lkRef.current = null;
              return;
            }
            connectedViaLiveKit = true;
          } catch {
            lk.destroy();
            if (lkRef.current === lk) lkRef.current = null;
          }
        }
      }
      if (activeCallRef.current?.callId !== callId) return;
      if (!connectedViaLiveKit) {
        const engine = getOrCreateEngine();
        await engine.prepareMedia(kind);
        if (activeCallRef.current?.callId !== callId) return;
      }
      sendSignal({ type: 'call-invite', to: peerTarget?.peerId || '', callId, kind, roomId });
    } finally {
      startingCallRef.current = false;
    }
  };

  const acceptIncomingCall = async () => {
    const inc = incomingCall;
    if (!inc || !currentUser || startingCallRef.current || activeCallRef.current) return;
    startingCallRef.current = true;
    setIncomingCall(null);
    if (ringStopRef.current) {
      ringStopRef.current();
      ringStopRef.current = null;
    }
    const session: ActiveCallSession = { callId: inc.callId, roomId: inc.roomId, peerId: inc.from, peerName: inc.fromName, kind: inc.kind, role: 'callee', hue: 0, phase: 'connecting' };
    activeCallRef.current = session;
    setActiveCall(session);
    setCallSeconds(0);
    setCallNotice('');
    try {
      let connectedViaLiveKit = false;
      if (rtcConfig?.livekitConfigured) {
        const tok = await requestLiveKitToken({ roomName: inc.roomId, identity: currentUser.id, participantName: currentUser.name || currentUser.username, kind: inc.kind });
        if (activeCallRef.current?.callId !== inc.callId) return;
        if (tok.ok && tok.url && tok.token) {
          lkRef.current?.destroy();
          const lk = new LiveKitCallEngine({
            onLocalStream: setLocalStream,
            onRemoteStream: setRemoteStream,
            onConnectionState: (state) => {
              if (activeCallRef.current?.callId !== inc.callId) return;
              setConnState(state);
              if (state === 'connected') setActiveCall((prev) => (prev ? { ...prev, phase: 'connected' } : prev));
            },
            onNotice: (msg) => {
              if (activeCallRef.current?.callId === inc.callId) setCallNotice(msg);
            },
          });
          lkRef.current = lk;
          try {
            await lk.connect({ url: tok.url, token: tok.token, kind: inc.kind });
            if (activeCallRef.current?.callId !== inc.callId) {
              lk.destroy();
              if (lkRef.current === lk) lkRef.current = null;
              return;
            }
            connectedViaLiveKit = true;
          } catch {
            lk.destroy();
            if (lkRef.current === lk) lkRef.current = null;
          }
        }
      }
      if (activeCallRef.current?.callId !== inc.callId) return;
      if (!connectedViaLiveKit) {
        const engine = getOrCreateEngine();
        await engine.prepareMedia(inc.kind);
        if (activeCallRef.current?.callId !== inc.callId) return;
      }
      sendSignal({ type: 'call-accept', to: inc.from, callId: inc.callId, kind: inc.kind });
    } finally {
      startingCallRef.current = false;
    }
  };

  const declineIncomingCall = () => {
    const inc = incomingCall;
    if (!inc) return;
    sendSignal({ type: 'call-reject', to: inc.from, callId: inc.callId });
    void persistCallLog({ roomId: inc.roomId, peerName: inc.fromName, kind: inc.kind, direction: 'missed', durationSec: 0 });
    setIncomingCall(null);
  };

  const hangupActiveCall = () => {
    const cur = activeCallRef.current;
    if (!cur) return;
    sendSignal({ type: 'call-end', to: cur.peerId || '', callId: cur.callId });
    const dir = cur.phase === 'connected' || connState === 'connected' ? (cur.role === 'caller' ? 'out' : 'in') : cur.role === 'caller' ? 'missed' : 'in';
    cleanupCall(dir);
  };

  // Messaging + Edit / Delete / React / Star (permanently persisted in Firestore)
  const sendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || !activeChat || !currentUser || !fbUid) return;

    if (editingMsg) {
      const msgId = editingMsg.id;
      setDraft('');
      setEditingMsg(null);
      try {
        await editChatMessageDoc(activeChat.id, msgId, text);
      } catch (err) {
        showToast(friendlyFirebaseError(err));
      }
      return;
    }

    const curReply = replyTo;
    setDraft('');
    setReplyTo(null);
    setShowEmoji(false);
    sendSignal({ type: 'chat-typing', active: false });
    try {
      await sendChatMessageDoc({
        chatId: activeChat.id,
        senderId: fbUid,
        senderName: currentUser.name || currentUser.username,
        text,
        replyTo: curReply,
        chatMembers: activeChat.members || [fbUid],
      });
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const deleteMessage = async (msgId: string) => {
    if (!activeChat) return;
    setSelectedMsgId(null);
    try {
      await softDeleteChatMessageDoc(activeChat.id, msgId);
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const reactToMessage = async (msgId: string, emoji: string) => {
    if (!activeChat || !fbUid) return;
    setSelectedMsgId(null);
    try {
      await toggleReactionDoc(activeChat.id, msgId, fbUid, emoji);
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const starMessage = async (m: Msg) => {
    if (!activeChat || !fbUid) return;
    setSelectedMsgId(null);
    try {
      await addStarredToFirestore(fbUid, {
        msgId: m.id,
        roomId: activeChat.id,
        roomName: activeChat.name,
        senderName: m.sender === 'me' ? currentUser?.name || 'You' : m.senderName || activeChat.name,
        text: m.text,
        time: m.time,
      });
      showToast('Message starred.');
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const handleAttachFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeChat) return;
    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (file.type.startsWith('image/')) {
      const imageUrl = URL.createObjectURL(file);
      const msg: Msg = { id: `img-${Date.now()}`, sender: 'me', text: file.name, type: 'image', imageUrl, time: now };
      setChats((prev) => prev.map((c) => (c.id === activeChat.id ? { ...c, lastMessage: 'Photo', lastTime: now, messages: [...c.messages, msg] } : c)));
      return;
    }
    setDraft((prev) => (prev ? `${prev} ${file.name}` : file.name));
  };

  const toggleRecording = async () => {
    if (!activeChat) return;
    if (recording) {
      mediaRecRef.current?.stop();
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recChunksRef.current = [];
      const mr = new MediaRecorder(stream);
      mediaRecRef.current = mr;
      const start = Date.now();
      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(recChunksRef.current, { type: mr.mimeType || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        const dur = formatDuration(Math.max(1, Math.round((Date.now() - start) / 1000)));
        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setChats((prev) =>
          prev.map((c) =>
            c.id === activeChat.id
              ? {
                  ...c,
                  lastMessage: 'Voice message',
                  lastTime: now,
                  messages: [...c.messages, { id: `a-${Date.now()}`, sender: 'me', text: 'Voice message', type: 'audio', audioUrl: url, duration: dur, time: now }],
                }
              : c,
          ),
        );
        setRecSec(0);
      };
      mr.start();
      setRecSec(0);
      setRecording(true);
      recTimerRef.current = window.setInterval(() => setRecSec((s) => s + 1), 1000);
    } catch {
      setRecording(false);
      showToast('Microphone permission is required for voice notes.');
    }
  };

  // Instagram-style exact User ID lookup & request actions
  const handleExactUserSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = exactLookupQuery.trim().toLowerCase().replace(/^@/, '');
    setExactLookupError('');
    setExactLookupResult(null);
    setExactLookupAttempted(false);
    if (!/^[a-z0-9_]{3,20}$/.test(cleaned)) {
      setExactLookupError('Enter exact User ID (3–20 lowercase letters, numbers, or _).');
      return;
    }
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) {
      setExactLookupError('Please sign in first.');
      return;
    }
    if (currentUser?.username && cleaned === currentUser.username.toLowerCase()) {
      setExactLookupError(`That's your own User ID (@${cleaned}).`);
      return;
    }
    setExactLookupBusy(true);
    try {
      const lookup = await lookupExactUserResult(cleaned, myUid);
      if (lookup.status === 'self') {
        setExactLookupError(`That's your own User ID (@${cleaned}).`);
        return;
      }
      if (lookup.status === 'invalid') {
        setExactLookupError('Enter exact User ID (3–20 lowercase letters, numbers, or _).');
        return;
      }
      let found: DirectoryUser | null = lookup.user;

      if (!found && authToken) {
        try {
          const res = await fetch(`/api/users/search?q=${encodeURIComponent(cleaned)}`, {
            headers: { Authorization: `Bearer ${authToken}` },
          });
          const data = (await res.json().catch(() => ({}))) as { ok?: boolean; users?: DirectoryUser[] };
          if (res.ok && data.users && data.users.length > 0 && data.users[0].id !== myUid) {
            found = data.users[0];
          }
        } catch {
          // ignore
        }
      }

      setExactLookupAttempted(true);
      setExactLookupResult(found);
    } catch (err) {
      setExactLookupError(friendlyFirebaseError(err));
    } finally {
      setExactLookupBusy(false);
    }
  };

  const handleSendFriendRequest = async (target: DirectoryUser) => {
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) return;
    setExactLookupError('');
    setRequestsError('');
    setRequestBusyId(`send:${target.id}`);
    try {
      const outcome = await sendFriendRequest(myUid, target.id, {
        fromName: currentUser?.name || '',
        fromUsername: currentUser?.username || '',
        toName: target.name || '',
        toUsername: target.username || '',
      });
      if (outcome === 'already_friends') {
        showToast(`You are already friends with @${target.username}.`);
      } else if (outcome === 'accepted') {
        showToast(`Connected with @${target.username}!`);
      } else {
        showToast(`Request sent to @${target.username}`);
      }
    } catch (err) {
      const msg = friendlyFirebaseError(err);
      setExactLookupError(msg);
      setRequestsError(msg);
      showToast(msg);
    } finally {
      setRequestBusyId(null);
    }
  };

  const handleAcceptFriendRequest = async (fromUid: string, label: string) => {
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) return;
    setRequestsError('');
    setRequestBusyId(`accept:${fromUid}`);
    try {
      await acceptFriendRequest(myUid, fromUid);
      showToast(`Now friends with ${label}!`);
    } catch (err) {
      const msg = friendlyFirebaseError(err);
      setRequestsError(msg);
      showToast(msg);
    } finally {
      setRequestBusyId(null);
    }
  };

  const handleDeclineFriendRequest = async (fromUid: string) => {
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) return;
    setRequestsError('');
    setRequestBusyId(`decline:${fromUid}`);
    try {
      await declineFriendRequest(myUid, fromUid);
      showToast('Request declined.');
    } catch (err) {
      const msg = friendlyFirebaseError(err);
      setRequestsError(msg);
      showToast(msg);
    } finally {
      setRequestBusyId(null);
    }
  };

  const handleCancelFriendRequest = async (toUid: string) => {
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) return;
    setRequestsError('');
    setRequestBusyId(`cancel:${toUid}`);
    try {
      await cancelFriendRequest(myUid, toUid);
      showToast('Request cancelled.');
    } catch (err) {
      const msg = friendlyFirebaseError(err);
      setRequestsError(msg);
      showToast(msg);
    } finally {
      setRequestBusyId(null);
    }
  };

  const handleRemoveFriend = async (otherUid: string, label: string) => {
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) return;
    setRequestsError('');
    setRequestBusyId(`remove:${otherUid}`);
    try {
      await removeFriendship(myUid, otherUid);
      showToast(`Removed ${label}.`);
    } catch (err) {
      const msg = friendlyFirebaseError(err);
      setRequestsError(msg);
      showToast(msg);
    } finally {
      setRequestBusyId(null);
    }
  };

  const openDirectWithUser = async (user: DirectoryUser) => {
    const myUid = fbUid || currentUser?.id || '';
    if (!myUid) return;
    try {
      const chatId = await ensureDirectChat(myUid, user.id);
      setActiveId(chatId);
      setTab('chats');
      setMobileChatOpen(true);
      setShowNewChatModal(false);
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const createGroupChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const myUid = fbUid || currentUser?.id || '';
    if (!groupNameInput.trim() || !myUid) return;
    try {
      const chatId = await createGroupChatDoc(myUid, groupNameInput.trim(), selectedGroupMembers);
      setActiveId(chatId);
      setTab('chats');
      setMobileChatOpen(true);
      setShowNewGroupModal(false);
      setGroupNameInput('');
      setSelectedGroupMembers([]);
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const createCommunity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!communityNameInput.trim() || !currentUser) return;
    try {
      await createCommunityDoc(currentUser, communityNameInput.trim(), communityDescInput.trim());
      setCommunityNameInput('');
      setCommunityDescInput('');
      setShowNewCommunityModal(false);
      showToast('Community created.');
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const joinRoomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customRoomInput.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
    if (!cleaned) return;
    setChats((prev) =>
      prev.some((c) => c.id === cleaned)
        ? prev
        : [{ id: cleaned, type: 'group', name: cleaned, unread: 0, lastMessage: '', lastTime: '', hue: 0, messages: [] }, ...prev],
    );
    setActiveId(cleaned);
    setTab('chats');
    setMobileChatOpen(true);
    setShowJoinRoomModal(false);
    setCustomRoomInput('');
  };

  const handleScheduleCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!schedTitle.trim() || !schedWhen.trim() || !currentUser) return;
    try {
      await createScheduledCallDoc(currentUser, schedTitle.trim(), schedWhen.trim(), schedKind);
      setSchedTitle('');
      setSchedWhen('');
      setShowScheduleCallModal(false);
      showToast('Call scheduled.');
    } catch (err) {
      showToast(friendlyFirebaseError(err));
    }
  };

  const handleInstallClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) showToast('Dostify installed on your device!');
    } else if (isIOS) {
      setShowIOSInstallModal(true);
    } else {
      showToast('Use browser menu → Install app / Add to Home Screen.');
    }
  };

  const chatBgClass =
    settings.wallpaper === 'minimal'
      ? 'bg-[#f8fafc] dark:bg-[#0b141a]'
      : settings.wallpaper === 'deep'
        ? 'bg-[#e6ecea] dark:bg-[#070d11]'
        : 'chat-canvas-light dark:chat-canvas-dark';

  const msgTextClass = settings.fontSize === 'small' ? 'text-[13px]' : settings.fontSize === 'large' ? 'text-[16px]' : 'text-[14.5px]';

  /* ==========================================================================
   * 1. Brevo Gmail 6-Digit OTP Sign-In Screen (With Futuristic 8D Logo)
   * ======================================================================== */
  if (!authReady) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center gap-3 bg-[#070d11] text-[#e9edef]">
        <img src="/dostify-logo.png" alt="Dostify" className="h-14 w-14 rounded-2xl object-cover ring-1 ring-[#00e5a0]/40" />
        <p className="text-xs text-[#8696a0]">Loading Dostify…</p>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <div className="flex min-h-[100dvh] flex-col bg-[#f0f2f5] text-[#111b21] dark:bg-[#070d11] dark:text-[#e9edef]">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between px-5 pt-5">
          <div className="flex items-center gap-2.5">
            <img src="/dostify-logo.png" alt="Dostify" className="h-9 w-9 rounded-xl object-cover shadow-md ring-1 ring-[#00a884]/40" />
            <span className="text-lg font-extrabold tracking-tight">Dostify</span>
          </div>
          <div className="flex items-center gap-2">
            {!isInstalled && (isInstallable || isIOS) && (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#008069] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#016c58]"
              >
                <Download className="h-3.5 w-3.5" /> Install App
              </button>
            )}
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-[#d1d7db] bg-white dark:border-[#222e35] dark:bg-[#111b21]"
              aria-label="Toggle theme"
            >
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <main className="flex flex-1 items-center justify-center px-4 py-8">
          <div className="grid w-full max-w-[880px] overflow-hidden rounded-3xl border border-[#e2e8f0] bg-white shadow-xl md:grid-cols-[1.05fr_1fr] dark:border-[#1c2c35] dark:bg-[#0b141a]">
            <div className="flex flex-col justify-between bg-gradient-to-br from-[#071419] via-[#0b2621] to-[#0a1e24] p-8 text-white md:p-10">
              <div>
                <img src="/dostify-logo.png" alt="Dostify" className="h-16 w-16 rounded-2xl object-cover shadow-xl ring-1 ring-[#00e5a0]/45" />
                <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-balance">
                  Apne Log, Apni Duniya.
                </h1>
                <p className="mt-3 text-sm leading-relaxed text-[#b7c7cf]">
                  Private messaging, voice notes, 24-hour status, communities, and crystal-clear audio &amp; video calls.
                </p>
              </div>
              <div className="mt-8 space-y-2.5 text-xs text-[#b7c7cf]">
                <div className="flex items-center gap-2"><Lock className="h-4 w-4 shrink-0 text-[#00e5a0]" /> Find friends by exact @username — private by default</div>
                <div className="flex items-center gap-2"><Bell className="h-4 w-4 shrink-0 text-[#00e5a0]" /> Real-time call &amp; message alerts, even in background</div>
              </div>
            </div>

            <div className="p-7 sm:p-10">
              <h2 className="text-xl font-bold">{otpStep === 'email' ? 'Sign in to Dostify' : 'Enter 6-digit code'}</h2>
              <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
                {otpStep === 'email'
                  ? 'Enter your Gmail to get a 6-digit code.'
                  : `Sent to ${emailInput.trim().toLowerCase()}. Check inbox or spam.`}
              </p>

              {otpStep === 'email' ? (
                <div className="mt-6 space-y-4">
                  <form onSubmit={handleSendOtp} className="space-y-3">
                    <div>
                      <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1]">Gmail address</label>
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={emailInput}
                        onChange={(e) => {
                          setEmailInput(e.target.value);
                          if (authError) setAuthError('');
                        }}
                        placeholder="yourname@gmail.com"
                        className="mt-1.5 w-full rounded-xl border border-[#d1d7db] bg-[#f8fafc] px-4 py-3 text-sm outline-none transition focus:border-[#00a884] focus:ring-2 focus:ring-[#00a884]/20 dark:border-[#2a3942] dark:bg-[#111b21]"
                      />
                    </div>
                    {authError && <div className="rounded-xl bg-red-500/10 px-3.5 py-2.5 text-xs text-red-600 dark:text-red-400">{authError}</div>}
                    <button
                      type="submit"
                      disabled={authBusy}
                      className="w-full rounded-xl bg-[#008069] py-3 text-sm font-semibold text-white transition hover:bg-[#016c58] disabled:opacity-60"
                    >
                      {authBusy ? 'Sending code…' : 'Send 6-digit code'}
                    </button>
                  </form>

                  <div className="flex items-center gap-3 text-[11px] text-[#667781] dark:text-[#8696a0]">
                    <span className="h-px flex-1 bg-[#e2e8f0] dark:bg-[#222e35]" />
                    <span>or</span>
                    <span className="h-px flex-1 bg-[#e2e8f0] dark:bg-[#222e35]" />
                  </div>

                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => void handleGoogleSignIn()}
                    className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-[#d1d7db] py-2.5 text-sm font-semibold transition hover:bg-[#f0f2f5] disabled:opacity-60 dark:border-[#2a3942] dark:hover:bg-[#182229]"
                  >
                    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
                      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
                      <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
                      <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
                    </svg>
                    {googleBusy ? 'Connecting…' : 'Continue with Google'}
                  </button>

                  <p className="text-center text-[11px] text-[#667781] dark:text-[#8696a0]">
                    Same Gmail always opens your existing account.
                  </p>
                </div>
              ) : (
                <form onSubmit={handleVerifyOtp} className="mt-6 space-y-4">
                  <div className="grid grid-cols-6 gap-2">
                    {otpDigits.map((digit, idx) => (
                      <input
                        key={idx}
                        ref={(el) => {
                          otpInputRefs.current[idx] = el;
                        }}
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={digit}
                        onChange={(e) => handleOtpBoxChange(idx, e.target.value)}
                        onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                        className="aspect-[5/6] w-full rounded-xl border border-[#d1d7db] bg-[#f8fafc] text-center text-xl font-bold outline-none focus:border-[#00a884] focus:ring-2 focus:ring-[#00a884]/25 dark:border-[#2a3942] dark:bg-[#111b21]"
                        aria-label={`Digit ${idx + 1}`}
                      />
                    ))}
                  </div>
                  {authInfo && <div className="rounded-xl bg-[#00a884]/10 px-3.5 py-2 text-xs text-[#008069] dark:text-[#34d399]">{authInfo}</div>}
                  {authError && <div className="rounded-xl bg-red-500/10 px-3.5 py-2 text-xs text-red-600 dark:text-red-400">{authError}</div>}
                  <button
                    type="submit"
                    disabled={authBusy || otpString.length !== 6}
                    className="w-full rounded-xl bg-[#008069] py-3 text-sm font-semibold text-white transition hover:bg-[#016c58] disabled:opacity-60"
                  >
                    {authBusy ? 'Verifying…' : 'Verify & Continue'}
                  </button>
                  <div className="flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setOtpStep('email');
                        setAuthError('');
                        setAuthInfo('');
                      }}
                      className="text-[#667781] hover:underline dark:text-[#8696a0]"
                    >
                      Change Gmail
                    </button>
                    <button
                      type="button"
                      disabled={resendCooldown > 0 || authBusy}
                      onClick={() => void handleSendOtp()}
                      className="font-semibold text-[#008069] disabled:opacity-50 dark:text-[#00a884]"
                    >
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  /* ==========================================================================
   * 2. First-Time Profile Setup (Name + Unique Username)
   * ======================================================================== */
  if (needsOnboarding) {
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-[#f0f2f5] p-4 text-[#111b21] dark:bg-[#0b141a] dark:text-[#e9edef]">
        <form onSubmit={handleOnboardingSave} className="w-full max-w-md space-y-4 rounded-3xl border border-[#e2e8f0] bg-white p-7 shadow-xl dark:border-[#202c33] dark:bg-[#111b21]">
          <div className="flex items-center gap-3">
            <img src="/dostify-logo.png" alt="Dostify" className="h-12 w-12 rounded-2xl object-cover" />
            <div>
              <h1 className="text-xl font-bold">Complete your profile</h1>
              <p className="text-xs text-[#667781] dark:text-[#8696a0]">{currentUser.email}</p>
            </div>
          </div>
          <div className="flex flex-col items-center gap-2 py-1">
            <div className="relative">
              <AvatarCircle
                name={profileName || profileUsername || 'D'}
                hue={1}
                photoUrl={onboardingDpDataUrl || fbPhoto || undefined}
                size={84}
              />
              <button
                type="button"
                onClick={() => onboardingDpInputRef.current?.click()}
                className="absolute right-0 bottom-0 flex h-8 w-8 items-center justify-center rounded-full bg-[#00a884] text-[#0b141a] shadow-lg ring-2 ring-white dark:ring-[#111b21]"
                aria-label="Upload DP"
              >
                <Camera className="h-4 w-4" />
              </button>
              <input
                ref={onboardingDpInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const url = await compressImageToAvatarDataUrl(file);
                    setOnboardingDpDataUrl(url);
                  } catch (err) {
                    setProfileError(friendlyFirebaseError(err));
                  }
                }}
              />
            </div>
            <span className="text-xs text-[#667781] dark:text-[#8696a0]">Tap camera to add your DP (optional)</span>
          </div>
          <div>
            <label className="text-xs font-semibold">Full name</label>
            <input required value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="Your name" className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]" />
          </div>
          <div>
            <label className="text-xs font-semibold">Unique User ID (@username)</label>
            <input required value={profileUsername} onChange={(e) => setProfileUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))} placeholder="your_username" className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]" />
          </div>
          <div>
            <label className="text-xs font-semibold">About / Thought</label>
            <input value={profileAbout} onChange={(e) => setProfileAbout(e.target.value)} maxLength={140} className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]" />
          </div>
          {profileError && <div className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-500">{profileError}</div>}
          <button type="submit" disabled={profileSaving} className="w-full rounded-xl bg-[#008069] py-3 text-sm font-semibold text-white hover:bg-[#016c58] disabled:opacity-60">
            {profileSaving ? 'Saving permanently…' : 'Start using Dostify'}
          </button>
          <button type="button" onClick={() => void handleSignOut()} className="w-full py-1.5 text-xs text-[#667781] hover:underline">
            Sign out
          </button>
        </form>
      </div>
    );
  }

  /* ==========================================================================
   * 3. Main WhatsApp-Style Desktop & Mobile App Shell
   * ======================================================================== */
  const showMobileBottomNav = !mobileChatOpen || tab !== 'chats';
  const openSettingsSection = (sec: SettingsSection) => {
    setSettingsSection(sec);
    setTab('settings');
    setShowOverflowMenu(false);
    setMobileChatOpen(false);
  };

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-white text-[#111b21] md:flex-row dark:bg-[#0b141a] dark:text-[#e9edef]">
      {/* Desktop Left Navigation Rail */}
      <aside className="hidden w-[64px] shrink-0 flex-col items-center justify-between border-r border-[#e9edef] bg-[#f0f2f5] py-3 md:flex dark:border-[#202c33] dark:bg-[#111b21]">
        <div className="flex flex-col items-center gap-2">
          <img src="/dostify-logo.png" alt="Dostify" className="mb-2 h-9 w-9 rounded-xl object-cover" />
          {[
            { id: 'chats' as Tab, label: 'Chats', icon: <MessageCircle className="h-5 w-5" />, badge: totalUnread },
            { id: 'updates' as Tab, label: 'Updates', icon: <CircleDashed className="h-5 w-5" />, badge: 0 },
            { id: 'communities' as Tab, label: 'Communities', icon: <Users className="h-5 w-5" />, badge: 0 },
            { id: 'calls' as Tab, label: 'Calls', icon: <Phone className="h-5 w-5" />, badge: 0 },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setTab(item.id);
                setMobileChatOpen(false);
              }}
              title={item.label}
              className={`relative flex h-11 w-11 items-center justify-center rounded-xl transition ${
                tab === item.id
                  ? 'bg-[#00a884]/20 text-[#008069] dark:text-[#00a884]'
                  : 'text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/10'
              }`}
            >
              {item.icon}
              {item.badge > 0 && (
                <span className="absolute top-1 right-1 min-w-[16px] rounded-full bg-[#00a884] px-1 text-center text-[10px] font-bold text-[#0b141a]">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </div>

        <div className="flex flex-col items-center gap-2">
          {!isInstalled && (isInstallable || isIOS) && (
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              title="Install Dostify App"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-[#008069] hover:bg-[#00a884]/15 dark:text-[#00a884]"
            >
              <Download className="h-5 w-5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title="Toggle theme"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/10"
          >
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={() => openSettingsSection('root')}
            title="Settings"
            className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
              tab === 'settings'
                ? 'bg-[#00a884]/20 text-[#008069] dark:text-[#00a884]'
                : 'text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/10'
            }`}
          >
            <Settings className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => openSettingsSection('profile')}
            title={currentUser.name || currentUser.username}
            className="mt-1"
          >
            <AvatarCircle name={currentUser.name || currentUser.username} hue={currentUser.avatarHue} photoUrl={currentUser.photoUrl} size={34} />
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* ---------------- CHATS TAB (Split on desktop, master/detail on mobile) ---------------- */}
        {tab === 'chats' && (
          <>
            <section
              className={`${mobileChatOpen ? 'hidden md:flex' : 'flex'} w-full min-h-0 flex-col border-r border-[#e9edef] bg-white md:w-[370px] lg:w-[400px] dark:border-[#202c33] dark:bg-[#0b141a]`}
            >
              {/* Chats Header matching screenshot */}
              <header className="relative flex h-14 shrink-0 items-center justify-between px-4">
                <div className="flex items-center gap-2.5">
                  <img src="/dostify-logo.png" alt="Dostify" className="h-7 w-7 rounded-lg object-cover md:hidden" />
                  <h1 className="text-[22px] font-bold tracking-tight text-[#008069] dark:text-[#e9edef]">Dostify</h1>
                </div>
                <div className="flex items-center gap-1">
                  {!isInstalled && (isInstallable || isIOS) && (
                    <button
                      type="button"
                      onClick={() => void handleInstallClick()}
                      className="flex h-10 w-10 items-center justify-center rounded-full text-[#008069] hover:bg-black/5 dark:text-[#00a884] dark:hover:bg-white/10"
                      aria-label="Install Dostify app"
                      title="Install app"
                    >
                      <Download className="h-5 w-5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowNewChatModal(true)}
                    className="relative flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#e9edef] dark:hover:bg-white/10"
                    aria-label="Find by User ID & Requests"
                    title="Find by @username & Requests"
                  >
                    <UserPlus className="h-5 w-5" />
                    {incomingRequests.length > 0 && (
                      <span className="absolute top-1 right-1 min-w-[16px] rounded-full bg-[#00a884] px-1 text-center text-[10px] font-bold text-[#0b141a]">
                        {incomingRequests.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowOverflowMenu((o) => !o)}
                    className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#e9edef] dark:hover:bg-white/10"
                    aria-label="More options"
                  >
                    <MoreVertical className="h-5 w-5" />
                  </button>
                </div>

                {/* WhatsApp 3-Dot Overflow Menu */}
                {showOverflowMenu && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setShowOverflowMenu(false)} />
                    <div className="absolute top-12 right-3 z-40 w-52 rounded-2xl border border-[#e2e8f0] bg-white py-2 shadow-2xl dark:border-[#2a3942] dark:bg-[#182229]">
                      {[
                        { label: 'New group', onClick: () => { setShowNewGroupModal(true); setShowOverflowMenu(false); } },
                        { label: 'New community', onClick: () => { setShowNewCommunityModal(true); setShowOverflowMenu(false); } },
                        { label: 'Broadcast lists', onClick: () => openSettingsSection('broadcasts') },
                        { label: 'Linked devices', onClick: () => openSettingsSection('devices') },
                        { label: 'Starred', onClick: () => openSettingsSection('starred') },
                        {
                          label: 'Read all',
                          onClick: () => {
                            setChats((prev) => prev.map((c) => ({ ...c, unread: 0 })));
                            setShowOverflowMenu(false);
                            showToast('All chats marked as read.');
                          },
                        },
                        { label: 'Events', onClick: () => openSettingsSection('events') },
                        { label: 'Settings', onClick: () => openSettingsSection('root') },
                      ].map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          onClick={item.onClick}
                          className="flex w-full items-center px-5 py-2.5 text-left text-[15px] hover:bg-[#f0f2f5] dark:hover:bg-[#233138]"
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </header>

              {/* Pill Search Bar */}
              <div className="px-3 pb-2">
                <div className="flex items-center gap-2.5 rounded-full bg-[#f0f2f5] px-4 py-2.5 dark:bg-[#202c33]">
                  <Search className="h-4 w-4 shrink-0 text-[#667781] dark:text-[#8696a0]" />
                  <input
                    value={chatSearch}
                    onChange={(e) => setChatSearch(e.target.value)}
                    placeholder="Search chats or people"
                    className="w-full bg-transparent text-sm outline-none placeholder:text-[#667781] dark:placeholder:text-[#8696a0]"
                  />
                </div>
              </div>

              {/* Filter Chips: All, Unread, Favorites, Groups */}
              <div className="flex shrink-0 items-center gap-2 overflow-x-auto px-3 pb-2.5">
                {[
                  { key: 'all' as const, label: 'All' },
                  { key: 'unread' as const, label: totalUnread > 0 ? `Unread ${totalUnread}` : 'Unread' },
                  { key: 'favorites' as const, label: 'Favorites' },
                  { key: 'groups' as const, label: 'Groups' },
                ].map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    onClick={() => setFilter(chip.key)}
                    className={`shrink-0 rounded-full border px-3.5 py-1 text-[13px] font-medium transition ${
                      filter === chip.key
                        ? 'border-[#008069]/30 bg-[#e7f6f2] text-[#008069] dark:border-[#00a884]/40 dark:bg-[#103529] dark:text-[#00e5a0]'
                        : 'border-[#e2e8f0] text-[#54656f] hover:bg-[#f5f6f6] dark:border-[#2a3942] dark:text-[#8696a0] dark:hover:bg-[#182229]'
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>

              {/* Chat Notification Prompt (subtle, dismissible via enabling) */}
              {pushPermission !== 'granted' && pushPermission !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => void handleEnablePush()}
                  className="mx-3 mb-2 flex items-center gap-2.5 rounded-xl bg-[#e7f6f2] px-3 py-2 text-left text-xs text-[#008069] dark:bg-[#103529]/70 dark:text-[#a7f3d0]"
                >
                  <Bell className="h-4 w-4 shrink-0" />
                  <span className="flex-1">Turn on notifications so calls alert you in Recents.</span>
                </button>
              )}

              {/* Chat List */}
              <div className="min-h-0 flex-1 overflow-y-auto pb-24 md:pb-4">
                {filteredChats.length === 0 ? (
                  <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                    <MessageCircle className="h-10 w-10 text-[#00a884]/60" />
                    <div className="mt-3 text-sm font-semibold">No chats yet</div>
                    <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">Tap the green chat button to find someone by @username or start a group.</p>
                  </div>
                ) : (
                  filteredChats.map((c) => {
                    const pinned = settings.pinnedChatIds.includes(c.id);
                    const muted = settings.mutedChatIds.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setActiveId(c.id);
                          setMobileChatOpen(true);
                          setChats((prev) => prev.map((x) => (x.id === c.id ? { ...x, unread: 0 } : x)));
                        }}
                        className={`flex w-full items-center gap-3.5 px-4 py-3 text-left transition ${
                          activeId === c.id ? 'bg-[#f0f2f5] dark:bg-[#202c33]' : 'hover:bg-[#f5f6f6] dark:hover:bg-[#111b21]'
                        }`}
                      >
                        <AvatarCircle name={c.name} hue={c.hue} photoUrl={c.photoUrl} size={48} online={c.online} />
                        <div className="min-w-0 flex-1 border-b border-[#e9edef]/70 pb-3 dark:border-[#182229]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[16px] font-semibold">{c.name}</span>
                            <span className={`shrink-0 text-[11px] tabular-nums ${c.unread > 0 ? 'font-semibold text-[#00a884]' : 'text-[#667781] dark:text-[#8696a0]'}`}>
                              {c.lastTime}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1 truncate text-[13px] text-[#667781] dark:text-[#8696a0]">
                              {c.messages.length > 0 && c.messages[c.messages.length - 1]?.sender === 'me' && (
                                settings.readReceipts ? <CheckCheck className="h-3.5 w-3.5 shrink-0 text-[#53bdeb]" /> : <Check className="h-3.5 w-3.5 shrink-0" />
                              )}
                              <span className="truncate">{c.lastMessage || 'Tap to message'}</span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {pinned && <Pin className="h-3.5 w-3.5 text-[#8696a0]" />}
                              {muted && <BellOff className="h-3.5 w-3.5 text-[#8696a0]" />}
                              {c.unread > 0 && (
                                <span className="min-w-[20px] rounded-full bg-[#00a884] px-1.5 py-0.5 text-center text-[11px] font-bold text-[#0b141a]">
                                  {c.unread}
                                </span>
                              )}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Floating New Chat FAB (mobile & bottom-right of list) */}
              <button
                type="button"
                onClick={() => setShowNewChatModal(true)}
                className="fixed right-5 bottom-[84px] z-20 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#00a884] text-[#0b141a] shadow-xl transition hover:bg-[#029c7a] active:scale-95 md:hidden"
                aria-label="Start new chat"
              >
                <MessageSquarePlus className="h-6 w-6" />
              </button>
            </section>

            {/* Active Conversation Panel */}
            <section className={`${mobileChatOpen ? 'flex' : 'hidden md:flex'} min-h-0 flex-1 flex-col`}>
              {!activeChat ? (
                <div className="flex flex-1 flex-col items-center justify-center bg-[#f0f2f5] p-8 text-center dark:bg-[#111b21]">
                  <img src="/dostify-logo.png" alt="Dostify" className="h-20 w-20 rounded-3xl object-cover shadow-xl ring-1 ring-[#00a884]/35" />
                  <h2 className="mt-5 text-2xl font-light tracking-tight">Dostify Messenger</h2>
                  <p className="mt-2 max-w-sm text-sm text-[#667781] dark:text-[#8696a0]">
                    Select a chat or start a new conversation. Calls ring with background notifications even when Dostify is in Recents.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowNewChatModal(true)}
                    className="mt-5 inline-flex items-center gap-2 rounded-full bg-[#008069] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#016c58]"
                  >
                    <UserPlus className="h-4 w-4" /> Start a chat
                  </button>
                </div>
              ) : (
                <>
                  {/* Conversation Header */}
                  <header className="relative flex h-14 shrink-0 items-center justify-between border-b border-[#e9edef] bg-[#f0f2f5] px-2 sm:px-3 dark:border-[#202c33] dark:bg-[#111b21]">
                    <div className="flex min-w-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setMobileChatOpen(false)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-black/5 md:hidden dark:hover:bg-white/10"
                        aria-label="Back to chats"
                      >
                        <ChevronLeft className="h-5 w-5" />
                      </button>
                      <AvatarCircle name={activeChat.name} hue={activeChat.hue} photoUrl={activeChat.photoUrl} size={38} online={otherOnlinePeers.length > 0 || activeChat.online} />
                      <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold">{activeChat.name}</div>
                        <div className="truncate text-[11px] text-[#667781] dark:text-[#8696a0]">
                          {typingPeer
                            ? `${typingPeer} is typing…`
                            : otherOnlinePeers.length > 0
                              ? 'online'
                              : activeChat.type === 'group'
                                ? `${activeChat.memberCount || activeChat.members?.length || 1} members`
                                : settings.lastSeenVisible
                                  ? 'tap call icon to ring'
                                  : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => void startOutgoingCall('video')}
                        className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#e9edef] dark:hover:bg-white/10"
                        aria-label="Video call"
                      >
                        <Video className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void startOutgoingCall('audio')}
                        className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#e9edef] dark:hover:bg-white/10"
                        aria-label="Voice call"
                      >
                        <Phone className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowChatMenu((o) => !o)}
                        className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#e9edef] dark:hover:bg-white/10"
                        aria-label="Chat options"
                      >
                        <MoreVertical className="h-5 w-5" />
                      </button>
                    </div>

                    {showChatMenu && (
                      <>
                        <div className="fixed inset-0 z-30" onClick={() => setShowChatMenu(false)} />
                        <div className="absolute top-12 right-2 z-40 w-48 rounded-2xl border border-[#e2e8f0] bg-white py-1.5 shadow-2xl dark:border-[#2a3942] dark:bg-[#182229]">
                          <button type="button" onClick={() => { setShowInChatSearch((s) => !s); setShowChatMenu(false); }} className="w-full px-4 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5">Search messages</button>
                          <button type="button" onClick={() => { void copyInviteLink(activeChat.id); setShowChatMenu(false); }} className="w-full px-4 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5">Copy call invite link</button>
                          <button
                            type="button"
                            onClick={() => {
                              const exists = settings.pinnedChatIds.includes(activeChat.id);
                              void updateSettings({ pinnedChatIds: exists ? settings.pinnedChatIds.filter((i) => i !== activeChat.id) : [...settings.pinnedChatIds, activeChat.id] });
                              setShowChatMenu(false);
                            }}
                            className="w-full px-4 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                          >
                            {settings.pinnedChatIds.includes(activeChat.id) ? 'Unpin chat' : 'Pin chat'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const exists = settings.favoriteChatIds.includes(activeChat.id);
                              void updateSettings({ favoriteChatIds: exists ? settings.favoriteChatIds.filter((i) => i !== activeChat.id) : [...settings.favoriteChatIds, activeChat.id] });
                              setShowChatMenu(false);
                            }}
                            className="w-full px-4 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                          >
                            {settings.favoriteChatIds.includes(activeChat.id) ? 'Remove from Favorites' : 'Add to Favorites'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const exists = settings.mutedChatIds.includes(activeChat.id);
                              void updateSettings({ mutedChatIds: exists ? settings.mutedChatIds.filter((i) => i !== activeChat.id) : [...settings.mutedChatIds, activeChat.id] });
                              setShowChatMenu(false);
                            }}
                            className="w-full px-4 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/5"
                          >
                            {settings.mutedChatIds.includes(activeChat.id) ? 'Unmute alerts' : 'Mute alerts'}
                          </button>
                        </div>
                      </>
                    )}
                  </header>

                  {showInChatSearch && (
                    <div className="flex items-center gap-2 border-b border-[#e9edef] bg-white px-3 py-2 dark:border-[#202c33] dark:bg-[#111b21]">
                      <Search className="h-4 w-4 text-[#667781]" />
                      <input value={inChatSearch} onChange={(e) => setInChatSearch(e.target.value)} placeholder="Search in this chat…" className="flex-1 bg-transparent text-sm outline-none" autoFocus />
                      <button type="button" onClick={() => { setShowInChatSearch(false); setInChatSearch(''); }}><X className="h-4 w-4" /></button>
                    </div>
                  )}

                  {/* Messages Stream */}
                  <div className={`min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6 ${chatBgClass}`}>
                    <div className="mx-auto flex max-w-3xl flex-col gap-2">
                      {visibleMessages.length === 0 ? (
                        <div className="mx-auto my-8 rounded-xl bg-white/90 px-4 py-2 text-xs text-[#54656f] shadow-sm dark:bg-[#182229] dark:text-[#8696a0]">
                          No messages yet. Say hi!
                        </div>
                      ) : (
                        visibleMessages.map((m) => {
                          const mine = m.sender === 'me';
                          const selected = selectedMsgId === m.id;
                          return (
                            <div key={m.id} className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}>
                              <div
                                onClick={() => setSelectedMsgId(selected ? null : m.id)}
                                className={`relative max-w-[84%] cursor-pointer rounded-2xl px-3.5 py-2 shadow-sm sm:max-w-[70%] ${
                                  mine
                                    ? 'rounded-tr-sm bg-[#d9fdd3] text-[#111b21] dark:bg-[#005c4b] dark:text-[#e9edef]'
                                    : 'rounded-tl-sm bg-white text-[#111b21] dark:bg-[#202c33] dark:text-[#e9edef]'
                                }`}
                              >
                                {m.replyPreview && (
                                  <div className="mb-1.5 rounded-lg bg-black/5 px-2.5 py-1 text-xs opacity-80 dark:bg-black/25">
                                    {m.replyPreview}
                                  </div>
                                )}
                                {m.type === 'audio' && m.audioUrl ? (
                                  <VoiceBubble src={m.audioUrl} duration={m.duration || '0:01'} />
                                ) : m.type === 'image' && m.imageUrl ? (
                                  <img
                                    src={m.imageUrl}
                                    alt={m.text}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setLightboxUrl(m.imageUrl || null);
                                    }}
                                    className="max-h-72 rounded-xl object-cover"
                                  />
                                ) : (
                                  <div className={`whitespace-pre-wrap break-words leading-snug ${msgTextClass}`}>{m.text}</div>
                                )}

                                <div className="mt-1 flex items-center justify-end gap-1 text-[10.5px] opacity-65 tabular-nums">
                                  {m.edited && <span>edited</span>}
                                  <span>{m.time}</span>
                                  {mine && (settings.readReceipts ? <CheckCheck className="h-3.5 w-3.5 text-[#53bdeb]" /> : <Check className="h-3.5 w-3.5" />)}
                                </div>

                                {m.reactions && m.reactions.length > 0 && (
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {m.reactions.map((em) => (
                                      <span key={em} className="rounded-full bg-black/10 px-1.5 py-0.5 text-xs dark:bg-white/10">
                                        {em}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>

                              {/* Tap-to-open Message Action Bar */}
                              {selected && (
                                <div className="mt-1 flex flex-wrap items-center gap-1 rounded-full border border-[#e2e8f0] bg-white px-2 py-1 shadow-lg dark:border-[#2a3942] dark:bg-[#182229]">
                                  {['❤️', '😂', '👍', '🙏'].map((em) => (
                                    <button key={em} type="button" onClick={() => void reactToMessage(m.id, em)} className="rounded-full px-1.5 py-0.5 text-sm hover:bg-black/10 dark:hover:bg-white/10">
                                      {em}
                                    </button>
                                  ))}
                                  <button type="button" onClick={() => { setReplyTo(m); setSelectedMsgId(null); }} className="p-1 hover:text-[#00a884]" aria-label="Reply"><Reply className="h-3.5 w-3.5" /></button>
                                  <button type="button" onClick={() => void starMessage(m)} className="p-1 hover:text-amber-400" aria-label="Star"><Star className="h-3.5 w-3.5" /></button>
                                  <button type="button" onClick={() => { navigator.clipboard?.writeText(m.text).catch(() => {}); showToast('Copied.'); setSelectedMsgId(null); }} className="p-1 hover:text-[#00a884]" aria-label="Copy"><Copy className="h-3.5 w-3.5" /></button>
                                  {mine && m.type !== 'audio' && m.type !== 'image' && (
                                    <>
                                      <button type="button" onClick={() => { setEditingMsg(m); setDraft(m.text); setSelectedMsgId(null); }} className="p-1 hover:text-[#00a884]" aria-label="Edit"><Edit3 className="h-3.5 w-3.5" /></button>
                                      <button type="button" onClick={() => void deleteMessage(m.id)} className="p-1 hover:text-red-500" aria-label="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                      <div ref={bottomRef} />
                    </div>
                  </div>

                  {/* Composer */}
                  <div className="shrink-0 border-t border-[#e9edef] bg-[#f0f2f5] px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-[#202c33] dark:bg-[#111b21]">
                    {(replyTo || editingMsg) && (
                      <div className="mb-2 flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-1.5 text-xs dark:bg-[#202c33]">
                        <span className="truncate">
                          <strong>{editingMsg ? 'Editing:' : 'Replying to:'}</strong> {(editingMsg || replyTo)?.text}
                        </span>
                        <button type="button" onClick={() => { setReplyTo(null); setEditingMsg(null); setDraft(''); }}>
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                    {showEmoji && (
                      <div className="mb-2 flex flex-wrap gap-1.5 rounded-xl bg-white p-2 dark:bg-[#202c33]">
                        {QUICK_EMOJIS.map((em) => (
                          <button key={em} type="button" onClick={() => setDraft((d) => d + em)} className="rounded-lg p-1.5 text-xl hover:bg-black/5 dark:hover:bg-white/10">
                            {em}
                          </button>
                        ))}
                      </div>
                    )}
                    <form onSubmit={sendMessage} className="flex items-center gap-1.5">
                      <div className="flex min-w-0 flex-1 items-center gap-1 rounded-full bg-white px-2 py-1 dark:bg-[#2a3942]">
                        <button type="button" onClick={() => setShowEmoji((e) => !e)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#54656f] dark:text-[#aebac1]" aria-label="Emoji">
                          <Smile className="h-5 w-5" />
                        </button>
                        <input
                          value={draft}
                          onChange={(e) => {
                            setDraft(e.target.value);
                            sendSignal({ type: 'chat-typing', active: e.target.value.length > 0 });
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey && !settings.enterToSend) e.preventDefault();
                          }}
                          placeholder={recording ? `Recording… ${formatDuration(recSec)}` : 'Message'}
                          className="min-w-0 flex-1 bg-transparent py-2 text-[15px] outline-none"
                        />
                        <input ref={fileInputRef} type="file" className="hidden" onChange={handleAttachFile} />
                        <button type="button" onClick={() => fileInputRef.current?.click()} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[#54656f] dark:text-[#aebac1]" aria-label="Attach file">
                          <Paperclip className="h-5 w-5" />
                        </button>
                      </div>
                      {draft.trim() ? (
                        <button type="submit" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#00a884] text-[#0b141a]" aria-label="Send message">
                          <Send className="h-5 w-5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void toggleRecording()}
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${recording ? 'bg-[#d93848] text-white' : 'bg-[#00a884] text-[#0b141a]'}`}
                          aria-label={recording ? 'Stop recording' : 'Record voice note'}
                        >
                          <Mic className="h-5 w-5" />
                        </button>
                      )}
                    </form>
                  </div>
                </>
              )}
            </section>
          </>
        )}

        {/* ---------------- UPDATES TAB (Status + Feed) ---------------- */}
        {tab === 'updates' && (
          <div className="flex min-h-0 flex-1 flex-col bg-white dark:bg-[#0b141a]">
            <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#e9edef] px-4 dark:border-[#202c33]">
              <h1 className="text-[22px] font-bold tracking-tight">Updates</h1>
              <button type="button" onClick={() => setShowStatusComposer((s) => !s)} className="inline-flex items-center gap-1.5 rounded-full bg-[#00a884] px-3.5 py-1.5 text-xs font-semibold text-[#0b141a]">
                <Plus className="h-4 w-4" /> Add status
              </button>
            </header>
            <div className="flex gap-2 border-b border-[#e9edef] px-4 py-2 dark:border-[#202c33]">
              {(['status', 'feed'] as const).map((sub) => (
                <button
                  key={sub}
                  type="button"
                  onClick={() => setUpdatesSubTab(sub)}
                  className={`rounded-full px-4 py-1 text-xs font-semibold capitalize ${updatesSubTab === sub ? 'bg-[#008069] text-white dark:bg-[#103529] dark:text-[#00e5a0]' : 'text-[#667781] dark:text-[#8696a0]'}`}
                >
                  {sub === 'status' ? '24h Status' : 'Posts'}
                </button>
              ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-24">
              <div className="mx-auto max-w-2xl space-y-4">
                {updatesSubTab === 'status' ? (
                  <>
                    {showStatusComposer && (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!statusDraft.trim() || !currentUser) return;
                          try {
                            await postStatusToFirestore(currentUser, statusDraft.trim(), statusBg);
                            setStatusDraft('');
                            setShowStatusComposer(false);
                          } catch (err) {
                            showToast(friendlyFirebaseError(err));
                          }
                        }}
                        className="space-y-3 rounded-2xl border border-[#e2e8f0] p-4 dark:border-[#202c33] dark:bg-[#111b21]"
                      >
                        <textarea value={statusDraft} onChange={(e) => setStatusDraft(e.target.value)} rows={3} placeholder="Share a 24-hour status…" className="w-full rounded-xl p-3 text-sm text-white outline-none" style={{ backgroundColor: statusBg }} />
                        <div className="flex items-center justify-between">
                          <div className="flex gap-1.5">
                            {STATUS_PALETTE.map((col) => (
                              <button key={col} type="button" onClick={() => setStatusBg(col)} className={`h-6 w-6 rounded-full ${statusBg === col ? 'ring-2 ring-white' : ''}`} style={{ backgroundColor: col }} />
                            ))}
                          </div>
                          <button type="submit" className="rounded-xl bg-[#00a884] px-4 py-1.5 text-xs font-semibold text-[#0b141a]">Post status</button>
                        </div>
                      </form>
                    )}
                    {statuses.length === 0 ? (
                      <div className="py-16 text-center text-sm text-[#667781] dark:text-[#8696a0]">No status updates right now.</div>
                    ) : (
                      statuses.map((st) => (
                        <button key={st.id} type="button" onClick={() => setViewingStatus(st)} className="flex w-full items-center gap-3.5 rounded-2xl border border-[#e9edef] p-3 text-left dark:border-[#202c33] dark:bg-[#111b21]">
                          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full ring-2 ring-[#00a884] text-sm font-bold text-white" style={{ backgroundColor: st.bg }}>
                            {(st.userName[0] || 'D').toUpperCase()}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-semibold">{st.userName}</div>
                            <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">{st.text}</div>
                          </div>
                        </button>
                      ))
                    )}
                  </>
                ) : (
                  <>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!postDraft.trim() || !currentUser) return;
                        try {
                          await createPostToFirestore(currentUser, postDraft.trim());
                          setPostDraft('');
                        } catch (err) {
                          showToast(friendlyFirebaseError(err));
                        }
                      }}
                      className="space-y-2.5 rounded-2xl border border-[#e9edef] p-4 dark:border-[#202c33] dark:bg-[#111b21]"
                    >
                      <textarea value={postDraft} onChange={(e) => setPostDraft(e.target.value)} rows={2} placeholder="Write an update for Dostify…" className="w-full resize-none bg-transparent text-sm outline-none" />
                      <div className="flex justify-end">
                        <button type="submit" className="rounded-xl bg-[#00a884] px-4 py-1.5 text-xs font-semibold text-[#0b141a]">Post</button>
                      </div>
                    </form>
                    {posts.length === 0 ? (
                      <div className="py-14 text-center text-sm text-[#667781] dark:text-[#8696a0]">No posts yet.</div>
                    ) : (
                      posts.map((p) => {
                        const liked = p.likes.includes(currentUser.id);
                        return (
                          <div key={p.id} className="rounded-2xl border border-[#e9edef] p-4 dark:border-[#202c33] dark:bg-[#111b21]">
                            <div className="text-sm font-semibold">{p.userName} <span className="font-normal text-[#667781]">@{p.username}</span></div>
                            <p className="mt-2 whitespace-pre-wrap text-sm">{p.text}</p>
                            <button
                              type="button"
                              onClick={async () => {
                                if (!fbUid) return;
                                await togglePostLike(p.id, fbUid, liked).catch((err) => showToast(friendlyFirebaseError(err)));
                              }}
                              className={`mt-3 inline-flex items-center gap-1.5 text-xs font-semibold ${liked ? 'text-[#d93848]' : 'text-[#667781]'}`}
                            >
                              <Heart className={`h-4 w-4 ${liked ? 'fill-current' : ''}`} /> {p.likes.length}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ---------------- COMMUNITIES TAB ---------------- */}
        {tab === 'communities' && (
          <div className="flex min-h-0 flex-1 flex-col bg-white dark:bg-[#0b141a]">
            <header className="flex h-14 shrink-0 items-center justify-between border-b border-[#e9edef] px-4 dark:border-[#202c33]">
              <h1 className="text-[22px] font-bold tracking-tight">Communities</h1>
              <button type="button" onClick={() => setShowNewCommunityModal(true)} className="inline-flex items-center gap-1.5 rounded-full bg-[#00a884] px-3.5 py-1.5 text-xs font-semibold text-[#0b141a]">
                <Plus className="h-4 w-4" /> New
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-24">
              <div className="mx-auto max-w-2xl space-y-3">
                {communities.length === 0 ? (
                  <div className="py-16 text-center">
                    <Users className="mx-auto h-11 w-11 text-[#00a884]/60" />
                    <div className="mt-3 font-semibold">Stay connected with a community</div>
                    <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">Bring related groups and announcements together in one place.</p>
                    <button type="button" onClick={() => setShowNewCommunityModal(true)} className="mt-4 rounded-full bg-[#008069] px-5 py-2 text-xs font-semibold text-white">Start your community</button>
                  </div>
                ) : (
                  communities.map((com) => {
                    const joined = com.members.includes(currentUser.id);
                    return (
                      <div key={com.id} className="flex items-center justify-between gap-3 rounded-2xl border border-[#e9edef] p-4 dark:border-[#202c33] dark:bg-[#111b21]">
                        <div className="min-w-0">
                          <div className="truncate font-semibold">{com.name}</div>
                          <div className="mt-0.5 text-xs text-[#667781] dark:text-[#8696a0]">{com.description || `By ${com.createdByName}`} · {com.members.length} members</div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!fbUid) return;
                            await toggleCommunityMember(com.id, fbUid, joined).catch((err) => showToast(friendlyFirebaseError(err)));
                          }}
                          className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ${joined ? 'bg-[#103529] text-[#00e5a0]' : 'bg-[#00a884] text-[#0b141a]'}`}
                        >
                          {joined ? 'Joined' : 'Join'}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {/* ---------------- CALLS TAB (Matches WhatsApp dark screenshot — NO keypad!) ---------------- */}
        {tab === 'calls' && (
          <div className="relative flex min-h-0 flex-1 flex-col bg-white dark:bg-[#0b141a]">
            <header className="flex h-14 shrink-0 items-center justify-between px-4">
              <h1 className="text-[22px] font-bold tracking-tight">Calls</h1>
              <button type="button" onClick={() => openSettingsSection('notifications')} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10" aria-label="Call notification settings">
                <Bell className="h-5 w-5" />
              </button>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-28">
              <div className="mx-auto max-w-2xl">
                {/* Circular Quick Action Row (NO phone keypad!) */}
                <div className="grid grid-cols-4 gap-3 py-3 text-center">
                  {[
                    { label: 'Call', icon: <PhoneCall className="h-5 w-5" />, onClick: () => setShowNewChatModal(true) },
                    { label: 'Schedule', icon: <Calendar className="h-5 w-5" />, onClick: () => setShowScheduleCallModal(true) },
                    { label: 'Join Room', icon: <Video className="h-5 w-5" />, onClick: () => setShowJoinRoomModal(true) },
                    { label: 'Favorites', icon: <Heart className="h-5 w-5" />, onClick: () => openSettingsSection('lists') },
                  ].map((act) => (
                    <button key={act.label} type="button" onClick={act.onClick} className="flex flex-col items-center gap-1.5">
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f0f2f5] text-[#111b21] transition hover:bg-[#e2e8f0] dark:bg-[#202c33] dark:text-[#e9edef] dark:hover:bg-[#2a3942]">
                        {act.icon}
                      </span>
                      <span className="text-xs font-medium text-[#54656f] dark:text-[#aebac1]">{act.label}</span>
                    </button>
                  ))}
                </div>

                {scheduledCalls.length > 0 && (
                  <div className="mt-4">
                    <h2 className="mb-2 text-sm font-bold">Upcoming scheduled calls</h2>
                    <div className="space-y-2">
                      {scheduledCalls.map((sc) => (
                        <div key={sc.id} className="flex items-center justify-between gap-3 rounded-2xl border border-[#e9edef] p-3.5 dark:border-[#202c33] dark:bg-[#111b21]">
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{sc.title}</div>
                            <div className="text-xs text-[#667781] dark:text-[#8696a0]">{sc.scheduledFor} · {sc.kind}</div>
                          </div>
                          <button type="button" onClick={() => void startOutgoingCall(sc.kind, sc.roomId, sc.title)} className="rounded-full bg-[#00a884] px-3.5 py-1.5 text-xs font-semibold text-[#0b141a]">
                            Join
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <h2 className="mt-5 mb-2 text-[17px] font-bold">Recent</h2>
                {callLogs.length === 0 ? (
                  <div className="py-12 text-center text-sm text-[#667781] dark:text-[#8696a0]">
                    No recent calls yet. Start an audio or video call from any chat.
                  </div>
                ) : (
                  <div className="divide-y divide-[#e9edef]/60 dark:divide-[#182229]">
                    {callLogs.map((log) => {
                      const missed = log.direction === 'missed';
                      return (
                        <div key={log.id} className="flex items-center justify-between gap-3 py-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <AvatarCircle name={log.peerName} hue={log.peerName.length * 37} size={46} />
                            <div className="min-w-0">
                              <div className={`truncate text-[16px] font-medium ${missed ? 'text-[#f15c6d]' : ''}`}>{log.peerName}</div>
                              <div className="flex items-center gap-1.5 text-xs text-[#667781] dark:text-[#8696a0]">
                                {log.direction === 'missed' ? (
                                  <PhoneMissed className="h-3.5 w-3.5 text-[#f15c6d]" />
                                ) : log.direction === 'in' ? (
                                  <PhoneIncoming className="h-3.5 w-3.5 text-[#00a884]" />
                                ) : (
                                  <PhoneOutgoing className="h-3.5 w-3.5 text-[#00a884]" />
                                )}
                                <span>{log.time}{log.durationSec > 0 ? ` · ${formatDuration(log.durationSec)}` : ''}</span>
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void startOutgoingCall(log.kind, log.roomId, log.peerName)}
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10"
                            aria-label={`Call ${log.peerName}`}
                          >
                            {log.kind === 'video' ? <Video className="h-5 w-5" /> : <Phone className="h-5 w-5" />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowNewChatModal(true)}
              className="fixed right-5 bottom-[84px] z-20 flex h-14 w-14 items-center justify-center rounded-2xl bg-[#00a884] text-[#0b141a] shadow-xl md:bottom-6"
              aria-label="New call"
            >
              <PhoneCall className="h-6 w-6" />
            </button>
          </div>
        )}

        {/* ---------------- SETTINGS TAB ---------------- */}
        {tab === 'settings' && (
          <SettingsView
            currentUser={currentUser}
            dark={dark}
            onToggleDark={() => setDark((d) => !d)}
            settings={settings}
            onUpdateSettings={updateSettings}
            section={settingsSection}
            onSectionChange={setSettingsSection}
            onBackToChats={() => setTab('chats')}
            onSaveProfile={saveProfileRequest}
            onUploadAvatar={handleUploadAvatar}
            onRemoveAvatar={handleRemoveAvatar}
            onSignOut={() => void handleSignOut()}
            chats={chats}
            directoryUsers={friends}
            devices={devices}
            pushCount={pushCount}
            pushPermission={pushPermission}
            onEnablePush={handleEnablePush}
            onTestPush={handleTestPush}
            starred={starred}
            onUnstar={async (msgId) => {
              if (!fbUid) return;
              await removeStarredFromFirestore(fbUid, msgId).catch((err) => showToast(friendlyFirebaseError(err)));
            }}
            onOpenChatRoom={(roomId) => {
              setActiveId(roomId);
              setTab('chats');
              setMobileChatOpen(true);
            }}
            events={events}
            onCreateEvent={async (title, dateTime, location, notes) => {
              if (!currentUser) return;
              await createEventDoc(currentUser, title, dateTime, location, notes).catch((err) => showToast(friendlyFirebaseError(err)));
            }}
            onToggleRsvp={async (id) => {
              if (!fbUid) return;
              const ev = events.find((e) => e.id === id);
              await toggleEventRsvpDoc(id, fbUid, Boolean(ev?.goingIds.includes(fbUid))).catch((err) => showToast(friendlyFirebaseError(err)));
            }}
            onDeleteEvent={async (id) => {
              await deleteEventDoc(id).catch((err) => showToast(friendlyFirebaseError(err)));
            }}
            broadcasts={broadcasts}
            onCreateBroadcast={async (name, recipientIds) => {
              if (!fbUid) return;
              await createBroadcastDoc(fbUid, name, recipientIds).catch((err) => showToast(friendlyFirebaseError(err)));
            }}
            onSendBroadcast={async (id, text) => {
              await updateBroadcastSentDoc(id, text).catch((err) => showToast(friendlyFirebaseError(err)));
              showToast('Broadcast saved.');
            }}
            onDeleteBroadcast={async (id) => {
              await deleteBroadcastDoc(id).catch((err) => showToast(friendlyFirebaseError(err)));
            }}
            isInstallable={isInstallable}
            isInstalled={isInstalled}
            isIOS={isIOS}
            onInstallApp={handleInstallClick}
            onCheckUpdate={async () => {
              const status = await checkForAppUpdate();
              showToast(status === 'updated' ? 'Update installed! Reload to apply.' : status === 'latest' ? 'You are on the latest version.' : 'Updates ready when online.');
            }}
            onShareInvite={() => copyInviteLink()}
            onShowToast={showToast}
          />
        )}
      </div>

      {/* Exact 4-Tab WhatsApp Mobile Bottom Nav */}
      {showMobileBottomNav && (
        <nav className="grid shrink-0 grid-cols-4 border-t border-[#e9edef] bg-white pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden dark:border-[#202c33] dark:bg-[#0b141a]">
          {[
            { id: 'chats' as Tab, label: 'Chats', icon: <MessageCircle className="h-5 w-5" />, badge: totalUnread },
            { id: 'updates' as Tab, label: 'Updates', icon: <CircleDashed className="h-5 w-5" />, badge: 0 },
            { id: 'communities' as Tab, label: 'Communities', icon: <Users className="h-5 w-5" />, badge: 0 },
            { id: 'calls' as Tab, label: 'Calls', icon: <Phone className="h-5 w-5" />, badge: 0 },
          ].map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setMobileChatOpen(false);
                }}
                className="flex flex-col items-center justify-center gap-0.5 py-1"
              >
                <span className={`relative flex h-8 w-14 items-center justify-center rounded-full transition ${active ? 'bg-[#d9fdd3] text-[#008069] dark:bg-[#103529] dark:text-[#d9fdd3]' : 'text-[#54656f] dark:text-[#aebac1]'}`}>
                  {item.icon}
                  {item.badge > 0 && (
                    <span className="absolute -top-0.5 right-1.5 min-w-[18px] rounded-full bg-[#00a884] px-1 text-center text-[10px] font-bold text-[#0b141a]">
                      {item.badge}
                    </span>
                  )}
                </span>
                <span className={`text-[11px] ${active ? 'font-bold text-[#111b21] dark:text-[#e9edef]' : 'font-medium text-[#54656f] dark:text-[#aebac1]'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </nav>
      )}

      {/* ---------------- Modals ---------------- */}
      {showNewChatModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="flex max-h-[88dvh] w-full max-w-md flex-col rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#111b21]">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">Find User &amp; Requests</h3>
              <button type="button" onClick={() => setShowNewChatModal(false)} aria-label="Close"><X className="h-5 w-5" /></button>
            </div>
            <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
              No suggestions shown. Enter an exact @username to send a request (Instagram style).
            </p>
            <form onSubmit={handleExactUserSearch} className="mt-3 flex gap-2">
              <input
                value={exactLookupQuery}
                onChange={(e) => {
                  setExactLookupQuery(e.target.value);
                  setExactLookupError('');
                  setExactLookupAttempted(false);
                }}
                placeholder="Exact @username / User ID"
                className="min-w-0 flex-1 rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]"
                autoFocus
              />
              <button
                type="submit"
                disabled={exactLookupBusy}
                className="shrink-0 rounded-xl bg-[#008069] px-4 py-2 text-xs font-semibold text-white hover:bg-[#016c58] disabled:opacity-60"
              >
                {exactLookupBusy ? '…' : 'Search'}
              </button>
            </form>
            {exactLookupError && (
              <div className="mt-2 rounded-lg bg-red-500/10 px-3 py-1.5 text-xs text-red-500">{exactLookupError}</div>
            )}
            {requestsError && requestsError !== exactLookupError && (
              <div className="mt-2 rounded-lg bg-red-500/10 px-3 py-1.5 text-xs text-red-500">{requestsError}</div>
            )}

            <div className="mt-3 flex-1 space-y-4 overflow-y-auto pr-0.5">
              {/* Exact Lookup Result Card */}
              {exactLookupAttempted && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-[#667781] uppercase dark:text-[#8696a0]">Result</div>
                  {!exactLookupResult ? (
                    <div className="rounded-xl border border-[#e9edef] px-3.5 py-3 text-center text-xs text-[#667781] dark:border-[#202c33] dark:text-[#8696a0]">
                      No user found with exact ID @{exactLookupQuery.trim().toLowerCase().replace(/^@/, '')}.
                    </div>
                  ) : (() => {
                    const u = exactLookupResult;
                    const isFriend = friends.some((f) => f.id === u.id);
                    const isOut = outgoingRequests.some((r) => r.to === u.id);
                    const isIn = incomingRequests.some((r) => r.from === u.id);
                    const isBusy =
                      requestBusyId === `send:${u.id}` ||
                      requestBusyId === `accept:${u.id}` ||
                      requestBusyId === `cancel:${u.id}`;
                    return (
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-[#00a884]/35 bg-[#e7f6f2]/50 p-3 dark:bg-[#103529]/35">
                        <div className="flex min-w-0 items-center gap-3">
                          <AvatarCircle name={u.name} hue={u.avatarHue} photoUrl={u.photoUrl} size={44} online={u.online} />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold">{u.name}</div>
                            <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">@{u.username}</div>
                          </div>
                        </div>
                        {isFriend ? (
                          <button type="button" onClick={() => void openDirectWithUser(u)} className="shrink-0 rounded-full bg-[#008069] px-3.5 py-1.5 text-xs font-semibold text-white">
                            Message
                          </button>
                        ) : isIn ? (
                          <button type="button" disabled={isBusy} onClick={() => void handleAcceptFriendRequest(u.id, `@${u.username}`)} className="shrink-0 rounded-full bg-[#00a884] px-3.5 py-1.5 text-xs font-semibold text-[#0b141a] disabled:opacity-60">
                            {requestBusyId === `accept:${u.id}` ? '…' : 'Accept'}
                          </button>
                        ) : isOut ? (
                          <button type="button" disabled={isBusy} onClick={() => void handleCancelFriendRequest(u.id)} className="shrink-0 rounded-full border border-[#d1d7db] px-3.5 py-1.5 text-xs font-semibold disabled:opacity-60 dark:border-[#2a3942]">
                            {requestBusyId === `cancel:${u.id}` ? '…' : 'Requested'}
                          </button>
                        ) : (
                          <button type="button" disabled={isBusy} onClick={() => void handleSendFriendRequest(u)} className="shrink-0 rounded-full bg-[#008069] px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-60">
                            {requestBusyId === `send:${u.id}` ? 'Sending…' : 'Send Request'}
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Incoming Requests */}
              {incomingRequests.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-[#008069] uppercase dark:text-[#00a884]">
                    Incoming requests ({incomingRequests.length})
                  </div>
                  <div className="space-y-1.5">
                    {incomingRequests.map((req) => (
                      <div key={req.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#e9edef] px-3 py-2 dark:border-[#202c33]">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <AvatarCircle name={req.user.name} hue={req.user.avatarHue} photoUrl={req.user.photoUrl} size={38} />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold">{req.user.name}</div>
                            <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">@{req.user.username}</div>
                          </div>
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          <button type="button" disabled={requestBusyId === `accept:${req.from}` || requestBusyId === `decline:${req.from}`} onClick={() => void handleAcceptFriendRequest(req.from, `@${req.user.username}`)} className="rounded-full bg-[#008069] px-3 py-1 text-xs font-semibold text-white disabled:opacity-60">
                            {requestBusyId === `accept:${req.from}` ? '…' : 'Accept'}
                          </button>
                          <button type="button" disabled={requestBusyId === `accept:${req.from}` || requestBusyId === `decline:${req.from}`} onClick={() => void handleDeclineFriendRequest(req.from)} className="rounded-full border border-[#d1d7db] px-2.5 py-1 text-xs disabled:opacity-60 dark:border-[#2a3942]">
                            {requestBusyId === `decline:${req.from}` ? '…' : 'Decline'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Outgoing Pending */}
              {outgoingRequests.length > 0 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-[#667781] uppercase dark:text-[#8696a0]">
                    Sent requests ({outgoingRequests.length})
                  </div>
                  <div className="space-y-1.5">
                    {outgoingRequests.map((req) => (
                      <div key={req.id} className="flex items-center justify-between gap-2 rounded-xl border border-[#e9edef] px-3 py-2 dark:border-[#202c33]">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <AvatarCircle name={req.user.name} hue={req.user.avatarHue} photoUrl={req.user.photoUrl} size={36} />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{req.user.name}</div>
                            <div className="truncate text-xs text-[#667781]">@{req.user.username}</div>
                          </div>
                        </div>
                        <button type="button" disabled={requestBusyId === `cancel:${req.to}`} onClick={() => void handleCancelFriendRequest(req.to)} className="shrink-0 rounded-full border border-[#d1d7db] px-3 py-1 text-xs disabled:opacity-60 dark:border-[#2a3942]">
                          {requestBusyId === `cancel:${req.to}` ? '…' : 'Cancel'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Accepted Friends */}
              <div>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-[#667781] uppercase dark:text-[#8696a0]">
                  Your friends ({friends.length})
                </div>
                {friends.length === 0 ? (
                  <div className="py-5 text-center text-xs text-[#667781] dark:text-[#8696a0]">
                    Search your friend&apos;s exact @username above to send a request.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {friends.map((u) => (
                      <div key={u.id} className="flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 hover:bg-[#f0f2f5] dark:hover:bg-[#202c33]">
                        <button type="button" onClick={() => void openDirectWithUser(u)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                          <AvatarCircle name={u.name} hue={u.avatarHue} photoUrl={u.photoUrl} size={38} online={u.online} />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold">{u.name}</div>
                            <div className="truncate text-xs text-[#667781]">@{u.username}</div>
                          </div>
                        </button>
                        <button type="button" onClick={() => void openDirectWithUser(u)} className="rounded-full bg-[#008069]/15 px-3 py-1 text-xs font-semibold text-[#008069] dark:text-[#00a884]">
                          Message
                        </button>
                        <button type="button" disabled={requestBusyId === `remove:${u.id}`} onClick={() => void handleRemoveFriend(u.id, `@${u.username}`)} className="p-1 text-[#667781] hover:text-red-500 disabled:opacity-50" aria-label="Remove friend">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-3 flex gap-2 border-t border-[#e9edef] pt-3 dark:border-[#202c33]">
              <button type="button" onClick={() => { setShowNewChatModal(false); setShowNewGroupModal(true); }} className="flex-1 rounded-xl bg-[#f0f2f5] py-2 text-xs font-semibold dark:bg-[#202c33]">New group</button>
              <button type="button" onClick={() => void copyInviteLink()} className="flex-1 rounded-xl bg-[#008069] py-2 text-xs font-semibold text-white">Copy invite link</button>
            </div>
          </div>
        </div>
      )}

      {showNewGroupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={createGroupChat} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#111b21]">
            <div className="flex items-center justify-between"><h3 className="text-lg font-bold">New group</h3><button type="button" onClick={() => setShowNewGroupModal(false)}><X className="h-5 w-5" /></button></div>
            <input required value={groupNameInput} onChange={(e) => setGroupNameInput(e.target.value)} placeholder="Group name" className="w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm dark:border-[#2a3942]" />
            <div className="max-h-40 space-y-1 overflow-y-auto">
              {friends.length === 0 ? (
                <div className="py-4 text-center text-xs text-[#667781]">Add friends first using exact @username search.</div>
              ) : (
                friends.map((u) => {
                  const picked = selectedGroupMembers.includes(u.id);
                  return (
                    <button key={u.id} type="button" onClick={() => setSelectedGroupMembers((p) => (picked ? p.filter((x) => x !== u.id) : [...p, u.id]))} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm ${picked ? 'bg-[#00a884]/15 font-semibold' : ''}`}>
                      <span className="flex items-center gap-2">
                        <UserCheck className="h-4 w-4 text-[#00a884]" />
                        {u.name} (@{u.username})
                      </span>
                      {picked && <Check className="h-4 w-4 text-[#00a884]" />}
                    </button>
                  );
                })
              )}
            </div>
            <button type="submit" className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white">Create group</button>
          </form>
        </div>
      )}

      {showNewCommunityModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={createCommunity} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#111b21]">
            <div className="flex items-center justify-between"><h3 className="text-lg font-bold">New community</h3><button type="button" onClick={() => setShowNewCommunityModal(false)}><X className="h-5 w-5" /></button></div>
            <input required value={communityNameInput} onChange={(e) => setCommunityNameInput(e.target.value)} placeholder="Community name" className="w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm dark:border-[#2a3942]" />
            <textarea value={communityDescInput} onChange={(e) => setCommunityDescInput(e.target.value)} rows={2} placeholder="Description (optional)" className="w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm dark:border-[#2a3942]" />
            <button type="submit" className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white">Create community</button>
          </form>
        </div>
      )}

      {showScheduleCallModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={handleScheduleCall} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#111b21]">
            <div className="flex items-center justify-between"><h3 className="text-lg font-bold">Schedule call</h3><button type="button" onClick={() => setShowScheduleCallModal(false)}><X className="h-5 w-5" /></button></div>
            <input required value={schedTitle} onChange={(e) => setSchedTitle(e.target.value)} placeholder="Call title" className="w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm dark:border-[#2a3942]" />
            <input required type="datetime-local" value={schedWhen} onChange={(e) => setSchedWhen(e.target.value)} className="w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm dark:border-[#2a3942]" />
            <div className="flex gap-2">
              {(['video', 'audio'] as const).map((k) => (
                <button key={k} type="button" onClick={() => setSchedKind(k)} className={`flex-1 rounded-xl py-2 text-xs font-semibold capitalize ${schedKind === k ? 'bg-[#00a884] text-[#0b141a]' : 'bg-[#f0f2f5] dark:bg-[#202c33]'}`}>
                  {k} call
                </button>
              ))}
            </div>
            <button type="submit" className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white">Schedule</button>
          </form>
        </div>
      )}

      {showJoinRoomModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form onSubmit={joinRoomSubmit} className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#111b21]">
            <div className="flex items-center justify-between"><h3 className="text-lg font-bold">Join call room</h3><button type="button" onClick={() => setShowJoinRoomModal(false)}><X className="h-5 w-5" /></button></div>
            <input required value={customRoomInput} onChange={(e) => setCustomRoomInput(e.target.value)} placeholder="e.g. study-group" className="w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm dark:border-[#2a3942]" />
            <button type="submit" className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white">Join room</button>
          </form>
        </div>
      )}

      {showIOSInstallModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl dark:bg-[#111b21]">
            <h3 className="text-lg font-bold">Install Dostify on iPhone</h3>
            <p className="mt-2 text-sm text-[#54656f] dark:text-[#aebac1]">
              1. Tap the <strong>Share</strong> icon in Safari.<br />
              2. Scroll down and tap <strong>Add to Home Screen</strong>.
            </p>
            <button type="button" onClick={() => setShowIOSInstallModal(false)} className="mt-4 w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white">Got it</button>
          </div>
        </div>
      )}

      {viewingStatus && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-white" style={{ backgroundColor: viewingStatus.bg }}>
          <button type="button" onClick={() => setViewingStatus(null)} className="absolute top-5 right-5 rounded-full bg-black/30 p-2"><X className="h-6 w-6" /></button>
          <div className="mb-3 text-sm font-semibold opacity-90">{viewingStatus.userName}</div>
          <p className="max-w-lg text-center text-2xl font-bold">{viewingStatus.text}</p>
        </div>
      )}

      {lightboxUrl && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4" onClick={() => setLightboxUrl(null)}>
          <img src={lightboxUrl} alt="Preview" className="max-h-[90vh] max-w-[95vw] rounded-xl object-contain" />
        </div>
      )}

      {incomingCall && !activeCall && (
        <IncomingCallCard callerName={incomingCall.fromName} kind={incomingCall.kind} onAccept={() => void acceptIncomingCall()} onDecline={declineIncomingCall} />
      )}

      {activeCall && (
        <CallOverlay
          call={activeCall}
          localStream={localStream}
          remoteStream={remoteStream}
          connectionState={connState}
          notice={callNotice}
          seconds={callSeconds}
          inviteUrl={inviteUrl}
          onToggleMic={(en) => {
            rtcRef.current?.setMicEnabled(en);
            lkRef.current?.setMicEnabled(en);
          }}
          onToggleCam={(en) => {
            rtcRef.current?.setCameraEnabled(en);
            lkRef.current?.setCameraEnabled(en);
          }}
          onFlipCam={() => {
            void rtcRef.current?.flipCamera();
            void lkRef.current?.flipCamera();
          }}
          onToggleScreen={async (en) => {
            if (lkRef.current) return lkRef.current.toggleScreenShare(en);
            if (rtcRef.current) return rtcRef.current.toggleScreenShare(en);
            return false;
          }}
          onHangup={hangupActiveCall}
        />
      )}

      {!isOnline && (
        <div className="fixed bottom-20 left-4 z-40 flex items-center gap-2 rounded-full bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-white shadow-lg md:bottom-4">
          <WifiOff className="h-3.5 w-3.5" /> Offline mode
        </div>
      )}

      {toastMsg && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#111b21] px-4 py-2 text-xs font-semibold text-white shadow-xl md:bottom-6 dark:bg-[#233138]">
          {toastMsg}
        </div>
      )}
    </div>
  );
}
