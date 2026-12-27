import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell, BellOff, Calendar, Camera, Check, CheckCheck, ChevronLeft,
  CircleDashed, Copy, Download, Edit3, Heart, Image as ImageIcon, Lock,
  MessageCircle, MessageSquarePlus, Mic, Moon, MoreVertical, Paperclip, Pause,
  Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, Pin, Play, Plus,
  Reply, Search, Send, Settings, Smile, Star, Sun, Trash2, UserPlus, Users,
  Video, WifiOff, X,
} from 'lucide-react';
import { CallOverlay, IncomingCallCard } from './components/CallOverlay';
import { SettingsView } from './components/SettingsView';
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
  size = 44,
  online = false,
}: {
  name: string;
  hue: number;
  size?: number;
  online?: boolean;
}) {
  const initial = (name.trim()[0] || '?').toUpperCase();
  const bg = AVATAR_SWATCHES[Math.abs(Math.round(hue)) % AVATAR_SWATCHES.length];
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        className="flex h-full w-full items-center justify-center rounded-full font-semibold text-white select-none"
        style={{ fontSize: Math.round(size * 0.4), backgroundColor: bg }}
      >
        {initial}
      </span>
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

export default function App() {
  const urlParams = useMemo(() => getUrlParams(), []);
  const [dark, setDark] = useState(true);
  const [tab, setTab] = useState<Tab>(urlParams.tab || 'chats');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('root');
  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  // Auth state (Bearer token kept strictly in React memory)
  const [authToken, setAuthToken] = useState('');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  // Brevo Gmail 6-digit OTP state
  const [otpStep, setOtpStep] = useState<'email' | 'otp'>('email');
  const [emailInput, setEmailInput] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authInfo, setAuthInfo] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  // Onboarding
  const [profileName, setProfileName] = useState('');
  const [profileUsername, setProfileUsername] = useState('');
  const [profileAbout, setProfileAbout] = useState('Hey there! I am using Dostify.');
  const [profileError, setProfileError] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);

  // Push Notifications
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  );
  const [pushCount, setPushCount] = useState(0);
  const [devices, setDevices] = useState<DeviceSession[]>([]);

  // Settings
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);

  // Real data stores (zero dummy data)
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

  // Menus & Modals
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [showChatMenu, setShowChatMenu] = useState(false);
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [showNewGroupModal, setShowNewGroupModal] = useState(false);
  const [showNewCommunityModal, setShowNewCommunityModal] = useState(false);
  const [showScheduleCallModal, setShowScheduleCallModal] = useState(false);
  const [showJoinRoomModal, setShowJoinRoomModal] = useState(false);
  const [showIOSInstallModal, setShowIOSInstallModal] = useState(false);
  const [directoryQuery, setDirectoryQuery] = useState('');
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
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

  // Loaders
  const loadChats = useCallback(async () => {
    if (!authToken) return;
    try {
      const r = await apiFetch('/api/chats');
      if (!r.ok) return;
      const data = (await r.json()) as {
        chats?: Array<{
          id: string;
          type: 'direct' | 'group';
          name: string;
          username?: string;
          otherUserId?: string;
          online?: boolean;
          lastSeen?: number;
          memberCount?: number;
          members?: string[];
          lastMessage?: string;
          lastTime?: string;
          avatarHue?: number;
        }>;
      };
      if (!Array.isArray(data.chats)) return;
      setChats((prev) => {
        const prevMap = new Map(prev.map((c) => [c.id, c]));
        return data.chats!.map((c) => {
          const existing = prevMap.get(c.id);
          return {
            id: c.id,
            type: c.type,
            name: c.name,
            username: c.username,
            otherUserId: c.otherUserId,
            online: c.online,
            lastSeen: c.lastSeen,
            memberCount: c.memberCount,
            members: c.members,
            unread: existing?.unread || 0,
            lastMessage: c.lastMessage || existing?.lastMessage || '',
            lastTime: c.lastTime || existing?.lastTime || '',
            hue: c.avatarHue ?? 1,
            messages: existing?.messages || [],
          };
        });
      });
    } catch {
      // Transient
    }
  }, [authToken, apiFetch]);

  const loadDirectory = useCallback(async (q = '') => {
    if (!authToken) return;
    try {
      const r = await apiFetch(`/api/users/search?q=${encodeURIComponent(q)}`);
      if (!r.ok) return;
      const d = (await r.json()) as { users?: DirectoryUser[] };
      if (Array.isArray(d.users)) setDirectoryUsers(d.users);
    } catch {
      // Ignore
    }
  }, [authToken, apiFetch]);

  const loadCalls = useCallback(async () => {
    try {
      const r = await apiFetch('/api/calls');
      if (r.ok) {
        const d = (await r.json()) as { calls?: CallLogEntry[] };
        if (Array.isArray(d.calls)) setCallLogs(d.calls);
      }
      if (authToken) {
        const sr = await apiFetch('/api/scheduled-calls');
        if (sr.ok) {
          const sd = (await sr.json()) as { scheduledCalls?: ScheduledCallItem[] };
          if (Array.isArray(sd.scheduledCalls)) setScheduledCalls(sd.scheduledCalls);
        }
      }
    } catch {
      // Ignore
    }
  }, [apiFetch, authToken]);

  const loadUpdates = useCallback(async () => {
    try {
      const [sRes, pRes] = await Promise.all([apiFetch('/api/statuses'), apiFetch('/api/posts')]);
      if (sRes.ok) {
        const sd = (await sRes.json()) as { statuses?: StatusItem[] };
        if (Array.isArray(sd.statuses)) setStatuses(sd.statuses);
      }
      if (pRes.ok) {
        const pd = (await pRes.json()) as { posts?: FeedPost[] };
        if (Array.isArray(pd.posts)) setPosts(pd.posts);
      }
    } catch {
      // Ignore
    }
  }, [apiFetch]);

  const loadExtras = useCallback(async () => {
    if (!authToken) return;
    try {
      const [cRes, eRes, bRes, stRes, setRes, devRes] = await Promise.all([
        apiFetch('/api/communities'),
        apiFetch('/api/events'),
        apiFetch('/api/broadcasts'),
        apiFetch('/api/starred'),
        apiFetch('/api/settings'),
        apiFetch('/api/devices'),
      ]);
      if (cRes.ok) setCommunities(((await cRes.json()) as { communities?: CommunityItem[] }).communities || []);
      if (eRes.ok) setEvents(((await eRes.json()) as { events?: EventItem[] }).events || []);
      if (bRes.ok) setBroadcasts(((await bRes.json()) as { broadcasts?: BroadcastItem[] }).broadcasts || []);
      if (stRes.ok) setStarred(((await stRes.json()) as { items?: StarredItem[] }).items || []);
      if (setRes.ok) {
        const sd = (await setRes.json()) as { settings?: UserSettings };
        if (sd.settings) setSettings(sd.settings);
      }
      if (devRes.ok) {
        const dd = (await devRes.json()) as { devices?: DeviceSession[]; pushCount?: number };
        setDevices(dd.devices || []);
        setPushCount(dd.pushCount || 0);
      }
    } catch {
      // Ignore
    }
  }, [authToken, apiFetch]);

  useEffect(() => {
    if (!currentUser || needsOnboarding) return;
    void loadChats();
    void loadDirectory('');
    void loadCalls();
    void loadUpdates();
    void loadExtras();

    // Auto-subscribe if user already granted Notification permission
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted' && authToken) {
      void enableBackgroundPush(authToken).then(() => void loadExtras());
    }

    if (urlParams.room) {
      setChats((prev) =>
        prev.some((c) => c.id === urlParams.room)
          ? prev
          : [
              { id: urlParams.room!, type: 'group', name: urlParams.room!, unread: 0, lastMessage: '', lastTime: '', hue: 0, messages: [] },
              ...prev,
            ],
      );
      setActiveId(urlParams.room);
      setMobileChatOpen(true);
    }
  }, [currentUser, needsOnboarding, authToken, urlParams.room, loadChats, loadDirectory, loadCalls, loadUpdates, loadExtras]);

  const updateSettings = async (patch: Partial<UserSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    try {
      const r = await apiFetch('/api/settings', { method: 'PATCH', body: JSON.stringify(patch) });
      if (r.ok) {
        const d = (await r.json()) as { settings?: UserSettings };
        if (d.settings) setSettings(d.settings);
      }
    } catch {
      showToast('Could not save setting.');
    }
  };

  const handleEnablePush = async () => {
    const res = await enableBackgroundPush(authToken);
    if (typeof window !== 'undefined' && 'Notification' in window) setPushPermission(Notification.permission);
    if (res.ok) {
      showToast('Background call & message alerts enabled.');
      await loadExtras();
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
        error?: string;
        token?: string;
        user?: AuthUser;
        needsOnboarding?: boolean;
      };
      if (!r.ok || !d.token || !d.user) {
        setAuthError(d.error || 'Invalid verification code.');
        return;
      }
      setAuthToken(d.token);
      setCurrentUser(d.user);
      setProfileName(d.user.name || '');
      setProfileUsername(d.user.username || '');
      setProfileAbout(d.user.about || 'Hey there! I am using Dostify.');
      setNeedsOnboarding(Boolean(d.needsOnboarding));
      setOtpDigits(['', '', '', '', '', '']);
    } catch {
      setAuthError('Verification failed. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const saveProfileRequest = async (name: string, username: string, about: string): Promise<string | null> => {
    try {
      const r = await apiFetch('/api/users/profile', { method: 'POST', body: JSON.stringify({ name, username, about }) });
      const d = (await r.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
      if (!r.ok || !d.user) return d.error || 'Could not save profile.';
      setCurrentUser(d.user);
      setNeedsOnboarding(false);
      return null;
    } catch {
      return 'Network error. Please try again.';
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
    else showToast('Welcome to Dostify!');
  };

  const handleSignOut = () => {
    cleanupCall();
    wsRef.current?.close();
    wsRef.current = null;
    setAuthToken('');
    setCurrentUser(null);
    setNeedsOnboarding(false);
    setChats([]);
    setActiveId('');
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
      try {
        await apiFetch('/api/calls', { method: 'POST', body: JSON.stringify(payload) });
        await loadCalls();
      } catch {
        // Non-fatal
      }
    },
    [apiFetch, loadCalls],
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

  // Room history
  useEffect(() => {
    if (!activeId || !currentUser || needsOnboarding) return;
    let cancelled = false;
    apiFetch(`/api/rooms/${encodeURIComponent(activeId)}/messages`)
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            messages?: Array<{
              id: string;
              senderId: string;
              senderName: string;
              text: string;
              time: string;
              type?: 'text' | 'audio' | 'image' | 'call';
              replyPreview?: string;
              reactions?: Record<string, string[]>;
            }>;
          } | null,
        ) => {
          if (cancelled || !data?.messages) return;
          const mapped: Msg[] = data.messages.map((m) => ({
            id: m.id,
            sender: m.senderId === currentUser.id ? 'me' : 'other',
            senderId: m.senderId,
            senderName: m.senderName,
            text: m.text,
            time: m.time,
            type: m.type || 'text',
            replyPreview: m.replyPreview,
            reactions: m.reactions ? Object.keys(m.reactions) : [],
          }));
          setChats((prev) => prev.map((c) => (c.id === activeId ? { ...c, messages: mapped, unread: 0 } : c)));
        },
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeId, currentUser, needsOnboarding, apiFetch]);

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

  // Messaging + Edit / Delete / React / Star
  const sendMessage = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || !activeChat || !currentUser) return;

    if (editingMsg) {
      const msgId = editingMsg.id;
      setChats((prev) => prev.map((c) => (c.id !== activeChat.id ? c : { ...c, messages: c.messages.map((m) => (m.id === msgId ? { ...m, text, edited: true } : m)) })));
      setDraft('');
      setEditingMsg(null);
      await apiFetch(`/api/rooms/${encodeURIComponent(activeChat.id)}/messages/${encodeURIComponent(msgId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ text }),
      }).catch(() => {});
      return;
    }

    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const id = `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const msg: Msg = {
      id,
      sender: 'me',
      senderId: currentUser.id,
      senderName: currentUser.name || currentUser.username,
      text,
      time: now,
      replyPreview: replyTo?.text,
    };
    setChats((prev) => prev.map((c) => (c.id === activeChat.id ? { ...c, lastMessage: text, lastTime: now, messages: [...c.messages, msg] } : c)));
    sendSignal({ type: 'chat-message', id, text, replyPreview: replyTo?.text || '' });
    sendSignal({ type: 'chat-typing', active: false });
    setDraft('');
    setReplyTo(null);
    setShowEmoji(false);
  };

  const deleteMessage = async (msgId: string) => {
    if (!activeChat) return;
    setChats((prev) => prev.map((c) => (c.id !== activeChat.id ? c : { ...c, messages: c.messages.filter((m) => m.id !== msgId) })));
    setSelectedMsgId(null);
    await apiFetch(`/api/rooms/${encodeURIComponent(activeChat.id)}/messages/${encodeURIComponent(msgId)}`, { method: 'DELETE' }).catch(() => {});
  };

  const reactToMessage = async (msgId: string, emoji: string) => {
    if (!activeChat) return;
    setChats((prev) =>
      prev.map((c) =>
        c.id !== activeChat.id
          ? c
          : {
              ...c,
              messages: c.messages.map((m) =>
                m.id !== msgId
                  ? m
                  : {
                      ...m,
                      reactions: (m.reactions || []).includes(emoji) ? (m.reactions || []).filter((x) => x !== emoji) : [...(m.reactions || []), emoji],
                    },
              ),
            },
      ),
    );
    setSelectedMsgId(null);
    await apiFetch(`/api/rooms/${encodeURIComponent(activeChat.id)}/messages/${encodeURIComponent(msgId)}/react`, {
      method: 'POST',
      body: JSON.stringify({ emoji }),
    }).catch(() => {});
  };

  const starMessage = async (m: Msg) => {
    if (!activeChat) return;
    const r = await apiFetch('/api/starred', {
      method: 'POST',
      body: JSON.stringify({
        msgId: m.id,
        roomId: activeChat.id,
        roomName: activeChat.name,
        senderName: m.sender === 'me' ? currentUser?.name || 'You' : m.senderName || activeChat.name,
        text: m.text,
        time: m.time,
      }),
    });
    if (r.ok) {
      const d = (await r.json()) as { items?: StarredItem[] };
      if (d.items) setStarred(d.items);
      showToast('Message starred.');
    }
    setSelectedMsgId(null);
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

  // Actions
  const openDirectWithUser = async (user: DirectoryUser) => {
    const r = await apiFetch('/api/chats/direct', { method: 'POST', body: JSON.stringify({ userId: user.id }) });
    const d = (await r.json().catch(() => ({}))) as { chat?: { id: string } };
    if (!r.ok || !d.chat) {
      showToast('Could not start chat.');
      return;
    }
    await loadChats();
    setActiveId(d.chat.id);
    setTab('chats');
    setMobileChatOpen(true);
    setShowNewChatModal(false);
  };

  const createGroupChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupNameInput.trim()) return;
    const r = await apiFetch('/api/chats/group', { method: 'POST', body: JSON.stringify({ name: groupNameInput.trim(), memberIds: selectedGroupMembers }) });
    const d = (await r.json().catch(() => ({}))) as { chat?: { id: string }; error?: string };
    if (!r.ok || !d.chat) {
      showToast(d.error || 'Could not create group.');
      return;
    }
    await loadChats();
    setActiveId(d.chat.id);
    setTab('chats');
    setMobileChatOpen(true);
    setShowNewGroupModal(false);
    setGroupNameInput('');
    setSelectedGroupMembers([]);
  };

  const createCommunity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!communityNameInput.trim()) return;
    const r = await apiFetch('/api/communities', { method: 'POST', body: JSON.stringify({ name: communityNameInput.trim(), description: communityDescInput.trim() }) });
    if (r.ok) {
      setCommunityNameInput('');
      setCommunityDescInput('');
      setShowNewCommunityModal(false);
      await loadExtras();
      showToast('Community created.');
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
    if (!schedTitle.trim() || !schedWhen.trim()) return;
    const r = await apiFetch('/api/scheduled-calls', { method: 'POST', body: JSON.stringify({ title: schedTitle.trim(), scheduledFor: schedWhen.trim(), kind: schedKind }) });
    if (r.ok) {
      setSchedTitle('');
      setSchedWhen('');
      setShowScheduleCallModal(false);
      await loadCalls();
      showToast('Call scheduled.');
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
                <img src="/dostify-logo.png" alt="Dostify 8D logo" className="h-16 w-16 rounded-2xl object-cover shadow-xl ring-1 ring-[#00e5a0]/45" />
                <h1 className="mt-5 text-3xl font-extrabold tracking-tight text-balance">
                  Apne Log, Apni Duniya.
                </h1>
                <p className="mt-3 text-sm leading-relaxed text-[#b7c7cf]">
                  Private messaging, voice notes, 24-hour status, communities, and crystal-clear audio &amp; video calls — installable right on your phone.
                </p>
              </div>
              <div className="mt-8 space-y-2.5 text-xs text-[#b7c7cf]">
                <div className="flex items-center gap-2"><Lock className="h-4 w-4 text-[#00e5a0]" /> Gmail 6-digit OTP sign-in only (no mobile number)</div>
                <div className="flex items-center gap-2"><Bell className="h-4 w-4 text-[#00e5a0]" /> Background call notifications when in Recents</div>
              </div>
            </div>

            <div className="p-7 sm:p-10">
              <h2 className="text-xl font-bold">{otpStep === 'email' ? 'Sign in with Gmail' : 'Enter 6-digit code'}</h2>
              <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
                {otpStep === 'email'
                  ? 'We will send a one-time verification code to your inbox.'
                  : `Sent to ${emailInput.trim().toLowerCase()}. Check inbox or spam.`}
              </p>

              {otpStep === 'email' ? (
                <form onSubmit={handleSendOtp} className="mt-6 space-y-4">
                  <div>
                    <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1]">Gmail address</label>
                    <input
                      type="email"
                      required
                      autoFocus
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="yourname@gmail.com"
                      className="mt-1.5 w-full rounded-xl border border-[#d1d7db] bg-[#f8fafc] px-4 py-3 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942] dark:bg-[#111b21]"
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
          <div>
            <label className="text-xs font-semibold">Full name</label>
            <input required value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="Your name" className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]" />
          </div>
          <div>
            <label className="text-xs font-semibold">Username</label>
            <input required value={profileUsername} onChange={(e) => setProfileUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))} placeholder="your_username" className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]" />
          </div>
          <div>
            <label className="text-xs font-semibold">About / Thought</label>
            <input value={profileAbout} onChange={(e) => setProfileAbout(e.target.value)} maxLength={140} className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]" />
          </div>
          {profileError && <div className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-500">{profileError}</div>}
          <button type="submit" disabled={profileSaving} className="w-full rounded-xl bg-[#008069] py-3 text-sm font-semibold text-white hover:bg-[#016c58] disabled:opacity-60">
            {profileSaving ? 'Saving…' : 'Start using Dostify'}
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
            <AvatarCircle name={currentUser.name || currentUser.username} hue={currentUser.avatarHue} size={34} />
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
                    className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#e9edef] dark:hover:bg-white/10"
                    aria-label="New chat"
                  >
                    <Camera className="h-5 w-5" />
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
                        <AvatarCircle name={c.name} hue={c.hue} size={48} online={c.online} />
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
                      <AvatarCircle name={activeChat.name} hue={activeChat.hue} size={38} online={otherOnlinePeers.length > 0 || activeChat.online} />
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
                          if (!statusDraft.trim()) return;
                          const r = await apiFetch('/api/statuses', { method: 'POST', body: JSON.stringify({ text: statusDraft.trim(), bg: statusBg }) });
                          if (r.ok) {
                            setStatusDraft('');
                            setShowStatusComposer(false);
                            await loadUpdates();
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
                        if (!postDraft.trim()) return;
                        const r = await apiFetch('/api/posts', { method: 'POST', body: JSON.stringify({ text: postDraft.trim() }) });
                        if (r.ok) {
                          setPostDraft('');
                          await loadUpdates();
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
                                await apiFetch(`/api/posts/${encodeURIComponent(p.id)}/like`, { method: 'POST' });
                                await loadUpdates();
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
                            await apiFetch(`/api/communities/${encodeURIComponent(com.id)}/join`, { method: 'POST' });
                            await loadExtras();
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
            onSignOut={handleSignOut}
            chats={chats}
            directoryUsers={directoryUsers}
            devices={devices}
            pushCount={pushCount}
            pushPermission={pushPermission}
            onEnablePush={handleEnablePush}
            onTestPush={handleTestPush}
            starred={starred}
            onUnstar={async (msgId) => {
              const r = await apiFetch(`/api/starred/${encodeURIComponent(msgId)}`, { method: 'DELETE' });
              if (r.ok) setStarred(((await r.json()) as { items?: StarredItem[] }).items || []);
            }}
            onOpenChatRoom={(roomId) => {
              setActiveId(roomId);
              setTab('chats');
              setMobileChatOpen(true);
            }}
            events={events}
            onCreateEvent={async (title, dateTime, location, notes) => {
              const r = await apiFetch('/api/events', { method: 'POST', body: JSON.stringify({ title, dateTime, location, notes }) });
              if (r.ok) await loadExtras();
            }}
            onToggleRsvp={async (id) => {
              await apiFetch(`/api/events/${encodeURIComponent(id)}/rsvp`, { method: 'POST' });
              await loadExtras();
            }}
            onDeleteEvent={async (id) => {
              await apiFetch(`/api/events/${encodeURIComponent(id)}`, { method: 'DELETE' });
              await loadExtras();
            }}
            broadcasts={broadcasts}
            onCreateBroadcast={async (name, recipientIds) => {
              const r = await apiFetch('/api/broadcasts', { method: 'POST', body: JSON.stringify({ name, recipientIds }) });
              if (r.ok) await loadExtras();
            }}
            onSendBroadcast={async (id, text) => {
              const r = await apiFetch(`/api/broadcasts/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify({ text }) });
              if (r.ok) showToast('Broadcast sent.');
            }}
            onDeleteBroadcast={async (id) => {
              await apiFetch(`/api/broadcasts/${encodeURIComponent(id)}`, { method: 'DELETE' });
              await loadExtras();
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
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#111b21]">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold">New chat</h3>
              <button type="button" onClick={() => setShowNewChatModal(false)}><X className="h-5 w-5" /></button>
            </div>
            <input
              value={directoryQuery}
              onChange={(e) => {
                setDirectoryQuery(e.target.value);
                void loadDirectory(e.target.value);
              }}
              placeholder="Search name, @username, or Gmail"
              className="mt-3 w-full rounded-xl border border-[#d1d7db] bg-transparent px-3.5 py-2.5 text-sm outline-none focus:border-[#00a884] dark:border-[#2a3942]"
              autoFocus
            />
            <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto">
              {directoryUsers.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#667781] dark:text-[#8696a0]">No registered Dostify users matched yet. Invite a friend with your link!</div>
              ) : (
                directoryUsers.map((u) => (
                  <button key={u.id} type="button" onClick={() => void openDirectWithUser(u)} className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-[#f0f2f5] dark:hover:bg-[#202c33]">
                    <AvatarCircle name={u.name} hue={u.avatarHue} size={40} online={u.online} />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{u.name}</div>
                      <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">@{u.username}</div>
                    </div>
                  </button>
                ))
              )}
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
              {directoryUsers.map((u) => {
                const picked = selectedGroupMembers.includes(u.id);
                return (
                  <button key={u.id} type="button" onClick={() => setSelectedGroupMembers((p) => (picked ? p.filter((x) => x !== u.id) : [...p, u.id]))} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm ${picked ? 'bg-[#00a884]/15 font-semibold' : ''}`}>
                    <span>{u.name}</span>
                    {picked && <Check className="h-4 w-4 text-[#00a884]" />}
                  </button>
                );
              })}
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
