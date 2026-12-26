/* ============================================================================
 * Dostify Chats — Full WhatsApp Web Split-Pane + Mobile Messenger
 * Direct & Group Chats, Receipts (✓ / ✓✓ / Blue ✓✓), Presence, Typing,
 * Recording, Reply/Quote, Reactions, Edit, Forward, Star, Delete, Search,
 * Photos/Videos/Docs via Cloudinary, and Voice Notes via MediaRecorder.
 * ========================================================================== */
import {
  html, useState, useEffect, useRef, useMemo,
  db, collection, doc, getDoc, getDocs, setDoc, updateDoc,
  query, where, orderBy, limit, startAfter, onSnapshot,
  serverTimestamp, writeBatch, increment, arrayUnion, arrayRemove,
  nav, toast, errText, showDialog, sendPushNotify, playChime,
  formatTime, formatChatListTime, formatDateDivider, formatLastSeen,
  toMillis, useUser, getUsers, senderColor, renderRichText,
  Avatar, Skeleton, Icon, QUICK_REACTIONS, EMOJI_LIST,
} from './config.js';
import {
  uploadMediaFile, useVoiceRecorder, AudioPlayer, Lightbox, DocumentCard,
} from './media.js';
import { initiateCall } from './calls.js';

/* ---------- Receipt Tick Indicator ---------- */
function Ticks({ msg, chat, myUid }) {
  if (!msg || msg.senderId !== myUid || msg.type === 'system' || msg.type === 'call') return null;
  const msgMs = toMillis(msg.createdAt);
  if (!msgMs) return html`<span class="tick" title="Sending">${Icon('check', 13)}</span>`;

  const others = (chat?.members || []).filter((m) => m !== myUid);
  const allRead = others.length > 0 && others.every((o) => toMillis(chat?.lastRead?.[o]) >= msgMs);
  const anyDelivered = others.some((o) => toMillis(chat?.lastDelivered?.[o]) >= msgMs || toMillis(chat?.lastRead?.[o]) >= msgMs);

  if (allRead) return html`<span class="tick read" title="Read">${Icon('checks', 14)}</span>`;
  if (anyDelivered) return html`<span class="tick" title="Delivered">${Icon('checks', 14)}</span>`;
  return html`<span class="tick" title="Sent">${Icon('check', 13)}</span>`;
}

/* ---------- Helper: Message Preview String ---------- */
function msgPreview(msg) {
  if (!msg) return '';
  if (msg.deleted) return 'This message was deleted';
  if (msg.type === 'image') return msg.text ? `Photo: ${msg.text}` : 'Photo';
  if (msg.type === 'video') return msg.text ? `Video: ${msg.text}` : 'Video';
  if (msg.type === 'audio') return 'Voice message';
  if (msg.type === 'file') return msg.fileName || 'Document';
  if (msg.type === 'call') return msg.text || 'Call';
  return msg.text || '';
}

/* ---------- Group Creation Modal ---------- */
function CreateGroupModal({ profile, onClose, onCreated }) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [friends, setFriends] = useState(null);
  const [selected, setSelected] = useState([]);
  const [photoFile, setPhotoFile] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const snap = await getDocs(query(collection(db, 'friendships'), where('members', 'array-contains', profile.uid)));
        const ids = snap.docs.map((d) => d.data().members.find((m) => m !== profile.uid)).filter(Boolean);
        const list = (await getUsers(ids)).filter(Boolean);
        setFriends(list);
      } catch (e) {
        toast(errText(e), true);
        setFriends([]);
      }
    })();
  }, [profile.uid]);

  const toggle = (uid) => {
    setSelected((prev) => (prev.includes(uid) ? prev.filter((x) => x !== uid) : [...prev, uid]));
  };

  const create = async (e) => {
    e.preventDefault();
    const gname = name.trim().slice(0, 60);
    if (!gname) return toast('Enter a group name.', true);
    if (selected.length === 0) return toast('Select at least one friend.', true);
    setBusy(true);
    try {
      let photoUrl = '';
      if (photoFile) {
        const up = await uploadMediaFile(photoFile, 'group');
        photoUrl = up.url;
      }
      const id = 'grp_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
      const members = [profile.uid, ...selected];
      const unreadCount = {};
      members.forEach((m) => { unreadCount[m] = 0; });

      await setDoc(doc(db, 'chats', id), {
        type: 'group',
        name: gname,
        description: desc.trim().slice(0, 200),
        photo: photoUrl,
        members,
        admins: [profile.uid],
        createdBy: profile.uid,
        createdAt: serverTimestamp(),
        lastAt: serverTimestamp(),
        lastMessage: `${profile.name} created group "${gname}"`,
        lastMessageType: 'system',
        lastMessageId: '',
        lastSender: profile.uid,
        lastRead: {},
        lastDelivered: {},
        typing: {},
        recording: {},
        unreadCount,
      });
      toast('Group created.');
      onCreated(id);
    } catch (err) {
      toast(errText(err), true);
    }
    setBusy(false);
  };

  return html`
    <div class="modal-backdrop" onClick=${onClose}>
      <form class="modal" onSubmit=${create} onClick=${(e) => e.stopPropagation()}>
        <div class="row">
          <h3 class="sp">New group</h3>
          <button type="button" class="icon-btn sm" onClick=${onClose}>${Icon('x', 18)}</button>
        </div>

        <label class="field">
          <span class="field-label">Group name</span>
          <input class="input" required maxLength="60" placeholder="e.g. CS Batch 2026"
            value=${name} onInput=${(e) => setName(e.target.value)} />
        </label>
        <label class="field">
          <span class="field-label">Description (optional)</span>
          <input class="input" maxLength="200" placeholder="Notes, meetups, memes…"
            value=${desc} onInput=${(e) => setDesc(e.target.value)} />
        </label>
        <label class="field">
          <span class="field-label">Group icon (optional)</span>
          <input class="input" type="file" accept="image/*"
            onChange=${(e) => setPhotoFile(e.target.files?.[0] || null)} />
        </label>

        <div class="field-label" style="margin-top:14px">Add friends (${selected.length} selected)</div>
        <div style="max-height:200px;overflow-y:auto;border:1px solid var(--bd);border-radius:12px;padding:6px 10px">
          ${friends === null ? html`<${Skeleton} lines=${3} />`
            : friends.length === 0 ? html`<p class="mut" style="padding:12px 0">Add friends first to create a group.</p>`
            : friends.map((f) => html`
              <label key=${f.uid} class="user-row" style="cursor:pointer;margin:0">
                <input type="checkbox" checked=${selected.includes(f.uid)}
                  onChange=${() => toggle(f.uid)} style="width:18px;height:18px;accent-color:var(--accent)" />
                <${Avatar} name=${f.name} photo=${f.photo} size=${34} />
                <div class="sp">
                  <div style="font-weight:600;font-size:14px">${f.name}</div>
                  <div class="mut" style="font-size:12px">@${f.username}</div>
                </div>
              </label>
            `)}
        </div>

        <div class="modal-actions">
          <button type="button" class="btn ghost sm" onClick=${onClose}>Cancel</button>
          <button type="submit" class="btn pri sm" disabled=${busy}>${busy ? 'Creating…' : 'Create group'}</button>
        </div>
      </form>
    </div>
  `;
}

