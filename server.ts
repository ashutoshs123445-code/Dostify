import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { AccessToken } from 'livekit-server-sdk';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const LIVEKIT_URL = (process.env.LIVEKIT_URL || '').trim();
const LIVEKIT_API_KEY = (process.env.LIVEKIT_API_KEY || '').trim();
const LIVEKIT_API_SECRET = (process.env.LIVEKIT_API_SECRET || '').trim();
const TURN_URL = (process.env.TURN_URL || '').trim();
const TURN_USERNAME = (process.env.TURN_USERNAME || '').trim();
const TURN_CREDENTIAL = (process.env.TURN_CREDENTIAL || '').trim();

const BREVO_API_KEY = (process.env.BREVO_API_KEY || '').trim();
const BREVO_SENDER_EMAIL = (process.env.BREVO_SENDER_EMAIL || '').trim();
const BREVO_SENDER_NAME = (process.env.BREVO_SENDER_NAME || 'Dostify').trim();
const STRICT_GMAIL_ONLY = String(process.env.STRICT_GMAIL_ONLY || 'true').toLowerCase() !== 'false';
const SESSION_SECRET = (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');
const OTP_SECRET = (process.env.OTP_SECRET || '').trim();

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;

const brevoConfigured = Boolean(BREVO_API_KEY && BREVO_SENDER_EMAIL);
const livekitConfigured = Boolean(
  LIVEKIT_URL &&
  LIVEKIT_API_KEY &&
  LIVEKIT_API_SECRET &&
  !LIVEKIT_URL.includes('YOUR_PROJECT'),
);

const turnUrls = TURN_URL.split(',').map((u) => u.trim()).filter(Boolean);
const hasTurnRelay = turnUrls.some((u) => /^turns?:/i.test(u));
const turnConfigured = Boolean(hasTurnRelay && TURN_USERNAME && TURN_CREDENTIAL);

interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

interface UserAccount {
  id: string;
  email: string;
  name: string;
  username: string;
  about: string;
  avatarHue: number;
  createdAt: number;
  lastSeen: number;
}

interface OtpEntry {
  email: string;
  saltHex: string;
  hashHex: string;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

interface ChatRecord {
  id: string;
  type: 'direct' | 'group';
  name: string;
  members: string[];
  createdBy: string;
  createdAt: number;
  lastMessage: string;
  lastTime: string;
  lastAt: number;
}

interface StoredMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  text: string;
  time: string;
  type: 'text' | 'audio' | 'image' | 'call';
  replyPreview?: string;
  reactions: Record<string, string[]>;
  createdAt: number;
}

interface CallLogRecord {
  id: string;
  roomId: string;
  peerName: string;
  callerId: string;
  kind: 'audio' | 'video';
  direction: 'in' | 'out' | 'missed';
  durationSec: number;
  time: string;
  createdAt: number;
}

interface StatusRecord {
  id: string;
  userId: string;
  userName: string;
  username: string;
  text: string;
  bg: string;
  createdAt: number;
  expiresAt: number;
  viewers: string[];
}

interface PostRecord {
  id: string;
  userId: string;
  userName: string;
  username: string;
  text: string;
  likes: string[];
  createdAt: number;
}

interface PeerClient {
  ws: WebSocket;
  peerId: string;
  name: string;
  roomId: string;
  alive: boolean;
}

/* ============================================================================
 * Helpers
 * ========================================================================== */
function buildIceServers(): IceServerConfig[] {
  const servers: IceServerConfig[] = [
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302',
      ],
    },
  ];
  if (turnUrls.length > 0) {
    if (turnConfigured) {
      servers.push({
        urls: turnUrls,
        username: TURN_USERNAME,
        credential: TURN_CREDENTIAL,
      });
    } else {
      servers.push({ urls: turnUrls });
    }
  }
  return servers;
}

function safeId(raw: unknown, fallback = ''): string {
  const s = String(raw || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(s)) return fallback;
  return s;
}

