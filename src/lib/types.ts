export type Tab = 'chats' | 'status' | 'calls' | 'feed' | 'friends' | 'profile';

export type CallKind = 'audio' | 'video';

export type CallPhase =
  | 'idle'
  | 'outgoing'
  | 'incoming'
  | 'connecting'
  | 'connected'
  | 'ended';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  username: string;
  about: string;
  avatarHue: number;
  online?: boolean;
  lastSeen?: number;
}

export interface DirectoryUser {
  id: string;
  name: string;
  username: string;
  about: string;
  avatarHue: number;
  online: boolean;
  lastSeen: number;
}

export interface Msg {
  id: string;
  sender: 'me' | 'other';
  senderId?: string;
  senderName?: string;
  text: string;
  time: string;
  type?: 'text' | 'audio' | 'image' | 'call';
  audioUrl?: string;
  imageUrl?: string;
  duration?: string;
  reactions?: string[];
  replyPreview?: string;
}

export interface ChatThread {
  id: string;
  type: 'direct' | 'group';
  name: string;
  username?: string;
  otherUserId?: string;
  online?: boolean;
  lastSeen?: number;
  memberCount?: number;
  members?: string[];
  unread: number;
  lastMessage: string;
  lastTime: string;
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

export interface StatusItem {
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

export interface FeedPost {
  id: string;
  userId: string;
  userName: string;
  username: string;
  text: string;
  likes: string[];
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
  brevoConfigured?: boolean;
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
