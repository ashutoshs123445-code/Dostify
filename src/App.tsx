import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, CheckCheck, ChevronLeft, CircleDashed, Copy, Heart, Image as ImageIcon,
  LogOut, MessageCircle, Mic, Moon, Newspaper, Paperclip, Pause, Phone,
  PhoneCall, PhoneOff, Play, Plus, Reply, Search, Send, Smile, Sun,
  Trash2, Users, Video, X,
} from 'lucide-react';
import { CallOverlay, IncomingCallCard } from './components/CallOverlay';
import type {
  ActiveCallSession,
  CallKind,
  CallLogEntry,
  ChatThread,
  Msg,
  PeerSummary,
  RtcConfigResponse,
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

const INITIAL_CHATS: ChatThread[] = [
  {
    id: 'aarav',
    name: 'Aarav Sharma',
    online: true,
    lastSeen: 'online',
    unread: 2,
    lastTime: '2:41 PM',
    hue: 162,
    messages: [
      { id: 'm1', sender: 'other', text: 'Bhai aaj lab assignment submit karna hai ya kal?', time: '2:38 PM' },
      { id: 'm2', sender: 'me', text: 'Aaj shaam 5 baje tak portal par upload karna hai.', time: '2:39 PM' },
      { id: 'm3', sender: 'other', text: 'Sahi hai, maine diagram bana liya hai. Video call par review karein?', time: '2:41 PM', reactions: ['👍'] },
    ],
  },
  {
    id: 'group_cs',
    name: 'CS Batch 2026',
    isGroup: true,
    members: 18,
    lastSeen: '18 members',
    unread: 4,
    lastTime: '1:55 PM',
    hue: 215,
    messages: [
      { id: 'g1', sender: 'other', senderName: 'Priya Verma', text: 'Notes Drive folder mein upload kar diye hain sabke liye.', time: '1:40 PM', reactions: ['❤️', '🙏'] },
      { id: 'g2', sender: 'other', senderName: 'Rohan Mehta', text: 'Thank you! DBMS wale unit 3 bhi mil jayenge kya?', time: '1:48 PM' },
      { id: 'g3', sender: 'me', text: 'Haan main 3 baje bhej dunga PDF yahan group mein.', time: '1:55 PM' },
    ],
  },
  {
    id: 'neha',
    name: 'Neha Patel',
    lastSeen: 'last seen today at 12:20 PM',
    unread: 0,
    lastTime: '12:20 PM',
    hue: 335,
    messages: [
      { id: 'n1', sender: 'other', text: 'Fest ke posters ready ho gaye! Sham ko final check kar lete hain.', time: '12:20 PM' },
    ],
  },
];

const QUICK_EMOJIS = ['😀', '😂', '❤️', '🔥', '👍', '🙏', '🎉', '😎', '🤝', '✨', '☕', '📚'];

const INITIAL_POSTS = [
  {
    id: 'p1',
    name: 'Priya Verma',
    username: 'priya_v',
    time: '45m ago',
    text: 'Canteen ki adrak wali chai aur shaam ki coding session — semester survive karne ka best combo.',
    likes: 24,
    liked: false,
    comments: 5,
    hue: 32,
  },
  {
    id: 'p2',
    name: 'Aarav Sharma',
    username: 'aarav_s',
    time: '3h ago',
    text: 'Weekend hackathon ke liye 1 backend developer chahiye. DM karo agar interest ho.',
    likes: 18,
    liked: false,
    comments: 7,
    hue: 162,
  },
];

const STATUS_ITEMS = [
  { id: 's1', name: 'Aarav Sharma', time: '25m ago', bg: '#008069', text: 'Library 2nd floor — anyone coming for DSA practice?' },
  { id: 's2', name: 'Priya Verma', time: '2h ago', bg: '#1e3a8a', text: 'Annual tech fest registrations open till Friday!' },
];

function getInitialRoomFromUrl(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('room') || '';
    return /^[a-zA-Z0-9_-]{1,60}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function getOrCreatePeerId(): string {
  try {
    const key = 'dostify_session_peer';
    const existing = window.sessionStorage.getItem(key);
    if (existing && /^[a-zA-Z0-9_-]{4,40}$/.test(existing)) return existing;
    const created = `u_${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(key, created);
    return created;
  } catch {
    return `u_${Math.random().toString(36).slice(2, 10)}`;
  }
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
  const initial = (name.trim()[0] || 'D').toUpperCase();
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        className="flex h-full w-full items-center justify-center rounded-full font-bold text-white select-none"
        style={{
          fontSize: Math.round(size * 0.4),
          background: `linear-gradient(135deg, hsl(${hue} 58% 46%), hsl(${(hue + 28) % 360} 58% 34%))`,
        }}
      >
        {initial}
      </span>
      {online && (
        <span className="absolute right-0 bottom-0 h-3 w-3 rounded-full border-2 border-white bg-emerald-500 dark:border-[#111b21]" />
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
    <div className="flex min-w-[190px] items-center gap-2.5 py-0.5">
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
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#008069] text-white dark:bg-[#00a884] dark:text-[#0b141a]"
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
      >
        {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 translate-x-0.5" />}
      </button>
      <div className="flex-1">
        <div className="h-1.5 w-full rounded-full bg-black/15 dark:bg-white/20">
          <div
            className={`h-full rounded-full bg-[#008069] transition-all dark:bg-[#00a884] ${
              playing ? 'w-2/3' : 'w-1/4'
            }`}
          />
        </div>
        <div className="mt-1 text-[11px] opacity-75 tabular-nums">{duration}</div>
      </div>
    </div>
  );
}

export default function App() {
  const [dark, setDark] = useState(false);
  const [tab, setTab] = useState<Tab>('chats');
  const [showAuthPreview, setShowAuthPreview] = useState(false);
  const [otpStep, setOtpStep] = useState<'email' | 'otp'>('email');
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [myName, setMyName] = useState(() => {
    try {
      return window.sessionStorage.getItem('dostify_display_name') || 'Ashutosh';
    } catch {
      return 'Ashutosh';
    }
  });
  const peerIdRef = useRef<string>(getOrCreatePeerId());

  const urlRoom = useMemo(() => getInitialRoomFromUrl(), []);
  const [chats, setChats] = useState<ChatThread[]>(() => {
    if (!urlRoom || INITIAL_CHATS.some((c) => c.id === urlRoom)) return INITIAL_CHATS;
    return [
      {
        id: urlRoom,
        name: `Room · ${urlRoom}`,
        online: true,
        lastSeen: 'live room ready',
        unread: 0,
        lastTime: 'now',
        hue: 192,
        messages: [
          {
            id: `sys-${urlRoom}`,
            sender: 'other',
            senderName: 'Dostify',
            text: `Joined live room "${urlRoom}". Open this same link on another tab or phone to chat and call.`,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ],
      },
      ...INITIAL_CHATS,
    ];
  });
  const [activeId, setActiveId] = useState<string>(urlRoom || 'aarav');
  const [mobileChatOpen, setMobileChatOpen] = useState(Boolean(urlRoom));
  const [filter, setFilter] = useState<'all' | 'unread' | 'groups'>('all');
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [typingPeer, setTypingPeer] = useState<string | null>(null);

  // Voice recording
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Social
  const [posts, setPosts] = useState(INITIAL_POSTS);
  const [postDraft, setPostDraft] = useState('');
  const [viewingStatus, setViewingStatus] = useState<(typeof STATUS_ITEMS)[number] | null>(null);

  // Real-time signaling + WebRTC state
  const [rtcConfig, setRtcConfig] = useState<RtcConfigResponse | null>(null);
  const [onlinePeers, setOnlinePeers] = useState<PeerSummary[]>([]);
  const [callLogs, setCallLogs] = useState<CallLogEntry[]>([]);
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
  const [connState, setConnState] = useState<string>('new');
  const [callNotice, setCallNotice] = useState('');
  const [callSeconds, setCallSeconds] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [customRoomInput, setCustomRoomInput] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const rtcRef = useRef<WebRTCCallEngine | null>(null);
  const lkRef = useRef<LiveKitCallEngine | null>(null);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const incomingRef = useRef<typeof incomingCall>(null);
  const ringStopRef = useRef<(() => void) | null>(null);
  const activeIdRef = useRef<string>(activeId);
  const callSecondsRef = useRef<number>(0);
  const startingCallRef = useRef(false);

  activeCallRef.current = activeCall;
  incomingRef.current = incomingCall;
  activeIdRef.current = activeId;
  callSecondsRef.current = callSeconds;

  const showToast = useCallback((text: string) => {
    setToastMsg(text);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === text ? null : cur));
    }, 3000);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const sendSignal = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const refreshCallLogs = useCallback(async () => {
    try {
      const resp = await fetch('/api/calls');
      if (!resp.ok) return;
      const data = (await resp.json()) as { calls?: CallLogEntry[] };
      if (Array.isArray(data.calls)) setCallLogs(data.calls);
    } catch {
      // Keep current logs on transient network error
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
        await fetch('/api/calls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        await refreshCallLogs();
      } catch {
        // Non-fatal
      }
    },
    [refreshCallLogs],
  );

  const deleteCallLog = useCallback(
    async (id: string) => {
      try {
        await fetch(`/api/calls/${encodeURIComponent(id)}`, { method: 'DELETE' });
        setCallLogs((prev) => prev.filter((c) => c.id !== id));
      } catch {
        showToast('Could not remove call entry.');
      }
    },
    [showToast],
  );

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

  const cleanupCall = useCallback((logDirection?: 'in' | 'out' | 'missed') => {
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
  }, [persistCallLog]);

  // Initial config + call logs load
  useEffect(() => {
    fetchRtcConfig().then(setRtcConfig);
    refreshCallLogs();
  }, [refreshCallLogs]);

  // Load room history from API whenever switching rooms
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/rooms/${encodeURIComponent(activeId)}/messages`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { messages?: Array<{ id: string; senderId: string; senderName: string; text: string; time: string; replyPreview?: string; reactions?: string[] }> } | null) => {
        if (cancelled || !data?.messages || data.messages.length === 0) return;
        const mapped: Msg[] = data.messages.map((m) => ({
          id: m.id,
          sender: m.senderId === peerIdRef.current ? 'me' : 'other',
          senderId: m.senderId,
          senderName: m.senderName,
          text: m.text,
          time: m.time,
          replyPreview: m.replyPreview,
          reactions: m.reactions || [],
        }));
        setChats((prev) =>
          prev.map((c) => {
            if (c.id !== activeId) return c;
            const existingIds = new Set(c.messages.map((x) => x.id));
            const additions = mapped.filter((x) => !existingIds.has(x.id));
            return additions.length > 0 ? { ...c, messages: [...c.messages, ...additions] } : c;
          }),
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  // WebSocket signaling connection per active room
  useEffect(() => {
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
            peerId: peerIdRef.current,
            name: myName,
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
          const list = Array.isArray(data.peers) ? (data.peers as PeerSummary[]) : [];
          setOnlinePeers(list);
          return;
        }

        if (type === 'chat-typing') {
          const fromId = String(data.peerId || '');
          if (fromId !== peerIdRef.current) {
            setTypingPeer(data.active ? String(data.name || 'Friend') : null);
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
            sender: msg.senderId === peerIdRef.current ? 'me' : 'other',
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
            fromName: String(data.fromName || 'Dostify Friend'),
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
          if (lkRef.current) {
            return;
          }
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
            setCallNotice('Could not answer video/audio offer.');
          }
          return;
        }

        if (type === 'rtc-answer') {
          const sdp = data.sdp as RTCSessionDescriptionInit | undefined;
          if (!sdp) return;
          try {
            await rtcRef.current?.handleAnswer(sdp);
          } catch {
            setCallNotice('Connection answer error.');
          }
          return;
        }

        if (type === 'rtc-ice') {
          const candidate = data.candidate as RTCIceCandidateInit | undefined;
          if (!candidate) return;
          await rtcRef.current?.addIceCandidate(candidate);
        }
      };

      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2200);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [activeId, myName, rtcConfig?.wsPath, getOrCreateEngine, cleanupCall, showToast]);

  // Incoming ringtone effect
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

  // Active call timer
  useEffect(() => {
    if (!activeCall || (activeCall.phase !== 'connected' && connState !== 'connected')) return;
    const t = window.setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [activeCall, connState]);

  const activeChat = useMemo(() => chats.find((c) => c.id === activeId) || chats[0], [chats, activeId]);
  const otherOnlinePeers = useMemo(
    () => onlinePeers.filter((p) => p.peerId !== peerIdRef.current),
    [onlinePeers],
  );

  const inviteUrl = useMemo(() => {
    const url = new URL(window.location.href);
    url.searchParams.set('room', activeCall?.roomId || activeId);
    return url.toString();
  }, [activeCall?.roomId, activeId]);

  const filteredChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return chats.filter((c) => {
      if (filter === 'unread' && c.unread === 0) return false;
      if (filter === 'groups' && !c.isGroup) return false;
      if (q && !c.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [chats, filter, search]);

  const totalUnread = useMemo(() => chats.reduce((s, c) => s + c.unread, 0), [chats]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeChat?.messages.length, activeId]);

  const copyRoomInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      showToast('Room invite link copied! Open on another device/tab to call.');
      window.setTimeout(() => setCopiedInvite(false), 1800);
    } catch {
      showToast('Could not copy link automatically.');
    }
  };

  const selectChat = (id: string) => {
    setActiveId(id);
    setMobileChatOpen(true);
    setTypingPeer(null);
    setChats((prev) => prev.map((c) => (c.id === id ? { ...c, unread: 0 } : c)));
  };

  const joinCustomRoom = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = customRoomInput.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40);
    if (!cleaned) return;
    if (!chats.some((c) => c.id === cleaned)) {
      setChats((prev) => [
        {
          id: cleaned,
          name: `Room · ${cleaned}`,
          online: true,
          lastSeen: 'live room ready',
          unread: 0,
          lastTime: 'now',
          hue: 192,
          messages: [],
        },
        ...prev,
      ]);
    }
    setActiveId(cleaned);
    setTab('chats');
    setMobileChatOpen(true);
    setCustomRoomInput('');
    showToast(`Switched to live room "${cleaned}"`);
  };

  const startOutgoingCall = async (kind: CallKind, targetName?: string, targetHue?: number) => {
    if (!activeChat || startingCallRef.current || activeCallRef.current) return;
    startingCallRef.current = true;
    const callId = `c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const peerTarget = otherOnlinePeers[0];
    const session: ActiveCallSession = {
      callId,
      roomId: activeChat.id,
      peerId: peerTarget?.peerId || '',
      peerName: peerTarget?.name || targetName || activeChat.name,
      kind,
      role: 'caller',
      hue: targetHue ?? activeChat.hue,
      phase: 'outgoing',
    };
    activeCallRef.current = session;
    setActiveCall(session);
    setCallSeconds(0);
    setCallNotice(
      peerTarget
        ? ''
        : 'Waiting for another person to open this room link. Tap "Invite link" to test live audio/video.',
    );

    try {
      const useLiveKit = Boolean(rtcConfig?.livekitConfigured);
      let connectedViaLiveKit = false;
      if (useLiveKit) {
        const tok = await requestLiveKitToken({
          roomName: activeChat.id,
          identity: peerIdRef.current,
          participantName: myName,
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
            if (activeCallRef.current?.callId !== callId) return;
            setCallNotice('Switching to direct WebRTC call…');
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
        roomId: activeChat.id,
      });
    } finally {
      startingCallRef.current = false;
    }
  };

  const acceptIncomingCall = async () => {
    const inc = incomingCall;
    if (!inc || startingCallRef.current || activeCallRef.current) return;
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
      hue: 162,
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
          identity: peerIdRef.current,
          participantName: myName,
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

      sendSignal({
        type: 'call-accept',
        to: inc.from,
        callId: inc.callId,
        kind: inc.kind,
      });
    } finally {
      startingCallRef.current = false;
    }
  };

  const declineIncomingCall = () => {
    const inc = incomingCall;
    if (!inc) return;
    sendSignal({
      type: 'call-reject',
      to: inc.from,
      callId: inc.callId,
    });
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
    sendSignal({
      type: 'call-end',
      to: cur.peerId || '',
      callId: cur.callId,
    });
    const dir = cur.phase === 'connected' || connState === 'connected'
      ? (cur.role === 'caller' ? 'out' : 'in')
      : (cur.role === 'caller' ? 'missed' : 'in');
    cleanupCall(dir);
  };

  const sendMessage = (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || !activeChat) return;
    const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const id = `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const msg: Msg = {
      id,
      sender: 'me',
      senderId: peerIdRef.current,
      senderName: myName,
      text,
      time: now,
      replyPreview: replyTo?.text,
    };
    setChats((prev) =>
      prev.map((c) =>
        c.id === activeChat.id ? { ...c, lastTime: now, messages: [...c.messages, msg] } : c,
      ),
    );
    sendSignal({
      type: 'chat-message',
      id,
      text,
      replyPreview: replyTo?.text || '',
    });
    sendSignal({ type: 'chat-typing', active: false });
    setDraft('');
    setReplyTo(null);
    setShowEmoji(false);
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
        const durSec = Math.max(1, Math.round((Date.now() - start) / 1000));
        const dur = formatDuration(durSec);
        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setChats((prev) =>
          prev.map((c) =>
            c.id === activeChat.id
              ? {
                  ...c,
                  lastTime: now,
                  messages: [
                    ...c.messages,
                    {
                      id: `a-${Date.now()}`,
                      sender: 'me',
                      text: 'Voice message',
                      type: 'audio',
                      audioUrl: url,
                      duration: dur,
                      time: now,
                    },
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
      showToast('Microphone permission needed for voice notes.');
    }
  };

  const publishPost = (e: React.FormEvent) => {
    e.preventDefault();
    const t = postDraft.trim();
    if (!t) return;
    setPosts((prev) => [
      {
        id: `p-${Date.now()}`,
        name: myName,
        username: myName.toLowerCase().replace(/[^a-z0-9]/g, '_') || 'you',
        time: 'just now',
        text: t,
        likes: 0,
        liked: false,
        comments: 0,
        hue: 162,
      },
      ...prev,
    ]);
    setPostDraft('');
  };

  const handleSaveName = (val: string) => {
    const clean = val.slice(0, 40);
    setMyName(clean);
    try {
      window.sessionStorage.setItem('dostify_display_name', clean);
    } catch {
      // Ignore storage errors
    }
  };

  if (showAuthPreview) {
    return (
      <div className="grid min-h-screen bg-[#f0f2f5] text-[#111b21] lg:grid-cols-[1.08fr_1fr] dark:bg-[#0b141a] dark:text-[#e9edef]">
        <div className="hidden flex-col justify-between bg-gradient-to-br from-[#008069] to-[#005c4b] p-12 text-white lg:flex">
          <div className="flex items-center gap-3 text-2xl font-extrabold tracking-tight">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white text-[#008069]">D</span>
            <span>Dostify</span>
          </div>
          <div className="max-w-md">
            <h1 className="text-5xl leading-tight font-extrabold tracking-tight">Apne log, apni duniya.</h1>
            <p className="mt-4 text-base text-white/90">
              Real-time messaging, voice notes, live WebRTC &amp; LiveKit audio/video calls, and 24-hour status updates.
            </p>
            <div className="mt-8 grid grid-cols-2 gap-5 border-t border-white/20 pt-6 text-sm">
              <div>
                <div className="font-bold">Gmail OTP only</div>
                <div className="text-white/80">6-digit email sign-in, no mobile number needed.</div>
              </div>
              <div>
                <div className="font-bold">HD Calling API</div>
                <div className="text-white/80">WebRTC signaling + LiveKit token server + TURN support.</div>
              </div>
            </div>
          </div>
          <div className="text-xs text-white/70">Dostify · Real-Time Messenger</div>
        </div>

        <div className="relative flex items-center justify-center p-6">
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            className="absolute top-4 right-4 flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 dark:border-[#222e35] dark:bg-[#111b21] dark:text-slate-300"
            aria-label="Toggle theme"
          >
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>

          <div className="w-full max-w-[400px] rounded-2xl border border-slate-200 bg-white p-7 shadow-sm dark:border-[#222e35] dark:bg-[#111b21]">
            <h2 className="text-xl font-bold">{otpStep === 'email' ? 'Sign in to Dostify' : 'Check your Gmail'}</h2>
            <p className="mt-1.5 text-sm text-[#667781] dark:text-[#8696a0]">
              {otpStep === 'email'
                ? 'Enter your Gmail address to receive a 6-digit verification code.'
                : `Enter the 6-digit code sent to ${otpEmail || 'your Gmail'}.`}
            </p>

            {otpStep === 'email' ? (
              <form
                className="mt-5 space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  setOtpStep('otp');
                }}
              >
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-[#3b4a54] dark:text-[#cfd8dd]">
                    Gmail address
                  </span>
                  <input
                    type="email"
                    required
                    value={otpEmail}
                    onChange={(e) => setOtpEmail(e.target.value)}
                    placeholder="yourname@gmail.com"
                    className="w-full rounded-xl border border-slate-200 bg-[#f5f6f8] px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#222e35] dark:bg-[#1f2c34]"
                  />
                </label>
                <button
                  type="submit"
                  className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white hover:bg-[#006d59] dark:bg-[#00a884] dark:text-[#0b141a]"
                >
                  Send 6-digit code
                </button>
              </form>
            ) : (
              <form
                className="mt-5 space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  setShowAuthPreview(false);
                }}
              >
                <input
                  type="text"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="• • • • • •"
                  className="w-full rounded-xl border border-slate-200 bg-[#f5f6f8] py-3 text-center text-2xl font-bold tracking-[0.5em] tabular-nums outline-none focus:border-[#008069] dark:border-[#222e35] dark:bg-[#1f2c34]"
                />
                <button
                  type="submit"
                  className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white hover:bg-[#006d59] dark:bg-[#00a884] dark:text-[#0b141a]"
                >
                  Verify &amp; open chats
                </button>
              </form>
            )}

            <button
              type="button"
              onClick={() => setShowAuthPreview(false)}
              className="mt-3 w-full rounded-xl border border-slate-200 py-2.5 text-sm font-semibold hover:bg-slate-50 dark:border-[#2f3e46] dark:hover:bg-[#1f2c34]"
            >
              Back to Messenger
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f0f2f5] text-[#111b21] dark:bg-[#0b141a] dark:text-[#e9edef]">
      {toastMsg && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-xl bg-[#111b21] px-4 py-2.5 text-xs font-semibold text-white shadow-xl md:bottom-6 dark:bg-[#233138]">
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

      <div className="grid min-h-0 flex-1 overflow-hidden md:grid-cols-[64px_1fr]">
        {/* Desktop Slim Rail */}
        <nav className="hidden flex-col items-center gap-1.5 border-r border-[#e5e8ec] bg-[#f0f2f5] py-3 md:flex dark:border-[#222e35] dark:bg-[#1f2c34]">
          <button
            type="button"
            onClick={() => setTab('chats')}
            className="mb-2 flex h-9 w-9 items-center justify-center rounded-xl bg-[#008069] text-sm font-extrabold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
            title="Dostify"
          >
            D
          </button>

          {(
            [
              ['chats', MessageCircle, 'Chats', totalUnread],
              ['status', CircleDashed, 'Status', 0],
              ['calls', Phone, 'Calls', 0],
              ['feed', Newspaper, 'Feed', 0],
              ['friends', Users, 'Friends', 0],
            ] as const
          ).map(([key, IconComp, label, count]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              title={label}
              className={`relative flex h-11 w-11 items-center justify-center rounded-xl transition ${
                tab === key
                  ? 'bg-[#e7f6f2] text-[#008069] dark:bg-[#00a884]/15 dark:text-[#00a884]'
                  : 'text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5'
              }`}
            >
              <IconComp className="h-5 w-5" />
              {count > 0 && (
                <span className="absolute top-1 right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#008069] px-1 text-[10px] font-bold text-white tabular-nums dark:bg-[#00a884] dark:text-[#0b141a]">
                  {count}
                </span>
              )}
            </button>
          ))}

          <div className="flex-1" />

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            title="Toggle theme"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
          >
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={() => setShowAuthPreview(true)}
            title="Gmail OTP sign-in"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
          >
            <LogOut className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => setTab('profile')} className="mt-1 rounded-full">
            <AvatarCircle name={myName} hue={162} size={34} />
          </button>
        </nav>

        {/* Main Content */}
        <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          {tab === 'chats' && (
            <div className="grid min-h-0 w-full flex-1 md:grid-cols-[340px_1fr]">
              {/* Sidebar */}
              <aside
                className={`${
                  mobileChatOpen ? 'hidden md:flex' : 'flex'
                } min-h-0 flex-col border-r border-[#e5e8ec] bg-white dark:border-[#222e35] dark:bg-[#111b21]`}
              >
                <div className="flex items-center gap-2 px-4 pt-3 pb-2">
                  <h1 className="flex-1 text-xl font-extrabold tracking-tight">Dostify</h1>
                  <button
                    type="button"
                    onClick={copyRoomInvite}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                    title="Copy call room invite link"
                  >
                    {copiedInvite ? <Check className="h-[18px] w-[18px] text-[#008069]" /> : <Copy className="h-[18px] w-[18px]" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('calls')}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                    title="Calls & rooms"
                  >
                    <PhoneCall className="h-[18px] w-[18px]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('friends')}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                    title="New chat"
                  >
                    <Plus className="h-5 w-5" />
                  </button>
                </div>

                <div className="space-y-2 border-b border-[#e5e8ec] px-3 pb-2.5 dark:border-[#222e35]">
                  <div className="flex h-9 items-center gap-2 rounded-lg bg-[#f5f6f8] px-3 dark:bg-[#1f2c34]">
                    <Search className="h-4 w-4 shrink-0 text-[#667781] dark:text-[#8696a0]" />
                    <input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Search chats"
                      className="w-full bg-transparent text-sm outline-none"
                    />
                  </div>
                  <div className="flex gap-1.5">
                    {(['all', 'unread', 'groups'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setFilter(f)}
                        className={`rounded-full px-3 py-1 text-xs font-semibold capitalize transition ${
                          filter === f
                            ? 'bg-[#e7f6f2] text-[#008069] dark:bg-[#00a884]/15 dark:text-[#00a884]'
                            : 'bg-[#f5f6f8] text-[#3b4a54] dark:bg-[#1f2c34] dark:text-[#cfd8dd]'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto">
                  {filteredChats.map((c) => {
                    const last = c.messages[c.messages.length - 1];
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => selectChat(c.id)}
                        className={`flex w-full items-center gap-3 border-b border-[#e5e8ec] px-3.5 py-3 text-left transition dark:border-[#222e35] ${
                          activeId === c.id
                            ? 'bg-[#f5f6f8] dark:bg-[#1f2c34]'
                            : 'hover:bg-[#f2f4f6] dark:hover:bg-[#1d282f]'
                        }`}
                      >
                        <AvatarCircle name={c.name} hue={c.hue} size={46} online={c.online} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-semibold">{c.name}</span>
                            <span
                              className={`shrink-0 text-[11.5px] tabular-nums ${
                                c.unread > 0
                                  ? 'font-bold text-[#008069] dark:text-[#00a884]'
                                  : 'text-[#667781] dark:text-[#8696a0]'
                              }`}
                            >
                              {c.lastTime}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1 truncate text-[13px] text-[#667781] dark:text-[#8696a0]">
                              {last?.sender === 'me' && (
                                <CheckCheck className="h-3.5 w-3.5 shrink-0 text-[#2595d6] dark:text-[#53bdeb]" />
                              )}
                              <span className="truncate">{last?.text || 'Say hi'}</span>
                            </span>
                            {c.unread > 0 && (
                              <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#008069] px-1.5 text-[11px] font-bold text-white tabular-nums dark:bg-[#00a884] dark:text-[#0b141a]">
                                {c.unread}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </aside>

              {/* Conversation Panel */}
              <section
                className={`${
                  mobileChatOpen ? 'flex' : 'hidden md:flex'
                } chat-canvas-light chat-canvas-dark min-h-0 flex-col`}
              >
                <header className="flex h-[60px] shrink-0 items-center gap-2.5 border-b border-[#e5e8ec] bg-white px-3 dark:border-[#222e35] dark:bg-[#111b21]">
                  <button
                    type="button"
                    onClick={() => setMobileChatOpen(false)}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] md:hidden dark:text-[#8696a0]"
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
                    <div className="truncate font-bold">{activeChat.name}</div>
                    <div
                      className={`truncate text-xs ${
                        typingPeer || otherOnlinePeers.length > 0 || activeChat.online
                          ? 'font-semibold text-[#008069] dark:text-[#00a884]'
                          : 'text-[#667781] dark:text-[#8696a0]'
                      }`}
                    >
                      {typingPeer
                        ? `${typingPeer} is typing…`
                        : otherOnlinePeers.length > 0
                          ? `${otherOnlinePeers.length} live peer${otherOnlinePeers.length > 1 ? 's' : ''} connected`
                          : activeChat.lastSeen}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => startOutgoingCall('audio')}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                    aria-label="Start voice call"
                    title="Real-time voice call"
                  >
                    <Phone className="h-[18px] w-[18px]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => startOutgoingCall('video')}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                    aria-label="Start video call"
                    title="Real-time video call"
                  >
                    <Video className="h-5 w-5" />
                  </button>
                </header>

                <div className="flex flex-1 flex-col gap-1.5 overflow-y-auto px-4 py-4 md:px-10">
                  <div className="mx-auto mb-2 rounded-lg bg-white/90 px-3 py-1 text-[11.5px] font-semibold text-[#3b4a54] shadow-sm dark:bg-[#1f2c34]/95 dark:text-[#cfd8dd]">
                    Today
                  </div>

                  {activeChat.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`group flex flex-col ${m.sender === 'me' ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`flex max-w-[82%] items-center gap-1.5 md:max-w-[68%] ${
                          m.sender === 'me' ? 'flex-row-reverse' : ''
                        }`}
                      >
                        <div
                          className={`rounded-xl px-3 py-2 shadow-sm ${
                            m.sender === 'me'
                              ? 'rounded-tr-xs bg-[#d9fdd3] text-[#111b21] dark:bg-[#005c4b] dark:text-[#e9edef]'
                              : 'rounded-tl-xs bg-white text-[#111b21] dark:bg-[#202c33] dark:text-[#e9edef]'
                          }`}
                        >
                          {m.sender === 'other' && m.senderName && (
                            <div className="mb-0.5 text-xs font-bold text-[#008069] dark:text-[#00a884]">
                              {m.senderName}
                            </div>
                          )}
                          {m.replyPreview && (
                            <div className="mb-1.5 rounded-md bg-black/5 px-2 py-1 text-xs opacity-85 dark:bg-black/25">
                              {m.replyPreview}
                            </div>
                          )}
                          {m.type === 'audio' && m.audioUrl ? (
                            <VoiceBubble src={m.audioUrl} duration={m.duration || '00:01'} />
                          ) : (
                            <div className="text-[14px] leading-snug whitespace-pre-wrap">{m.text}</div>
                          )}
                          <div className="mt-1 flex items-center justify-end gap-1 text-[10.5px] opacity-65 tabular-nums">
                            <span>{m.time}</span>
                            {m.sender === 'me' && (
                              <CheckCheck className="h-3.5 w-3.5 text-[#2595d6] dark:text-[#53bdeb]" />
                            )}
                          </div>
                        </div>

                        <div className="flex opacity-0 transition group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => setReplyTo(m)}
                            className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-[#667781] shadow-sm dark:bg-[#1f2c34] dark:text-[#cfd8dd]"
                            title="Reply"
                          >
                            <Reply className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => reactToMessage(m.id, '❤️')}
                            className="ml-1 flex h-7 w-7 items-center justify-center rounded-full bg-white text-sm shadow-sm dark:bg-[#1f2c34]"
                            title="React"
                          >
                            ❤️
                          </button>
                        </div>
                      </div>
                      {m.reactions && m.reactions.length > 0 && (
                        <div className="-mt-1.5 flex gap-1 px-2">
                          {m.reactions.map((r) => (
                            <button
                              key={r}
                              type="button"
                              onClick={() => reactToMessage(m.id, r)}
                              className="rounded-full border border-[#e5e8ec] bg-white px-2 py-0.5 text-xs shadow-sm dark:border-[#222e35] dark:bg-[#1f2c34]"
                            >
                              {r}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                  <div ref={bottomRef} />
                </div>

                {/* Composer */}
                <div className="shrink-0 border-t border-[#e5e8ec] bg-white dark:border-[#222e35] dark:bg-[#111b21]">
                  {replyTo && (
                    <div className="flex items-center gap-2 border-b border-[#e5e8ec] bg-[#f5f6f8] px-4 py-2 text-xs dark:border-[#222e35] dark:bg-[#1f2c34]">
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-[#008069] dark:text-[#00a884]">Replying to message</div>
                        <div className="truncate text-[#667781] dark:text-[#8696a0]">{replyTo.text}</div>
                      </div>
                      <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply">
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  )}

                  {showEmoji && (
                    <div className="flex flex-wrap gap-1 border-b border-[#e5e8ec] px-3 py-2 dark:border-[#222e35]">
                      {QUICK_EMOJIS.map((em) => (
                        <button
                          key={em}
                          type="button"
                          onClick={() => setDraft((d) => d + em)}
                          className="h-8 w-8 rounded-lg text-lg hover:bg-black/5 dark:hover:bg-white/5"
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  )}

                  <form onSubmit={sendMessage} className="flex items-center gap-1.5 px-2.5 py-2">
                    <button
                      type="button"
                      onClick={() => setShowEmoji((s) => !s)}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                      aria-label="Emoji"
                    >
                      <Smile className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraft((d) => d || 'Notes_Unit3.pdf')}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#667781] hover:bg-black/5 dark:text-[#8696a0] dark:hover:bg-white/5"
                      aria-label="Attach"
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
                      className="min-w-0 flex-1 rounded-full bg-[#f5f6f8] px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-[#008069]/30 dark:bg-[#1f2c34]"
                    />
                    {draft.trim() ? (
                      <button
                        type="submit"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#008069] text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                        aria-label="Send"
                      >
                        <Send className="h-[18px] w-[18px]" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={toggleRecording}
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white ${
                          recording ? 'bg-[#d93848]' : 'bg-[#008069] dark:bg-[#00a884] dark:text-[#0b141a]'
                        }`}
                        aria-label="Record voice note"
                      >
                        <Mic className="h-[18px] w-[18px]" />
                      </button>
                    )}
                  </form>
                </div>
              </section>
            </div>
          )}

          {tab === 'status' && (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="mx-auto max-w-2xl space-y-4">
                <h1 className="text-2xl font-bold tracking-tight">Status</h1>
                <div className="rounded-2xl border border-[#e5e8ec] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]">
                  <div className="flex items-center gap-3">
                    <div className="rounded-full border-2 border-dashed border-[#008069] p-0.5 dark:border-[#00a884]">
                      <AvatarCircle name={myName} hue={162} size={46} />
                    </div>
                    <div className="flex-1">
                      <div className="font-bold">My status</div>
                      <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                        Share a photo, video, or text update for 24 hours
                      </div>
                    </div>
                  </div>
                </div>
                <div className="rounded-2xl border border-[#e5e8ec] bg-white p-3 dark:border-[#222e35] dark:bg-[#111b21]">
                  <div className="px-2 pb-2 text-xs font-semibold text-[#667781] dark:text-[#8696a0]">
                    Recent updates
                  </div>
                  {STATUS_ITEMS.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => setViewingStatus(st)}
                      className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-[#f2f4f6] dark:hover:bg-[#1f2c34]"
                    >
                      <span className="rounded-full border-2 border-[#008069] p-0.5 dark:border-[#00a884]">
                        <AvatarCircle name={st.name} hue={st.bg === '#008069' ? 162 : 215} size={44} />
                      </span>
                      <div>
                        <div className="font-semibold">{st.name}</div>
                        <div className="text-xs text-[#667781] dark:text-[#8696a0]">{st.time}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'calls' && (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="mx-auto max-w-2xl space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 className="text-2xl font-bold tracking-tight">Calls</h1>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => startOutgoingCall('audio', activeChat?.name)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#e5e8ec] bg-white px-3.5 py-2 text-xs font-semibold hover:bg-[#f5f6f8] dark:border-[#222e35] dark:bg-[#111b21]"
                    >
                      <Phone className="h-3.5 w-3.5 text-[#008069] dark:text-[#00a884]" /> Voice call
                    </button>
                    <button
                      type="button"
                      onClick={() => startOutgoingCall('video', activeChat?.name)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#008069] px-3.5 py-2 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      <Video className="h-3.5 w-3.5" /> Video call
                    </button>
                  </div>
                </div>

                {/* Live Room Join / 2-Device Call Card */}
                <div className="rounded-2xl border border-[#e5e8ec] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]">
                  <div className="font-bold">Start or join a live call room</div>
                  <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">
                    Share the invite link with a friend or open it on your phone for live audio and video calling.
                  </p>
                  <form onSubmit={joinCustomRoom} className="mt-3 flex flex-wrap gap-2">
                    <input
                      value={customRoomInput}
                      onChange={(e) => setCustomRoomInput(e.target.value)}
                      placeholder="Enter room code (e.g. dostify-1)"
                      className="min-w-[180px] flex-1 rounded-xl bg-[#f5f6f8] px-3.5 py-2 text-sm outline-none focus:ring-2 focus:ring-[#008069]/30 dark:bg-[#1f2c34]"
                    />
                    <button
                      type="submit"
                      className="rounded-xl bg-[#008069] px-4 py-2 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      Join room
                    </button>
                    <button
                      type="button"
                      onClick={copyRoomInvite}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#e5e8ec] px-3.5 py-2 text-xs font-semibold hover:bg-[#f5f6f8] dark:border-[#2a3942] dark:hover:bg-[#1f2c34]"
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy link
                    </button>
                  </form>
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#e5e8ec] pt-3 text-xs text-[#667781] sm:grid-cols-3 dark:border-[#222e35] dark:text-[#8696a0]">
                    <div>WebRTC calling: <strong className="text-[#008069] dark:text-[#00a884]">Ready</strong></div>
                    <div>TURN relay: <strong>{rtcConfig?.turnConfigured ? 'Custom' : 'STUN'}</strong></div>
                    <div>LiveKit SFU: <strong>{rtcConfig?.livekitConfigured ? 'Ready' : 'Optional'}</strong></div>
                  </div>
                </div>

                {/* Call History */}
                <div className="rounded-2xl border border-[#e5e8ec] bg-white p-2 dark:border-[#222e35] dark:bg-[#111b21]">
                  {callLogs.length === 0 ? (
                    <div className="p-8 text-center text-sm text-[#667781] dark:text-[#8696a0]">
                      No call history yet.
                    </div>
                  ) : (
                    callLogs.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center gap-3 border-b border-[#e5e8ec] p-3 last:border-0 dark:border-[#222e35]"
                      >
                        <AvatarCircle name={c.peerName} hue={c.kind === 'video' ? 162 : 215} size={44} />
                        <div className="min-w-0 flex-1">
                          <div className={`truncate font-semibold ${c.direction === 'missed' ? 'text-[#d93848]' : ''}`}>
                            {c.peerName}
                          </div>
                          <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                            {c.direction === 'missed' ? 'Missed' : c.direction === 'out' ? 'Outgoing' : 'Incoming'} ·{' '}
                            {c.time}
                            {c.durationSec > 0 ? ` · ${formatDuration(c.durationSec)}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            selectChat(c.roomId);
                            startOutgoingCall(c.kind, c.peerName);
                          }}
                          className="flex h-9 w-9 items-center justify-center rounded-full text-[#008069] hover:bg-black/5 dark:text-[#00a884] dark:hover:bg-white/5"
                          aria-label="Call back"
                        >
                          {c.kind === 'video' ? <Video className="h-5 w-5" /> : <Phone className="h-[18px] w-[18px]" />}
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
            <div className="flex-1 overflow-y-auto p-5">
              <div className="mx-auto max-w-2xl space-y-4">
                <h1 className="text-2xl font-bold tracking-tight">Campus feed</h1>
                <form
                  onSubmit={publishPost}
                  className="rounded-2xl border border-[#e5e8ec] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]"
                >
                  <textarea
                    rows={3}
                    value={postDraft}
                    onChange={(e) => setPostDraft(e.target.value)}
                    placeholder="What's happening on campus today?"
                    className="w-full resize-none rounded-xl bg-[#f5f6f8] p-3 text-sm outline-none dark:bg-[#1f2c34]"
                  />
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#667781] dark:text-[#8696a0]">
                      <ImageIcon className="h-4 w-4" /> HD media upload supported with Cloudinary keys
                    </span>
                    <button
                      type="submit"
                      className="rounded-xl bg-[#008069] px-4 py-1.5 text-sm font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                    >
                      Share
                    </button>
                  </div>
                </form>

                {posts.map((p) => (
                  <article
                    key={p.id}
                    className="rounded-2xl border border-[#e5e8ec] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]"
                  >
                    <div className="flex items-center gap-3">
                      <AvatarCircle name={p.name} hue={p.hue} size={40} />
                      <div>
                        <div className="font-bold">{p.name}</div>
                        <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                          @{p.username} · {p.time}
                        </div>
                      </div>
                    </div>
                    <p className="mt-3 text-sm leading-relaxed">{p.text}</p>
                    <div className="mt-3 flex gap-4 border-t border-[#e5e8ec] pt-2.5 text-xs text-[#667781] dark:border-[#222e35] dark:text-[#8696a0]">
                      <button
                        type="button"
                        onClick={() =>
                          setPosts((arr) =>
                            arr.map((x) =>
                              x.id === p.id
                                ? { ...x, liked: !x.liked, likes: x.likes + (x.liked ? -1 : 1) }
                                : x,
                            ),
                          )
                        }
                        className={`inline-flex items-center gap-1.5 font-semibold ${p.liked ? 'text-[#d93848]' : ''}`}
                      >
                        <Heart className={`h-4 w-4 ${p.liked ? 'fill-current' : ''}`} /> {p.likes}
                      </button>
                      <span className="inline-flex items-center gap-1.5">
                        <MessageCircle className="h-4 w-4" /> {p.comments}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {tab === 'friends' && (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="mx-auto max-w-2xl space-y-4">
                <h1 className="text-2xl font-bold tracking-tight">Friends</h1>
                <div className="rounded-2xl border border-[#e5e8ec] bg-white p-4 dark:border-[#222e35] dark:bg-[#111b21]">
                  {INITIAL_CHATS.filter((c) => !c.isGroup).map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center gap-3 border-b border-[#e5e8ec] py-3 last:border-0 dark:border-[#222e35]"
                    >
                      <AvatarCircle name={f.name} hue={f.hue} size={42} online={f.online} />
                      <div className="flex-1">
                        <div className="font-semibold">{f.name}</div>
                        <div className="text-xs text-[#667781] dark:text-[#8696a0]">{f.lastSeen}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('chats');
                          selectChat(f.id);
                        }}
                        className="rounded-xl bg-[#008069] px-3.5 py-1.5 text-xs font-semibold text-white dark:bg-[#00a884] dark:text-[#0b141a]"
                      >
                        Message
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === 'profile' && (
            <div className="flex-1 overflow-y-auto p-5">
              <div className="mx-auto max-w-2xl space-y-4">
                <div className="flex items-center justify-between">
                  <h1 className="text-2xl font-bold tracking-tight">Profile</h1>
                  <button
                    type="button"
                    onClick={() => setDark((d) => !d)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#e5e8ec] bg-white px-3 py-1.5 text-xs font-semibold dark:border-[#222e35] dark:bg-[#111b21]"
                  >
                    {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                    {dark ? 'Light mode' : 'Dark mode'}
                  </button>
                </div>

                <div className="rounded-2xl border border-[#e5e8ec] bg-white p-5 dark:border-[#222e35] dark:bg-[#111b21]">
                  <div className="flex items-center gap-4">
                    <AvatarCircle name={myName} hue={162} size={68} online />
                    <div className="flex-1">
                      <label className="block">
                        <span className="text-xs font-semibold text-[#667781] dark:text-[#8696a0]">
                          Your display name (shown on live calls)
                        </span>
                        <input
                          value={myName}
                          onChange={(e) => handleSaveName(e.target.value)}
                          className="mt-1 w-full rounded-xl bg-[#f5f6f8] px-3 py-2 text-sm font-semibold outline-none focus:ring-2 focus:ring-[#008069]/30 dark:bg-[#1f2c34]"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="mt-5 space-y-2 border-t border-[#e5e8ec] pt-4 text-sm text-[#3b4a54] dark:border-[#222e35] dark:text-[#cfd8dd]">
                    <div className="flex items-center gap-2">
                      <Check className="h-4 w-4 text-[#008069] dark:text-[#00a884]" />
                      <span>Active runtime: React 19 + TypeScript + Express + WebSocket WebRTC signaling</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="h-4 w-4 text-[#008069] dark:text-[#00a884]" />
                      <span>Rust signaling &amp; token service: <code>services/rtc-rust/</code></span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Check className="h-4 w-4 text-[#008069] dark:text-[#00a884]" />
                      <span>Java Spring Boot core API: <code>services/core-java/</code></span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowAuthPreview(true)}
                    className="mt-4 inline-flex items-center gap-2 rounded-xl border border-[#e5e8ec] px-4 py-2 text-sm font-semibold hover:bg-[#f5f6f8] dark:border-[#2a3942] dark:hover:bg-[#1f2c34]"
                  >
                    <LogOut className="h-4 w-4" /> View Gmail 6-digit OTP sign-in
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Bottom Nav */}
      {!mobileChatOpen && (
        <nav className="grid h-[62px] shrink-0 grid-cols-5 border-t border-[#e5e8ec] bg-white md:hidden dark:border-[#222e35] dark:bg-[#111b21]">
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
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold ${
                tab === key ? 'text-[#008069] dark:text-[#00a884]' : 'text-[#667781] dark:text-[#8696a0]'
              }`}
            >
              <IconComp className="h-5 w-5" />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      )}

      {/* Status Viewer Modal */}
      {viewingStatus && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center p-6 text-white"
          style={{ background: viewingStatus.bg }}
        >
          <div className="absolute top-4 right-4 left-4 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <AvatarCircle name={viewingStatus.name} hue={162} size={36} />
              <div>
                <div className="text-sm font-bold">{viewingStatus.name}</div>
                <div className="text-xs text-white/75">{viewingStatus.time}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setViewingStatus(null)}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-black/25"
              aria-label="Close status"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <p className="max-w-lg text-center text-2xl leading-snug font-bold">{viewingStatus.text}</p>
        </div>
      )}
    </div>
  );
}