function safeText(raw: unknown, maxLen: number): string {
  return String(raw || '').replace(/\u0000/g, '').trim().slice(0, maxLen);
}

function normalizeEmail(raw: unknown): string {
  return String(raw || '').trim().toLowerCase();
}

function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return false;
  if (STRICT_GMAIL_ONLY) {
    return email.endsWith('@gmail.com') || email.endsWith('@googlemail.com');
  }
  return true;
}

function isValidUsername(raw: string): boolean {
  return /^[a-z0-9_]{3,24}$/.test(raw);
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function hueFromId(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
  return h;
}

function hashOtp(otp: string, saltHex: string): string {
  const input = OTP_SECRET ? `${OTP_SECRET}:${otp}` : otp;
  return crypto.scryptSync(input, Buffer.from(saltHex, 'hex'), 32).toString('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, 'hex');
    const bb = Buffer.from(b, 'hex');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

function signSessionToken(userId: string): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  try {
    const ba = Buffer.from(sig);
    const bb = Buffer.from(expected);
    if (ba.length !== bb.length || !crypto.timingSafeEqual(ba, bb)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { uid?: string };
    return typeof parsed.uid === 'string' && parsed.uid ? parsed.uid : null;
  } catch {
    return null;
  }
}

function publicUser(u: UserAccount): {
  id: string;
  name: string;
  username: string;
  about: string;
  avatarHue: number;
  online: boolean;
  lastSeen: number;
} {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    about: u.about,
    avatarHue: u.avatarHue,
    online: isUserOnline(u.id),
    lastSeen: u.lastSeen,
  };
}

function buildOtpHtml(otp: string): string {
  const boxes = otp
    .split('')
    .map(
      (d) =>
        `<span style="display:inline-block;width:42px;height:52px;line-height:52px;margin:0 4px;font-size:24px;font-weight:700;color:#111b21;background:#f0f2f5;border:1px solid #d1d7db;border-radius:8px;text-align:center;">${d}</span>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#f0f2f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111b21;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:460px;margin:0 auto;background:#ffffff;border-radius:12px;border:1px solid #e9edef;overflow:hidden;">
      <tr><td style="padding:20px 24px;background:#008069;color:#ffffff;font-size:20px;font-weight:700;">Dostify</td></tr>
      <tr><td style="padding:28px 24px;text-align:center;">
        <p style="margin:0 0 18px;font-size:15px;color:#3b4a54;">Use this 6-digit code to sign in. It expires in 5 minutes.</p>
        <div style="margin:20px 0;">${boxes}</div>
        <p style="margin:20px 0 0;font-size:12px;color:#667781;">Never share this code with anyone.</p>
      </td></tr>
    </table></body></html>`;
}

async function sendBrevoOtpEmail(toEmail: string, otp: string): Promise<void> {
  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: BREVO_SENDER_NAME || 'Dostify', email: BREVO_SENDER_EMAIL },
      to: [{ email: toEmail }],
      subject: `${otp} is your Dostify sign-in code`,
      textContent: `Your Dostify 6-digit sign-in code is: ${otp}\nThis code expires in 5 minutes.`,
      htmlContent: buildOtpHtml(otp),
    }),
  });
  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    throw new Error(`Brevo API error (${resp.status}): ${detail.slice(0, 200)}`);
  }
}

/* ============================================================================
 * Clean Empty In-Memory Production Stores (ZERO dummy contacts or fake logs)
 * ========================================================================== */
const usersById = new Map<string, UserAccount>();
const userIdByEmail = new Map<string, string>();
const userIdByUsername = new Map<string, string>();
const otpStore = new Map<string, OtpEntry>();
const chatsById = new Map<string, ChatRecord>();
const roomMessages = new Map<string, StoredMessage[]>();
const callLogs: CallLogRecord[] = [];
const statuses: StatusRecord[] = [];
const posts: PostRecord[] = [];
const rooms = new Map<string, Map<string, PeerClient>>();

