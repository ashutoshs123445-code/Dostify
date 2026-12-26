export type Tab = 'chats' | 'status' | 'calls' | 'feed' | 'friends' | 'profile';

export type CallKind = 'audio' | 'video';

export type CallPhase =
  | 'idle'
  | 'outgoing'
  | 'incoming'
  | 'connecting'
  | 'connected'
  | 'ended';

export interface Msg {
  id: string;
  sender: 'me' | 'other';
  senderId?: string;
  senderName?: string;
  text: string;
  time: string;
  type?: 'text' | 'audio' | 'image' | 'call';
  audioUrl?: string;
  duration?: string;
  reactions?: string[];
  replyPreview?: string;
}

export interface ChatThread {
  id: string;
  name: string;
  isGroup?: boolean;
  online?: boolean;
  lastSeen: string;
  unread: number;
  lastTime: string;
  members?: number;
  hue: number;
  messages: Msg[];
}

export interface CallLogEntry {
  id: string;
  roomId: string;
  peerName: string;
  kind: CallKind;
  direction: 'in' | 'out' | 'missed';
  durationSec: number;
  time: string;
  createdAt: number;
}

export interface PeerSummary {
  peerId: string;
  name: string;
}

export interface RtcConfigResponse {
  ok: boolean;
  wsPath: string;
  iceServers: RTCIceServer[];
  turnConfigured: boolean;
  livekitConfigured: boolean;
  livekitUrl: string | null;
}

export interface ActiveCallSession {
  callId: string;
  roomId: string;
  peerId: string;
  peerName: string;
  kind: CallKind;
  role: 'caller' | 'callee';
  hue: number;
  phase: CallPhase;
}