/* ---------- Group Info & Member Management Modal ---------- */
function GroupInfoModal({ profile, chat, onClose, onLeft }) {
  const [members, setMembers] = useState([]);
  const [friendsToAdd, setFriendsToAdd] = useState([]);
  const [busy, setBusy] = useState(false);
  const isAdmin = Array.isArray(chat.admins) && chat.admins.includes(profile.uid);

  useEffect(() => {
    (async () => {
      const mList = (await getUsers(chat.members || [])).filter(Boolean);
      setMembers(mList);
      if (isAdmin) {
        const snap = await getDocs(query(collection(db, 'friendships'), where('members', 'array-contains', profile.uid)));
        const ids = snap.docs.map((d) => d.data().members.find((m) => m !== profile.uid))
          .filter((id) => id && !chat.members.includes(id));
        setFriendsToAdd((await getUsers(ids)).filter(Boolean));
      }
    })();
  }, [chat.id, chat.members?.length]);

  const addMember = async (u) => {
    setBusy(true);
    try {
      await updateDoc(doc(db, 'chats', chat.id), {
        members: arrayUnion(u.uid),
        lastMessage: `${profile.name} added ${u.name}`,
        lastMessageType: 'system',
        lastSender: profile.uid,
        lastAt: serverTimestamp(),
      });
      setMembers((prev) => [...prev, u]);
      setFriendsToAdd((prev) => prev.filter((x) => x.uid !== u.uid));
      toast(`Added ${u.name}`);
    } catch (e) { toast(errText(e), true); }
    setBusy(false);
  };

  const removeMember = async (u) => {
    const ok = await showDialog({
      title: `Remove ${u.name}?`,
      message: 'They will no longer see new messages in this group.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await updateDoc(doc(db, 'chats', chat.id), {
        members: arrayRemove(u.uid),
        admins: arrayRemove(u.uid),
        lastMessage: `${profile.name} removed ${u.name}`,
        lastMessageType: 'system',
        lastSender: profile.uid,
        lastAt: serverTimestamp(),
      });
      setMembers((prev) => prev.filter((x) => x.uid !== u.uid));
      toast(`Removed ${u.name}`);
    } catch (e) { toast(errText(e), true); }
    setBusy(false);
  };

  const leaveGroup = async () => {
    const ok = await showDialog({
      title: 'Leave group?',
      message: `Leave "${chat.name}"?`,
      confirmLabel: 'Leave',
      danger: true,
    });
    if (!ok) return;
    try {
      await updateDoc(doc(db, 'chats', chat.id), {
        members: arrayRemove(profile.uid),
        admins: arrayRemove(profile.uid),
        lastMessage: `${profile.name} left the group`,
        lastMessageType: 'system',
        lastSender: profile.uid,
        lastAt: serverTimestamp(),
      });
      toast('You left the group.');
      onLeft();
    } catch (e) { toast(errText(e), true); }
  };

  return html`
    <div class="modal-backdrop" onClick=${onClose}>
      <div class="modal" onClick=${(e) => e.stopPropagation()}>
        <div class="row" style="margin-bottom:14px">
          <h3 class="sp">Group info</h3>
          <button class="icon-btn sm" onClick=${onClose}>${Icon('x', 18)}</button>
        </div>

        <div class="col" style="align-items:center;text-align:center;margin-bottom:16px">
          <${Avatar} name=${chat.name} photo=${chat.photo} size=${76} />
          <h3 style="margin-top:10px">${chat.name}</h3>
          <div class="mut">${chat.members.length} members</div>
          ${chat.description && html`<p class="tx2" style="margin-top:6px;font-size:13.5px">${chat.description}</p>`}
        </div>

        <div class="field-label">Members</div>
        <div style="max-height:200px;overflow-y:auto">
          ${members.map((m) => html`
            <div class="user-row" key=${m.uid}>
              <${Avatar} name=${m.name} photo=${m.photo} size=${36} online=${m.online} />
              <div class="sp">
                <div style="font-weight:600;font-size:14px">
                  ${m.uid === profile.uid ? 'You' : m.name}
                  ${(chat.admins || []).includes(m.uid) && html` <span class="mut" style="font-size:12px">· Admin</span>`}
                </div>
                <div class="mut" style="font-size:12px">@${m.username}</div>
              </div>
              ${isAdmin && m.uid !== profile.uid && html`
                <button class="btn ghost sm" disabled=${busy} onClick=${() => removeMember(m)}>Remove</button>
              `}
            </div>
          `)}
        </div>

        ${isAdmin && friendsToAdd.length > 0 && html`
          <div class="field-label" style="margin-top:14px">Add friends</div>
          <div style="max-height:140px;overflow-y:auto">
            ${friendsToAdd.map((f) => html`
              <div class="user-row" key=${f.uid}>
                <${Avatar} name=${f.name} photo=${f.photo} size=${34} />
                <div class="sp"><b>${f.name}</b><div class="mut" style="font-size:12px">@${f.username}</div></div>
                <button class="btn pri sm" disabled=${busy} onClick=${() => addMember(f)}>Add</button>
              </div>
            `)}
          </div>
        `}

        <div class="modal-actions">
          <button class="btn danger sm" onClick=${leaveGroup}>Leave group</button>
          <button class="btn ghost sm" onClick=${onClose}>Close</button>
        </div>
      </div>
    </div>
  `;
}