const MAX_MESSAGES_PER_ROOM = 200;
const MAX_CALL_LOGS = 100;
const MAX_STATUSES = 100;
const MAX_POSTS = 100;

function isUserOnline(userId: string): boolean {
  for (const room of rooms.values()) {
    if (room.has(userId)) return true;
  }
  return false;
}

function appendRoomMessage(msg: StoredMessage): void {
  const list = roomMessages.get(msg.roomId) || [];
  list.push(msg);
  if (list.length > MAX_MESSAGES_PER_ROOM) {
    list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
  }
  roomMessages.set(msg.roomId, list);
  const chat = chatsById.get(msg.roomId);
  if (chat) {
    chat.lastMessage = msg.type === 'audio' ? 'Voice message' : msg.type === 'image' ? 'Photo' : msg.text;
    chat.lastTime = msg.time;
    chat.lastAt = msg.createdAt;
  }
}

function formatChatForUser(chat: ChatRecord, userId: string): Record<string, unknown> {
  if (chat.type === 'direct') {
    const otherId = chat.members.find((m) => m !== userId) || userId;
    const other = usersById.get(otherId);
    return {
      id: chat.id,
      type: 'direct',
      name: other?.name || other?.username || 'Dostify User',
      username: other?.username || '',
      otherUserId: otherId,
      avatarHue: other?.avatarHue ?? hueFromId(otherId),
      online: isUserOnline(otherId),
      lastSeen: other?.lastSeen || 0,
      members: chat.members,
      lastMessage: chat.lastMessage,
      lastTime: chat.lastTime,
      lastAt: chat.lastAt,
    };
  }
  return {
    id: chat.id,
    type: 'group',
    name: chat.name,
    username: '',
    otherUserId: '',
    avatarHue: hueFromId(chat.id),
    online: false,
    lastSeen: 0,
    members: chat.members,
    memberCount: chat.members.length,
    lastMessage: chat.lastMessage,
    lastTime: chat.lastTime,
    lastAt: chat.lastAt,
  };
}

function getAuthenticatedUser(req: express.Request): UserAccount | null {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return null;
  const uid = verifySessionToken(header.slice(7).trim());
  if (!uid) return null;
  return usersById.get(uid) || null;
}

/* ============================================================================
 * Express App + REST APIs
 * ========================================================================== */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'dostify-realtime-gateway',
    brevoConfigured,
    strictGmailOnly: STRICT_GMAIL_ONLY,
    wsSignaling: true,
    turnConfigured,
    livekitConfigured,
    connectedPeers: countConnectedPeers(),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/rtc/config', (_req, res) => {
  res.json({
    ok: true,
    wsPath: '/ws/rtc',
    iceServers: buildIceServers(),
    turnConfigured,
    livekitConfigured,
    livekitUrl: livekitConfigured ? LIVEKIT_URL : null,
    brevoConfigured,
  });
});

/* ---------- Brevo Gmail 6-Digit OTP Auth (No Phone Auth Anywhere) ---------- */
app.post('/api/auth/send-otp', async (req, res) => {
  if (!brevoConfigured) {
    return res.status(503).json({
      error: 'Email sign-in requires BREVO_API_KEY and BREVO_SENDER_EMAIL in server environment settings.',
    });
  }

  const email = normalizeEmail(req.body?.email);
  if (!isValidEmail(email)) {
    return res.status(400).json({
      error: STRICT_GMAIL_ONLY
        ? 'Enter a valid @gmail.com address.'
        : 'Enter a valid email address.',
    });
  }

  const now = Date.now();
  const prev = otpStore.get(email);
  if (prev && now - prev.lastSentAt < OTP_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_COOLDOWN_MS - (now - prev.lastSentAt)) / 1000);
    return res.status(429).json({
      error: `Please wait ${waitSec}s before requesting another code.`,
      retryAfterSec: waitSec,
    });
  }

  const otp = crypto.randomInt(100000, 1000000).toString();
  const saltHex = crypto.randomBytes(16).toString('hex');
  const hashHex = hashOtp(otp, saltHex);

  otpStore.set(email, {
    email,
    saltHex,
    hashHex,
    expiresAt: now + OTP_TTL_MS,
    lastSentAt: now,
    attempts: 0,
  });

  try {
    await sendBrevoOtpEmail(email, otp);
    return res.json({
      ok: true,
      message: 'A 6-digit code has been sent to your Gmail.',
      expiresInSec: 300,
      resendCooldownSec: 60,
    });
  } catch (err) {
    otpStore.delete(email);
    console.error('[send-otp] Brevo error:', err instanceof Error ? err.message : err);
    return res.status(502).json({ error: 'Could not send email via Brevo. Verify your sender email and API key.' });
  }
});

