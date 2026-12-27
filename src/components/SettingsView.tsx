import React, { useRef, useState } from 'react';
import {
  Accessibility, ArrowLeft, Bell, Calendar, Camera, Check, ChevronRight, Database,
  Download, Globe, HardDrive, HelpCircle, KeyRound, Laptop, List, Lock, LogOut,
  Megaphone, MessageSquare, Moon, Palette, Plus, QrCode, Radio, Search,
  Share2, Smartphone, Smile, Star, Sun, Trash2, UserPlus,
} from 'lucide-react';
import type {
  AuthUser,
  BroadcastItem,
  ChatThread,
  DeviceSession,
  DirectoryUser,
  EventItem,
  SettingsSection,
  StarredItem,
  UserSettings,
} from '../lib/types';

interface SettingsViewProps {
  currentUser: AuthUser;
  dark: boolean;
  onToggleDark: () => void;
  settings: UserSettings;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  section: SettingsSection;
  onSectionChange: (next: SettingsSection) => void;
  onBackToChats: () => void;
  onSaveProfile: (name: string, username: string, about: string) => Promise<string | null>;
  onUploadAvatar: (file: File) => Promise<string | null>;
  onRemoveAvatar: () => Promise<string | null>;
  onSignOut: () => void;
  chats: ChatThread[];
  directoryUsers: DirectoryUser[];
  devices: DeviceSession[];
  pushCount: number;
  pushPermission: NotificationPermission | 'unsupported';
  onEnablePush: () => Promise<void>;
  onTestPush: () => Promise<void>;
  starred: StarredItem[];
  onUnstar: (msgId: string) => Promise<void>;
  onOpenChatRoom: (roomId: string) => void;
  events: EventItem[];
  onCreateEvent: (title: string, dateTime: string, location: string, notes: string) => Promise<void>;
  onToggleRsvp: (id: string) => Promise<void>;
  onDeleteEvent: (id: string) => Promise<void>;
  broadcasts: BroadcastItem[];
  onCreateBroadcast: (name: string, recipientIds: string[]) => Promise<void>;
  onSendBroadcast: (id: string, text: string) => Promise<void>;
  onDeleteBroadcast: (id: string) => Promise<void>;
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  onInstallApp: () => Promise<void>;
  onCheckUpdate: () => Promise<void>;
  onShareInvite: () => Promise<void>;
  onShowToast: (msg: string) => void;
}

const AVATAR_SWATCHES = ['#0f766e', '#1d4ed8', '#475569', '#6d28d9', '#0369a1', '#b45309', '#be123c', '#047857'];

