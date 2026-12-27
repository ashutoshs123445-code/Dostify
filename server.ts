import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { AccessToken } from 'livekit-server-sdk';
import * as webpush from 'web-push';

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
const SESSION_SECRET =
  (process.env.SESSION_SECRET || '').trim() ||
  crypto
    .createHash('sha256')
    .update(`dostify-session:${process.env.BREVO_API_KEY || ''}:${process.env.LIVEKIT_API_SECRET || ''}:${process.env.VAPID_PRIVATE_KEY || 'local-dev'}`)
    .digest('hex');
const OTP_SECRET = (process.env.OTP_SECRET || '').trim();

const APP_URL = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
const BRAND_LOGO_URL = (() => {
  const configured = (process.env.BRAND_LOGO_URL || '').trim();
  if (/^https?:\/\//i.test(configured)) return configured;
  if (/^https?:\/\//i.test(APP_URL) && !APP_URL.includes('MY_APP_URL')) return `${APP_URL}/dostify-logo.png`;
  return 'https://dostify.ashutoshsingh.online/dostify-logo.png';
})();

// Web Push (VAPID) for background call & message notifications when tab is in Recents
function normalizeVapidSubject(raw: string): string {
  const cleaned = raw.replace(/^['"]|['"]$/g, '').trim();
  if (!cleaned) {
    const sender = BREVO_SENDER_EMAIL.replace(/^['"]|['"]$/g, '').trim();
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sender)) return `mailto:${sender}`;
    return 'mailto:noreply@dostify.app';
  }
  if (/^mailto:/i.test(cleaned) || /^https:\/\//i.test(cleaned)) {
    try {
      new URL(cleaned);
      return cleaned;
    } catch {
      return 'mailto:noreply@dostify.app';
    }
  }
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleaned)) {
    return `mailto:${cleaned}`;
  }
  return 'mailto:noreply@dostify.app';
}

function normalizeVapidKey(raw: string): string {
  return raw
    .replace(/^['"]|['"]$/g, '')
    .replace(/\s+/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

const envVapidPub = normalizeVapidKey(process.env.VAPID_PUBLIC_KEY || '');
const envVapidPriv = normalizeVapidKey(process.env.VAPID_PRIVATE_KEY || '');
const VAPID_SUBJECT = normalizeVapidSubject(process.env.VAPID_SUBJECT || '');

let VAPID_PUBLIC_KEY = '';
let VAPID_PRIVATE_KEY = '';
let vapidSource: 'env' | 'ephemeral' = 'ephemeral';

if (envVapidPub && envVapidPriv) {
  try {
    webpush.setVapidDetails(VAPID_SUBJECT, envVapidPub, envVapidPriv);
    VAPID_PUBLIC_KEY = envVapidPub;
    VAPID_PRIVATE_KEY = envVapidPriv;
    vapidSource = 'env';
  } catch (err) {
    console.warn(
      '[push] Invalid VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY in environment — falling back to temporary generated keys:',
      err instanceof Error ? err.message : err,
    );
  }
}

if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
  const generated = webpush.generateVAPIDKeys();
  VAPID_PUBLIC_KEY = generated.publicKey;
  VAPID_PRIVATE_KEY = generated.privateKey;
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  vapidSource = 'ephemeral';
}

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
  return /^[a-z0-9_]{3,20}$/.test(raw);
}

function deterministicUidForEmail(email: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`dostify-email:${email.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 16);
  return `u_${hash}`;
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

function signSessionToken(userId: string, email = ''): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, email, iat: Date.now() })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): { uid: string; email: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  try {
    const ba = Buffer.from(sig);
    const bb = Buffer.from(expected);
    if (ba.length !== bb.length || !crypto.timingSafeEqual(ba, bb)) return null;
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { uid?: string; email?: string };
    if (typeof parsed.uid !== 'string' || !parsed.uid) return null;
    return { uid: parsed.uid, email: typeof parsed.email === 'string' ? parsed.email : '' };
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
  const safeOtp = String(otp).replace(/\D/g, '').slice(0, 6);
  const cells = safeOtp
    .split('')
    .map(
      (d) =>
        `<td align="center" valign="middle" style="width:16.66%;height:50px;background:#13212a;border:1px solid #00a884;border-radius:10px;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:24px;font-weight:800;color:#e9edef;line-height:50px;mso-line-height-rule:exactly;">${d}</td>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1.0" />
  <meta name="color-scheme" content="dark light" />
  <meta name="supported-color-schemes" content="dark light" />
  <title>Dostify Sign-In Code</title>
</head>
<body style="margin:0;padding:18px 10px;background:#070d11;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e9edef;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:440px;margin:0 auto;background:#0b141a;border-radius:20px;border:1px solid #1d323c;overflow:hidden;">
    <tr>
      <td style="padding:26px 24px 20px;background:linear-gradient(135deg,#071419 0%,#0b2621 60%,#0a1e24 100%);border-bottom:1px solid #163330;text-align:center;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:0 auto;">
          <tr>
            <td align="center" style="padding-bottom:12px;">
              <img src="${BRAND_LOGO_URL}" width="64" height="64" alt="Dostify" style="display:block;width:64px;height:64px;border-radius:16px;border:1px solid rgba(0,229,160,0.45);box-shadow:0 8px 24px rgba(0,168,132,0.35);object-fit:cover;background:#0b141a;color:#00e5a0;font-weight:800;font-size:20px;text-align:center;line-height:64px;" />
            </td>
          </tr>
          <tr>
            <td align="center">
              <div style="font-size:24px;font-weight:800;letter-spacing:-0.02em;color:#ffffff;">Dostify</div>
              <div style="margin-top:4px;font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#34d399;font-weight:600;">Secure Sign-In Verification</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:28px 18px 26px;text-align:center;background:#0b141a;">
        <p style="margin:0 0 20px;font-size:14px;line-height:1.55;color:#aebac1;">
          Enter this 6-digit verification code to sign in to Dostify.<br />
          It expires in <strong style="color:#ffffff;">5 minutes</strong>.
        </p>

        <table role="presentation" width="100%" cellspacing="6" cellpadding="0" border="0" align="center" style="max-width:324px;margin:0 auto;table-layout:fixed;border-collapse:separate;">
          <tr>${cells}</tr>
        </table>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:18px auto 0;">
          <tr>
            <td style="padding:7px 14px;background:#111b21;border:1px solid #222e35;border-radius:999px;font-size:12px;color:#8696a0;">
              Plain code: <strong style="color:#00e5a0;font-family:'SFMono-Regular',Consolas,monospace;letter-spacing:0.14em;">${safeOtp}</strong>
            </td>
          </tr>
        </table>

        <p style="margin:22px 0 0;font-size:12px;line-height:1.5;color:#718591;">
          Never share this code with anyone. If you didn’t request this sign-in, you can safely ignore this email.
        </p>
      </td>
    </tr>
    <tr>
      <td style="padding:14px 20px;background:#091015;border-top:1px solid #162229;text-align:center;font-size:11px;color:#5c6f7a;">
        Dostify · Apne Log, Apni Duniya.
      </td>
    </tr>
  </table>
</body>
</html>`;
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

interface PushSubRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent: string;
  createdAt: number;
}

interface UserSettings {
  lastSeenVisible: boolean;
  readReceipts: boolean;
  disappearingHours: number; // 0 = off, 24, 168
  callAlerts: boolean;
  messageAlerts: boolean;
  vibrate: boolean;
  enterToSend: boolean;
  wallpaper: 'classic' | 'deep' | 'minimal';
  fontSize: 'small' | 'normal' | 'large';
  highContrast: boolean;
  reduceMotion: boolean;
  language: 'en' | 'hinglish';
  blockedIds: string[];
  favoriteChatIds: string[];
  mutedChatIds: string[];
  pinnedChatIds: string[];
}

interface CommunityRecord {
  id: string;
  name: string;
  description: string;
  createdBy: string;
  createdByName: string;
  members: string[];
  createdAt: number;
}

interface EventRecord {
  id: string;
  title: string;
  dateTime: string;
  location: string;
  notes: string;
  createdBy: string;
  createdByName: string;
  goingIds: string[];
  createdAt: number;
}

interface BroadcastRecord {
  id: string;
  name: string;
  ownerId: string;
  recipientIds: string[];
  lastSentText: string;
  lastSentAt: number;
  createdAt: number;
}

interface ScheduledCallRecord {
  id: string;
  title: string;
  roomId: string;
  kind: 'audio' | 'video';
  scheduledFor: string;
  createdBy: string;
  createdByName: string;
  createdAt: number;
}

interface StarredMessageRecord {
  msgId: string;
  roomId: string;
  roomName: string;
  senderName: string;
  text: string;
  time: string;
  createdAt: number;
}

interface SessionDeviceRecord {
  id: string;
  device: string;
  createdAt: number;
  lastActiveAt: number;
}

function defaultSettings(): UserSettings {
  return {
    lastSeenVisible: true,
    readReceipts: true,
    disappearingHours: 0,
    callAlerts: true,
    messageAlerts: true,
    vibrate: true,
    enterToSend: true,
    wallpaper: 'classic',
    fontSize: 'normal',
    highContrast: false,
    reduceMotion: false,
    language: 'en',
    blockedIds: [],
    favoriteChatIds: [],
    mutedChatIds: [],
    pinnedChatIds: [],
  };
}

function isSafePushEndpoint(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length < 16 || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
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
const pushSubsByUser = new Map<string, PushSubRecord[]>();
const settingsByUser = new Map<string, UserSettings>();
const communities: CommunityRecord[] = [];
const eventsList: EventRecord[] = [];
const broadcasts: BroadcastRecord[] = [];
const scheduledCalls: ScheduledCallRecord[] = [];
const starredByUser = new Map<string, StarredMessageRecord[]>();
const devicesByUser = new Map<string, SessionDeviceRecord[]>();

const MAX_MESSAGES_PER_ROOM = 200;
const MAX_CALL_LOGS = 100;
const MAX_STATUSES = 100;
const MAX_POSTS = 100;

function getOrCreateSettings(userId: string): UserSettings {
  let s = settingsByUser.get(userId);
  if (!s) {
    s = defaultSettings();
    settingsByUser.set(userId, s);
  }
  return s;
}

async function sendWebPushToUser(userId: string, payload: Record<string, unknown>): Promise<number> {
  const subs = pushSubsByUser.get(userId);
  if (!subs || subs.length === 0) return 0;
  const userSettings = getOrCreateSettings(userId);
  if (payload.type === 'call' && !userSettings.callAlerts) return 0;
  if (payload.type !== 'call' && !userSettings.messageAlerts) return 0;

  let sent = 0;
  const alive: PushSubRecord[] = [];
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: sub.keys },
          JSON.stringify(payload),
          { TTL: payload.type === 'call' ? 60 : 3600, urgency: payload.type === 'call' ? 'high' : 'normal' },
        );
        sent += 1;
        alive.push(sub);
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode !== 404 && statusCode !== 410) {
          alive.push(sub);
        }
      }
    }),
  );
  pushSubsByUser.set(userId, alive);
  return sent;
}

function sendWebPushToRoom(roomId: string, excludeUserId: string, payload: Record<string, unknown>): void {
  const chat = chatsById.get(roomId);
  if (!chat) return;
  for (const memberId of chat.members) {
    if (memberId !== excludeUserId) {
      void sendWebPushToUser(memberId, payload);
    }
  }
}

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
  const verified = verifySessionToken(header.slice(7).trim());
  if (!verified) return null;
  let user = usersById.get(verified.uid) || null;
  if (!user && verified.email) {
    // Re-hydrate across server restarts so valid sessions never drop
    const now = Date.now();
    user = {
      id: verified.uid,
      email: verified.email,
      name: '',
      username: '',
      about: 'Hey there! I am using Dostify.',
      avatarHue: hueFromId(verified.uid),
      createdAt: now,
      lastSeen: now,
    };
    usersById.set(verified.uid, user);
    userIdByEmail.set(verified.email, verified.uid);
  }
  return user;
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

  let userId = userIdByEmail.get(email) || deterministicUidForEmail(email);
  let user = usersById.get(userId);
  if (!user) {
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

  const ua = safeText(req.headers['user-agent'], 120) || 'Web browser';
  const devices = devicesByUser.get(user.id) || [];
  devices.unshift({ id: `dev_${crypto.randomBytes(4).toString('hex')}`, device: ua, createdAt: now, lastActiveAt: now });
  if (devices.length > 8) devices.length = 8;
  devicesByUser.set(user.id, devices);

  const token = signSessionToken(user.id, user.email);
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
    return res.status(400).json({ error: 'Username must be 3–20 chars (lowercase letters, numbers, underscore).' });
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
  if (!/^[a-z0-9_]{3,20}$/.test(q)) {
    return res.json({ ok: true, users: [] });
  }

  const targetId = userIdByUsername.get(q);
  if (!targetId || targetId === user.id) {
    return res.json({ ok: true, users: [] });
  }

  const target = usersById.get(targetId);
  if (!target || !target.username || !target.name) {
    return res.json({ ok: true, users: [] });
  }

  return res.json({ ok: true, users: [publicUser(target)] });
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
  sendWebPushToRoom(roomId, senderId, {
    type: 'message',
    title: senderName,
    body: type === 'audio' ? 'Voice message' : type === 'image' ? 'Photo' : text.slice(0, 120),
    roomId,
    tag: `dostify-msg-${roomId}`,
  });
  return res.status(201).json({ ok: true, message: msg });
});

app.patch('/api/rooms/:roomId/messages/:msgId', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const roomId = safeId(req.params.roomId, '');
  const msgId = safeId(req.params.msgId, '');
  const text = safeText(req.body?.text, 4000);
  if (!roomId || !msgId || !text) return res.status(400).json({ error: 'Invalid edit request.' });
  const list = roomMessages.get(roomId) || [];
  const msg = list.find((m) => m.id === msgId);
  if (!msg) return res.status(404).json({ error: 'Message not found.' });
  if (msg.senderId !== user.id) return res.status(403).json({ error: 'You can only edit your own messages.' });
  msg.text = text;
  broadcastToRoom(roomId, { type: 'chat-edit', roomId, msgId, text }, '');
  return res.json({ ok: true, message: msg });
});

app.delete('/api/rooms/:roomId/messages/:msgId', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const roomId = safeId(req.params.roomId, '');
  const msgId = safeId(req.params.msgId, '');
  const list = roomMessages.get(roomId) || [];
  const idx = list.findIndex((m) => m.id === msgId);
  if (idx === -1) return res.status(404).json({ error: 'Message not found.' });
  if (list[idx].senderId !== user.id) return res.status(403).json({ error: 'You can only delete your own messages.' });
  list.splice(idx, 1);
  broadcastToRoom(roomId, { type: 'chat-delete', roomId, msgId }, '');
  return res.json({ ok: true });
});

app.post('/api/rooms/:roomId/messages/:msgId/react', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const roomId = safeId(req.params.roomId, '');
  const msgId = safeId(req.params.msgId, '');
  const emoji = safeText(req.body?.emoji, 8);
  if (!emoji) return res.status(400).json({ error: 'Emoji required.' });
  const list = roomMessages.get(roomId) || [];
  const msg = list.find((m) => m.id === msgId);
  if (!msg) return res.status(404).json({ error: 'Message not found.' });
  const existing = msg.reactions[emoji] || [];
  const idx = existing.indexOf(user.id);
  if (idx >= 0) existing.splice(idx, 1);
  else existing.push(user.id);
  if (existing.length > 0) msg.reactions[emoji] = existing;
  else delete msg.reactions[emoji];
  broadcastToRoom(roomId, { type: 'chat-react', roomId, msgId, reactions: msg.reactions }, '');
  return res.json({ ok: true, reactions: msg.reactions });
});

/* ---------- Web Push Notifications (Background Call & Message Alerts) ---------- */
app.get('/api/push/public-key', (_req, res) => {
  res.json({ ok: true, publicKey: VAPID_PUBLIC_KEY });
});

app.post('/api/push/subscribe', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const endpoint = req.body?.endpoint;
  const p256dh = typeof req.body?.keys?.p256dh === 'string' ? req.body.keys.p256dh.trim() : '';
  const auth = typeof req.body?.keys?.auth === 'string' ? req.body.keys.auth.trim() : '';
  if (!isSafePushEndpoint(endpoint) || p256dh.length < 16 || p256dh.length > 512 || auth.length < 8 || auth.length > 256) {
    return res.status(400).json({ error: 'Invalid push subscription.' });
  }
  const existing = (pushSubsByUser.get(user.id) || []).filter((s) => s.endpoint !== endpoint);
  existing.unshift({
    endpoint,
    keys: { p256dh, auth },
    userAgent: safeText(req.headers['user-agent'], 120),
    createdAt: Date.now(),
  });
  if (existing.length > 5) existing.length = 5;
  pushSubsByUser.set(user.id, existing);
  return res.json({ ok: true, subscriptions: existing.length });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const endpoint = String(req.body?.endpoint || '');
  const list = (pushSubsByUser.get(user.id) || []).filter((s) => s.endpoint !== endpoint);
  pushSubsByUser.set(user.id, list);
  return res.json({ ok: true });
});

app.post('/api/push/test', async (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const sent = await sendWebPushToUser(user.id, {
    type: 'call',
    title: 'Dostify test call alert',
    body: 'Background call notifications are active on this device.',
    roomId: '',
    callId: `test-${Date.now()}`,
    kind: 'video',
    tag: 'dostify-test-push',
  });
  return res.json({ ok: true, sent });
});

/* ---------- User Settings, Linked Devices & Starred Messages ---------- */
app.get('/api/settings', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  return res.json({ ok: true, settings: getOrCreateSettings(user.id) });
});

app.patch('/api/settings', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const s = getOrCreateSettings(user.id);
  const b = req.body || {};
  if (typeof b.lastSeenVisible === 'boolean') s.lastSeenVisible = b.lastSeenVisible;
  if (typeof b.readReceipts === 'boolean') s.readReceipts = b.readReceipts;
  if ([0, 24, 168].includes(Number(b.disappearingHours))) s.disappearingHours = Number(b.disappearingHours);
  if (typeof b.callAlerts === 'boolean') s.callAlerts = b.callAlerts;
  if (typeof b.messageAlerts === 'boolean') s.messageAlerts = b.messageAlerts;
  if (typeof b.vibrate === 'boolean') s.vibrate = b.vibrate;
  if (typeof b.enterToSend === 'boolean') s.enterToSend = b.enterToSend;
  if (['classic', 'deep', 'minimal'].includes(b.wallpaper)) s.wallpaper = b.wallpaper;
  if (['small', 'normal', 'large'].includes(b.fontSize)) s.fontSize = b.fontSize;
  if (typeof b.highContrast === 'boolean') s.highContrast = b.highContrast;
  if (typeof b.reduceMotion === 'boolean') s.reduceMotion = b.reduceMotion;
  if (['en', 'hinglish'].includes(b.language)) s.language = b.language;
  if (Array.isArray(b.blockedIds)) s.blockedIds = b.blockedIds.map((x: unknown) => safeId(x, '')).filter(Boolean).slice(0, 100);
  if (Array.isArray(b.favoriteChatIds)) s.favoriteChatIds = b.favoriteChatIds.map((x: unknown) => safeId(x, '')).filter(Boolean).slice(0, 100);
  if (Array.isArray(b.mutedChatIds)) s.mutedChatIds = b.mutedChatIds.map((x: unknown) => safeId(x, '')).filter(Boolean).slice(0, 100);
  if (Array.isArray(b.pinnedChatIds)) s.pinnedChatIds = b.pinnedChatIds.map((x: unknown) => safeId(x, '')).filter(Boolean).slice(0, 10);
  return res.json({ ok: true, settings: s });
});

app.get('/api/devices', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  return res.json({
    ok: true,
    devices: devicesByUser.get(user.id) || [],
    pushCount: (pushSubsByUser.get(user.id) || []).length,
  });
});

app.get('/api/starred', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  return res.json({ ok: true, items: starredByUser.get(user.id) || [] });
});

app.post('/api/starred', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const msgId = safeId(req.body?.msgId, '');
  const roomId = safeId(req.body?.roomId, '');
  const text = safeText(req.body?.text, 1000);
  if (!msgId || !text) return res.status(400).json({ error: 'Invalid message.' });
  const list = (starredByUser.get(user.id) || []).filter((x) => x.msgId !== msgId);
  list.unshift({
    msgId,
    roomId,
    roomName: safeText(req.body?.roomName, 60) || roomId,
    senderName: safeText(req.body?.senderName, 60) || 'Dostify User',
    text,
    time: safeText(req.body?.time, 20) || formatClock(Date.now()),
    createdAt: Date.now(),
  });
  if (list.length > 100) list.length = 100;
  starredByUser.set(user.id, list);
  return res.status(201).json({ ok: true, items: list });
});

app.delete('/api/starred/:msgId', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const msgId = safeId(req.params.msgId, '');
  const list = (starredByUser.get(user.id) || []).filter((x) => x.msgId !== msgId);
  starredByUser.set(user.id, list);
  return res.json({ ok: true, items: list });
});

/* ---------- Communities, Events, Broadcasts, Scheduled Calls (EMPTY until created) ---------- */
app.get('/api/communities', (_req, res) => {
  res.json({ ok: true, communities });
});

app.post('/api/communities', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const name = safeText(req.body?.name, 60);
  const description = safeText(req.body?.description, 240);
  if (name.length < 2) return res.status(400).json({ error: 'Enter a community name.' });
  const item: CommunityRecord = {
    id: `com_${crypto.randomBytes(5).toString('hex')}`,
    name,
    description,
    createdBy: user.id,
    createdByName: user.name || user.username,
    members: [user.id],
    createdAt: Date.now(),
  };
  communities.unshift(item);
  if (communities.length > 100) communities.length = 100;
  return res.status(201).json({ ok: true, community: item });
});

app.post('/api/communities/:id/join', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const c = communities.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Community not found.' });
  if (!c.members.includes(user.id)) c.members.push(user.id);
  return res.json({ ok: true, community: c });
});

app.get('/api/events', (_req, res) => {
  res.json({ ok: true, events: eventsList });
});

app.post('/api/events', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const title = safeText(req.body?.title, 80);
  const dateTime = safeText(req.body?.dateTime, 40);
  const location = safeText(req.body?.location, 100);
  const notes = safeText(req.body?.notes, 300);
  if (!title || !dateTime) return res.status(400).json({ error: 'Title and date/time are required.' });
  const item: EventRecord = {
    id: `ev_${crypto.randomBytes(5).toString('hex')}`,
    title,
    dateTime,
    location,
    notes,
    createdBy: user.id,
    createdByName: user.name || user.username,
    goingIds: [user.id],
    createdAt: Date.now(),
  };
  eventsList.unshift(item);
  if (eventsList.length > 100) eventsList.length = 100;
  return res.status(201).json({ ok: true, event: item });
});

app.post('/api/events/:id/rsvp', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const ev = eventsList.find((x) => x.id === req.params.id);
  if (!ev) return res.status(404).json({ error: 'Event not found.' });
  const idx = ev.goingIds.indexOf(user.id);
  if (idx >= 0) ev.goingIds.splice(idx, 1);
  else ev.goingIds.push(user.id);
  return res.json({ ok: true, event: ev });
});

app.delete('/api/events/:id', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const idx = eventsList.findIndex((x) => x.id === req.params.id && x.createdBy === user.id);
  if (idx === -1) return res.status(404).json({ error: 'Event not found.' });
  eventsList.splice(idx, 1);
  return res.json({ ok: true });
});

app.get('/api/broadcasts', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  res.json({ ok: true, broadcasts: broadcasts.filter((b) => b.ownerId === user.id) });
});

app.post('/api/broadcasts', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const name = safeText(req.body?.name, 60);
  const rawRecipients = Array.isArray(req.body?.recipientIds) ? req.body.recipientIds : [];
  if (!name) return res.status(400).json({ error: 'Enter a list name.' });
  const recipientIds = rawRecipients.map((r: unknown) => safeId(r, '')).filter((id: string) => id && id !== user.id && usersById.has(id));
  const item: BroadcastRecord = {
    id: `bc_${crypto.randomBytes(5).toString('hex')}`,
    name,
    ownerId: user.id,
    recipientIds,
    lastSentText: '',
    lastSentAt: 0,
    createdAt: Date.now(),
  };
  broadcasts.unshift(item);
  return res.status(201).json({ ok: true, broadcast: item });
});

app.post('/api/broadcasts/:id/send', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const bc = broadcasts.find((x) => x.id === req.params.id && x.ownerId === user.id);
  if (!bc) return res.status(404).json({ error: 'Broadcast list not found.' });
  const text = safeText(req.body?.text, 2000);
  if (!text) return res.status(400).json({ error: 'Message text is required.' });
  const now = Date.now();
  let sent = 0;
  for (const rid of bc.recipientIds) {
    const pair = [user.id, rid].sort();
    const chatId = `dm_${pair[0]}_${pair[1]}`;
    if (!chatsById.has(chatId)) {
      chatsById.set(chatId, { id: chatId, type: 'direct', name: '', members: pair, createdBy: user.id, createdAt: now, lastMessage: '', lastTime: '', lastAt: now });
    }
    const msg: StoredMessage = {
      id: `m-${now}-${crypto.randomBytes(3).toString('hex')}`,
      roomId: chatId,
      senderId: user.id,
      senderName: user.name || user.username,
      text,
      time: formatClock(now),
      type: 'text',
      reactions: {},
      createdAt: now,
    };
    appendRoomMessage(msg);
    broadcastToRoom(chatId, { type: 'chat-message', message: msg }, '');
    void sendWebPushToUser(rid, { type: 'message', title: user.name || user.username, body: text.slice(0, 120), roomId: chatId, tag: `dostify-msg-${chatId}` });
    sent += 1;
  }
  bc.lastSentText = text;
  bc.lastSentAt = now;
  return res.json({ ok: true, sent, broadcast: bc });
});

app.delete('/api/broadcasts/:id', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const idx = broadcasts.findIndex((x) => x.id === req.params.id && x.ownerId === user.id);
  if (idx === -1) return res.status(404).json({ error: 'Broadcast list not found.' });
  broadcasts.splice(idx, 1);
  return res.json({ ok: true });
});

app.get('/api/scheduled-calls', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  res.json({ ok: true, scheduledCalls });
});

app.post('/api/scheduled-calls', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const title = safeText(req.body?.title, 60);
  const scheduledFor = safeText(req.body?.scheduledFor, 40);
  const kind = req.body?.kind === 'video' ? 'video' : 'audio';
  const roomId = safeId(req.body?.roomId, `call_${crypto.randomBytes(4).toString('hex')}`);
  if (!title || !scheduledFor) return res.status(400).json({ error: 'Title and time are required.' });
  const item: ScheduledCallRecord = {
    id: `sc_${crypto.randomBytes(5).toString('hex')}`,
    title,
    roomId,
    kind,
    scheduledFor,
    createdBy: user.id,
    createdByName: user.name || user.username,
    createdAt: Date.now(),
  };
  scheduledCalls.unshift(item);
  if (scheduledCalls.length > 50) scheduledCalls.length = 50;
  return res.status(201).json({ ok: true, scheduledCall: item });
});

app.delete('/api/scheduled-calls/:id', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: 'Sign in required.' });
  const idx = scheduledCalls.findIndex((x) => x.id === req.params.id && x.createdBy === user.id);
  if (idx === -1) return res.status(404).json({ error: 'Scheduled call not found.' });
  scheduledCalls.splice(idx, 1);
  return res.json({ ok: true });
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
      sendWebPushToRoom(currentPeer.roomId, currentPeer.peerId, {
        type: 'message',
        title: currentPeer.name,
        body: text.slice(0, 120),
        roomId: currentPeer.roomId,
        tag: `dostify-msg-${currentPeer.roomId}`,
      });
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

      // Trigger background Web Push notification for incoming calls (works when tab is in Recents!)
      if (type === 'call-invite') {
        const kindLabel = data.kind === 'video' ? 'video' : 'audio';
        const callPayload = {
          type: 'call',
          title: `Incoming ${kindLabel} call`,
          body: `${currentPeer.name} is calling you on Dostify`,
          roomId: currentPeer.roomId,
          callId: safeId(data.callId, `call-${Date.now()}`),
          kind: kindLabel,
          tag: `dostify-call-${safeId(data.callId, currentPeer.roomId)}`,
        };
        if (targetPeerId) {
          void sendWebPushToUser(targetPeerId, callPayload);
        } else {
          sendWebPushToRoom(currentPeer.roomId, currentPeer.peerId, callPayload);
        }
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