app.post('/api/auth/verify-otp', (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const otp = String(req.body?.otp || '').trim();
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (!/^\d{6}$/.test(otp)) {
    return res.status(400).json({ error: 'Enter the 6-digit code.' });
  }

  const record = otpStore.get(email);
  if (!record) {
    return res.status(400).json({ error: 'No active code found. Request a new code.' });
  }
  const now = Date.now();
  if (record.expiresAt < now) {
    otpStore.delete(email);
    return res.status(400).json({ error: 'Code expired. Request a new one.' });
  }
  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    otpStore.delete(email);
    return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
  }

  const computed = hashOtp(otp, record.saltHex);
  if (!timingSafeHexEqual(computed, record.hashHex)) {
    record.attempts += 1;
    const left = OTP_MAX_ATTEMPTS - record.attempts;
    if (left <= 0) {
      otpStore.delete(email);
      return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
    }
    return res.status(400).json({ error: `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.` });
  }

  otpStore.delete(email);

  let userId = userIdByEmail.get(email);
  let user = userId ? usersById.get(userId) : undefined;
  if (!user) {
    userId = `u_${crypto.randomBytes(6).toString('hex')}`;
    user = {
      id: userId,
      email,
      name: '',
      username: '',
      about: 'Hey there! I am using Dostify.',
      avatarHue: hueFromId(userId),
      createdAt: now,
      lastSeen: now,
    };
    usersById.set(userId, user);
    userIdByEmail.set(email, userId);
  } else {
    user.lastSeen = now;
  }

  const token = signSessionToken(user.id);
  return res.json({
    ok: true,
    token,
    user: { ...publicUser(user), email: user.email },
    needsOnboarding: !user.name || !user.username,
  });
});

app.get('/api/auth/me', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  return res.json({
    ok: true,
    user: { ...publicUser(user), email: user.email },
    needsOnboarding: !user.name || !user.username,
  });
});

app.post('/api/users/profile', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });

  const name = safeText(req.body?.name, 50);
  const rawUsername = String(req.body?.username || '').trim().toLowerCase().replace(/^@/, '');
  const about = safeText(req.body?.about, 140) || 'Hey there! I am using Dostify.';

  if (name.length < 2) {
    return res.status(400).json({ error: 'Enter your name (at least 2 characters).' });
  }
  if (!isValidUsername(rawUsername)) {
    return res.status(400).json({ error: 'Username must be 3–24 chars (lowercase letters, numbers, underscore).' });
  }

  const existingOwner = userIdByUsername.get(rawUsername);
  if (existingOwner && existingOwner !== user.id) {
    return res.status(409).json({ error: 'That username is already taken.' });
  }

  if (user.username && user.username !== rawUsername) {
    userIdByUsername.delete(user.username);
  }
  user.name = name;
  user.username = rawUsername;
  user.about = about;
  user.lastSeen = Date.now();
  userIdByUsername.set(rawUsername, user.id);

  return res.json({ ok: true, user: { ...publicUser(user), email: user.email } });
});