/* ---------- Forward Message Modal ---------- */
function ForwardModal({ profile, chats, message, onClose }) {
  const [busyId, setBusyId] = useState('');

  const sendTo = async (target) => {
    setBusyId(target.id);
    try {
      const msgRef = doc(collection(db, 'chats', target.id, 'messages'));
      const batch = writeBatch(db);
      const payload = {
        senderId: profile.uid,
        senderName: profile.name,
        type: message.type,
        text: message.text || '',
        ...(message.mediaUrl ? { mediaUrl: message.mediaUrl } : {}),
        ...(message.mediaPublicId ? { mediaPublicId: message.mediaPublicId } : {}),
        ...(message.mediaMime ? { mediaMime: message.mediaMime } : {}),
        ...(message.fileName ? { fileName: message.fileName } : {}),
        ...(message.fileSize ? { fileSize: message.fileSize } : {}),
        ...(message.duration ? { duration: message.duration } : {}),
        forwarded: true,
        reactions: {},
        starredBy: [],
        deletedFor: [],
        deleted: false,
        edited: false,
        createdAt: serverTimestamp(),
      };
      batch.set(msgRef, payload);

      const unreadUpdates = {};
      (target.members || []).forEach((m) => {
        if (m !== profile.uid) unreadUpdates[`unreadCount.${m}`] = increment(1);
      });
      batch.update(doc(db, 'chats', target.id), {
        lastMessage: msgPreview(message).slice(0, 180),
        lastMessageType: message.type,
        lastMessageId: msgRef.id,
        lastSender: profile.uid,
        lastAt: serverTimestamp(),
        ...unreadUpdates,
      });
      await batch.commit();
      sendPushNotify({ type: 'message', chatId: target.id, preview: msgPreview(message) });
      toast('Message forwarded.');
      onClose();
    } catch (e) {
      toast(errText(e), true);
    }
    setBusyId('');
  };

  return html`
    <div class="modal-backdrop" onClick=${onClose}>
      <div class="modal" onClick=${(e) => e.stopPropagation()}>
        <div class="row" style="margin-bottom:10px">
          <h3 class="sp">Forward message</h3>
          <button class="icon-btn sm" onClick=${onClose}>${Icon('x', 18)}</button>
        </div>
        <div style="max-height:320px;overflow-y:auto">
          ${chats.map((c) => html`
            <ForwardRow key=${c.id} chat=${c} myUid=${profile.uid}
              busy=${busyId === c.id} onSelect=${() => sendTo(c)} />
          `)}
        </div>
      </div>
    </div>
  `;
}

function ForwardRow({ chat, myUid, busy, onSelect }) {
  const otherUid = chat.type === 'direct' ? chat.members.find((m) => m !== myUid) : null;
  const other = useUser(otherUid);
  const name = chat.type === 'group' ? chat.name : (other?.name || 'Chat');
  const photo = chat.type === 'group' ? chat.photo : other?.photo;
  return html`
    <div class="user-row">
      <${Avatar} name=${name} photo=${photo} size=${38} />
      <div class="sp ell" style="font-weight:600">${name}</div>
      <button class="btn pri sm" disabled=${busy} onClick=${onSelect}>${busy ? 'Sending…' : 'Send'}</button>
    </div>
  `;
}

/* ---------- Chat List Item ---------- */
function ChatListItem({ chat, profile, active, onClick }) {
  const isGroup = chat.type === 'group';
  const otherUid = isGroup ? null : chat.members.find((m) => m !== profile.uid);
  const other = useUser(otherUid, true);

  const name = isGroup ? (chat.name || 'Group') : (other?.name || 'Loading…');
  const photo = isGroup ? chat.photo : other?.photo;
  const unread = Number(chat.unreadCount?.[profile.uid] || 0);

  const now = Date.now();
  const typingOther = (chat.members || []).some((m) => m !== profile.uid && toMillis(chat.typing?.[m]) > now - 4500);
  const recordingOther = (chat.members || []).some((m) => m !== profile.uid && toMillis(chat.recording?.[m]) > now - 6000);

  const previewText = recordingOther
    ? 'recording audio…'
    : typingOther
      ? 'typing…'
      : (chat.lastMessage || 'Say hi');

  const isMeLast = chat.lastSender === profile.uid && chat.lastMessageType !== 'system';
  const lastReadOther = !isGroup && otherUid && toMillis(chat.lastRead?.[otherUid]) >= toMillis(chat.lastAt);
  const lastDelivOther = !isGroup && otherUid && toMillis(chat.lastDelivered?.[otherUid]) >= toMillis(chat.lastAt);

  return html`
    <button type="button" class=${'chat-item' + (active ? ' on' : '')} onClick=${onClick}>
      <${Avatar} name=${name} photo=${photo} size=${48} online=${!isGroup && Boolean(other?.online)} />
      <div class="chat-item-body">
        <div class="chat-item-top">
          <span class="chat-item-name ell">${name}</span>
          <span class=${'chat-item-time' + (unread > 0 ? ' unread' : '')}>
            ${formatChatListTime(chat.lastAt)}
          </span>
        </div>
        <div class="chat-item-bottom">
          <span class=${'chat-preview ell' + ((typingOther || recordingOther) ? ' typing' : '')}>
            ${!typingOther && !recordingOther && isMeLast && html`
              <span class=${'tick' + (lastReadOther ? ' read' : '')}>
                ${Icon(lastReadOther || lastDelivOther ? 'checks' : 'check', 13)}
              </span>
            `}
            <span class="ell">${previewText}</span>
          </span>
          ${unread > 0 && html`<span class="badge">${unread > 99 ? '99+' : unread}</span>`}
        </div>
      </div>
    </button>
  `;
}

