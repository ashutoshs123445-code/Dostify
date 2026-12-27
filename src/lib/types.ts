export type Tab = 'chats' | 'updates' | 'communities' | 'calls' | 'settings';

export type CallKind = 'audio' | 'video';

export type CallPhase =
  | 'idle'
  | 'outgoing'
  | 'incoming'
  | 'connecting'
  | 'connected'
  | 'ended';

export type SettingsSection =
  | 'root'
  | 'profile'
  | 'devices'
  | 'account'
  | 'privacy'
  | 'lists'
  | 'chats'
  | 'appearance'
  | 'broadcasts'
  | 'events'
  | 'notifications'
  | 'storage'
  | 'accessibility'
  | 'language'
  | 'help'
  | 'updates'
  | 'starred';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  username: string;
  about: string;
  photoUrl?: string;
  avatarHue: number;
  online?: boolean;
  lastSeen?: number;
}

export interface DirectoryUser {
  id: string;
  name: string;
  username: string;
  about: string;
  photoUrl?: string;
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
  type?: 'text' | 'audio' | 'image' | 'doc' | 'call';
  audioUrl?: string;
  imageUrl?: string;
  fileName?: string;
  duration?: string;
  reactions?: string[];
  replyPreview?: string;
  edited?: boolean;
  starred?: boolean;
}

export interface ChatThread {
  id: string;
  type: 'direct' | 'group';
  name: string;
  username?: string;
  otherUserId?: string;
  photoUrl?: string;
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

export interface CommunityItem {
  id: string;
  name: string;
  description: string;
  createdBy: string;
  createdByName: string;
  members: string[];
  createdAt: number;
}

export interface EventItem {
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

export interface BroadcastItem {
  id: string;
  name: string;
  ownerId: string;
  recipientIds: string[];
  lastSentText: string;
  lastSentAt: number;
  createdAt: number;
}

export interface ScheduledCallItem {
  id: string;
  title: string;
  roomId: string;
  kind: CallKind;
  scheduledFor: string;
  createdBy: string;
  createdByName: string;
  createdAt: number;
}

export interface StarredItem {
  msgId: string;
  roomId: string;
  roomName: string;
  senderName: string;
  text: string;
  time: string;
  createdAt: number;
}

export interface DeviceSession {
  id: string;
  device: string;
  createdAt: number;
  lastActiveAt: number;
}

export interface UserSettings {
  lastSeenVisible: boolean;
  readReceipts: boolean;
  disappearingHours: number;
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

export const DEFAULT_SETTINGS: UserSettings = {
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