app.get('/api/users/search', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });

  const q = String(req.query.q || '').trim().toLowerCase().replace(/^@/, '');
  const results = Array.from(usersById.values())
    .filter((u) => {
      if (u.id === user.id || !u.username || !u.name) return false;
      if (!q) return true;
      return u.username.includes(q) || u.name.toLowerCase().includes(q) || u.email === q;
    })
    .slice(0, 20)
    .map(publicUser);

  return res.json({ ok: true, users: results });
});

/* ---------- Chats (Direct & Group) ---------- */
app.get('/api/chats', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });

  const list = Array.from(chatsById.values())
    .filter((c) => c.members.includes(user.id))
    .sort((a, b) => b.lastAt - a.lastAt)
    .map((c) => formatChatForUser(c, user.id));

  return res.json({ ok: true, chats: list });
});

app.post('/api/chats/direct', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });

  const targetId = safeId(req.body?.userId, '');
  const target = usersById.get(targetId);
  if (!target || target.id === user.id) {
    return res.status(404).json({ error: 'User not found.' });
  }

  const pair = [user.id, target.id].sort();
  const chatId = `dm_${pair[0]}_${pair[1]}`;
  let chat = chatsById.get(chatId);
  if (!chat) {
    const now = Date.now();
    chat = {
      id: chatId,
      type: 'direct',
      name: '',
      members: pair,
      createdBy: user.id,
      createdAt: now,
      lastMessage: '',
      lastTime: '',
      lastAt: now,
    };
    chatsById.set(chatId, chat);
  }
  return res.json({ ok: true, chat: formatChatForUser(chat, user.id) });
});

app.post('/api/chats/group', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });

  const name = safeText(req.body?.name, 60);
  const rawMembers = Array.isArray(req.body?.memberIds) ? req.body.memberIds : [];
  if (name.length < 2) {
    return res.status(400).json({ error: 'Enter a group name.' });
  }

  const memberSet = new Set<string>([user.id]);
  for (const m of rawMembers) {
    const id = safeId(m, '');
    if (id && usersById.has(id)) memberSet.add(id);
  }
  const now = Date.now();
  const chatId = `grp_${crypto.randomBytes(6).toString('hex')}`;
  const chat: ChatRecord = {
    id: chatId,
    type: 'group',
    name,
    members: Array.from(memberSet),
    createdBy: user.id,
    createdAt: now,
    lastMessage: `${user.name || 'Someone'} created group "${name}"`,
    lastTime: formatClock(now),
    lastAt: now,
  };
  chatsById.set(chatId, chat);
  return res.status(201).json({ ok: true, chat: formatChatForUser(chat, user.id) });
});

/* ---------- LiveKit Token Endpoint ---------- */
app.post('/api/livekit/token', async (req, res) => {
  try {
    if (!livekitConfigured) {
      return res.status(503).json({
        error: 'LiveKit API keys are not set yet. Direct P2P WebRTC calling is active.',
        fallback: 'webrtc-p2p',
      });
    }

    const authUser = getAuthenticatedUser(req);
    const roomName = safeId(req.body?.roomName, '');
    const identity = safeId(authUser?.id || req.body?.identity, `u_${crypto.randomBytes(4).toString('hex')}`);
    const participantName = safeText(authUser?.name || req.body?.participantName, 60) || 'Dostify User';
    const kind = req.body?.kind === 'video' ? 'video' : 'audio';

    if (!roomName) {
      return res.status(400).json({ error: 'Valid roomName is required.' });
    }

    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity,
      name: participantName,
      ttl: '2h',
    });
    at.addGrant({
      roomJoin: true,
      room: `dostify-${roomName}`,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const token = await at.toJwt();
    return res.json({
      ok: true,
      token,
      url: LIVEKIT_URL,
      roomName: `dostify-${roomName}`,
      kind,
    });
  } catch (err) {
    console.error('[api/livekit/token] failed:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Could not generate LiveKit token.' });
  }
});