/* ---------- Main Chats View (Split-Pane Desktop / Push-Pop Mobile) ---------- */
export function ChatsView({ profile, activeChatId, chats, onActiveCall }) {
  const [filter, setFilter] = useState('all'); // 'all' | 'unread' | 'groups'
  const [search, setSearch] = useState('');
  const [showGroupModal, setShowGroupModal] = useState(false);

  const filteredChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (chats || []).filter((c) => {
      if (filter === 'unread' && !(Number(c.unreadCount?.[profile.uid] || 0) > 0)) return false;
      if (filter === 'groups' && c.type !== 'group') return false;
      if (!q) return true;
      return String(c.name || '').toLowerCase().includes(q) ||
        String(c.lastMessage || '').toLowerCase().includes(q);
    });
  }, [chats, filter, search, profile.uid]);

  const activeChat = useMemo(() => (chats || []).find((c) => c.id === activeChatId) || null, [chats, activeChatId]);

  return html`
    <div class=${'chat-layout' + (activeChatId ? ' has-chat' : '')}>
      <aside class="chat-sidebar">
        <div class="sidebar-head">
          <h1 class="sp">Chats</h1>
          <button class="icon-btn" onClick=${() => setShowGroupModal(true)} title="New group" aria-label="New group">
            ${Icon('group', 20)}
          </button>
          <button class="icon-btn" onClick=${() => nav('/friends')} title="Find friends" aria-label="Find friends">
            ${Icon('plus', 20)}
          </button>
        </div>

        <div class="sidebar-tools">
          <div class="search-box">
            ${Icon('search', 16)}
            <input placeholder="Search chats" value=${search}
              onInput=${(e) => setSearch(e.target.value)} aria-label="Search chats" />
          </div>
          <div class="filter-tabs" role="tablist">
            ${[['all', 'All'], ['unread', 'Unread'], ['groups', 'Groups']].map(([k, lbl]) => html`
              <button key=${k} type="button" role="tab" aria-selected=${filter === k}
                class=${'filter-tab' + (filter === k ? ' on' : '')}
                onClick=${() => setFilter(k)}>${lbl}</button>
            `)}
          </div>
        </div>

        <div class="chat-list">
          ${chats === null ? html`<div style="padding:16px"><${Skeleton} lines=${6} /></div>`
            : filteredChats.length === 0 ? html`
              <div class="empty-state" style="padding:36px 18px">
                <div class="empty-icon">${Icon('chat', 22)}</div>
                <h3>${search || filter !== 'all' ? 'No matching chats' : 'No conversations yet'}</h3>
                <p>Add classmates in Friends to start messaging or create a study group.</p>
                ${filter === 'all' && !search && html`
                  <button class="btn pri sm" onClick=${() => nav('/friends')}>Find friends</button>
                `}
              </div>
            ` : filteredChats.map((c) => html`
              <${ChatListItem} key=${c.id} chat=${c} profile=${profile}
                active=${c.id === activeChatId}
                onClick=${() => nav('/chats/' + c.id)} />
            `)}
        </div>
      </aside>

      ${activeChatId ? html`
        <${ActiveChatPane}
          key=${activeChatId}
          chatId=${activeChatId}
          chatProp=${activeChat}
          allChats=${chats || []}
          profile=${profile}
          onActiveCall=${onActiveCall}
        />
      ` : html`
        <div class="chat-empty">
          <img src="./icon.svg" width="68" height="68" alt="Dostify" style="border-radius:18px;box-shadow:var(--shadow-sm)" />
          <h2>Dostify for Web</h2>
          <p>
            Select a conversation to send messages, share HD photos &amp; videos,
            record voice notes, or jump on a live audio or video call.
          </p>
        </div>
      `}

      ${showGroupModal && html`
        <${CreateGroupModal}
          profile=${profile}
          onClose=${() => setShowGroupModal(false)}
          onCreated=${(id) => { setShowGroupModal(false); nav('/chats/' + id); }}
        />
      `}
    </div>
  `;
}

