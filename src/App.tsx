import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, CheckCheck, ChevronLeft, CircleDashed, Copy, Heart, Image as ImageIcon,
  Lock, LogOut, MessageCircle, MessageSquarePlus, Mic, Moon, Newspaper,
  Paperclip, Pause, Phone, PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing,
  Play, Plus, Reply, Search, Send, Smile, Sun, Trash2, UserPlus, Users, Video, X,
} from 'lucide-react';
import { CallOverlay, IncomingCallCard } from './components/CallOverlay';
import type {
  ActiveCallSession,
  AuthUser,
  CallKind,
  CallLogEntry,
  ChatThread,
  DirectoryUser,
  FeedPost,
  Msg,
  PeerSummary,
  RtcConfigResponse,
  StatusItem,
  Tab,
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

const AVATAR_SWATCHES = [
  '#0f766e', '#1d4ed8', '#475569', '#6d28d9', '#0369a1', '#b45309', '#be123c', '#047857',
];

function getInitialRoomFromUrl(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('room') || '';
    return /^[a-zA-Z0-9_-]{1,60}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function formatRelative(ts?: number): string {
  if (!ts) return '';
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function AvatarCircle({
  name,
  hue,
  size = 40,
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
        <span className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full border-2 border-white bg-[#00a884] dark:border-[#111b21]" />
      )}
    </span>
  );
}

function VoiceBubble({ src, duration }: { src: string; duration: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) el.pause();
    else el.play().catch(() => {});
  };

  return (
    <div className="flex min-w-[200px] items-center gap-2.5 py-0.5">
      <audio
        ref={audioRef}
        src={src}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
      <button
        type="button"
        onClick={toggle}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#008069] text-white dark:bg-[#00a884] dark:text-[#0b141a]"
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
      >
        {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 translate-x-0.5" />}
      </button>
      <div className="flex-1">
        <div className="h-1 w-full rounded-full bg-black/15 dark:bg-white/20">
          <div
            className={`h-full rounded-full bg-[#008069] transition-all dark:bg-[#00a884] ${
              playing ? 'w-3/4' : 'w-1/4'
            }`}
          />
        </div>
        <div className="mt-1 text-[11px] opacity-70 tabular-nums">{duration}</div>
      </div>
    </div>
  );
}

export default function App() {
  const [dark, setDark] = useState(false);
  const [tab, setTab] = useState<Tab>('chats');
  const urlRoom = useMemo(() => getInitialRoomFromUrl(), []);

  // Auth state (Bearer session token kept strictly in memory — never localStorage)
  const [authToken, setAuthToken] = useState<string>('');
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  // Brevo Gmail 6-digit OTP state
  const [otpStep, setOtpStep] = useState<'email' | 'otp'>('email');
  const [emailInput, setEmailInput] = useState('');
  const [otpInput, setOtpInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authInfo, setAuthInfo] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);

  // Onboarding / profile form
  const [profileName, setProfileName] = useState('');
  const [profileUsername, setProfileUsername] = useState('');
  const [profileAbout, setProfileAbout] = useState('Hey there! I am using Dostify.');
  const [profileError, setProfileError] = useState('');
  const [profileSaving, setProfileSaving] = useState(false);

  // Real data stores (zero dummy entries)
  const [rtcConfig, setRtcConfig] = useState<RtcConfigResponse | null>(null);
  const [chats, setChats] = useState<ChatThread[]>([]);
  const [activeId, setActiveId] = useState<string>('');
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups'>('all');
  const [chatSearch, setChatSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [typingPeer, setTypingPeer] = useState<string | null>(null);

  // Directory & Modals
  const [directoryQuery, setDirectoryQuery] = useState('');
  const [directoryUsers, setDirectoryUsers] = useState<DirectoryUser[]>([]);
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [showNewGroupModal, setShowNewGroupModal] = useState(false);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [selectedGroupMembers, setSelectedGroupMembers] = useState<string[]>([]);

  // Voice recording & Attachments
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Calls, Statuses, Feed
  const [onlinePeers, setOnlinePeers] = useState<PeerSummary[]>([]);
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
  const [statuses, setStatuses] = useState<StatusItem[]>([]);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [statusDraft, setStatusDraft] = useState('');
  const [statusBg, setStatusBg] = useState(STATUS_PALETTE[0]);
  const [showStatusComposer, setShowStatusComposer] = useState(false);
  const [viewingStatus, setViewingStatus] = useState<StatusItem | null>(null);
  const [postDraft, setPostDraft] = useState('');
  const [customRoomInput, setCustomRoomInput] = useState('');

  // Active call state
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

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  useEffect(() => {
    fetchRtcConfig().then(setRtcConfig);
  }, []);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = window.setInterval(() => setResendCooldown((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [resendCooldown]);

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
      // Transient network error
    }
  }, [authToken, apiFetch]);

  const loadDirectory = useCallback(
    async (query = '') => {
      if (!authToken) return;
      try {
        const r = await apiFetch(`/api/users/search?q=${encodeURIComponent(query)}`);
        if (!r.ok) return;
        const data = (await r.json()) as { users?: DirectoryUser[] };
        if (Array.isArray(data.users)) setDirectoryUsers(data.users);
      } catch {
        // Ignore
      }
    },
    [authToken, apiFetch],
  );

  const loadCalls = useCallback(async () => {
    try {
      const r = await apiFetch('/api/calls');
      if (!r.ok) return;
      const data = (await r.json()) as { calls?: CallLogEntry[] };
      if (Array.isArray(data.calls)) setCallLogs(data.calls);
    } catch {
      // Ignore
    }
  }, [apiFetch]);

  const loadStatuses = useCallback(async () => {
    try {
      const r = await apiFetch('/api/statuses');
      if (!r.ok) return;
      const data = (await r.json()) as { statuses?: StatusItem[] };
      if (Array.isArray(data.statuses)) setStatuses(data.statuses);
    } catch {
      // Ignore
    }
  }, [apiFetch]);

  const loadPosts = useCallback(async () => {
    try {
      const r = await apiFetch('/api/posts');
      if (!r.ok) return;
      const data = (await r.json()) as { posts?: FeedPost[] };
      if (Array.isArray(data.posts)) setPosts(data.posts);
    } catch {
      // Ignore
    }
  }, [apiFetch]);

  useEffect(() => {
    if (!currentUser || needsOnboarding) return;
    loadChats();
    loadDirectory('');
    loadCalls();
    loadStatuses();
    loadPosts();

    if (urlRoom) {
      setChats((prev) =>
        prev.some((c) => c.id === urlRoom)
          ? prev
          : [
              {
                id: urlRoom,
                type: 'group',
                name: urlRoom,
                unread: 0,
                lastMessage: '',
                lastTime: '',
                hue: 0,
                messages: [],
              },
              ...prev,
            ],
      );
      setActiveId(urlRoom);
      setMobileChatOpen(true);
    }
  }, [currentUser, needsOnboarding, urlRoom, loadChats, loadDirectory, loadCalls, loadStatuses, loadPosts]);

  // Auth actions — Brevo Gmail 6-Digit OTP ONLY
  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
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
      const data = (await r.json().catch(() => ({}))) as { error?: string; message?: string; resendCooldownSec?: number };
      if (!r.ok) {
        setAuthError(data.error || 'Could not send verification code.');
        return;
      }
      setOtpStep('otp');
      setAuthInfo(data.message || 'Verification code sent to your Gmail.');
      setResendCooldown(data.resendCooldownSec || 60);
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
        body: JSON.stringify({ email: emailInput.trim().toLowerCase(), otp: otpInput.trim() }),
      });
      const data = (await r.json().catch(() => ({}))) as {
        error?: string;
        token?: string;
        user?: AuthUser;
        needsOnboarding?: boolean;
      };
      if (!r.ok || !data.token || !data.user) {
        setAuthError(data.error || 'Invalid verification code.');
        return;
      }
      setAuthToken(data.token);
      setCurrentUser(data.user);
      setProfileName(data.user.name || '');
      setProfileUsername(data.user.username || '');
      setProfileAbout(data.user.about || 'Hey there! I am using Dostify.');
      setNeedsOnboarding(Boolean(data.needsOnboarding));
      setOtpInput('');
    } catch {
      setAuthError('Verification failed. Please try again.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError('');
    setProfileSaving(true);
    try {
      const r = await apiFetch('/api/users/profile', {
        method: 'POST',
        body: JSON.stringify({
          name: profileName.trim(),
          username: profileUsername.trim().toLowerCase().replace(/^@/, ''),
          about: profileAbout.trim(),
        }),
      });
      const data = (await r.json().catch(() => ({}))) as { error?: string; user?: AuthUser };
      if (!r.ok || !data.user) {
        setProfileError(data.error || 'Could not save profile.');
        return;
      }
      setCurrentUser(data.user);
      setNeedsOnboarding(false);
      showToast('Profile saved.');
    } catch {
      setProfileError('Network error. Please try again.');
    } finally {
      setProfileSaving(false);
    }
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
    setOtpInput('');
    setAuthError('');
    setAuthInfo('');
  };

  // Real-time signaling + calling
  const sendSignal = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const persistCallLog = useCallback(
    async (payload: {
      roomId: string;
      peerName: string;
      kind: CallKind;
      direction: 'in' | 'out' | 'missed';
      durationSec: number;
    }) => {
      try {
        await apiFetch('/api/calls', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        await loadCalls();
      } catch {
        // Non-fatal
      }
    },
    [apiFetch, loadCalls],
  );

  const deleteCallLog = async (id: string) => {
    try {
      await apiFetch(`/api/calls/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setCallLogs((prev) => prev.filter((c) => c.id !== id));
    } catch {
      showToast('Could not delete call entry.');
    }
  };

  const getOrCreateEngine = useCallback(() => {
    if (rtcRef.current) return rtcRef.current;
    const servers = rtcConfig?.iceServers || [
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    ];
    const engine = new WebRTCCallEngine(servers, {
      onSignal: sendSignal,
      onLocalStream: setLocalStream,
      onRemoteStream: setRemoteStream,
      onConnectionState: (state) => {
        setConnState(state);
        if (state === 'connected') {
          setActiveCall((prev) => (prev ? { ...prev, phase: 'connected' } : prev));
        }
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
        persistCallLog({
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

  // Fetch room message history when switching active chat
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
          }));
          setChats((prev) =>
            prev.map((c) => (c.id === activeId ? { ...c, messages: mapped } : c)),
          );
        },
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeId, currentUser, needsOnboarding, apiFetch]);

  // WebSocket signaling per active chat room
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
        ws.send(
          JSON.stringify({
            type: 'join',
            roomId: activeId,
            peerId: currentUser.id,
            name: currentUser.name || currentUser.username,
          }),
        );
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
          if (String(data.peerId || '') !== currentUser.id) {
            setTypingPeer(data.active ? String(data.name || 'Typing') : null);
          }
          return;
        }

        if (type === 'chat-message') {
          const msg = data.message as {
            id: string;
            roomId: string;
            senderId: string;
            senderName: string;
            text: string;
            time: string;
            replyPreview?: string;
          };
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
              if (c.id !== msg.roomId) return c;
              if (c.messages.some((x) => x.id === converted.id)) return c;
              return {
                ...c,
                lastMessage: converted.text,
                lastTime: converted.time,
                unread: msg.roomId === activeIdRef.current ? 0 : c.unread + 1,
                messages: [...c.messages, converted],
              };
            }),
          );
          return;
        }

        if (type === 'call-invite') {
          if (activeCallRef.current || incomingRef.current) return;
          setIncomingCall({
            callId: String(data.callId || `call-${Date.now()}`),
            from: String(data.from || ''),
            fromName: String(data.fromName || 'Dostify User'),
            kind: data.kind === 'video' ? 'video' : 'audio',
            roomId: String(data.roomId || activeIdRef.current),
          });
          return;
        }

        if (type === 'call-accept') {
          const cur = activeCallRef.current;
          const from = String(data.from || '');
          if (!cur || cur.role !== 'caller') return;
          setActiveCall((prev) =>
            prev ? { ...prev, peerId: from || prev.peerId, phase: 'connecting' } : prev,
          );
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
          if (activeCallRef.current) {
            cleanupCall(activeCallRef.current.role === 'caller' ? 'out' : 'in');
          }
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
          if (!sdp) return;
          await rtcRef.current?.handleAnswer(sdp).catch(() => {});
          return;
        }

        if (type === 'rtc-ice') {
          const candidate = data.candidate as RTCIceCandidateInit | undefined;
          if (!candidate) return;
          await rtcRef.current?.addIceCandidate(candidate);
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
  const otherOnlinePeers = useMemo(
    () => onlinePeers.filter((p) => p.peerId !== currentUser?.id),
    [onlinePeers, currentUser?.id],
  );

  const inviteUrl = useMemo(() => {
    const url = new URL(window.location.href);
    const room = activeCall?.roomId || activeId;
    if (room) url.searchParams.set('room', room);
    return url.toString();
  }, [activeCall?.roomId, activeId]);

  const filteredChats = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    return chats.filter((c) => {
      if (filter === 'unread' && c.unread === 0) return false;
      if (filter === 'groups' && c.type !== 'group') return false;
      if (q && !c.name.toLowerCase().includes(q) && !(c.username || '').includes(q)) return false;
      return true;
    });
  }, [chats, filter, chatSearch]);

  const totalUnread = useMemo(() => chats.reduce((s, c) => s + c.unread, 0), [chats]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeChat?.messages.length, activeId]);

  const copyInviteLink = async (roomOverride?: string) => {
    try {
      const url = new URL(window.location.href);
      if (roomOverride) url.searchParams.set('room', roomOverride);
      else if (activeId) url.searchParams.set('room', activeId);
      await navigator.clipboard.writeText(url.toString());
      showToast('Invite link copied.');
    } catch {
      showToast('Could not copy invite link.');
    }
  };

  const openDirectWithUser = async (user: DirectoryUser) => {
    try {
      const r = await apiFetch('/api/chats/direct', {
        method: 'POST',
        body: JSON.stringify({ userId: user.id }),
      });
      const data = (await r.json()) as { ok?: boolean; chat?: { id: string; name: string; username?: string; avatarHue?: number; online?: boolean; lastMessage?: string; lastTime?: string } };
      if (!r.ok || !data.chat) {
        showToast('Could not start conversation.');
        return;
      }
      await loadChats();
      setActiveId(data.chat.id);
      setTab('chats');
      setMobileChatOpen(true);
      setShowNewChatModal(false);
    } catch {
      showToast('Could not start conversation.');
    }
  };

  const createGroupChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!groupNameInput.trim()) return;
    try {
      const r = await apiFetch('/api/chats/group', {
        method: 'POST',
        body: JSON.stringify({ name: groupNameInput.trim(), memberIds: selectedGroupMembers }),
      });
      const data = (await r.json()) as { chat?: { id: string }; error?: string };
      if (!r.ok || !data.chat) {
        showToast(data.error || 'Could not create group.');
        return;
      }
      await loadChats();
      setActiveId(data.chat.id);
      setTab('chats');
      setMobileChatOpen(true);
      setShowNewGroupModal(false);
      setGroupNameInput('');
      setSelectedGroupMembers([]);
    } catch {
      showToast('Could not create group.');
    }
  };

  const joinCallRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customRoomInput.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
    if (!cleaned) return;
    setChats((prev) =>
      prev.some((c) => c.id === cleaned)
        ? prev
        : [
            {
              id: cleaned,
              type: 'group',
              name: cleaned,
              unread: 0,
              lastMessage: '',
              lastTime: '',
              hue: 0,
              messages: [],
            },
            ...prev,
          ],
    );
    setActiveId(cleaned);
    setTab('chats');
    setMobileChatOpen(true);
    setCustomRoomInput('');
  };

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
    setCallNotice(peerTarget ? '' : 'Ringing… share the invite link if the other person is offline.');

    try {
      let connectedViaLiveKit = false;
      if (rtcConfig?.livekitConfigured) {
        const tok = await requestLiveKitToken({
          roomName: roomId,
          identity: currentUser.id,
          participantName: currentUser.name || currentUser.username,
          kind,
        });
        if (activeCallRef.current?.callId !== callId) return;

        if (tok.ok && tok.url && tok.token) {
          lkRef.current?.destroy();
          const lk = new LiveKitCallEngine({
            onLocalStream: setLocalStream,
            onRemoteStream: setRemoteStream,
            onConnectionState: (state) => {
              if (activeCallRef.current?.callId !== callId) return;
              setConnState(state);
              if (state === 'connected') {
                setActiveCall((prev) => (prev ? { ...prev, phase: 'connected' } : prev));
              }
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

      sendSignal({
        type: 'call-invite',
        to: peerTarget?.peerId || '',
        callId,
        kind,
        roomId,
      });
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

    const session: ActiveCallSession = {
      callId: inc.callId,
      roomId: inc.roomId,
      peerId: inc.from,
      peerName: inc.fromName,
      kind: inc.kind,
      role: 'callee',
      hue: 0,
      phase: 'connecting',
    };
    activeCallRef.current = session;
    setActiveCall(session);
    setCallSeconds(0);
    setCallNotice('');

    try {
      let connectedViaLiveKit = false;
      if (rtcConfig?.livekitConfigured) {
        const tok = await requestLiveKitToken({
          roomName: inc.roomId,
          identity: currentUser.id,
          participantName: currentUser.name || currentUser.username,
          kind: inc.kind,
        });
        if (activeCallRef.current?.callId !== inc.callId) return;

        if (tok.ok && tok.url && tok.token) {
          lkRef.current?.destroy();
          const lk = new LiveKitCallEngine({
            onLocalStream: setLocalStream,
            onRemoteStream: setRemoteStream,
            onConnectionState: (state) => {
              if (activeCallRef.current?.callId !== inc.callId) return;
              setConnState(state);
              if (state === 'connected') {
                setActiveCall((prev) => (prev ? { ...prev, phase: 'connected' } : prev));
              }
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
    persistCallLog({
      roomId: inc.roomId,
      peerName: inc.fromName,
      kind: inc.kind,
      direction: 'missed',
      durationSec: 0,
    });
    setIncomingCall(null);
  };

  const hangupActiveCall = () => {
    const cur = activeCallRef.current;
    if (!cur) return;
    sendSignal({ type: 'call-end', to: cur.peerId || '', callId: cur.callId });
    const dir =
      cur.phase === 'connected' || connState === 'connected'
        ? cur.role === 'caller'
          ? 'out'
          : 'in'
        : cur.role === 'caller'
          ? 'missed'
          : 'in';
    cleanupCall(dir);
  };

  const sendMessage = (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || !activeChat || !currentUser) return;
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
    setChats((prev) =>
      prev.map((c) =>
        c.id === activeChat.id
          ? { ...c, lastMessage: text, lastTime: now, messages: [...c.messages, msg] }
          : c,
      ),
    );
    sendSignal({ type: 'chat-message', id, text, replyPreview: replyTo?.text || '' });
    sendSignal({ type: 'chat-typing', active: false });
    setDraft('');
    setReplyTo(null);
    setShowEmoji(false);
  };

  const handleAttachFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeChat || !currentUser) return;
    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (file.type.startsWith('image/')) {
      const imageUrl = URL.createObjectURL(file);
      const msg: Msg = {
        id: `img-${Date.now()}`,
        sender: 'me',
        text: file.name,
        type: 'image',
        imageUrl,
        time: now,
      };
      setChats((prev) =>
        prev.map((c) =>
          c.id === activeChat.id
            ? { ...c, lastMessage: 'Photo', lastTime: now, messages: [...c.messages, msg] }
            : c,
        ),
      );
      return;
    }
    setDraft((prev) => (prev ? `${prev} ${file.name}` : file.name));
  };

  const reactToMessage = (msgId: string, emoji: string) => {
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
                      reactions: (m.reactions || []).includes(emoji)
                        ? (m.reactions || []).filter((x) => x !== emoji)
                        : [...(m.reactions || []), emoji],
                    },
              ),
            },
      ),
    );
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
                  messages: [
                    ...c.messages,
                    { id: `a-${Date.now()}`, sender: 'me', text: 'Voice message', type: 'audio', audioUrl: url, duration: dur, time: now },
                  ],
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

  const publishStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusDraft.trim()) return;
    try {
      const r = await apiFetch('/api/statuses', {
        method: 'POST',
        body: JSON.stringify({ text: statusDraft.trim(), bg: statusBg }),
      });
      if (!r.ok) return;
      setStatusDraft('');
      setShowStatusComposer(false);
      await loadStatuses();
      showToast('Status updated.');
    } catch {
      showToast('Could not post status.');
    }
  };

  const publishPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!postDraft.trim()) return;
    try {
      const r = await apiFetch('/api/posts', {
        method: 'POST',
        body: JSON.stringify({ text: postDraft.trim() }),
      });
      if (!r.ok) return;
      setPostDraft('');
      await loadPosts();
    } catch {
      showToast('Could not publish post.');
    }
  };

  const toggleLike = async (postId: string) => {
    try {
      const r = await apiFetch(`/api/posts/${encodeURIComponent(postId)}/like`, { method: 'POST' });
      if (!r.ok) return;
      await loadPosts();
    } catch {
      // Ignore
    }
  };

  /* ============================================================================
   * 1. Real Brevo Gmail 6-Digit OTP Sign-In Screen (Zero Dummy Bypass)
   * ========================================================================== */
  if (!currentUser) {
    return (
      <div className="flex min-h-screen flex-col bg-[#f0f2f5] text-[#111b21] dark:bg-[#0b141a] dark:text-[#e9edef]">
        {/* Authentic WhatsApp Web subtle top emerald stripe */}
        <div className="h-[190px] w-full bg-[#00a884] dark:bg-[#0b141a] dark:border-b dark:border-[#222e35]">
          <div className="mx-auto flex max-w-[960px] items-center justify-between px-6 pt-7 text-white">
            <div className="flex items-center gap-2.5 text-lg font-semibold tracking-tight">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#008069] font-bold text-sm">
                D
              </span>
              <span>DOSTIFY</span>
            </div>
            <button
              type="button"
              onClick={() => setDark((d) => !d)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
              aria-label="Toggle theme"
            >
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="-mt-[105px] flex flex-1 items-start justify-center px-4 pb-12">
          <div className="grid w-full max-w-[880px] overflow-hidden rounded-xl border border-[#e9edef] bg-white shadow-sm md:grid-cols-[1.1fr_1fr] dark:border-[#222e35] dark:bg-[#111b21]">
            <div className="flex flex-col justify-between p-8 md:p-11">
              <div>
                <h1 className="text-[26px] font-light tracking-tight text-[#41525d] dark:text-[#e9edef]">
                  Use Dostify on web
                </h1>
                <p className="mt-2.5 text-sm leading-relaxed text-[#667781] dark:text-[#8696a0]">
                  Sign in with your Gmail address using a one-time 6-digit verification code.
                </p>

                <ol className="mt-7 space-y-3.5 text-[14px] text-[#3b4a54] dark:text-[#cfd8dd]">
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#e7f6f2] text-[11px] font-semibold text-[#008069] dark:bg-[#00a884]/15 dark:text-[#00a884]">1</span>
                    <span>Enter your Gmail address to receive a secure code.</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#e7f6f2] text-[11px] font-semibold text-[#008069] dark:bg-[#00a884]/15 dark:text-[#00a884]">2</span>
                    <span>Verify your inbox code to unlock your account.</span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#e7f6f2] text-[11px] font-semibold text-[#008069] dark:bg-[#00a884]/15 dark:text-[#00a884]">3</span>
                    <span>Message, share voice notes, and start audio or video calls.</span>
                  </li>
                </ol>
              </div>

              <div className="mt-8 flex items-center gap-2 text-xs text-[#667781] dark:text-[#8696a0]">
                <Lock className="h-3.5 w-3.5" />
                <span>Protected with one-time email verification</span>
              </div>
            </div>

            <div className="border-t border-[#e9edef] bg-[#fcfcfd] p-8 md:border-t-0 md:border-l md:p-10 dark:border-[#222e35] dark:bg-[#162026]">
              <h2 className="text-lg font-semibold">
                {otpStep === 'email' ? 'Sign in with Gmail' : 'Enter 6-digit code'}
              </h2>
              <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
                {otpStep === 'email'
                  ? 'We will send a 6-digit code to your Gmail inbox.'
                  : `Code sent to ${emailInput.trim().toLowerCase()}`}
              </p>

              {authError && (
                <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                  {authError}
                </div>
              )}
              {authInfo && !authError && (
                <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
                  {authInfo}
                </div>
              )}

              {otpStep === 'email' ? (
                <form onSubmit={handleSendOtp} className="mt-5 space-y-4">
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-medium text-[#3b4a54] dark:text-[#cfd8dd]">
                      Gmail address
                    </span>
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="name@gmail.com"
                      className="w-full rounded-lg border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#1f2c34]"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={authBusy}
                    className="w-full rounded-lg bg-[#008069] py-2.5 text-sm font-semibold text-white transition hover:bg-[#006d59] disabled:opacity-60 dark:bg-[#00a884] dark:text-[#0b141a]"
                  >
                    {authBusy ? 'Sending code…' : 'Send verification code'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleVerifyOtp} className="mt-5 space-y-4">
                  <label className="block">
                    <span className="mb-1.5 block text-xs font-medium text-[#3b4a54] dark:text-[#cfd8dd]">
                      6-digit code
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={otpInput}
                      onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                      placeholder="000000"
                      className="w-full rounded-lg border border-[#d1d7db] bg-white py-2.5 text-center text-xl font-semibold tracking-[0.45em] tabular-nums outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#1f2c34]"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={authBusy || otpInput.length !== 6}
                    className="w-full rounded-lg bg-[#008069] py-2.5 text-sm font-semibold text-white transition hover:bg-[#006d59] disabled:opacity-60 dark:bg-[#00a884] dark:text-[#0b141a]"
                  >
                    {authBusy ? 'Verifying…' : 'Verify and continue'}
                  </button>
                  <div className="flex items-center justify-between text-xs text-[#667781] dark:text-[#8696a0]">
                    <button
                      type="button"
                      onClick={() => {
                        setOtpStep('email');
                        setOtpInput('');
                        setAuthError('');
                        setAuthInfo('');
                      }}
                      className="font-medium hover:underline"
                    >
                      Change email
                    </button>
                    <button
                      type="button"
                      disabled={resendCooldown > 0 || authBusy}
                      onClick={handleSendOtp}
                      className="font-medium text-[#008069] hover:underline disabled:opacity-50 dark:text-[#00a884]"
                    >
                      {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : 'Resend code'}
                    </button>
                  </div>
                </form>
              )}

              {rtcConfig && !rtcConfig.brevoConfigured && (
                <p className="mt-5 text-[11.5px] leading-relaxed text-[#667781] dark:text-[#8696a0]">
                  Email delivery is not configured yet. Add <code className="font-mono">BREVO_API_KEY</code> and{' '}
                  <code className="font-mono">BREVO_SENDER_EMAIL</code> in server environment variables.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  /* ============================================================================
   * 2. First-Time Profile Setup (Real Name & Unique @username)
   * ========================================================================== */
  if (needsOnboarding) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f2f5] p-4 text-[#111b21] dark:bg-[#0b141a] dark:text-[#e9edef]">
        <div className="w-full max-w-[420px] rounded-xl border border-[#e9edef] bg-white p-8 shadow-sm dark:border-[#222e35] dark:bg-[#111b21]">
          <h1 className="text-xl font-semibold">Set up your profile</h1>
          <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
            Choose your display name and a unique username so friends can find you.
          </p>

          {profileError && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
              {profileError}
            </div>
          )}

          <form onSubmit={handleSaveProfile} className="mt-5 space-y-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[#3b4a54] dark:text-[#cfd8dd]">Full name</span>
              <input
                required
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                placeholder="Your name"
                className="w-full rounded-lg border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#1f2c34]"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[#3b4a54] dark:text-[#cfd8dd]">Username</span>
              <input
                required
                value={profileUsername}
                onChange={(e) => setProfileUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                placeholder="your_username"
                className="w-full rounded-lg border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#1f2c34]"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-[#3b4a54] dark:text-[#cfd8dd]">About</span>
              <input
                value={profileAbout}
                onChange={(e) => setProfileAbout(e.target.value)}
                maxLength={140}
                className="w-full rounded-lg border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#1f2c34]"
              />
            </label>
            <button
              type="submit"
              disabled={profileSaving}
              className="w-full rounded-lg bg-[#008069] py-2.5 text-sm font-semibold text-white hover:bg-[#006d59] disabled:opacity-60 dark:bg-[#00a884] dark:text-[#0b141a]"
            >
              {profileSaving ? 'Saving…' : 'Open Dostify'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  /* ============================================================================
   * 3. Main Humanized WhatsApp Web Workspace
   * ========================================================================== */
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f0f2f5] text-[#111b21] dark:bg-[#0b141a] dark:text-[#e9edef]">
      {toastMsg && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-[#111b21] px-4 py-2 text-xs font-medium text-white shadow-lg md:bottom-6 dark:bg-[#233138]">
          {toastMsg}
        </div>
      )}

      {incomingCall && !activeCall && (
        <IncomingCallCard
          callerName={incomingCall.fromName}
          kind={incomingCall.kind}
          onAccept={acceptIncomingCall}
          onDecline={declineIncomingCall}
        />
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
            lkRef.current?.setMicEnabled(en);
            rtcRef.current?.setMicEnabled(en);
          }}
          onToggleCam={(en) => {
            lkRef.current?.setCameraEnabled(en);
            rtcRef.current?.setCameraEnabled(en);
          }}
          onFlipCam={() => {
            if (lkRef.current) lkRef.current.flipCamera();
            else rtcRef.current?.flipCamera();
          }}
          onToggleScreen={async (en) => {
            if (lkRef.current) return await lkRef.current.toggleScreenShare(en);
            return (await rtcRef.current?.toggleScreenShare(en)) ?? false;
          }}
          onHangup={hangupActiveCall}
        />
      )}

      <div className="grid min-h-0 flex-1 overflow-hidden md:grid-cols-[62px_1fr]">
        {/* Desktop Slim Left Rail */}
        <nav className="hidden flex-col items-center gap-1 border-r border-[#e9edef] bg-[#f0f2f5] py-3 md:flex dark:border-[#222e35] dark:bg-[#202c33]">
          {(
            [
              ['chats', MessageCircle, 'Chats', totalUnread],
              ['status', CircleDashed, 'Status', 0],
              ['calls', Phone, 'Calls', 0],
              ['feed', Newspaper, 'Feed', 0],
              ['friends', Users, 'Contacts', 0],
            ] as const
          ).map(([key, IconComp, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              title={label}
              className={`relative flex h-10 w-10 items-center justify-center rounded-full transition ${
                tab === key
                  ? 'bg-[#d9fdd3]/70 text-[#008069] dark:bg-[#374248] dark:text-[#e9edef]'
                  : 'text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5'
              }`}
            >
              <IconComp className="h-[21px] w-[21px]" />
              {count > 0 && (
                <span className="absolute top-0.5 right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#00a884] px-1 text-[10px] font-bold text-white tabular-nums dark:text-[#0b141a]">
                  {count}
                </span>
              )}
            </button>
          ))}

          <div className="flex-1" />

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title="Toggle appearance"
            className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
          >
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={() => setTab('profile')}
            title="Profile"
            className="mt-1 rounded-full"
          >
            <AvatarCircle name={currentUser.name || currentUser.username} hue={currentUser.avatarHue} size={32} />
          </button>
        </nav>

        {/* Main Panel */}
        <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {tab === 'chats' && (
            <div className="grid min-h-0 w-full flex-1 md:grid-cols-[360px_1fr]">
              {/* Left Chats List */}
              <aside
                className={`${
                  mobileChatOpen ? 'hidden md:flex' : 'flex'
                } min-h-0 flex-col border-r border-[#e9edef] bg-white dark:border-[#222e35] dark:bg-[#111b21]`}
              >
                <div className="flex items-center justify-between px-4 py-3">
                  <h1 className="text-[21px] font-semibold tracking-tight">Chats</h1>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        loadDirectory('');
                        setShowNewGroupModal(true);
                      }}
                      title="New group"
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                    >
                      <Users className="h-[19px] w-[19px]" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        loadDirectory('');
                        setShowNewChatModal(true);
                      }}
                      title="New chat"
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                    >
                      <MessageSquarePlus className="h-[19px] w-[19px]" />
                    </button>
                  </div>
                </div>

                <div className="space-y-2 border-b border-[#e9edef] px-3 pb-2.5 dark:border-[#222e35]">
                  <div className="flex h-9 items-center gap-3 rounded-lg bg-[#f0f2f5] px-3 dark:bg-[#202c33]">
                    <Search className="h-4 w-4 shrink-0 text-[#54656f] dark:text-[#8696a0]" />
                    <input
                      value={chatSearch}
                      onChange={(e) => setChatSearch(e.target.value)}
                      placeholder="Search or start new chat"
                      className="w-full bg-transparent text-[13.5px] outline-none placeholder:text-[#667781] dark:placeholder:text-[#8696a0]"
                    />
                  </div>
                  <div className="flex gap-1.5">
                    {(['all', 'unread', 'groups'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFilter(f)}
                        className={`rounded-full px-3 py-1 text-xs font-medium capitalize transition ${
                          filter === f
                            ? 'bg-[#e7fce3] text-[#008069] dark:bg-[#0a332c] dark:text-[#00a884]'
                            : 'bg-[#f0f2f5] text-[#54656f] hover:bg-[#e5e8eb] dark:bg-[#202c33] dark:text-[#aebac1]'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto">
                  {filteredChats.length === 0 ? (
                    <div className="flex h-full flex-col items-center justify-center px-8 text-center">
                      <p className="text-sm font-medium text-[#3b4a54] dark:text-[#cfd8dd]">
                        {chats.length === 0 ? 'No conversations yet' : 'No matching chats'}
                      </p>
                      <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
                        {chats.length === 0
                          ? 'Find registered users by username or share your invite link to begin.'
                          : 'Try a different search or filter.'}
                      </p>
                      {chats.length === 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            loadDirectory('');
                            setShowNewChatModal(true);
                          }}
                          className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#008069] px-4 py-2 text-xs font-semibold text-white hover:bg-[#006d59] dark:bg-[#00a884] dark:text-[#0b141a]"
                        >
                          <UserPlus className="h-3.5 w-3.5" /> Start new chat
                        </button>
                      )}
                    </div>
                  ) : (
                    filteredChats.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setActiveId(c.id);
                          setMobileChatOpen(true);
                          setTypingPeer(null);
                          setChats((prev) => prev.map((x) => (x.id === c.id ? { ...x, unread: 0 } : x)));
                        }}
                        className={`flex w-full items-center gap-3 border-b border-[#e9edef] px-3.5 py-3 text-left transition dark:border-[#222e35] ${
                          activeId === c.id
                            ? 'bg-[#f0f2f5] dark:bg-[#2a3942]'
                            : 'hover:bg-[#f5f6f6] dark:hover:bg-[#202c33]'
                        }`}
                      >
                        <AvatarCircle name={c.name} hue={c.hue} size={46} online={c.online} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[15px] font-medium">{c.name}</span>
                            <span
                              className={`shrink-0 text-[11px] tabular-nums ${
                                c.unread > 0
                                  ? 'font-semibold text-[#00a884]'
                                  : 'text-[#667781] dark:text-[#8696a0]'
                              }`}
                            >
                              {c.lastTime}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <span className="truncate text-[13px] text-[#667781] dark:text-[#8696a0]">
                              {c.lastMessage || 'No messages yet'}
                            </span>
                            {c.unread > 0 && (
                              <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#00a884] px-1.5 text-[11px] font-bold text-white tabular-nums dark:text-[#0b141a]">
                                {c.unread}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </aside>

              {/* Active Conversation OR Clean WhatsApp Web Empty State */}
              {!activeChat ? (
                <section className="hidden flex-col items-center justify-center bg-[#f0f2f5] px-8 text-center md:flex dark:bg-[#222e35]/40">
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[#e9edef] text-[#008069] dark:bg-[#202c33] dark:text-[#00a884]">
                    <MessageCircle className="h-8 w-8" />
                  </div>
                  <h2 className="mt-5 text-[26px] font-light text-[#41525d] dark:text-[#e9edef]">
                    Dostify for Web
                  </h2>
                  <p className="mt-2 max-w-md text-sm text-[#667781] dark:text-[#8696a0]">
                    Send messages, voice notes, and start audio or video calls directly from your browser.
                  </p>
                  <div className="mt-6 flex gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        loadDirectory('');
                        setShowNewChatModal(true);
                      }}
                      className="rounded-lg bg-[#008069] px-4 py-2 text-xs font-semibold text-white hover:bg-[#006d59] dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      New chat
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        loadDirectory('');
                        setShowNewGroupModal(true);
                      }}
                      className="rounded-lg border border-[#d1d7db] bg-white px-4 py-2 text-xs font-semibold hover:bg-[#f5f6f6] dark:border-[#2a3942] dark:bg-[#111b21]"
                    >
                      New group
                    </button>
                  </div>
                  <div className="mt-10 flex items-center gap-1.5 text-xs text-[#8696a0]">
                    <Lock className="h-3 w-3" /> Real-time encrypted signaling
                  </div>
                </section>
              ) : (
                <section
                  className={`${
                    mobileChatOpen ? 'flex' : 'hidden md:flex'
                  } chat-canvas-light chat-canvas-dark min-h-0 flex-col`}
                >
                  <header className="flex h-[59px] shrink-0 items-center gap-2.5 border-b border-[#e9edef] bg-[#f0f2f5] px-3 dark:border-[#222e35] dark:bg-[#202c33]">
                    <button
                      type="button"
                      onClick={() => setMobileChatOpen(false)}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] md:hidden dark:text-[#aebac1]"
                      aria-label="Back to chats"
                    >
                      <ChevronLeft className="h-6 w-6" />
                    </button>
                    <AvatarCircle
                      name={activeChat.name}
                      hue={activeChat.hue}
                      size={40}
                      online={activeChat.online || otherOnlinePeers.length > 0}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15.5px] font-medium">{activeChat.name}</div>
                      <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">
                        {typingPeer
                          ? 'typing…'
                          : otherOnlinePeers.length > 0
                            ? 'online'
                            : activeChat.type === 'group'
                              ? `${activeChat.memberCount || 1} member${(activeChat.memberCount || 1) > 1 ? 's' : ''}`
                              : activeChat.lastSeen
                                ? `last seen ${formatRelative(activeChat.lastSeen)}`
                                : 'offline'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => startOutgoingCall('video')}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                      aria-label="Video call"
                    >
                      <Video className="h-[19px] w-[19px]" />
                    </button>
                    <button
                      type="button"
                      onClick={() => startOutgoingCall('audio')}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                      aria-label="Voice call"
                    >
                      <Phone className="h-[17px] w-[17px]" />
                    </button>
                    <button
                      type="button"
                      onClick={() => copyInviteLink(activeChat.id)}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                      title="Copy invite link"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                  </header>

                  <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto px-4 py-4 md:px-12">
                    {activeChat.messages.length === 0 ? (
                      <div className="m-auto rounded-lg bg-white/90 px-4 py-2 text-xs text-[#54656f] shadow-sm dark:bg-[#182229] dark:text-[#8696a0]">
                        No messages yet. Say hello to start the conversation.
                      </div>
                    ) : (
                      activeChat.messages.map((m) => (
                        <div
                          key={m.id}
                          className={`group flex flex-col ${m.sender === 'me' ? 'items-end' : 'items-start'}`}
                        >
                          <div
                            className={`flex max-w-[82%] items-center gap-1.5 md:max-w-[65%] ${
                              m.sender === 'me' ? 'flex-row-reverse' : ''
                            }`}
                          >
                            <div
                              className={`rounded-lg px-2.5 py-1.5 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)] ${
                                m.sender === 'me'
                                  ? 'rounded-tr-none bg-[#d9fdd3] text-[#111b21] dark:bg-[#005c4b] dark:text-[#e9edef]'
                                  : 'rounded-tl-none bg-white text-[#111b21] dark:bg-[#202c33] dark:text-[#e9edef]'
                              }`}
                            >
                              {activeChat.type === 'group' && m.sender === 'other' && m.senderName && (
                                <div className="mb-0.5 text-[12px] font-semibold text-[#008069] dark:text-[#00a884]">
                                  {m.senderName}
                                </div>
                              )}
                              {m.replyPreview && (
                                <div className="mb-1 rounded border-l-2 border-[#00a884] bg-black/5 px-2 py-1 text-xs opacity-80 dark:bg-black/25">
                                  {m.replyPreview}
                                </div>
                              )}
                              {m.type === 'audio' && m.audioUrl ? (
                                <VoiceBubble src={m.audioUrl} duration={m.duration || '00:01'} />
                              ) : m.type === 'image' && m.imageUrl ? (
                                <img
                                  src={m.imageUrl}
                                  alt={m.text}
                                  className="max-h-72 max-w-[260px] rounded-md object-cover"
                                />
                              ) : (
                                <div className="text-[14.2px] leading-[19px] whitespace-pre-wrap">{m.text}</div>
                              )}
                              <div className="mt-0.5 flex items-center justify-end gap-1 text-[10.5px] opacity-60 tabular-nums">
                                <span>{m.time}</span>
                                {m.sender === 'me' && (
                                  <CheckCheck className="h-3.5 w-3.5 text-[#53bdeb]" />
                                )}
                              </div>
                            </div>

                            <div className="flex opacity-0 transition group-hover:opacity-100">
                              <button
                                type="button"
                                onClick={() => setReplyTo(m)}
                                className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-[#54656f] shadow-sm dark:bg-[#202c33] dark:text-[#aebac1]"
                                title="Reply"
                              >
                                <Reply className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => reactToMessage(m.id, '👍')}
                                className="ml-1 flex h-7 w-7 items-center justify-center rounded-full bg-white text-xs shadow-sm dark:bg-[#202c33]"
                                title="React"
                              >
                                👍
                              </button>
                            </div>
                          </div>
                          {m.reactions && m.reactions.length > 0 && (
                            <div className="-mt-1 flex gap-1 px-2">
                              {m.reactions.map((r) => (
                                <button
                                  key={r}
                                  type="button"
                                  onClick={() => reactToMessage(m.id, r)}
                                  className="rounded-full border border-[#e9edef] bg-white px-1.5 py-0.5 text-[11px] shadow-sm dark:border-[#222e35] dark:bg-[#202c33]"
                                >
                                  {r}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                    <div ref={bottomRef} />
                  </div>

                  {/* Composer */}
                  <div className="shrink-0 bg-[#f0f2f5] dark:bg-[#202c33]">
                    {replyTo && (
                      <div className="flex items-center gap-2 border-b border-[#e9edef] px-4 py-2 text-xs dark:border-[#222e35]">
                        <div className="min-w-0 flex-1 border-l-2 border-[#00a884] pl-2.5">
                          <div className="font-semibold text-[#008069] dark:text-[#00a884]">Replying to</div>
                          <div className="truncate text-[#667781] dark:text-[#8696a0]">{replyTo.text}</div>
                        </div>
                        <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply">
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    )}

                    {showEmoji && (
                      <div className="flex flex-wrap gap-1 border-b border-[#e9edef] px-3 py-2 dark:border-[#222e35]">
                        {QUICK_EMOJIS.map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => setDraft((d) => d + em)}
                            className="h-8 w-8 rounded-md text-lg hover:bg-black/5 dark:hover:bg-white/5"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    )}

                    <form onSubmit={sendMessage} className="flex items-center gap-1.5 px-3 py-2">
                      <input
                        ref={fileInputRef}
                        type="file"
                        className="hidden"
                        onChange={handleAttachFile}
                      />
                      <button
                        type="button"
                        onClick={() => setShowEmoji((s) => !s)}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                        aria-label="Emoji"
                      >
                        <Smile className="h-5 w-5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                        aria-label="Attach file"
                      >
                        <Paperclip className="h-5 w-5" />
                      </button>
                      <input
                        value={recording ? `Recording… ${formatDuration(recSec)}` : draft}
                        disabled={recording}
                        onChange={(e) => {
                          setDraft(e.target.value);
                          sendSignal({ type: 'chat-typing', active: e.target.value.trim().length > 0 });
                        }}
                        placeholder="Type a message"
                        className="min-w-0 flex-1 rounded-lg bg-white px-3.5 py-2.5 text-[14.5px] outline-none placeholder:text-[#667781] dark:bg-[#2a3942] dark:placeholder:text-[#8696a0]"
                      />
                      {draft.trim() ? (
                        <button
                          type="submit"
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5"
                          aria-label="Send"
                        >
                          <Send className="h-5 w-5 text-[#008069] dark:text-[#00a884]" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={toggleRecording}
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
                            recording
                              ? 'bg-[#d93848] text-white'
                              : 'text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/5'
                          }`}
                          aria-label="Record voice note"
                        >
                          <Mic className="h-5 w-5" />
                        </button>
                      )}
                    </form>
                  </div>
                </section>
              )}
            </div>
          )}

          {tab === 'status' && (
            <div className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-2xl space-y-4">
                <div className="flex items-center justify-between">
                  <h1 className="text-xl font-semibold">Status</h1>
                  <button
                    type="button"
                    onClick={() => setShowStatusComposer((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#008069] px-3.5 py-2 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add status
                  </button>
                </div>

                {showStatusComposer && (
                  <form
                    onSubmit={publishStatus}
                    className="rounded-xl border border-[#e9edef] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]"
                  >
                    <textarea
                      rows={3}
                      required
                      value={statusDraft}
                      onChange={(e) => setStatusDraft(e.target.value)}
                      placeholder="Write a 24-hour status update…"
                      className="w-full resize-none rounded-lg p-3 text-sm text-white outline-none placeholder:text-white/70"
                      style={{ backgroundColor: statusBg }}
                    />
                    <div className="mt-3 flex items-center justify-between">
                      <div className="flex gap-1.5">
                        {STATUS_PALETTE.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => setStatusBg(hex)}
                            className={`h-6 w-6 rounded-full border-2 ${
                              statusBg === hex ? 'border-[#111b21] dark:border-white' : 'border-transparent'
                            }`}
                            style={{ backgroundColor: hex }}
                            aria-label="Pick color"
                          />
                        ))}
                      </div>
                      <button
                        type="submit"
                        className="rounded-lg bg-[#008069] px-4 py-1.5 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                      >
                        Post
                      </button>
                    </div>
                  </form>
                )}

                <div className="rounded-xl border border-[#e9edef] bg-white dark:border-[#222e35] dark:bg-[#111b21]">
                  {statuses.length === 0 ? (
                    <div className="p-10 text-center text-sm text-[#667781] dark:text-[#8696a0]">
                      No status updates right now.
                    </div>
                  ) : (
                    statuses.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setViewingStatus(st)}
                        className="flex w-full items-center gap-3 border-b border-[#e9edef] p-3.5 text-left last:border-0 hover:bg-[#f5f6f6] dark:border-[#222e35] dark:hover:bg-[#202c33]"
                      >
                        <span className="rounded-full border-2 border-[#00a884] p-0.5">
                          <AvatarCircle name={st.userName} hue={st.userId.length} size={42} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{st.userName}</div>
                          <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                            {formatRelative(st.createdAt)}
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'calls' && (
            <div className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-2xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 className="text-xl font-semibold">Calls</h1>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => startOutgoingCall('audio', activeId || `call_${currentUser.id}`)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d7db] bg-white px-3 py-1.5 text-xs font-semibold hover:bg-[#f5f6f6] dark:border-[#2a3942] dark:bg-[#111b21]"
                    >
                      <Phone className="h-3.5 w-3.5 text-[#008069] dark:text-[#00a884]" /> Voice call
                    </button>
                    <button
                      type="button"
                      onClick={() => startOutgoingCall('video', activeId || `call_${currentUser.id}`)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#008069] px-3 py-1.5 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      <Video className="h-3.5 w-3.5" /> Video call
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-[#e9edef] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]">
                  <div className="text-sm font-medium">Join or create a call room</div>
                  <p className="mt-0.5 text-xs text-[#667781] dark:text-[#8696a0]">
                    Open the same room link on another device for live audio or video calling.
                  </p>
                  <form onSubmit={joinCallRoom} className="mt-3 flex flex-wrap gap-2">
                    <input
                      value={customRoomInput}
                      onChange={(e) => setCustomRoomInput(e.target.value)}
                      placeholder="Room code"
                      className="min-w-[160px] flex-1 rounded-lg border border-[#d1d7db] bg-[#f8f9fa] px-3 py-2 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#202c33]"
                    />
                    <button
                      type="submit"
                      className="rounded-lg bg-[#008069] px-4 py-2 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      Join
                    </button>
                    <button
                      type="button"
                      onClick={() => copyInviteLink()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d7db] px-3 py-2 text-xs font-semibold hover:bg-[#f5f6f6] dark:border-[#2a3942] dark:hover:bg-[#202c33]"
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy link
                    </button>
                  </form>
                </div>

                <div className="rounded-xl border border-[#e9edef] bg-white dark:border-[#222e35] dark:bg-[#111b21]">
                  {callLogs.length === 0 ? (
                    <div className="p-10 text-center text-sm text-[#667781] dark:text-[#8696a0]">
                      <PhoneCall className="mx-auto mb-2 h-6 w-6 opacity-50" />
                      No calls yet.
                    </div>
                  ) : (
                    callLogs.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center gap-3 border-b border-[#e9edef] p-3.5 last:border-0 dark:border-[#222e35]"
                      >
                        <AvatarCircle name={c.peerName} hue={c.kind === 'video' ? 0 : 1} size={42} />
                        <div className="min-w-0 flex-1">
                          <div className={`truncate font-medium ${c.direction === 'missed' ? 'text-[#d93848]' : ''}`}>
                            {c.peerName}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[#667781] dark:text-[#8696a0]">
                            {c.direction === 'missed' ? (
                              <PhoneMissed className="h-3 w-3 text-[#d93848]" />
                            ) : c.direction === 'in' ? (
                              <PhoneIncoming className="h-3 w-3 text-[#00a884]" />
                            ) : (
                              <PhoneOutgoing className="h-3 w-3 text-[#00a884]" />
                            )}
                            <span>{c.time}</span>
                            {c.durationSec > 0 && <span>· {formatDuration(c.durationSec)}</span>}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => startOutgoingCall(c.kind, c.roomId, c.peerName)}
                          className="flex h-9 w-9 items-center justify-center rounded-full text-[#008069] hover:bg-black/5 dark:text-[#00a884] dark:hover:bg-white/5"
                          aria-label="Call back"
                        >
                          {c.kind === 'video' ? <Video className="h-[18px] w-[18px]" /> : <Phone className="h-4 w-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteCallLog(c.id)}
                          className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                          aria-label="Delete call log"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'feed' && (
            <div className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-2xl space-y-4">
                <h1 className="text-xl font-semibold">Feed</h1>
                <form
                  onSubmit={publishPost}
                  className="rounded-xl border border-[#e9edef] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]"
                >
                  <textarea
                    rows={3}
                    value={postDraft}
                    onChange={(e) => setPostDraft(e.target.value)}
                    placeholder="Share an update…"
                    className="w-full resize-none rounded-lg bg-[#f0f2f5] p-3 text-sm outline-none dark:bg-[#202c33]"
                  />
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#667781] dark:text-[#8696a0]">
                      <ImageIcon className="h-4 w-4" /> Text updates live now
                    </span>
                    <button
                      type="submit"
                      className="rounded-lg bg-[#008069] px-4 py-1.5 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      Post
                    </button>
                  </div>
                </form>

                {posts.length === 0 ? (
                  <div className="rounded-xl border border-[#e9edef] bg-white p-10 text-center text-sm text-[#667781] dark:border-[#222e35] dark:bg-[#111b21] dark:text-[#8696a0]">
                    No posts yet.
                  </div>
                ) : (
                  posts.map((p) => {
                    const liked = p.likes.includes(currentUser.id);
                    return (
                      <article
                        key={p.id}
                        className="rounded-xl border border-[#e9edef] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]"
                      >
                        <div className="flex items-center gap-3">
                          <AvatarCircle name={p.userName} hue={p.userId.length} size={38} />
                          <div>
                            <div className="text-sm font-semibold">{p.userName}</div>
                            <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                              @{p.username} · {formatRelative(p.createdAt)}
                            </div>
                          </div>
                        </div>
                        <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap">{p.text}</p>
                        <div className="mt-3 border-t border-[#e9edef] pt-2.5 dark:border-[#222e35]">
                          <button
                            type="button"
                            onClick={() => toggleLike(p.id)}
                            className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                              liked ? 'text-[#d93848]' : 'text-[#667781] dark:text-[#8696a0]'
                            }`}
                          >
                            <Heart className={`h-4 w-4 ${liked ? 'fill-current' : ''}`} /> {p.likes.length}
                          </button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === 'friends' && (
            <div className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-2xl space-y-4">
                <h1 className="text-xl font-semibold">Contacts</h1>
                <div className="flex h-10 items-center gap-2.5 rounded-lg border border-[#e9edef] bg-white px-3 dark:border-[#222e35] dark:bg-[#111b21]">
                  <Search className="h-4 w-4 text-[#667781] dark:text-[#8696a0]" />
                  <input
                    value={directoryQuery}
                    onChange={(e) => {
                      setDirectoryQuery(e.target.value);
                      loadDirectory(e.target.value);
                    }}
                    placeholder="Search registered users by @username or Gmail"
                    className="w-full bg-transparent text-sm outline-none"
                  />
                </div>

                <div className="rounded-xl border border-[#e9edef] bg-white dark:border-[#222e35] dark:bg-[#111b21]">
                  {directoryUsers.length === 0 ? (
                    <div className="p-10 text-center text-sm text-[#667781] dark:text-[#8696a0]">
                      No other registered users found yet. Invite friends with your link.
                      <div className="mt-4">
                        <button
                          type="button"
                          onClick={() => copyInviteLink()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d7db] px-3.5 py-2 text-xs font-semibold hover:bg-[#f5f6f6] dark:border-[#2a3942] dark:hover:bg-[#202c33]"
                        >
                          <Copy className="h-3.5 w-3.5" /> Copy invite link
                        </button>
                      </div>
                    </div>
                  ) : (
                    directoryUsers.map((u) => (
                      <div
                        key={u.id}
                        className="flex items-center gap-3 border-b border-[#e9edef] p-3.5 last:border-0 dark:border-[#222e35]"
                      >
                        <AvatarCircle name={u.name} hue={u.avatarHue} size={42} online={u.online} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">{u.name}</div>
                          <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">
                            @{u.username} · {u.about}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openDirectWithUser(u)}
                          className="rounded-lg bg-[#008069] px-3.5 py-1.5 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                        >
                          Message
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'profile' && (
            <div className="flex-1 overflow-y-auto p-6">
              <div className="mx-auto max-w-xl space-y-4">
                <div className="flex items-center justify-between">
                  <h1 className="text-xl font-semibold">Profile</h1>
                  <button
                    type="button"
                    onClick={() => setDark((d) => !d)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d7db] bg-white px-3 py-1.5 text-xs font-medium dark:border-[#2a3942] dark:bg-[#111b21]"
                  >
                    {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    {dark ? 'Light' : 'Dark'}
                  </button>
                </div>

                <div className="rounded-xl border border-[#e9edef] bg-white p-6 dark:border-[#222e35] dark:bg-[#111b21]">
                  <div className="flex items-center gap-4">
                    <AvatarCircle
                      name={currentUser.name || currentUser.username}
                      hue={currentUser.avatarHue}
                      size={64}
                      online
                    />
                    <div className="min-w-0">
                      <div className="truncate text-lg font-semibold">{currentUser.name}</div>
                      <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">
                        @{currentUser.username} · {currentUser.email}
                      </div>
                    </div>
                  </div>

                  {profileError && (
                    <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                      {profileError}
                    </div>
                  )}

                  <form onSubmit={handleSaveProfile} className="mt-5 space-y-3.5">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-[#667781] dark:text-[#8696a0]">Name</span>
                      <input
                        value={profileName}
                        onChange={(e) => setProfileName(e.target.value)}
                        className="w-full rounded-lg border border-[#d1d7db] bg-transparent px-3 py-2 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942]"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-[#667781] dark:text-[#8696a0]">Username</span>
                      <input
                        value={profileUsername}
                        onChange={(e) => setProfileUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                        className="w-full rounded-lg border border-[#d1d7db] bg-transparent px-3 py-2 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942]"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-[#667781] dark:text-[#8696a0]">About</span>
                      <input
                        value={profileAbout}
                        onChange={(e) => setProfileAbout(e.target.value)}
                        className="w-full rounded-lg border border-[#d1d7db] bg-transparent px-3 py-2 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942]"
                      />
                    </label>
                    <div className="flex items-center justify-between pt-2">
                      <button
                        type="submit"
                        disabled={profileSaving}
                        className="rounded-lg bg-[#008069] px-4 py-2 text-xs font-semibold text-white hover:bg-[#006d59] disabled:opacity-60 dark:bg-[#00a884] dark:text-[#0b141a]"
                      >
                        {profileSaving ? 'Saving…' : 'Save changes'}
                      </button>
                      <button
                        type="button"
                        onClick={handleSignOut}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#d1d7db] px-3.5 py-2 text-xs font-semibold text-[#d93848] hover:bg-red-50 dark:border-[#2a3942] dark:hover:bg-red-950/30"
                      >
                        <LogOut className="h-3.5 w-3.5" /> Sign out
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      {!mobileChatOpen && (
        <nav className="grid h-[60px] shrink-0 grid-cols-5 border-t border-[#e9edef] bg-white md:hidden dark:border-[#222e35] dark:bg-[#202c33]">
          {(
            [
              ['chats', MessageCircle, 'Chats'],
              ['status', CircleDashed, 'Status'],
              ['calls', Phone, 'Calls'],
              ['feed', Newspaper, 'Feed'],
              ['profile', Users, 'Profile'],
            ] as const
          ).map(([key, IconComp, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                tab === key ? 'text-[#008069] dark:text-[#00a884]' : 'text-[#54656f] dark:text-[#aebac1]'
              }`}
            >
              <IconComp className="h-5 w-5" />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      )}

      {/* New Chat Modal */}
      {showNewChatModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#e9edef] bg-white p-5 shadow-xl dark:border-[#222e35] dark:bg-[#111b21]">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">New chat</h2>
              <button type="button" onClick={() => setShowNewChatModal(false)} aria-label="Close">
                <X className="h-5 w-5" />
              </button>
            </div>
            <input
              value={directoryQuery}
              onChange={(e) => {
                setDirectoryQuery(e.target.value);
                loadDirectory(e.target.value);
              }}
              placeholder="Search by @username or Gmail"
              className="mt-3 w-full rounded-lg border border-[#d1d7db] bg-[#f8f9fa] px-3 py-2 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#202c33]"
            />
            <div className="mt-3 max-h-64 overflow-y-auto">
              {directoryUsers.length === 0 ? (
                <div className="py-6 text-center text-xs text-[#667781] dark:text-[#8696a0]">
                  No registered users found yet.
                </div>
              ) : (
                directoryUsers.map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => openDirectWithUser(u)}
                    className="flex w-full items-center gap-3 rounded-lg p-2.5 text-left hover:bg-[#f5f6f6] dark:hover:bg-[#202c33]"
                  >
                    <AvatarCircle name={u.name} hue={u.avatarHue} size={38} online={u.online} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{u.name}</div>
                      <div className="truncate text-xs text-[#667781] dark:text-[#8696a0]">@{u.username}</div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* New Group Modal */}
      {showNewGroupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={createGroupChat}
            className="w-full max-w-md rounded-xl border border-[#e9edef] bg-white p-5 shadow-xl dark:border-[#222e35] dark:bg-[#111b21]"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">New group</h2>
              <button type="button" onClick={() => setShowNewGroupModal(false)} aria-label="Close">
                <X className="h-5 w-5" />
              </button>
            </div>
            <input
              required
              value={groupNameInput}
              onChange={(e) => setGroupNameInput(e.target.value)}
              placeholder="Group name"
              className="mt-3 w-full rounded-lg border border-[#d1d7db] bg-[#f8f9fa] px-3 py-2 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#202c33]"
            />
            {directoryUsers.length > 0 && (
              <div className="mt-3 max-h-48 overflow-y-auto">
                {directoryUsers.map((u) => {
                  const picked = selectedGroupMembers.includes(u.id);
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() =>
                        setSelectedGroupMembers((prev) =>
                          picked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                        )
                      }
                      className="flex w-full items-center gap-3 rounded-lg p-2 text-left hover:bg-[#f5f6f6] dark:hover:bg-[#202c33]"
                    >
                      <AvatarCircle name={u.name} hue={u.avatarHue} size={34} />
                      <span className="flex-1 truncate text-sm">{u.name}</span>
                      {picked && <Check className="h-4 w-4 text-[#008069] dark:text-[#00a884]" />}
                    </button>
                  );
                })}
              </div>
            )}
            <button
              type="submit"
              className="mt-4 w-full rounded-lg bg-[#008069] py-2 text-sm font-semibold text-white hover:bg-[#006d59] dark:bg-[#00a884] dark:text-[#0b141a]"
            >
              Create group
            </button>
          </form>
        </div>
      )}

      {/* Status Viewer */}
      {viewingStatus && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-white"
          style={{ backgroundColor: viewingStatus.bg }}
        >
          <div className="absolute top-4 right-4 left-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <AvatarCircle name={viewingStatus.userName} hue={viewingStatus.userId.length} size={36} />
              <div>
                <div className="text-sm font-semibold">{viewingStatus.userName}</div>
                <div className="text-xs text-white/75">{formatRelative(viewingStatus.createdAt)}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setViewingStatus(null)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black/25"
              aria-label="Close"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <p className="max-w-lg text-center text-2xl leading-snug font-medium">{viewingStatus.text}</p>
        </div>
      )}
    </div>
  );
}