/* ---------- Messages ---------- */
app.get('/api/rooms/:roomId/messages', (req, res) => {
  const roomId = safeId(req.params.roomId, '');
  if (!roomId) return res.status(400).json({ error: 'Invalid roomId.' });
  return res.json({
    ok: true,
    roomId,
    messages: roomMessages.get(roomId) || [],
    onlinePeers: getRoomPeerSummaries(roomId),
  });
});

app.post('/api/rooms/:roomId/messages', (req, res) => {
  const roomId = safeId(req.params.roomId, '');
  const authUser = getAuthenticatedUser(req);
  const senderId = safeId(authUser?.id || req.body?.senderId, '');
  const senderName = safeText(authUser?.name || req.body?.senderName, 50) || 'Dostify User';
  const text = safeText(req.body?.text, 4000);
  const replyPreview = safeText(req.body?.replyPreview, 200);
  const rawType = String(req.body?.type || 'text');
  const type = rawType === 'audio' || rawType === 'image' || rawType === 'call' ? rawType : 'text';

  if (!roomId || !senderId || !text) {
    return res.status(400).json({ error: 'roomId, senderId, and text are required.' });
  }

  const now = Date.now();
  const msg: StoredMessage = {
    id: `m-${now}-${crypto.randomBytes(3).toString('hex')}`,
    roomId,
    senderId,
    senderName,
    text,
    time: formatClock(now),
    type,
    ...(replyPreview ? { replyPreview } : {}),
    reactions: {},
    createdAt: now,
  };
  appendRoomMessage(msg);
  broadcastToRoom(roomId, { type: 'chat-message', message: msg }, '');
  return res.status(201).json({ ok: true, message: msg });
});

/* ---------- Call Logs (EMPTY until real calls happen) ---------- */
app.get('/api/calls', (req, res) => {
  const authUser = getAuthenticatedUser(req);
  const filtered = authUser
    ? callLogs.filter((c) => !c.callerId || c.callerId === authUser.id)
    : callLogs;
  res.json({ ok: true, calls: filtered });
});

app.post('/api/calls', (req, res) => {
  const authUser = getAuthenticatedUser(req);
  const roomId = safeId(req.body?.roomId, 'direct');
  const peerName = safeText(req.body?.peerName, 60) || 'Call';
  const kind = req.body?.kind === 'video' ? 'video' : 'audio';
  const rawDir = String(req.body?.direction || 'out');
  const direction = rawDir === 'in' || rawDir === 'missed' ? rawDir : 'out';
  const durationSec = Math.max(0, Math.min(86400, Math.round(Number(req.body?.durationSec || 0))));
  const now = Date.now();

  const entry: CallLogRecord = {
    id: `c-${now}-${crypto.randomBytes(3).toString('hex')}`,
    roomId,
    peerName,
    callerId: authUser?.id || '',
    kind,
    direction,
    durationSec,
    time: `Today, ${formatClock(now)}`,
    createdAt: now,
  };
  callLogs.unshift(entry);
  if (callLogs.length > MAX_CALL_LOGS) callLogs.length = MAX_CALL_LOGS;
  return res.status(201).json({ ok: true, call: entry });
});

app.delete('/api/calls/:id', (req, res) => {
  const id = safeId(req.params.id, '');
  const idx = callLogs.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Call log not found.' });
  callLogs.splice(idx, 1);
  return res.json({ ok: true });
});

/* ---------- Status 2.0 (24h, EMPTY until real users post) ---------- */
app.get('/api/statuses', (_req, res) => {
  const now = Date.now();
  const active = statuses.filter((s) => s.expiresAt > now);
  res.json({ ok: true, statuses: active });
});