function ToggleRow({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string;
  desc?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="flex w-full items-center justify-between gap-4 border-b border-[#e9edef] px-4 py-3.5 text-left transition hover:bg-[#f5f6f6] dark:border-[#202c33] dark:hover:bg-[#1a252b]"
    >
      <div className="min-w-0">
        <div className="text-[15px] font-medium text-[#111b21] dark:text-[#e9edef]">{title}</div>
        {desc && <div className="mt-0.5 text-xs text-[#667781] dark:text-[#8696a0]">{desc}</div>}
      </div>
      <span
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
          checked ? 'bg-[#00a884]' : 'bg-[#cbd5e1] dark:bg-[#374248]'
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  currentUser,
  dark,
  onToggleDark,
  settings,
  onUpdateSettings,
  section,
  onSectionChange,
  onBackToChats,
  onSaveProfile,
  onUploadAvatar,
  onRemoveAvatar,
  onSignOut,
  chats,
  directoryUsers,
  devices,
  pushCount,
  pushPermission,
  onEnablePush,
  onTestPush,
  starred,
  onUnstar,
  onOpenChatRoom,
  events,
  onCreateEvent,
  onToggleRsvp,
  onDeleteEvent,
  broadcasts,
  onCreateBroadcast,
  onSendBroadcast,
  onDeleteBroadcast,
  isInstallable,
  isInstalled,
  isIOS,
  onInstallApp,
  onCheckUpdate,
  onShareInvite,
  onShowToast,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);

  // Profile editor state
  const [editName, setEditName] = useState(currentUser.name);
  const [editUser, setEditUser] = useState(currentUser.username);
  const [editAbout, setEditAbout] = useState(currentUser.about);
  const [profileErr, setProfileErr] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [uploadingDp, setUploadingDp] = useState(false);
  const dpInputRef = useRef<HTMLInputElement | null>(null);

  // Event composer state
  const [evTitle, setEvTitle] = useState('');
  const [evDate, setEvDate] = useState('');
  const [evLoc, setEvLoc] = useState('');
  const [evNotes, setEvNotes] = useState('');

  // Broadcast composer state
  const [bcName, setBcName] = useState('');
  const [bcRecipients, setBcRecipients] = useState<string[]>([]);
  const [bcMsgDraft, setBcMsgDraft] = useState<Record<string, string>>({});

  // Share QR modal
  const [showQrModal, setShowQrModal] = useState(false);

  const bg = AVATAR_SWATCHES[Math.abs(Math.round(currentUser.avatarHue)) % AVATAR_SWATCHES.length];
  const initial = (currentUser.name.trim()[0] || currentUser.username[0] || 'D').toUpperCase();

  const headerTitle: Record<SettingsSection, string> = {
    root: 'Settings',
    profile: 'Profile',
    devices: 'Linked devices',
    account: 'Account',
    privacy: 'Privacy',
    lists: 'Lists & Favorites',
    chats: 'Chats',
    appearance: 'Appearance',
    broadcasts: 'Broadcasts',
    events: 'Events',
    notifications: 'Notifications',
    storage: 'Storage and data',
    accessibility: 'Accessibility',
    language: 'App language',
    help: 'Help and feedback',
    updates: 'App updates',
    starred: 'Starred messages',
  };

  const menuRows: Array<{
    key: SettingsSection;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
  }> = [
    { key: 'devices', title: 'Linked devices', subtitle: 'Use Dostify on other devices', icon: <Laptop className="h-5 w-5" /> },
    { key: 'account', title: 'Account', subtitle: 'Gmail sign-in, security notifications', icon: <KeyRound className="h-5 w-5" /> },
    { key: 'privacy', title: 'Privacy', subtitle: 'Blocked accounts, disappearing messages', icon: <Lock className="h-5 w-5" /> },
    { key: 'lists', title: 'Lists', subtitle: 'Manage favorites and pinned chats', icon: <List className="h-5 w-5" /> },
    { key: 'starred', title: 'Starred messages', subtitle: `${starred.length} saved`, icon: <Star className="h-5 w-5" /> },
    { key: 'chats', title: 'Chats', subtitle: 'Wallpaper, enter to send, history', icon: <MessageSquare className="h-5 w-5" /> },
    { key: 'appearance', title: 'Appearance', subtitle: 'Theme, chat font size, icon', icon: <Palette className="h-5 w-5" /> },
    { key: 'broadcasts', title: 'Broadcasts', subtitle: 'Manage lists and send broadcasts', icon: <Megaphone className="h-5 w-5" /> },
    { key: 'events', title: 'Events', subtitle: 'View and manage events', icon: <Calendar className="h-5 w-5" /> },
    {
      key: 'notifications',
      title: 'Notifications',
      subtitle: pushPermission === 'granted' ? 'Background call alerts enabled' : 'Message, group & call alerts',
      icon: <Bell className="h-5 w-5" />,
    },
    { key: 'storage', title: 'Storage and data', subtitle: 'Network usage, media summary', icon: <Database className="h-5 w-5" /> },
    { key: 'accessibility', title: 'Accessibility', subtitle: 'Increase contrast, animation', icon: <Accessibility className="h-5 w-5" /> },
    { key: 'language', title: 'App language', subtitle: settings.language === 'hinglish' ? 'Hinglish' : 'English (device language)', icon: <Globe className="h-5 w-5" /> },
    { key: 'help', title: 'Help and feedback', subtitle: 'How Dostify works, privacy info', icon: <HelpCircle className="h-5 w-5" /> },
    { key: 'updates', title: 'App updates', subtitle: isInstalled ? 'Installed on device' : 'Install app & check updates', icon: <Smartphone className="h-5 w-5" /> },
  ];

  const filteredRows = menuRows.filter(
    (r) =>
      !searchQuery.trim() ||
      r.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      r.subtitle.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileErr('');
    setSavingProfile(true);
    const err = await onSaveProfile(editName.trim(), editUser.trim().toLowerCase().replace(/^@/, ''), editAbout.trim());
    setSavingProfile(false);
    if (err) setProfileErr(err);
    else onShowToast('Profile updated.');
  };

  const handleCreateEv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim() || !evDate.trim()) return;
    await onCreateEvent(evTitle.trim(), evDate.trim(), evLoc.trim(), evNotes.trim());
    setEvTitle('');
    setEvDate('');
    setEvLoc('');
    setEvNotes('');
  };

  const handleCreateBc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bcName.trim()) return;
    await onCreateBroadcast(bcName.trim(), bcRecipients);
    setBcName('');
    setBcRecipients([]);
  };

  const handleBack = () => {
    if (section === 'root') onBackToChats();
    else onSectionChange('root');
  };

  const estMsgs = chats.reduce((s, c) => s + c.messages.length, 0);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-white text-[#111b21] dark:bg-[#0b141a] dark:text-[#e9edef]">
      {/* Sticky Top App Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[#e9edef] bg-[#f0f2f5] px-2 sm:px-4 dark:border-[#202c33] dark:bg-[#111b21]">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={handleBack}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656f] transition hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/10"
            aria-label="Back"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <h1 className="truncate text-lg font-semibold tracking-tight">{headerTitle[section]}</h1>
        </div>
        {section === 'root' && (
          <button
            type="button"
            onClick={() => setShowSearch((s) => !s)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#54656f] transition hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/10"
            aria-label="Search settings"
          >
            <Search className="h-5 w-5" />
          </button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto pb-20 md:pb-6">
        <div className="mx-auto w-full max-w-2xl">
          {section === 'root' && (
            <>
              {showSearch && (
                <div className="border-b border-[#e9edef] px-4 py-2.5 dark:border-[#202c33]">
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search settings…"
                    autoFocus
                    className="w-full rounded-full bg-[#f0f2f5] px-4 py-2 text-sm outline-none dark:bg-[#202c33] dark:text-[#e9edef]"
                  />
                </div>
              )}

              {/* Profile Header Card matching WhatsApp Settings screenshot */}
              <div className="flex items-center gap-3.5 border-b border-[#e9edef] px-4 py-4 dark:border-[#202c33]">
                <button
                  type="button"
                  onClick={() => onSectionChange('profile')}
                  className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full text-2xl font-bold text-white ring-2 ring-[#00a884]/25"
                  style={{ backgroundColor: bg }}
                >
                  {currentUser.photoUrl ? (
                    <img src={currentUser.photoUrl} alt={currentUser.name || 'DP'} className="h-full w-full object-cover" />
                  ) : (
                    initial
                  )}
                </button>
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onSectionChange('profile')}
                    className="block w-full truncate text-left text-[19px] font-semibold"
                  >
                    {currentUser.name || currentUser.username}
                  </button>
                  <button
                    type="button"
                    onClick={() => onSectionChange('profile')}
                    className="mt-1.5 inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#d1d7db] bg-[#f8fafc] px-3 py-1 text-xs font-medium text-[#008069] dark:border-[#2a3942] dark:bg-[#111b21] dark:text-[#00a884]"
                  >
                    <Smile className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{currentUser.about || 'Share a thought!'}</span>
                  </button>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowQrModal(true)}
                    className="flex h-10 w-10 items-center justify-center rounded-full text-[#54656f] hover:bg-black/5 dark:text-[#aebac1] dark:hover:bg-white/10"
                    aria-label="Share profile link"
                  >
                    <QrCode className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSectionChange('profile')}
                    className="flex h-10 w-10 items-center justify-center rounded-full text-[#008069] hover:bg-[#e7f6f2] dark:text-[#00a884] dark:hover:bg-[#00a884]/15"
                    aria-label="Edit profile"
                  >
                    <Plus className="h-5 w-5" />
                  </button>
                </div>
              </div>

              {/* Clean Vertical Settings List */}
              <div className="divide-y divide-[#e9edef] dark:divide-[#1a252b]">
                {filteredRows.map((row) => (
                  <button
                    key={row.key}
                    type="button"
                    onClick={() => onSectionChange(row.key)}
                    className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition hover:bg-[#f5f6f6] dark:hover:bg-[#1a252b]"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center text-[#667781] dark:text-[#8696a0]">
                      {row.icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px] font-medium">{row.title}</div>
                      <div className="truncate text-[13px] text-[#667781] dark:text-[#8696a0]">{row.subtitle}</div>
                    </div>
                  </button>
                ))}

                {/* Invite a friend */}
                <button
                  type="button"
                  onClick={onShareInvite}
                  className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition hover:bg-[#f5f6f6] dark:hover:bg-[#1a252b]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center text-[#667781] dark:text-[#8696a0]">
                    <UserPlus className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[15px] font-medium">Invite a friend</div>
                    <div className="text-[13px] text-[#667781] dark:text-[#8696a0]">Share Dostify invite link</div>
                  </div>
                </button>

                {/* Install App Quick Row (when not installed) */}
                {!isInstalled && (isInstallable || isIOS) && (
                  <button
                    type="button"
                    onClick={() => (isInstallable ? void onInstallApp() : onSectionChange('updates'))}
                    className="flex w-full items-center gap-4 bg-[#e7f6f2]/60 px-5 py-3.5 text-left transition hover:bg-[#e7f6f2] dark:bg-[#00a884]/10 dark:hover:bg-[#00a884]/15"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center text-[#008069] dark:text-[#00a884]">
                      <Download className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[15px] font-semibold text-[#008069] dark:text-[#00a884]">Install Dostify App</div>
                      <div className="text-[13px] text-[#54656f] dark:text-[#aebac1]">
                        {isIOS ? 'Add to Home Screen on iPhone / iPad' : 'Download full-screen app for faster call alerts'}
                      </div>
                    </div>
                  </button>
                )}

                {/* Sign out */}
                <button
                  type="button"
                  onClick={onSignOut}
                  className="flex w-full items-center gap-4 px-5 py-4 text-left text-[#d93848] transition hover:bg-red-500/5"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center">
                    <LogOut className="h-5 w-5" />
                  </span>
                  <span className="text-[15px] font-semibold">Sign out</span>
                </button>
              </div>
            </>
          )}

          {section === 'profile' && (
            <form onSubmit={handleProfileSave} className="space-y-4 p-5">
              <div className="flex flex-col items-center gap-3 pb-2 sm:flex-row sm:items-center sm:gap-5">
                <div className="relative">
                  <div
                    className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-full text-3xl font-bold text-white ring-2 ring-[#00a884]/40 shadow-md"
                    style={{ backgroundColor: bg }}
                  >
                    {currentUser.photoUrl ? (
                      <img src={currentUser.photoUrl} alt="Your DP" className="h-full w-full object-cover" />
                    ) : (
                      initial
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={uploadingDp}
                    onClick={() => dpInputRef.current?.click()}
                    className="absolute right-0 bottom-0 flex h-8 w-8 items-center justify-center rounded-full bg-[#00a884] text-[#0b141a] shadow-lg ring-2 ring-white transition hover:bg-[#029c7a] dark:ring-[#0b141a]"
                    aria-label="Change profile photo"
                  >
                    <Camera className="h-4 w-4" />
                  </button>
                  <input
                    ref={dpInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setProfileErr('');
                      setUploadingDp(true);
                      const err = await onUploadAvatar(file);
                      setUploadingDp(false);
                      if (err) setProfileErr(err);
                      else onShowToast('Profile photo (DP) updated.');
                    }}
                  />
                </div>
                <div className="min-w-0 text-center sm:text-left">
                  <div className="truncate font-semibold">{currentUser.email}</div>
                  <div className="text-xs text-[#667781] dark:text-[#8696a0]">@{currentUser.username} · Saved permanently</div>
                  <div className="mt-2.5 flex flex-wrap justify-center gap-2 sm:justify-start">
                    <button
                      type="button"
                      disabled={uploadingDp}
                      onClick={() => dpInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#e7f6f2] px-3.5 py-1.5 text-xs font-semibold text-[#008069] dark:bg-[#103529] dark:text-[#00e5a0]"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      {uploadingDp ? 'Uploading DP…' : currentUser.photoUrl ? 'Change DP' : 'Add DP'}
                    </button>
                    {currentUser.photoUrl && (
                      <button
                        type="button"
                        disabled={uploadingDp}
                        onClick={async () => {
                          setUploadingDp(true);
                          const err = await onRemoveAvatar();
                          setUploadingDp(false);
                          if (err) setProfileErr(err);
                          else onShowToast('Profile photo removed.');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-500 hover:bg-red-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Remove DP
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1]">Display name</label>
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#111b21]"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1]">Username</label>
                <input
                  value={editUser}
                  onChange={(e) => setEditUser(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                  className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#111b21]"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-[#54656f] dark:text-[#aebac1]">Thought / About</label>
                <input
                  value={editAbout}
                  onChange={(e) => setEditAbout(e.target.value)}
                  maxLength={140}
                  placeholder="Share a thought!"
                  className="mt-1 w-full rounded-xl border border-[#d1d7db] bg-white px-3.5 py-2.5 text-sm outline-none focus:border-[#008069] dark:border-[#2a3942] dark:bg-[#111b21]"
                />
              </div>
              {profileErr && <div className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">{profileErr}</div>}
              <button
                type="submit"
                disabled={savingProfile}
                className="w-full rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white hover:bg-[#016c58] disabled:opacity-60"
              >
                {savingProfile ? 'Saving…' : 'Save profile'}
              </button>
            </form>
          )}

          {section === 'notifications' && (
            <div>
              <div className="border-b border-[#e9edef] bg-[#f7f8fa] p-4 dark:border-[#202c33] dark:bg-[#111b21]">
                <div className="text-sm font-semibold">Background Call & Message Alerts</div>
                <p className="mt-1 text-xs leading-relaxed text-[#667781] dark:text-[#8696a0]">
                  Receive incoming call notifications with vibration and Accept / Decline buttons even when Dostify is in Recents.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void onEnablePush()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#008069] px-4 py-2 text-xs font-semibold text-white hover:bg-[#016c58]"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    {pushPermission === 'granted' ? 'Refresh push alerts' : 'Enable push notifications'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onTestPush()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#d1d7db] bg-white px-4 py-2 text-xs font-semibold hover:bg-[#f0f2f5] dark:border-[#2a3942] dark:bg-[#202c33] dark:hover:bg-[#2a3942]"
                  >
                    <Radio className="h-3.5 w-3.5" /> Test call alert
                  </button>
                </div>
                <div className="mt-2.5 text-xs text-[#667781] dark:text-[#8696a0]">
                  Status: {pushPermission === 'granted' ? `Allowed (${pushCount} active device subscription${pushCount === 1 ? '' : 's'})` : pushPermission === 'denied' ? 'Blocked in browser settings' : pushPermission === 'unsupported' ? 'Not supported' : 'Not enabled yet'}
                </div>
              </div>
              <ToggleRow
                title="Incoming call alerts"
                desc="Show full system call notification when tab is in background"
                checked={settings.callAlerts}
                onChange={(v) => void onUpdateSettings({ callAlerts: v })}
              />
              <ToggleRow
                title="Message notifications"
                desc="Notify on new direct and group messages"
                checked={settings.messageAlerts}
                onChange={(v) => void onUpdateSettings({ messageAlerts: v })}
              />
              <ToggleRow
                title="Vibration"
                desc="Vibrate device for incoming calls and messages"
                checked={settings.vibrate}
                onChange={(v) => void onUpdateSettings({ vibrate: v })}
              />
            </div>
          )}

          {section === 'privacy' && (
            <div>
              <ToggleRow
                title="Last seen and online"
                desc="Let others see when you are active"
                checked={settings.lastSeenVisible}
                onChange={(v) => void onUpdateSettings({ lastSeenVisible: v })}
              />
              <ToggleRow
                title="Read receipts"
                desc="Send and receive blue read checkmarks"
                checked={settings.readReceipts}
                onChange={(v) => void onUpdateSettings({ readReceipts: v })}
              />
              <div className="border-b border-[#e9edef] px-4 py-4 dark:border-[#202c33]">
                <div className="text-[15px] font-medium">Disappearing messages</div>
                <div className="mt-0.5 text-xs text-[#667781] dark:text-[#8696a0]">Default timer for new messages</div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {[
                    { label: 'Off', val: 0 },
                    { label: '24 hours', val: 24 },
                    { label: '7 days', val: 168 },
                  ].map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => void onUpdateSettings({ disappearingHours: opt.val })}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                        settings.disappearingHours === opt.val
                          ? 'bg-[#008069] text-white'
                          : 'bg-[#f0f2f5] text-[#3b4a54] dark:bg-[#202c33] dark:text-[#cfd8dd]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="px-4 py-4">
                <div className="text-[15px] font-medium">Blocked accounts ({settings.blockedIds.length})</div>
                {settings.blockedIds.length === 0 ? (
                  <p className="mt-1 text-xs text-[#667781] dark:text-[#8696a0]">No blocked accounts.</p>
                ) : (
                  <div className="mt-2 space-y-2">
                    {settings.blockedIds.map((bid) => (
                      <div key={bid} className="flex items-center justify-between rounded-xl border border-[#e9edef] px-3 py-2 text-sm dark:border-[#202c33]">
                        <span className="truncate">{bid}</span>
                        <button
                          type="button"
                          onClick={() => void onUpdateSettings({ blockedIds: settings.blockedIds.filter((x) => x !== bid) })}
                          className="text-xs font-semibold text-[#008069] dark:text-[#00a884]"
                        >
                          Unblock
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {section === 'chats' && (
            <div>
              <ToggleRow
                title="Enter is send"
                desc="Pressing Enter sends your message immediately"
                checked={settings.enterToSend}
                onChange={(v) => void onUpdateSettings({ enterToSend: v })}
              />
              <div className="border-b border-[#e9edef] px-4 py-4 dark:border-[#202c33]">
                <div className="text-[15px] font-medium">Chat wallpaper</div>
                <div className="mt-3 flex gap-2">
                  {(['classic', 'deep', 'minimal'] as const).map((wp) => (
                    <button
                      key={wp}
                      type="button"
                      onClick={() => void onUpdateSettings({ wallpaper: wp })}
                      className={`rounded-full px-4 py-1.5 text-xs font-semibold capitalize ${
                        settings.wallpaper === wp
                          ? 'bg-[#008069] text-white'
                          : 'bg-[#f0f2f5] text-[#3b4a54] dark:bg-[#202c33] dark:text-[#cfd8dd]'
                      }`}
                    >
                      {wp}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {section === 'appearance' && (
            <div>
              <div className="flex items-center justify-between border-b border-[#e9edef] px-4 py-4 dark:border-[#202c33]">
                <div>
                  <div className="text-[15px] font-medium">Theme</div>
                  <div className="text-xs text-[#667781] dark:text-[#8696a0]">{dark ? 'Dark mode' : 'Light mode'}</div>
                </div>
                <button
                  type="button"
                  onClick={onToggleDark}
                  className="inline-flex items-center gap-2 rounded-full bg-[#f0f2f5] px-4 py-2 text-xs font-semibold dark:bg-[#202c33]"
                >
                  {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
                  {dark ? 'Switch to Light' : 'Switch to Dark'}
                </button>
              </div>
              <div className="border-b border-[#e9edef] px-4 py-4 dark:border-[#202c33]">
                <div className="text-[15px] font-medium">Font size</div>
                <div className="mt-3 flex gap-2">
                  {(['small', 'normal', 'large'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => void onUpdateSettings({ fontSize: sz })}
                      className={`rounded-full px-4 py-1.5 text-xs font-semibold capitalize ${
                        settings.fontSize === sz
                          ? 'bg-[#008069] text-white'
                          : 'bg-[#f0f2f5] text-[#3b4a54] dark:bg-[#202c33] dark:text-[#cfd8dd]'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-4 px-4 py-4">
                <img src="/dostify-logo.png" alt="Dostify 8D icon" className="h-14 w-14 rounded-2xl object-cover" />
                <div>
                  <div className="text-[15px] font-medium">App icon</div>
                  <div className="text-xs text-[#667781] dark:text-[#8696a0]">Dostify 8D Messenger emblem active</div>
                </div>
              </div>
            </div>
          )}

          {section === 'accessibility' && (
            <div>
              <ToggleRow
                title="Increase contrast"
                desc="Stronger borders and text legibility"
                checked={settings.highContrast}
                onChange={(v) => void onUpdateSettings({ highContrast: v })}
              />
              <ToggleRow
                title="Reduce animations"
                desc="Minimize transition motion across screens"
                checked={settings.reduceMotion}
                onChange={(v) => void onUpdateSettings({ reduceMotion: v })}
              />
            </div>
          )}

          {section === 'language' && (
            <div className="divide-y divide-[#e9edef] dark:divide-[#202c33]">
              {[
                { key: 'en' as const, label: 'English', desc: "Device's default language" },
                { key: 'hinglish' as const, label: 'Hinglish', desc: 'Apne Log, Apni Duniya style labels' },
              ].map((lang) => (
                <button
                  key={lang.key}
                  type="button"
                  onClick={() => void onUpdateSettings({ language: lang.key })}
                  className="flex w-full items-center justify-between px-5 py-4 text-left hover:bg-[#f5f6f6] dark:hover:bg-[#1a252b]"
                >
                  <div>
                    <div className="text-[15px] font-medium">{lang.label}</div>
                    <div className="text-xs text-[#667781] dark:text-[#8696a0]">{lang.desc}</div>
                  </div>
                  {settings.language === lang.key && <Check className="h-5 w-5 text-[#00a884]" />}
                </button>
              ))}
            </div>
          )}

          {section === 'lists' && (
            <div className="p-4 space-y-2">
              <div className="text-xs font-semibold text-[#667781] dark:text-[#8696a0]">Toggle chats in your Favorites list</div>
              {chats.length === 0 ? (
                <div className="py-12 text-center text-sm text-[#667781] dark:text-[#8696a0]">No conversations yet.</div>
              ) : (
                chats.map((c) => {
                  const fav = settings.favoriteChatIds.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() =>
                        void onUpdateSettings({
                          favoriteChatIds: fav
                            ? settings.favoriteChatIds.filter((id) => id !== c.id)
                            : [...settings.favoriteChatIds, c.id],
                        })
                      }
                      className="flex w-full items-center justify-between rounded-xl border border-[#e9edef] px-4 py-3 text-left dark:border-[#202c33]"
                    >
                      <span className="truncate font-medium">{c.name}</span>
                      <span className={`text-xs font-semibold ${fav ? 'text-[#00a884]' : 'text-[#667781]'}`}>
                        {fav ? 'Favorite' : 'Add'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {section === 'starred' && (
            <div className="p-4 space-y-3">
              {starred.length === 0 ? (
                <div className="py-14 text-center text-sm text-[#667781] dark:text-[#8696a0]">
                  No starred messages yet. Tap the star icon on any message to save it here.
                </div>
              ) : (
                starred.map((s) => (
                  <div key={s.msgId} className="rounded-xl border border-[#e9edef] p-3.5 dark:border-[#202c33]">
                    <div className="flex items-center justify-between text-xs text-[#667781] dark:text-[#8696a0]">
                      <span className="font-semibold text-[#111b21] dark:text-[#e9edef]">{s.senderName} · {s.roomName}</span>
                      <span>{s.time}</span>
                    </div>
                    <p className="mt-1.5 text-sm whitespace-pre-wrap">{s.text}</p>
                    <div className="mt-2.5 flex items-center gap-3 text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() => onOpenChatRoom(s.roomId)}
                        className="text-[#008069] dark:text-[#00a884]"
                      >
                        Open chat
                      </button>
                      <button
                        type="button"
                        onClick={() => void onUnstar(s.msgId)}
                        className="text-[#667781] hover:text-red-500"
                      >
                        Remove star
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {section === 'devices' && (
            <div className="p-4 space-y-3">
              <div className="rounded-xl border border-[#e9edef] bg-[#f7f8fa] p-4 dark:border-[#202c33] dark:bg-[#111b21]">
                <div className="flex items-center gap-3">
                  <Laptop className="h-6 w-6 text-[#00a884]" />
                  <div>
                    <div className="text-sm font-semibold">Active sign-in sessions</div>
                    <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                      Push notifications enabled on {pushCount} device{pushCount === 1 ? '' : 's'}
                    </div>
                  </div>
                </div>
              </div>
              {devices.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#667781]">Current browser session is active.</p>
              ) : (
                devices.map((d) => (
                  <div key={d.id} className="rounded-xl border border-[#e9edef] px-4 py-3 dark:border-[#202c33]">
                    <div className="truncate text-sm font-medium">{d.device}</div>
                    <div className="mt-0.5 text-xs text-[#667781] dark:text-[#8696a0]">
                      Signed in {new Date(d.createdAt).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {section === 'events' && (
            <div className="p-4 space-y-4">
              <form onSubmit={handleCreateEv} className="space-y-2.5 rounded-xl border border-[#e9edef] bg-[#f7f8fa] p-4 dark:border-[#202c33] dark:bg-[#111b21]">
                <div className="text-sm font-semibold">Create event</div>
                <input value={evTitle} onChange={(e) => setEvTitle(e.target.value)} placeholder="Event title" className="w-full rounded-lg border border-[#d1d7db] bg-white px-3 py-2 text-sm dark:border-[#2a3942] dark:bg-[#0b141a]" />
                <input type="datetime-local" value={evDate} onChange={(e) => setEvDate(e.target.value)} className="w-full rounded-lg border border-[#d1d7db] bg-white px-3 py-2 text-sm dark:border-[#2a3942] dark:bg-[#0b141a]" />
                <input value={evLoc} onChange={(e) => setEvLoc(e.target.value)} placeholder="Location or call room (optional)" className="w-full rounded-lg border border-[#d1d7db] bg-white px-3 py-2 text-sm dark:border-[#2a3942] dark:bg-[#0b141a]" />
                <textarea value={evNotes} onChange={(e) => setEvNotes(e.target.value)} rows={2} placeholder="Notes (optional)" className="w-full rounded-lg border border-[#d1d7db] bg-white px-3 py-2 text-sm dark:border-[#2a3942] dark:bg-[#0b141a]" />
                <button type="submit" className="rounded-lg bg-[#008069] px-4 py-2 text-xs font-semibold text-white">Create event</button>
              </form>
              {events.length === 0 ? (
                <div className="py-10 text-center text-sm text-[#667781] dark:text-[#8696a0]">No events scheduled yet.</div>
              ) : (
                events.map((ev) => {
                  const going = ev.goingIds.includes(currentUser.id);
                  return (
                    <div key={ev.id} className="rounded-xl border border-[#e9edef] p-4 dark:border-[#202c33]">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="font-semibold">{ev.title}</div>
                          <div className="mt-0.5 text-xs text-[#667781] dark:text-[#8696a0]">{ev.dateTime}{ev.location ? ` · ${ev.location}` : ''}</div>
                        </div>
                        {ev.createdBy === currentUser.id && (
                          <button type="button" onClick={() => void onDeleteEvent(ev.id)} className="text-[#667781] hover:text-red-500">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                      {ev.notes && <p className="mt-2 text-sm opacity-90">{ev.notes}</p>}
                      <div className="mt-3 flex items-center justify-between">
                        <span className="text-xs text-[#667781] dark:text-[#8696a0]">{ev.goingIds.length} going</span>
                        <button
                          type="button"
                          onClick={() => void onToggleRsvp(ev.id)}
                          className={`rounded-full px-3.5 py-1 text-xs font-semibold ${going ? 'bg-[#00a884] text-[#0b141a]' : 'bg-[#f0f2f5] dark:bg-[#202c33]'}`}
                        >
                          {going ? 'Going' : 'RSVP'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {section === 'broadcasts' && (
            <div className="p-4 space-y-4">
              <form onSubmit={handleCreateBc} className="space-y-2.5 rounded-xl border border-[#e9edef] bg-[#f7f8fa] p-4 dark:border-[#202c33] dark:bg-[#111b21]">
                <div className="text-sm font-semibold">New broadcast list</div>
                <input value={bcName} onChange={(e) => setBcName(e.target.value)} placeholder="List name" className="w-full rounded-lg border border-[#d1d7db] bg-white px-3 py-2 text-sm dark:border-[#2a3942] dark:bg-[#0b141a]" />
                <div className="max-h-36 space-y-1 overflow-y-auto">
                  {directoryUsers.length === 0 ? (
                    <div className="text-xs text-[#667781]">No other users found yet.</div>
                  ) : (
                    directoryUsers.map((u) => {
                      const active = bcRecipients.includes(u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => setBcRecipients((prev) => (active ? prev.filter((id) => id !== u.id) : [...prev, u.id]))}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs ${active ? 'bg-[#008069]/15 font-semibold text-[#008069] dark:text-[#00a884]' : ''}`}
                        >
                          <span>{u.name} (@{u.username})</span>
                          {active && <Check className="h-3.5 w-3.5" />}
                        </button>
                      );
                    })
                  )}
                </div>
                <button type="submit" className="rounded-lg bg-[#008069] px-4 py-2 text-xs font-semibold text-white">Create list</button>
              </form>
              {broadcasts.length === 0 ? (
                <div className="py-10 text-center text-sm text-[#667781] dark:text-[#8696a0]">No broadcast lists yet.</div>
              ) : (
                broadcasts.map((bc) => (
                  <div key={bc.id} className="space-y-2 rounded-xl border border-[#e9edef] p-4 dark:border-[#202c33]">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-semibold">{bc.name}</div>
                        <div className="text-xs text-[#667781]">{bc.recipientIds.length} recipient{bc.recipientIds.length === 1 ? '' : 's'}</div>
                      </div>
                      <button type="button" onClick={() => void onDeleteBroadcast(bc.id)} className="text-[#667781] hover:text-red-500">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={bcMsgDraft[bc.id] || ''}
                        onChange={(e) => setBcMsgDraft((p) => ({ ...p, [bc.id]: e.target.value }))}
                        placeholder="Send broadcast message…"
                        className="flex-1 rounded-lg border border-[#d1d7db] bg-white px-3 py-1.5 text-sm dark:border-[#2a3942] dark:bg-[#0b141a]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const txt = (bcMsgDraft[bc.id] || '').trim();
                          if (!txt) return;
                          void onSendBroadcast(bc.id, txt);
                          setBcMsgDraft((p) => ({ ...p, [bc.id]: '' }));
                        }}
                        className="rounded-lg bg-[#008069] px-3.5 py-1.5 text-xs font-semibold text-white"
                      >
                        Send
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {section === 'account' && (
            <div className="divide-y divide-[#e9edef] dark:divide-[#202c33]">
              <div className="px-5 py-4">
                <div className="text-xs text-[#667781]">Verified Gmail address</div>
                <div className="mt-1 font-medium">{currentUser.email}</div>
              </div>
              <div className="px-5 py-4">
                <div className="text-xs text-[#667781]">Username</div>
                <div className="mt-1 font-medium">@{currentUser.username}</div>
              </div>
              <div className="px-5 py-4 text-xs leading-relaxed text-[#667781] dark:text-[#8696a0]">
                Sign-in uses one-time 6-digit verification codes sent to your Gmail. No phone number is required or stored.
              </div>
            </div>
          )}

          {section === 'storage' && (
            <div className="p-4 space-y-3">
              <div className="flex items-center gap-3 rounded-xl border border-[#e9edef] p-4 dark:border-[#202c33]">
                <HardDrive className="h-6 w-6 text-[#00a884]" />
                <div>
                  <div className="text-sm font-semibold">{chats.length} conversations · {estMsgs} loaded messages</div>
                  <div className="text-xs text-[#667781] dark:text-[#8696a0]">Audio and video calls stream directly via LiveKit / WebRTC</div>
                </div>
              </div>
            </div>
          )}

          {section === 'help' && (
            <div className="p-5 space-y-3 text-sm leading-relaxed text-[#3b4a54] dark:text-[#cfd8dd]">
              <p><strong>Installing as an app:</strong> On Android Chrome, tap <em>Install Dostify App</em> from Settings or the chat header. On iPhone Safari, tap Share → Add to Home Screen.</p>
              <p><strong>Receiving calls in Recents:</strong> Allow notification permission in Settings → Notifications. Incoming calls will trigger a system alert with Accept and Decline buttons while your phone is online.</p>
              <p><strong>Privacy:</strong> Dostify signs you in using Gmail 6-digit codes only — no mobile number or phone book upload is used.</p>
            </div>
          )}

          {section === 'updates' && (
            <div className="p-5 space-y-4">
              <div className="flex items-center gap-3.5">
                <img src="/dostify-logo.png" alt="Dostify" className="h-16 w-16 rounded-2xl object-cover" />
                <div>
                  <div className="text-lg font-bold">Dostify</div>
                  <div className="text-xs text-[#667781] dark:text-[#8696a0]">
                    {isInstalled ? 'Installed as standalone app' : 'Web app ready to install on your phone'}
                  </div>
                </div>
              </div>
              {!isInstalled && isInstallable && (
                <button
                  type="button"
                  onClick={() => void onInstallApp()}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#008069] py-3 text-sm font-semibold text-white"
                >
                  <Download className="h-4 w-4" /> Install Dostify App
                </button>
              )}
              {!isInstalled && isIOS && (
                <div className="rounded-xl border border-[#e9edef] bg-[#f7f8fa] p-4 text-xs leading-relaxed dark:border-[#202c33] dark:bg-[#111b21]">
                  <strong>Install on iPhone / iPad:</strong><br />
                  1. Tap the <strong>Share</strong> button in Safari.<br />
                  2. Tap <strong>Add to Home Screen</strong>.
                </div>
              )}
              <button
                type="button"
                onClick={() => void onCheckUpdate()}
                className="flex w-full items-center justify-between rounded-xl border border-[#e9edef] px-4 py-3 text-sm font-medium dark:border-[#202c33]"
              >
                <span>Check for updates</span>
                <ChevronRight className="h-4 w-4 text-[#667781]" />
              </button>
            </div>
          )}
        </div>
      </div>

      {showQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xs rounded-2xl bg-white p-6 text-center shadow-2xl dark:bg-[#111b21]">
            <img src="/dostify-logo.png" alt="Dostify" className="mx-auto h-20 w-20 rounded-2xl object-cover shadow-lg ring-2 ring-[#00a884]/40" />
            <div className="mt-3 text-lg font-bold">{currentUser.name || currentUser.username}</div>
            <div className="text-xs text-[#667781] dark:text-[#8696a0]">@{currentUser.username}</div>
            <button
              type="button"
              onClick={() => {
                void onShareInvite();
                setShowQrModal(false);
              }}
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-[#008069] py-2.5 text-sm font-semibold text-white"
            >
              <Share2 className="h-4 w-4" /> Copy invite link
            </button>
            <button
              type="button"
              onClick={() => setShowQrModal(false)}
              className="mt-2 w-full rounded-xl py-2 text-xs font-semibold text-[#667781] hover:bg-black/5 dark:hover:bg-white/5"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