/* ---------- Active Conversation Pane ---------- */
function ActiveChatPane({ chatId, chatProp, allChats, profile, onActiveCall }) {
  const [chatDoc, setChatDoc] = useState(chatProp || null);
  const [liveMsgs, setLiveMsgs] = useState([]);
  const [olderMsgs, setOlderMsgs] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [showAttach, setShowAttach] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [msgQuery, setMsgQuery] = useState('');
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [menu, setMenu] = useState(null); // { msg, x, y }
  const [forwardMsg, setForwardMsg] = useState(null);
  const [lightbox, setLightbox] = useState(null);
  const [pendingMedia, setPendingMedia] = useState(null); // { file, previewUrl, kind, caption }
  const [uploadPct, setUploadPct] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [highlightId, setHighlightId] = useState('');
  const [, forceTick] = useState(0);

  const recorder = useVoiceRecorder();
  const bottomRef = useRef(null);
  const typingTimerRef = useRef(null);
  const lastTypingWriteRef = useRef(0);
  const firstLoadRef = useRef(true);
  const lastMsgIdRef = useRef('');
  const imgInputRef = useRef(null);
  const vidInputRef = useRef(null);
  const docInputRef = useRef(null);

  const chatRef = doc(db, 'chats', chatId);
  const isGroup = chatDoc?.type === 'group';
  const otherUid = chatDoc && !isGroup ? chatDoc.members?.find((m) => m !== profile.uid) : null;
  const otherUser = useUser(otherUid, true);

  // Listen to chat doc + latest messages
  useEffect(() => {
    setOlderMsgs([]);
    firstLoadRef.current = true;
    const unsubChat = onSnapshot(chatRef, (snap) => {
      if (!snap.exists()) { setChatDoc(false); return; }
      setChatDoc({ id: snap.id, ...snap.data({ serverTimestamps: 'estimate' }) });
    }, (e) => { toast(errText(e), true); setChatDoc(false); });

    const q = query(collection(db, 'chats', chatId, 'messages'), orderBy('createdAt', 'desc'), limit(40));
    const unsubMsgs = onSnapshot(q, (snap) => {
      const list = snap.docs.map((d) => ({
        id: d.id,
        ...d.data({ serverTimestamps: 'estimate' }),
        _doc: d,
      }));
      setLiveMsgs(list);
      setHasMore((prev) => prev || snap.docs.length === 40);

      const newest = list[0];
      if (!firstLoadRef.current && newest && newest.id !== lastMsgIdRef.current && newest.senderId !== profile.uid) {
        playChime('in');
      }
      if (newest) lastMsgIdRef.current = newest.id;
      firstLoadRef.current = false;
    }, (e) => toast(errText(e), true));

    const ticker = setInterval(() => forceTick((x) => x + 1), 2500);
    return () => {
      unsubChat();
      unsubMsgs();
      clearInterval(ticker);
      clearTimeout(typingTimerRef.current);
    };
  }, [chatId]);

  const messages = useMemo(() => {
    const map = new Map();
    [...olderMsgs, ...liveMsgs].forEach((m) => map.set(m.id, m));
    return [...map.values()]
      .filter((m) => !(Array.isArray(m.deletedFor) && m.deletedFor.includes(profile.uid)))
      .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
  }, [olderMsgs, liveMsgs, profile.uid]);

  const visibleMessages = useMemo(() => {
    const q = msgQuery.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter((m) =>
      String(m.text || '').toLowerCase().includes(q) ||
      String(m.fileName || '').toLowerCase().includes(q)
    );
  }, [messages, msgQuery]);

  // Mark messages read & reset unread badge
  useEffect(() => {
    if (!chatDoc || !liveMsgs.length) return;
    const latest = liveMsgs[0];
    const latestMs = toMillis(latest.createdAt);
    const myReadMs = toMillis(chatDoc.lastRead?.[profile.uid]);
    const myUnread = Number(chatDoc.unreadCount?.[profile.uid] || 0);

    if (myUnread > 0) {
      updateDoc(chatRef, { [`unreadCount.${profile.uid}`]: 0 }).catch(() => {});
    }
    if (latest.senderId !== profile.uid && latestMs > myReadMs) {
      updateDoc(chatRef, { [`lastRead.${profile.uid}`]: serverTimestamp() }).catch(() => {});
    }
  }, [liveMsgs[0]?.id, chatDoc?.unreadCount?.[profile.uid]]);

  // Scroll to bottom on new messages
  useEffect(() => {
    if (!msgQuery) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [liveMsgs.length]);

  // Typing status with auto-clear timeout
  const signalTyping = () => {
    const now = Date.now();
    if (now - lastTypingWriteRef.current > 2400) {
      lastTypingWriteRef.current = now;
      updateDoc(chatRef, { [`typing.${profile.uid}`]: now }).catch(() => {});
    }
    clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => {
      updateDoc(chatRef, { [`typing.${profile.uid}`]: 0 }).catch(() => {});
    }, 3500);
  };

  const commitMessage = async (fields) => {
    if (!chatDoc) return;
    const msgRef = doc(collection(db, 'chats', chatId, 'messages'));
    const batch = writeBatch(db);
    const fullMsg = {
      senderId: profile.uid,
      senderName: profile.name.slice(0, 60),
      type: fields.type || 'text',
      text: (fields.text || '').slice(0, 4000),
      ...(fields.mediaUrl ? { mediaUrl: fields.mediaUrl } : {}),
      ...(fields.mediaPublicId ? { mediaPublicId: fields.mediaPublicId } : {}),
      ...(fields.mediaMime ? { mediaMime: fields.mediaMime } : {}),
      ...(fields.fileName ? { fileName: fields.fileName.slice(0, 255) } : {}),
      ...(fields.fileSize ? { fileSize: fields.fileSize } : {}),
      ...(fields.duration ? { duration: fields.duration } : {}),
      ...(replyTo ? {
        replyTo: {
          id: replyTo.id,
          senderId: replyTo.senderId,
          senderName: replyTo.senderName || 'User',
          type: replyTo.type,
          preview: msgPreview(replyTo).slice(0, 180),
        },
      } : {}),
      reactions: {},
      starredBy: [],
      deletedFor: [],
      deleted: false,
      edited: false,
      createdAt: serverTimestamp(),
    };
    batch.set(msgRef, fullMsg);

    const preview = msgPreview(fullMsg).slice(0, 180);
    const unreadUpdates = {};
    (chatDoc.members || []).forEach((m) => {
      if (m !== profile.uid) unreadUpdates[`unreadCount.${m}`] = increment(1);
    });
    batch.update(chatRef, {
      lastMessage: preview,
      lastMessageType: fullMsg.type,
      lastMessageId: msgRef.id,
      lastSender: profile.uid,
      lastAt: serverTimestamp(),
      [`typing.${profile.uid}`]: 0,
      [`recording.${profile.uid}`]: 0,
      ...unreadUpdates,
    });
    await batch.commit();
    playChime('out');
    sendPushNotify({ type: 'message', chatId, preview });
  };

  const handleSendText = async (e) => {
    e?.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    setText('');
    setShowEmoji(false);
    const savedReply = replyTo;
    setReplyTo(null);
    try {
      await commitMessage({ type: 'text', text: clean });
    } catch (err) {
      setText(clean);
      setReplyTo(savedReply);
      toast(errText(err), true);
    }
  };

  const handlePickMedia = (file, kind) => {
    setShowAttach(false);
    if (!file) return;
    if (kind === 'image' || kind === 'video') {
      const previewUrl = URL.createObjectURL(file);
      setPendingMedia({ file, previewUrl, kind, caption: '' });
    } else {
      uploadAndSendFile(file, 'file', '');
    }
  };

  const uploadAndSendFile = async (file, type, caption, duration = 0) => {
    setUploading(true);
    setUploadPct(5);
    try {
      const up = await uploadMediaFile(file, 'chat', (pct) => setUploadPct(pct));
      await commitMessage({
        type,
        text: caption || '',
        mediaUrl: up.url,
        mediaPublicId: up.publicId,
        mediaMime: up.mime,
        fileName: up.fileName,
        fileSize: up.bytes,
        duration: duration || up.duration || 0,
      });
      setReplyTo(null);
    } catch (err) {
      toast(errText(err), true);
    }
    setUploading(false);
    setUploadPct(0);
  };

  const confirmPendingMedia = async () => {
    if (!pendingMedia) return;
    const { file, previewUrl, kind, caption } = pendingMedia;
    setPendingMedia(null);
    URL.revokeObjectURL(previewUrl);
    await uploadAndSendFile(file, kind, caption.trim());
  };

  const startVoice = async () => {
    try {
      await recorder.start();
      updateDoc(chatRef, { [`recording.${profile.uid}`]: Date.now() }).catch(() => {});
    } catch (err) {
      toast(err.message || 'Microphone access denied.', true);
    }
  };

  const cancelVoice = () => {
    recorder.cancel();
    updateDoc(chatRef, { [`recording.${profile.uid}`]: 0 }).catch(() => {});
  };

  const finishVoice = async () => {
    const out = await recorder.stop();
    updateDoc(chatRef, { [`recording.${profile.uid}`]: 0 }).catch(() => {});
    if (!out) return;
    await uploadAndSendFile(out.file, 'audio', '', out.duration);
  };

  const toggleReaction = async (msg, emoji) => {
    setMenu(null);
    const current = msg.reactions?.[profile.uid] || '';
    const next = current === emoji ? '' : emoji;
    try {
      await updateDoc(doc(db, 'chats', chatId, 'messages', msg.id), {
        [`reactions.${profile.uid}`]: next,
      });
    } catch (e) { toast(errText(e), true); }
  };

  const toggleStar = async (msg) => {
    setMenu(null);
    const starred = Array.isArray(msg.starredBy) && msg.starredBy.includes(profile.uid);
    try {
      await updateDoc(doc(db, 'chats', chatId, 'messages', msg.id), {
        starredBy: starred ? arrayRemove(profile.uid) : arrayUnion(profile.uid),
      });
      toast(starred ? 'Removed from starred.' : 'Message starred.');
    } catch (e) { toast(errText(e), true); }
  };

  const editMessage = async (msg) => {
    setMenu(null);
    const edited = await showDialog({
      title: 'Edit message',
      input: true,
      initialValue: msg.text || '',
      confirmLabel: 'Save',
    });
    if (edited === null || !edited.trim()) return;
    const clean = edited.trim().slice(0, 4000);
    try {
      await updateDoc(doc(db, 'chats', chatId, 'messages', msg.id), {
        text: clean,
        edited: true,
        editedAt: serverTimestamp(),
      });
      if (chatDoc?.lastMessageId === msg.id) {
        await updateDoc(chatRef, { lastMessage: clean.slice(0, 180) });
      }
      toast('Message edited.');
    } catch (e) { toast(errText(e), true); }
  };

  const deleteForMe = async (msg) => {
    setMenu(null);
    try {
      await updateDoc(doc(db, 'chats', chatId, 'messages', msg.id), {
        deletedFor: arrayUnion(profile.uid),
      });
      toast('Deleted for you.');
    } catch (e) { toast(errText(e), true); }
  };

  const deleteForEveryone = async (msg) => {
    setMenu(null);
    const ok = await showDialog({
      title: 'Delete for everyone?',
      message: 'This replaces the message with "This message was deleted" for all participants.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'chats', chatId, 'messages', msg.id), {
        deleted: true,
        text: '',
        mediaUrl: '',
        mediaPublicId: '',
        fileName: '',
        fileSize: 0,
        duration: 0,
        reactions: {},
      });
      if (chatDoc?.lastMessageId === msg.id) {
        batch.update(chatRef, {
          lastMessage: 'This message was deleted',
          lastMessageType: 'text',
        });
      }
      await batch.commit();
      toast('Message deleted.');
    } catch (e) { toast(errText(e), true); }
  };

  const loadOlder = async () => {
    const oldest = messages.find((m) => m._doc);
    if (!oldest?._doc) return;
    try {
      const snap = await getDocs(
        query(collection(db, 'chats', chatId, 'messages'), orderBy('createdAt', 'desc'), startAfter(oldest._doc), limit(30))
      );
      setOlderMsgs((prev) => [...prev, ...snap.docs.map((d) => ({ id: d.id, ...d.data(), _doc: d }))]);
      if (snap.docs.length < 30) setHasMore(false);
    } catch (e) { toast(errText(e), true); }
  };

  const jumpToMessage = (id) => {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightId(id);
    setTimeout(() => setHighlightId(''), 1500);
  };

  const openMenu = (e, msg) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(window.innerWidth - 210, Math.max(12, rect.left - 140));
    const y = Math.min(window.innerHeight - 360, Math.max(12, rect.bottom + 6));
    setMenu({ msg, x, y });
  };

  if (chatDoc === null) {
    return html`<div class="chat-pane" style="padding:24px"><${Skeleton} lines=${6} /></div>`;
  }
  if (chatDoc === false) {
    return html`
      <div class="chat-pane">
        <div class="empty-state" style="margin:auto">
          <h3>Conversation unavailable</h3>
          <p>This chat could not be found or you do not have permission to view it.</p>
          <button class="btn pri sm" onClick=${() => nav('/chats')}>Back to chats</button>
        </div>
      </div>
    `;
  }

  const headerName = isGroup ? (chatDoc.name || 'Group') : (otherUser?.name || 'Loading…');
  const headerPhoto = isGroup ? chatDoc.photo : otherUser?.photo;
  const now = Date.now();
  const typingOther = (chatDoc.members || []).some((m) => m !== profile.uid && toMillis(chatDoc.typing?.[m]) > now - 4500);
  const recordingOther = (chatDoc.members || []).some((m) => m !== profile.uid && toMillis(chatDoc.recording?.[m]) > now - 6000);

  const headerSub = recordingOther
    ? 'recording audio…'
    : typingOther
      ? 'typing…'
      : isGroup
        ? `${chatDoc.members?.length || 0} members`
        : formatLastSeen(otherUser?.online, otherUser?.lastSeen);

  // Build rows with date dividers
  let prevDayKey = '';

  return html`
    <section class="chat-pane">
      <header class="chat-header">
        <button class="icon-btn back-btn" onClick=${() => nav('/chats')} aria-label="Back to chats">
          ${Icon('back', 22)}
        </button>
        <${Avatar} name=${headerName} photo=${headerPhoto} size=${40} online=${!isGroup && Boolean(otherUser?.online)} />
        <button type="button" class="chat-header-info"
          onClick=${() => isGroup ? setShowGroupInfo(true) : (otherUser?.username && nav('/profile/' + otherUser.username))}>
          <span class="chat-header-name ell">${headerName}</span>
          <span class=${'chat-header-sub ell' + ((typingOther || recordingOther || (!isGroup && otherUser?.online)) ? ' active' : '')}>
            ${headerSub}
          </span>
        </button>

        <button class="icon-btn" onClick=${() => initiateCall({ profile, chat: chatDoc, callee: otherUser, kind: 'audio', onActiveCall })}
          title="Voice call" aria-label="Start voice call">${Icon('phone', 19)}</button>
        <button class="icon-btn" onClick=${() => initiateCall({ profile, chat: chatDoc, callee: otherUser, kind: 'video', onActiveCall })}
          title="Video call" aria-label="Start video call">${Icon('video', 20)}</button>
        <button class=${'icon-btn' + (showSearch ? ' on' : '')}
          onClick=${() => { setShowSearch((s) => !s); setMsgQuery(''); }}
          title="Search messages" aria-label="Search messages">${Icon('search', 19)}</button>
      </header>

      ${showSearch && html`
        <div class="inchat-search">
          <div class="search-box sp">
            ${Icon('search', 15)}
            <input autoFocus placeholder="Search in this chat…"
              value=${msgQuery} onInput=${(e) => setMsgQuery(e.target.value)} />
          </div>
          <button class="icon-btn sm" onClick=${() => { setShowSearch(false); setMsgQuery(''); }}>
            ${Icon('x', 16)}
          </button>
        </div>
      `}

      ${uploading && html`
        <div class="upload-bar" role="progressbar" aria-valuenow=${uploadPct}>
          <div class="upload-bar-fill" style=${{ width: uploadPct + '%' }}></div>
        </div>
      `}

      <div class="chat-messages">
        ${hasMore && !msgQuery && html`
          <button class="btn ghost sm" style="align-self:center;margin-bottom:8px" onClick=${loadOlder}>
            Load older messages
          </button>
        `}

        ${visibleMessages.length === 0 && html`
          <div class="sys-msg">${msgQuery ? 'No messages match your search.' : 'Say hi to start the conversation.'}</div>
        `}

        ${visibleMessages.map((m) => {
          const ms = toMillis(m.createdAt);
          const dayKey = ms ? new Date(ms).toDateString() : 'today';
          const showDate = dayKey !== prevDayKey;
          prevDayKey = dayKey;

          const isMe = m.senderId === profile.uid;
          const isStarred = Array.isArray(m.starredBy) && m.starredBy.includes(profile.uid);
          const reactGroups = {};
          Object.entries(m.reactions || {}).forEach(([uid, em]) => {
            if (!em) return;
            if (!reactGroups[em]) reactGroups[em] = [];
            reactGroups[em].push(uid);
          });

          if (m.type === 'system') {
            return html`
              <div key=${m.id} class="col" style="align-items:center">
                ${showDate && ms > 0 && html`<div class="date-divider">${formatDateDivider(ms)}</div>`}
                <div class="sys-msg">${m.text}</div>
              </div>
            `;
          }

          return html`
            <div key=${m.id} id=${'msg-' + m.id}
              class=${'msg-row' + (isMe ? ' me' : '') + (highlightId === m.id ? ' highlight' : '')}>
              ${showDate && ms > 0 && html`<div class="date-divider">${formatDateDivider(ms)}</div>`}

              <div class="bubble-wrap">
                <div class=${'bubble' + (m.deleted ? ' deleted' : '')}>
                  ${m.deleted ? html`
                    ${Icon('ban', 14)}<span>This message was deleted</span>
                  ` : html`
                    ${isGroup && !isMe && html`
                      <span class="bubble-sender" style=${{ color: senderColor(m.senderId) }}>
                        ${m.senderName || 'Member'}
                      </span>
                    `}
                    ${m.forwarded && html`
                      <div class="bubble-forwarded">${Icon('forward', 12)} Forwarded</div>
                    `}
                    ${m.replyTo && html`
                      <button type="button" class="bubble-quote" onClick=${() => jumpToMessage(m.replyTo.id)}>
                        <b>${m.replyTo.senderId === profile.uid ? 'You' : (m.replyTo.senderName || 'Member')}</b>
                        <span>${m.replyTo.preview}</span>
                      </button>
                    `}

                    ${m.type === 'image' && m.mediaUrl && html`
                      <div class="bubble-media" onClick=${() => setLightbox({ url: m.mediaUrl, caption: m.text })}>
                        <img src=${m.mediaUrl} alt=${m.text || 'Shared photo'} loading="lazy" referrerPolicy="no-referrer" />
                      </div>
                    `}
                    ${m.type === 'video' && m.mediaUrl && html`
                      <div class="bubble-media">
                        <video src=${m.mediaUrl} controls playsInline preload="metadata"></video>
                      </div>
                    `}
                    ${m.type === 'audio' && m.mediaUrl && html`
                      <${AudioPlayer} src=${m.mediaUrl} durationHint=${m.duration || 0} />
                    `}
                    ${m.type === 'file' && m.mediaUrl && html`
                      <${DocumentCard} fileName=${m.fileName} fileSize=${m.fileSize} url=${m.mediaUrl} />
                    `}
                    ${m.type === 'call' && html`
                      <div class="bubble-call">
                        <span class=${'call-pill-icon' + (m.callInfo?.status === 'missed' || m.callInfo?.status === 'rejected' ? ' missed' : '')}>
                          ${Icon(m.callInfo?.kind === 'video' ? 'video' : 'phone', 16)}
                        </span>
                        <div>
                          <div style="font-weight:600;font-size:13.5px">${m.text}</div>
                        </div>
                      </div>
                    `}

                    ${m.text && m.type !== 'call' && html`
                      <div class="bubble-text">${renderRichText(m.text)}</div>
                    `}

                    <div class="bubble-meta">
                      ${isStarred && Icon('star', 11)}
                      ${m.edited && html`<span>edited</span>`}
                      <span>${formatTime(m.createdAt)}</span>
                      <${Ticks} msg=${m} chat=${chatDoc} myUid=${profile.uid} />
                    </div>
                  `}
                </div>

                <button type="button" class="msg-actions-trigger" onClick=${(e) => openMenu(e, m)}
                  aria-label="Message options">
                  ${Icon('chevDown', 15)}
                </button>
              </div>

              ${Object.keys(reactGroups).length > 0 && html`
                <div class="msg-reactions">
                  ${Object.entries(reactGroups).map(([em, uids]) => html`
                    <button key=${em} type="button"
                      class=${'react-chip' + (uids.includes(profile.uid) ? ' mine' : '')}
                      onClick=${() => toggleReaction(m, em)}>
                      <span>${em}</span>
                      ${uids.length > 1 && html`<span class="num" style="font-size:11px">${uids.length}</span>`}
                    </button>
                  `)}
                </div>
              `}
            </div>
          `;
        })}
        <div ref=${bottomRef}></div>
      </div>

      ${showAttach && html`
        <div class="attach-tray">
          <button type="button" class="attach-opt" onClick=${() => imgInputRef.current?.click()}>
            <span class="attach-dot" style="background:#008069">${Icon('image', 18)}</span>
            Photo
          </button>
          <button type="button" class="attach-opt" onClick=${() => vidInputRef.current?.click()}>
            <span class="attach-dot" style="background:#7c3aed">${Icon('video', 18)}</span>
            Video
          </button>
          <button type="button" class="attach-opt" onClick=${() => docInputRef.current?.click()}>
            <span class="attach-dot" style="background:#2563eb">${Icon('file', 18)}</span>
            Document
          </button>
        </div>
      `}

      <input ref=${imgInputRef} type="file" accept="image/*" style="display:none"
        onChange=${(e) => { handlePickMedia(e.target.files?.[0], 'image'); e.target.value = ''; }} />
      <input ref=${vidInputRef} type="file" accept="video/mp4,video/webm,video/quicktime" style="display:none"
        onChange=${(e) => { handlePickMedia(e.target.files?.[0], 'video'); e.target.value = ''; }} />
      <input ref=${docInputRef} type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.zip,.txt" style="display:none"
        onChange=${(e) => { handlePickMedia(e.target.files?.[0], 'file'); e.target.value = ''; }} />

      <div class="composer-wrap">
        ${replyTo && html`
          <div class="reply-banner">
            <div class="reply-banner-bar"></div>
            <div class="sp">
              <div style="font-size:12px;font-weight:700;color:var(--accent)">
                ${replyTo.senderId === profile.uid ? 'You' : (replyTo.senderName || 'Member')}
              </div>
              <div class="mut ell" style="font-size:12.5px">${msgPreview(replyTo)}</div>
            </div>
            <button class="icon-btn sm" onClick=${() => setReplyTo(null)} aria-label="Cancel reply">
              ${Icon('x', 16)}
            </button>
          </div>
        `}

        ${showEmoji && html`
          <div class="emoji-tray">
            ${EMOJI_LIST.map((em) => html`
              <button key=${em} type="button" onClick=${() => setText((t) => t + em)}>${em}</button>
            `)}
          </div>
        `}

        ${recorder.recording ? html`
          <div class="rec-bar">
            <span class="rec-dot"></span>
            <span class="sp num" style="font-weight:600">
              Recording voice note… ${String(Math.floor(recorder.elapsed / 60)).padStart(2, '0')}:${String(recorder.elapsed % 60).padStart(2, '0')}
            </span>
            <button type="button" class="btn ghost sm" onClick=${cancelVoice}>Cancel</button>
            <button type="button" class="send-fab" onClick=${finishVoice} aria-label="Send voice note">
              ${Icon('send', 18)}
            </button>
          </div>
        ` : html`
          <form class="composer" onSubmit=${handleSendText}>
            <button type="button" class=${'icon-btn' + (showEmoji ? ' on' : '')}
              onClick=${() => { setShowEmoji((s) => !s); setShowAttach(false); }}
              aria-label="Emoji">${Icon('smile', 21)}</button>
            <button type="button" class=${'icon-btn' + (showAttach ? ' on' : '')}
              onClick=${() => { setShowAttach((s) => !s); setShowEmoji(false); }}
              aria-label="Attach file">${Icon('clip', 20)}</button>
            <textarea
              rows="1"
              placeholder="Type a message"
              maxLength="4000"
              value=${text}
              onInput=${(e) => { setText(e.target.value); signalTyping(); }}
              onKeyDown=${(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSendText();
                }
              }}
            />
            ${text.trim() ? html`
              <button type="submit" class="send-fab" aria-label="Send message">${Icon('send', 18)}</button>
            ` : html`
              <button type="button" class="send-fab" onClick=${startVoice}
                aria-label="Record voice message">${Icon('mic', 19)}</button>
            `}
          </form>
        `}
      </div>

      ${menu && html`
        <div class="msg-menu-backdrop" onClick=${() => setMenu(null)}>
          <div class="msg-menu" style=${{ left: menu.x + 'px', top: menu.y + 'px' }}
            onClick=${(e) => e.stopPropagation()}>
            ${!menu.msg.deleted && html`
              <div class="react-bar">
                ${QUICK_REACTIONS.map((em) => html`
                  <button key=${em} type="button" onClick=${() => toggleReaction(menu.msg, em)}>${em}</button>
                `)}
              </div>
              <button class="menu-opt" onClick=${() => { setReplyTo(menu.msg); setMenu(null); }}>
                ${Icon('reply', 16)} Reply
              </button>
              <button class="menu-opt" onClick=${() => { setForwardMsg(menu.msg); setMenu(null); }}>
                ${Icon('forward', 16)} Forward
              </button>
              ${menu.msg.text && html`
                <button class="menu-opt" onClick=${() => {
                  navigator.clipboard?.writeText(menu.msg.text).then(() => toast('Copied.')).catch(() => {});
                  setMenu(null);
                }}>
                  ${Icon('copy', 16)} Copy
                </button>
              `}
              <button class="menu-opt" onClick=${() => toggleStar(menu.msg)}>
                ${Icon('star', 16)} ${(menu.msg.starredBy || []).includes(profile.uid) ? 'Unstar' : 'Star'}
              </button>
              ${menu.msg.senderId === profile.uid && menu.msg.type === 'text' && html`
                <button class="menu-opt" onClick=${() => editMessage(menu.msg)}>
                  ${Icon('edit', 16)} Edit
                </button>
              `}
            `}
            <button class="menu-opt" onClick=${() => deleteForMe(menu.msg)}>
              ${Icon('trash', 16)} Delete for me
            </button>
            ${!menu.msg.deleted && menu.msg.senderId === profile.uid && html`
              <button class="menu-opt danger" onClick=${() => deleteForEveryone(menu.msg)}>
                ${Icon('trash', 16)} Delete for everyone
              </button>
            `}
          </div>
        </div>
      `}

      ${pendingMedia && html`
        <div class="modal-backdrop" onClick=${() => { URL.revokeObjectURL(pendingMedia.previewUrl); setPendingMedia(null); }}>
          <div class="modal" onClick=${(e) => e.stopPropagation()}>
            <div class="row" style="margin-bottom:10px">
              <h3 class="sp">Send ${pendingMedia.kind}</h3>
              <button class="icon-btn sm" onClick=${() => { URL.revokeObjectURL(pendingMedia.previewUrl); setPendingMedia(null); }}>
                ${Icon('x', 18)}
              </button>
            </div>
            <div style="background:#000;border-radius:12px;overflow:hidden;max-height:320px;display:grid;place-items:center">
              ${pendingMedia.kind === 'video'
                ? html`<video src=${pendingMedia.previewUrl} controls playsInline style="max-height:320px;width:100%"></video>`
                : html`<img src=${pendingMedia.previewUrl} alt="Preview" style="max-height:320px;object-fit:contain" />`}
            </div>
            <input class="input" style="margin-top:12px" maxLength="500" placeholder="Add a caption…"
              value=${pendingMedia.caption}
              onInput=${(e) => setPendingMedia((p) => ({ ...p, caption: e.target.value }))} />
            <div class="modal-actions">
              <button class="btn ghost sm" onClick=${() => { URL.revokeObjectURL(pendingMedia.previewUrl); setPendingMedia(null); }}>Cancel</button>
              <button class="btn pri sm" onClick=${confirmPendingMedia}>Send</button>
            </div>
          </div>
        </div>
      `}

      ${forwardMsg && html`
        <${ForwardModal} profile=${profile} chats=${allChats} message=${forwardMsg}
          onClose=${() => setForwardMsg(null)} />
      `}

      ${showGroupInfo && html`
        <${GroupInfoModal} profile=${profile} chat=${chatDoc}
          onClose=${() => setShowGroupInfo(false)}
          onLeft=${() => { setShowGroupInfo(false); nav('/chats'); }} />
      `}

      ${lightbox && html`
        <${Lightbox} url=${lightbox.url} caption=${lightbox.caption} onClose=${() => setLightbox(null)} />
      `}
    </section>
  `;
}