app.post('/api/statuses', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const text = safeText(req.body?.text, 400);
  const bg = /^#[0-9a-fA-F]{6}$/.test(String(req.body?.bg || '')) ? String(req.body.bg) : '#008069';
  if (!text) return res.status(400).json({ error: 'Write something for your status.' });
  const now = Date.now();
  const st: StatusRecord = {
    id: `s-${now}-${crypto.randomBytes(3).toString('hex')}`,
    userId: user.id,
    userName: user.name || user.username,
    username: user.username,
    text,
    bg,
    createdAt: now,
    expiresAt: now + STATUS_TTL_MS,
    viewers: [],
  };
  statuses.unshift(st);
  if (statuses.length > MAX_STATUSES) statuses.length = MAX_STATUSES;
  return res.status(201).json({ ok: true, status: st });
});

app.delete('/api/statuses/:id', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const idx = statuses.findIndex((s) => s.id === req.params.id && s.userId === user.id);
  if (idx === -1) return res.status(404).json({ error: 'Status not found.' });
  statuses.splice(idx, 1);
  return res.json({ ok: true });
});

/* ---------- Campus Feed Posts (EMPTY until real users post) ---------- */
app.get('/api/posts', (_req, res) => {
  res.json({ ok: true, posts });
});

app.post('/api/posts', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const text = safeText(req.body?.text, 1500);
  if (!text) return res.status(400).json({ error: 'Write something before posting.' });
  const post: PostRecord = {
    id: `p-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    userId: user.id,
    userName: user.name || user.username,
    username: user.username,
    text,
    likes: [],
    createdAt: Date.now(),
  };
  posts.unshift(post);
  if (posts.length > MAX_POSTS) posts.length = MAX_POSTS;
  return res.status(201).json({ ok: true, post });
});

app.post('/api/posts/:id/like', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const post = posts.find((p) => p.id === req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found.' });
  const idx = post.likes.indexOf(user.id);
  if (idx >= 0) post.likes.splice(idx, 1);
  else post.likes.push(user.id);
  return res.json({ ok: true, post });
});

app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

/* ============================================================================
 * WebSocket Signaling Hub (/ws/rtc)
 * ========================================================================== */
function countConnectedPeers(): number {
  let count = 0;
  for (const room of rooms.values()) count += room.size;
  return count;
}

function getRoomPeerSummaries(roomId: string): Array<{ peerId: string; name: string }> {
  const room = rooms.get(roomId);
  if (!room) return [];
  return Array.from(room.values()).map((p) => ({ peerId: p.peerId, name: p.name }));
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function broadcastToRoom(roomId: string, payload: Record<string, unknown>, excludePeerId: string): void {
  const room = rooms.get(roomId);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const peer of room.values()) {
    if (peer.peerId !== excludePeerId && peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(serialized);
    }
  }
}

function removePeer(client: PeerClient | null): void {
  if (!client) return;
  const user = usersById.get(client.peerId);
  if (user) user.lastSeen = Date.now();
  const room = rooms.get(client.roomId);
  if (!room) return;
  if (room.get(client.peerId) === client) {
    room.delete(client.peerId);
    broadcastToRoom(
      client.roomId,
      { type: 'peer-left', peerId: client.peerId, peers: getRoomPeerSummaries(client.roomId) },
      client.peerId,
    );
  }
  if (room.size === 0) rooms.delete(client.roomId);
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/rtc', maxPayload: 256 * 1024 });

wss.on('connection', (ws) => {
  let currentPeer: PeerClient | null = null;

  ws.on('pong', () => {
    if (currentPeer) currentPeer.alive = true;
  });

  ws.on('message', (raw) => {
    let data: Record<string, unknown>;
    try {
      const parsed = JSON.parse(String(raw));
      if (!parsed || typeof parsed !== 'object') return;
      data = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(data.type || '');
    if (type === 'ping') {
      sendJson(ws, { type: 'pong', ts: Date.now() });
      return;
    }

    if (type === 'join') {
      const roomId = safeId(data.roomId, '');
      const peerId = safeId(data.peerId, '');
      const name = safeText(data.name, 50) || 'Dostify User';
      if (!roomId || !peerId) {
        sendJson(ws, { type: 'error', error: 'Invalid roomId or peerId.' });
        return;
      }

      if (currentPeer) removePeer(currentPeer);
      let room = rooms.get(roomId);
      if (!room) {
        room = new Map();
        rooms.set(roomId, room);
      }

      const client: PeerClient = { ws, peerId, name, roomId, alive: true };
      room.set(peerId, client);
      currentPeer = client;

      const user = usersById.get(peerId);
      if (user) user.lastSeen = Date.now();

      const peers = getRoomPeerSummaries(roomId);
      sendJson(ws, { type: 'room-joined', roomId, peerId, peers });
      broadcastToRoom(roomId, { type: 'peer-joined', peer: { peerId, name }, peers }, peerId);
      return;
    }

    if (!currentPeer) return;
    const room = rooms.get(currentPeer.roomId);
    if (!room) return;

    if (type === 'chat-typing') {
      broadcastToRoom(
        currentPeer.roomId,
        { type: 'chat-typing', peerId: currentPeer.peerId, name: currentPeer.name, active: Boolean(data.active) },
        currentPeer.peerId,
      );
      return;
    }

    if (type === 'chat-message') {
      const text = safeText(data.text, 4000);
      if (!text) return;
      const now = Date.now();
      const replyPreview = safeText(data.replyPreview, 200);
      const msg: StoredMessage = {
        id: safeId(data.id, `m-${now}-${crypto.randomBytes(3).toString('hex')}`),
        roomId: currentPeer.roomId,
        senderId: currentPeer.peerId,
        senderName: currentPeer.name,
        text,
        time: formatClock(now),
        type: 'text',
        ...(replyPreview ? { replyPreview } : {}),
        reactions: {},
        createdAt: now,
      };
      appendRoomMessage(msg);
      broadcastToRoom(currentPeer.roomId, { type: 'chat-message', message: msg }, currentPeer.peerId);
      return;
    }

    const relayTypes = new Set([
      'call-invite',
      'call-accept',
      'call-reject',
      'call-end',
      'rtc-offer',
      'rtc-answer',
      'rtc-ice',
    ]);

    if (relayTypes.has(type)) {
      const targetPeerId = safeId(data.to, '');
      const envelope: Record<string, unknown> = {
        ...data,
        type,
        from: currentPeer.peerId,
        fromName: currentPeer.name,
        roomId: currentPeer.roomId,
      };
      if (targetPeerId) {
        const target = room.get(targetPeerId);
        if (target) sendJson(target.ws, envelope);
      } else {
        broadcastToRoom(currentPeer.roomId, envelope, currentPeer.peerId);
      }
    }
  });

  ws.on('close', () => removePeer(currentPeer));
  ws.on('error', () => removePeer(currentPeer));
});

const heartbeat = setInterval(() => {
  for (const room of rooms.values()) {
    for (const peer of room.values()) {
      if (!peer.alive) {
        peer.ws.terminate();
        removePeer(peer);
        continue;
      }
      peer.alive = false;
      peer.ws.ping();
    }
  }
}, 25_000);

wss.on('close', () => clearInterval(heartbeat));

/* ============================================================================
 * Vite Dev Middleware OR Static Production Bundle
 * ========================================================================== */
async function startServer(): Promise<void> {
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(503).send('Build output missing. Run npm run build first.');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Dostify realtime server listening on http://0.0.0.0:${PORT}`);
    console.log(`  Brevo Gmail OTP:     ${brevoConfigured ? 'Configured' : 'NOT SET (set BREVO_API_KEY + BREVO_SENDER_EMAIL)'}`);
    console.log(`  LiveKit SFU Token:   ${livekitConfigured ? 'Configured' : 'Not set (P2P WebRTC active)'}`);
    console.log(`  TURN Relay:          ${turnConfigured ? 'Configured' : 'STUN fallback'}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
