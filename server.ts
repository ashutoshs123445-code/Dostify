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

interface StoredMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  text: string;
  time: string;
  type: 'text' | 'audio' | 'call';
  replyPreview?: string;
  reactions: string[];
  createdAt: number;
}

interface CallLogRecord {
  id: string;
  roomId: string;
  peerName: string;
  kind: 'audio' | 'video';
  direction: 'in' | 'out' | 'missed';
  durationSec: number;
  time: string;
  createdAt: number;
}

interface PeerClient {
  ws: WebSocket;
  peerId: string;
  name: string;
  roomId: string;
  alive: boolean;
}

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

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/* ============================================================================
 * In-Memory Real-Time Stores (bounded to prevent unbounded memory growth)
 * ========================================================================== */
const MAX_MESSAGES_PER_ROOM = 120;
const MAX_CALL_LOGS = 80;
const roomMessages = new Map<string, StoredMessage[]>();
const callLogs: CallLogRecord[] = [
  {
    id: 'seed-1',
    roomId: 'aarav',
    peerName: 'Aarav Sharma',
    kind: 'video',
    direction: 'out',
    durationSec: 268,
    time: 'Today, 1:12 PM',
    createdAt: Date.now() - 3600_000,
  },
  {
    id: 'seed-2',
    roomId: 'group_cs',
    peerName: 'CS Batch 2026',
    kind: 'audio',
    direction: 'missed',
    durationSec: 0,
    time: 'Yesterday, 9:40 PM',
    createdAt: Date.now() - 86400_000,
  },
];

function appendRoomMessage(msg: StoredMessage): void {
  const list = roomMessages.get(msg.roomId) || [];
  list.push(msg);
  if (list.length > MAX_MESSAGES_PER_ROOM) {
    list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
  }
  roomMessages.set(msg.roomId, list);
}

function appendCallLog(entry: CallLogRecord): void {
  callLogs.unshift(entry);
  if (callLogs.length > MAX_CALL_LOGS) {
    callLogs.length = MAX_CALL_LOGS;
  }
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
    runtime: `node-${process.version}`,
    wsSignaling: true,
    turnConfigured,
    livekitConfigured,
    connectedPeers: countConnectedPeers(),
    polyglotServices: {
      rustRtc: Boolean(process.env.RUST_RTC_URL),
      javaCore: Boolean(process.env.JAVA_CORE_URL),
    },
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
  });
});

app.post('/api/livekit/token', async (req, res) => {
  try {
    if (!livekitConfigured) {
      return res.status(503).json({
        error: 'LiveKit API keys are not set yet. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET in Secrets — built-in P2P WebRTC calling is active right now.',
        fallback: 'webrtc-p2p',
      });
    }

    const roomName = safeId(req.body?.roomName, '');
    const identity = safeId(req.body?.identity, `user_${crypto.randomBytes(4).toString('hex')}`);
    const participantName = safeText(req.body?.participantName, 60) || 'Dostify User';
    const kind = req.body?.kind === 'video' ? 'video' : 'audio';

    if (!roomName) {
      return res.status(400).json({ error: 'Valid roomName (alphanumeric, -, _) is required.' });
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

app.get('/api/rooms/:roomId/messages', (req, res) => {
  const roomId = safeId(req.params.roomId, '');
  if (!roomId) {
    return res.status(400).json({ error: 'Invalid roomId.' });
  }
  return res.json({
    ok: true,
    roomId,
    messages: roomMessages.get(roomId) || [],
    onlinePeers: getRoomPeerSummaries(roomId),
  });
});

app.post('/api/rooms/:roomId/messages', (req, res) => {
  const roomId = safeId(req.params.roomId, '');
  const senderId = safeId(req.body?.senderId, '');
  const senderName = safeText(req.body?.senderName, 50) || 'Dostify User';
  const text = safeText(req.body?.text, 2000);
  const replyPreview = safeText(req.body?.replyPreview, 200);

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
    type: 'text',
    ...(replyPreview ? { replyPreview } : {}),
    reactions: [],
    createdAt: now,
  };
  appendRoomMessage(msg);
  broadcastToRoom(roomId, { type: 'chat-message', message: msg }, '');
  return res.status(201).json({ ok: true, message: msg });
});

app.get('/api/calls', (_req, res) => {
  res.json({ ok: true, calls: callLogs });
});

app.post('/api/calls', (req, res) => {
  const roomId = safeId(req.body?.roomId, 'direct');
  const peerName = safeText(req.body?.peerName, 60) || 'Dostify Peer';
  const kind = req.body?.kind === 'video' ? 'video' : 'audio';
  const rawDir = String(req.body?.direction || 'out');
  const direction = rawDir === 'in' || rawDir === 'missed' ? rawDir : 'out';
  const durationSec = Math.max(0, Math.min(86400, Math.round(Number(req.body?.durationSec || 0))));
  const now = Date.now();

  const entry: CallLogRecord = {
    id: `c-${now}-${crypto.randomBytes(3).toString('hex')}`,
    roomId,
    peerName,
    kind,
    direction,
    durationSec,
    time: `Today, ${formatClock(now)}`,
    createdAt: now,
  };
  appendCallLog(entry);
  return res.status(201).json({ ok: true, call: entry });
});

app.delete('/api/calls/:id', (req, res) => {
  const id = safeId(req.params.id, '');
  const idx = callLogs.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ error: 'Call log not found.' });
  callLogs.splice(idx, 1);
  return res.json({ ok: true });
});

app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

/* ============================================================================
 * WebSocket Signaling Hub (/ws/rtc) — WebRTC P2P Audio/Video + Chat Sync
 * ========================================================================== */
const rooms = new Map<string, Map<string, PeerClient>>();

function countConnectedPeers(): number {
  let count = 0;
  for (const room of rooms.values()) {
    count += room.size;
  }
  return count;
}

function getRoomPeerSummaries(roomId: string): Array<{ peerId: string; name: string }> {
  const room = rooms.get(roomId);
  if (!room) return [];
  return Array.from(room.values()).map((p) => ({ peerId: p.peerId, name: p.name }));
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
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
  const room = rooms.get(client.roomId);
  if (!room) return;
  if (room.get(client.peerId) === client) {
    room.delete(client.peerId);
    broadcastToRoom(
      client.roomId,
      {
        type: 'peer-left',
        peerId: client.peerId,
        peers: getRoomPeerSummaries(client.roomId),
      },
      client.peerId,
    );
  }
  if (room.size === 0) {
    rooms.delete(client.roomId);
  }
}

const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  path: '/ws/rtc',
  maxPayload: 256 * 1024,
});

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
      const text = safeText(data.text, 2000);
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
        reactions: [],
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
    console.log(`  WebSocket Signaling: ws://0.0.0.0:${PORT}/ws/rtc`);
    console.log(`  LiveKit SFU Token:   ${livekitConfigured ? 'Configured' : 'Not set (P2P WebRTC active)'}`);
    console.log(`  TURN Relay:          ${turnConfigured ? 'Configured' : 'Google STUN fallback'}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
