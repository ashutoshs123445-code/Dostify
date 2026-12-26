/* ============================================================================
 * Dostify Status 2.0 — 24-Hour WhatsApp-Style Stories
 * Text Status (colored palette), Photo & Video Status via Cloudinary,
 * Segmented Progress Bar (pause on hold), Seen-By Viewer List,
 * Delete My Status, and Reply to Status (sends directly into 1-on-1 chat).
 * ========================================================================== */
import {
  html, useState, useEffect, useRef,
  db, collection, doc, addDoc, setDoc, getDoc, getDocs, deleteDoc,
  query, where, orderBy, limit, onSnapshot,
  serverTimestamp, writeBatch, increment, Timestamp,
  nav, pairId, toast, errText, showDialog, sendPushNotify,
  formatAgo, toMillis, Avatar, Skeleton, Icon,
} from './config.js';
import { uploadMediaFile } from './media.js';

const TEXT_PALETTES = [
  '#008069', '#0f4c5c', '#1e3a8a', '#6d28d9', '#be123c', '#b45309', '#1f2937',
];

export function StatusView({ profile }) {
  const [statuses, setStatuses] = useState(null);
  const [viewer, setViewer] = useState(null); // { group, index }
  const [showTextModal, setShowTextModal] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [bgColor, setBgColor] = useState(TEXT_PALETTES[0]);
  const [captionDraft, setCaptionDraft] = useState('');
  const [pendingFile, setPendingFile] = useState(null); // { file, previewUrl, kind }
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [seenIds, setSeenIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('dostify-seen-status') || '[]')); }
    catch { return new Set(); }
  });
  const fileRef = useRef(null);

  const markSeenLocal = (id) => {
    setSeenIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      try { localStorage.setItem('dostify-seen-status', JSON.stringify([...next].slice(-200))); } catch {}
      return next;
    });
  };

  useEffect(() => {
    // Query slightly behind local clock to pair safely with the 10-min rule grace window
    const q = query(
      collection(db, 'statuses'),
      where('expiresAt', '>', Timestamp.fromMillis(Date.now() - 5 * 60 * 1000)),
      orderBy('expiresAt', 'asc'),
      limit(80)
    );
    return onSnapshot(q, (snap) => {
      const now = Date.now();
      const list = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((s) => toMillis(s.expiresAt) > now);
      setStatuses(list);
    }, (e) => {
      toast(errText(e), true);
      setStatuses([]);
    });
  }, []);

  const groups = (() => {
    if (!statuses) return [];
    const map = new Map();
    statuses.forEach((st) => {
      if (!map.has(st.uid)) {
        map.set(st.uid, {
          uid: st.uid,
          name: st.name,
          username: st.username,
          photo: st.photo || '',
          items: [],
        });
      }
      map.get(st.uid).items.push(st);
    });
    const list = [...map.values()].map((g) => {
      g.items.sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
      g.allSeen = g.items.every((i) => seenIds.has(i.id));
      return g;
    });
    return list;
  })();

  const myGroup = groups.find((g) => g.uid === profile.uid) || null;
  const otherGroups = groups.filter((g) => g.uid !== profile.uid);

  const publishTextStatus = async (e) => {
    e.preventDefault();
    const clean = textDraft.trim().slice(0, 700);
    if (!clean) return;
    setUploading(true);
    try {
      await addDoc(collection(db, 'statuses'), {
        uid: profile.uid,
        username: profile.username,
        name: profile.name.slice(0, 50),
        photo: (profile.photo && profile.photo.startsWith('https://')) ? profile.photo : '',
        type: 'text',
        text: clean,
        bgColor,
        caption: '',
        mediaUrl: '',
        mediaPublicId: '',
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000)),
      });
      setTextDraft('');
      setShowTextModal(false);
      toast('Status published for 24 hours.');
    } catch (err) {
      toast(errText(err), true);
    }
    setUploading(false);
  };

  const publishMediaStatus = async () => {
    if (!pendingFile) return;
    const { file, previewUrl, kind } = pendingFile;
    setUploading(true);
    setUploadPct(5);
    try {
      const up = await uploadMediaFile(file, 'status', (p) => setUploadPct(p));
      await addDoc(collection(db, 'statuses'), {
        uid: profile.uid,
        username: profile.username,
        name: profile.name.slice(0, 50),
        photo: (profile.photo && profile.photo.startsWith('https://')) ? profile.photo : '',
        type: kind,
        mediaUrl: up.url,
        mediaPublicId: up.publicId,
        text: '',
        bgColor: '',
        caption: captionDraft.trim().slice(0, 200),
        createdAt: serverTimestamp(),
        expiresAt: Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000)),
      });
      URL.revokeObjectURL(previewUrl);
      setPendingFile(null);
      setCaptionDraft('');
      toast('Status published for 24 hours.');
    } catch (err) {
      toast(errText(err), true);
    }
    setUploading(false);
    setUploadPct(0);
  };

  const handleFilePick = (file) => {
    if (!file) return;
    const kind = file.type.startsWith('video/') ? 'video' : 'image';
    const previewUrl = URL.createObjectURL(file);
    setCaptionDraft('');
    setPendingFile({ file, previewUrl, kind });
  };

  return html`
    <div class="page-scroll">
      <div class="page-inner">
        <div class="page-head">
          <h1>Status</h1>
          <div class="row">
            <button class="btn ghost sm" onClick=${() => setShowTextModal(true)}>
              ${Icon('edit', 16)} Text status
            </button>
            <button class="btn pri sm" onClick=${() => fileRef.current?.click()}>
              ${Icon('plus', 16)} Photo / video
            </button>
          </div>
        </div>

        <input ref=${fileRef} type="file" accept="image/*,video/mp4,video/webm,video/quicktime"
          style="display:none" onChange=${(e) => { handleFilePick(e.target.files?.[0]); e.target.value = ''; }} />

        <div class="panel">
          <button type="button" class="status-row"
            onClick=${() => myGroup ? setViewer({ group: myGroup, index: 0 }) : fileRef.current?.click()}>
            <span class=${'status-ring' + (myGroup ? '' : ' add')}>
              <${Avatar} name=${profile.name} photo=${profile.photo} size=${50} />
              ${!myGroup && html`<span class="status-add-badge">+</span>`}
            </span>
            <div class="sp">
              <div style="font-weight:700;font-size:15px">My status</div>
              <div class="mut">
                ${myGroup
                  ? `${myGroup.items.length} update${myGroup.items.length === 1 ? '' : 's'} · ${formatAgo(myGroup.items[myGroup.items.length - 1].createdAt)}`
                  : 'Tap to add a photo, video, or text update'}
              </div>
            </div>
            ${myGroup && html`<span class="mut" style="font-size:12.5px">View</span>`}
          </button>
        </div>

        <div class="panel">
          <div class="field-label" style="margin-bottom:6px">Recent updates</div>
          ${statuses === null ? html`<${Skeleton} lines=${4} />`
            : otherGroups.length === 0 ? html`
              <div class="empty-state" style="padding:28px 16px">
                <div class="empty-icon">${Icon('status', 22)}</div>
                <h3>No recent updates</h3>
                <p>Status updates from campus friends stay visible for 24 hours.</p>
              </div>
            ` : otherGroups.map((g) => html`
              <button key=${g.uid} type="button" class="status-row"
                onClick=${() => setViewer({ group: g, index: 0 })}>
                <span class=${'status-ring' + (g.allSeen ? ' seen' : '')}>
                  <${Avatar} name=${g.name} photo=${g.photo} size=${48} />
                </span>
                <div class="sp">
                  <div style="font-weight:600;font-size:15px">${g.name}</div>
                  <div class="mut">${formatAgo(g.items[g.items.length - 1].createdAt)}</div>
                </div>
              </button>
            `)}
        </div>
      </div>

      ${showTextModal && html`
        <div class="modal-backdrop" onClick=${() => setShowTextModal(false)}>
          <form class="modal" onSubmit=${publishTextStatus} onClick=${(e) => e.stopPropagation()}>
            <div class="row" style="margin-bottom:10px">
              <h3 class="sp">Text status</h3>
              <button type="button" class="icon-btn sm" onClick=${() => setShowTextModal(false)}>${Icon('x', 18)}</button>
            </div>
            <div style=${{
              background: bgColor,
              borderRadius: '14px',
              padding: '28px 18px',
              minHeight: '180px',
              display: 'grid',
              placeItems: 'center',
            }}>
              <textarea
                rows="4"
                maxLength="700"
                placeholder="Type a status update…"
                value=${textDraft}
                onInput=${(e) => setTextDraft(e.target.value)}
                style="width:100%;background:transparent;border:0;outline:0;color:#fff;font-size:20px;font-weight:700;text-align:center;resize:none"
              />
            </div>
            <div class="status-palette">
              ${TEXT_PALETTES.map((c) => html`
                <button key=${c} type="button"
                  class=${'swatch' + (bgColor === c ? ' on' : '')}
                  style=${{ background: c }}
                  onClick=${() => setBgColor(c)}
                  aria-label="Pick background color" />
              `)}
            </div>
            <div class="modal-actions">
              <button type="button" class="btn ghost sm" onClick=${() => setShowTextModal(false)}>Cancel</button>
              <button type="submit" class="btn pri sm" disabled=${uploading || !textDraft.trim()}>
                ${uploading ? 'Posting…' : 'Post status'}
              </button>
            </div>
          </form>
        </div>
      `}

      ${pendingFile && html`
        <div class="modal-backdrop" onClick=${() => { URL.revokeObjectURL(pendingFile.previewUrl); setPendingFile(null); }}>
          <div class="modal" onClick=${(e) => e.stopPropagation()}>
            <div class="row" style="margin-bottom:10px">
              <h3 class="sp">Post ${pendingFile.kind} status</h3>
              <button class="icon-btn sm" onClick=${() => { URL.revokeObjectURL(pendingFile.previewUrl); setPendingFile(null); }}>
                ${Icon('x', 18)}
              </button>
            </div>
            <div style="background:#000;border-radius:12px;overflow:hidden;max-height:320px;display:grid;place-items:center">
              ${pendingFile.kind === 'video'
                ? html`<video src=${pendingFile.previewUrl} controls playsInline style="max-height:320px;width:100%"></video>`
                : html`<img src=${pendingFile.previewUrl} alt="Status preview" style="max-height:320px;object-fit:contain" />`}
            </div>
            ${uploading && html`
              <div class="upload-bar" style="margin-top:10px">
                <div class="upload-bar-fill" style=${{ width: uploadPct + '%' }}></div>
              </div>
            `}
            <input class="input" style="margin-top:12px" maxLength="200" placeholder="Add a caption (optional)…"
              value=${captionDraft} onInput=${(e) => setCaptionDraft(e.target.value)} />
            <div class="modal-actions">
              <button class="btn ghost sm" onClick=${() => { URL.revokeObjectURL(pendingFile.previewUrl); setPendingFile(null); }}>Cancel</button>
              <button class="btn pri sm" disabled=${uploading} onClick=${publishMediaStatus}>
                ${uploading ? `Uploading ${uploadPct}%…` : 'Post status'}
              </button>
            </div>
          </div>
        </div>
      `}

      ${viewer && html`
        <${StatusViewer}
          profile=${profile}
          group=${viewer.group}
          initialIndex=${viewer.index}
          onMarkSeen=${markSeenLocal}
          onClose=${() => setViewer(null)}
        />
      `}
    </div>
  `;
}

/* ---------- Full-Screen Status Viewer ---------- */
function StatusViewer({ profile, group, initialIndex, onMarkSeen, onClose }) {
  const [index, setIndex] = useState(initialIndex || 0);
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [showViewers, setShowViewers] = useState(false);
  const [viewers, setViewers] = useState([]);

  const item = group.items[index];
  const isMine = group.uid === profile.uid;

  useEffect(() => {
    setProgress(0);
    setShowViewers(false);
    if (!item) return;
    onMarkSeen(item.id);
    if (!isMine) {
      setDoc(doc(db, 'statuses', item.id, 'viewers', profile.uid), {
        uid: profile.uid,
        username: profile.username,
        name: profile.name.slice(0, 50),
        photo: (profile.photo && profile.photo.startsWith('https://')) ? profile.photo : '',
        viewedAt: serverTimestamp(),
      }).catch(() => {});
    }
  }, [item?.id]);

  // Auto-advance progress timer for text & image statuses
  useEffect(() => {
    if (!item || paused || showViewers || item.type === 'video') return;
    const duration = 5500;
    const step = 60;
    const t = setInterval(() => {
      setProgress((p) => {
        const next = p + (step / duration) * 100;
        if (next >= 100) {
          if (index < group.items.length - 1) setIndex((i) => i + 1);
          else onClose();
          return 0;
        }
        return next;
      });
    }, step);
    return () => clearInterval(t);
  }, [item?.id, paused, showViewers, index]);

  const loadViewers = async () => {
    if (!isMine || !item) return;
    setPaused(true);
    setShowViewers(true);
    try {
      const snap = await getDocs(
        query(collection(db, 'statuses', item.id, 'viewers'), orderBy('viewedAt', 'desc'), limit(60))
      );
      setViewers(snap.docs.map((d) => d.data()));
    } catch (e) {
      toast(errText(e), true);
    }
  };

  const deleteCurrent = async () => {
    setPaused(true);
    const ok = await showDialog({
      title: 'Delete this status?',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) { setPaused(false); return; }
    try {
      await deleteDoc(doc(db, 'statuses', item.id));
      toast('Status deleted.');
      onClose();
    } catch (e) {
      toast(errText(e), true);
      setPaused(false);
    }
  };

  const sendReply = async (e) => {
    e.preventDefault();
    const clean = replyText.trim();
    if (!clean) return;
    try {
      const cid = pairId(profile.uid, group.uid);
      const chatRef = doc(db, 'chats', cid);
      const chatSnap = await getDoc(chatRef);
      if (!chatSnap.exists()) {
        await setDoc(chatRef, {
          type: 'direct',
          members: [profile.uid, group.uid],
          createdBy: profile.uid,
          createdAt: serverTimestamp(),
          lastAt: serverTimestamp(),
          lastMessage: '',
          lastMessageType: 'status_reply',
          lastMessageId: '',
          lastSender: '',
          lastRead: {},
          lastDelivered: {},
          typing: {},
          recording: {},
          unreadCount: { [profile.uid]: 0, [group.uid]: 0 },
        });
      }
      const msgRef = doc(collection(db, 'chats', cid, 'messages'));
      const batch = writeBatch(db);
      const statusPreview = item.type === 'text' ? item.text.slice(0, 80) : (item.caption || `${item.type} status`);
      batch.set(msgRef, {
        senderId: profile.uid,
        senderName: profile.name.slice(0, 60),
        type: 'status_reply',
        text: clean.slice(0, 4000),
        replyTo: {
          id: item.id,
          senderId: group.uid,
          senderName: group.name,
          type: item.type,
          preview: statusPreview,
        },
        statusRef: {
          statusId: item.id,
          ownerUid: group.uid,
          type: item.type,
          preview: statusPreview,
        },
        reactions: {},
        starredBy: [],
        deletedFor: [],
        deleted: false,
        edited: false,
        createdAt: serverTimestamp(),
      });
      batch.update(chatRef, {
        lastMessage: clean.slice(0, 180),
        lastMessageType: 'status_reply',
        lastMessageId: msgRef.id,
        lastSender: profile.uid,
        lastAt: serverTimestamp(),
        [`unreadCount.${group.uid}`]: increment(1),
      });
      await batch.commit();
      sendPushNotify({ type: 'status_reply', chatId: cid, preview: clean });
      setReplyText('');
      toast('Reply sent.');
      onClose();
      nav('/chats/' + cid);
    } catch (err) {
      toast(errText(err), true);
    }
  };

  if (!item) return null;

  return html`
    <div class="status-viewer" onClick=${onClose}>
      <div class="status-card"
        onClick=${(e) => e.stopPropagation()}
        onPointerDown=${() => setPaused(true)}
        onPointerUp=${() => setPaused(false)}>

        <div class="status-progress">
          ${group.items.map((st, idx) => html`
            <div class="status-seg" key=${st.id}>
              <i style=${{ width: idx < index ? '100%' : idx === index ? `${progress}%` : '0%' }}></i>
            </div>
          `)}
        </div>

        <div class="status-head">
          <${Avatar} name=${group.name} photo=${group.photo} size=${36} />
          <div class="sp">
            <div style="font-weight:700;font-size:14px">${isMine ? 'My status' : group.name}</div>
            <div style="font-size:11.5px;opacity:0.8">${formatAgo(item.createdAt)}</div>
          </div>
          ${isMine && html`
            <button class="icon-btn sm" style="color:#fff" onClick=${deleteCurrent} aria-label="Delete status">
              ${Icon('trash', 18)}
            </button>
          `}
          <button class="icon-btn sm" style="color:#fff" onClick=${onClose} aria-label="Close status">
            ${Icon('x', 20)}
          </button>
        </div>

        <button class="status-nav-left" aria-label="Previous status"
          onClick=${() => { if (index > 0) setIndex(index - 1); }}></button>
        <button class="status-nav-right" aria-label="Next status"
          onClick=${() => { if (index < group.items.length - 1) setIndex(index + 1); else onClose(); }}></button>

        <div class="status-media" style=${{ background: item.type === 'text' ? (item.bgColor || '#008069') : '#000' }}>
          ${item.type === 'text'
            ? html`<div class="status-text-canvas">${item.text}</div>`
            : item.type === 'video'
              ? html`<video src=${item.mediaUrl} controls autoPlay playsInline
                  onEnded=${() => { if (index < group.items.length - 1) setIndex(index + 1); else onClose(); }}></video>`
              : html`<img src=${item.mediaUrl} alt=${item.caption || 'Status'} referrerPolicy="no-referrer" />`}
        </div>

        <div class="status-foot">
          ${item.caption && html`
            <div style="text-align:center;font-size:14.5px;margin-bottom:10px">${item.caption}</div>
          `}
          ${isMine ? html`
            <button class="btn ghost full sm" style="color:#fff;border-color:rgba(255,255,255,0.35)"
              onClick=${loadViewers}>
              ${Icon('eye', 16)} Seen by
            </button>
          ` : html`
            <form class="row" onSubmit=${sendReply}>
              <input class="input" placeholder=${`Reply to ${group.name}…`}
                value=${replyText}
                onFocus=${() => setPaused(true)}
                onBlur=${() => setPaused(false)}
                onInput=${(e) => setReplyText(e.target.value)}
                style="background:rgba(255,255,255,0.14);border-color:rgba(255,255,255,0.28);color:#fff" />
              <button class="send-fab" type="submit" aria-label="Send reply">${Icon('send', 18)}</button>
            </form>
          `}
        </div>
      </div>

      ${showViewers && html`
        <div class="modal-backdrop" onClick=${(e) => { e.stopPropagation(); setShowViewers(false); setPaused(false); }}>
          <div class="modal" onClick=${(e) => e.stopPropagation()}>
            <div class="row" style="margin-bottom:10px">
              <h3 class="sp">Viewed by (${viewers.length})</h3>
              <button class="icon-btn sm" onClick=${() => { setShowViewers(false); setPaused(false); }}>
                ${Icon('x', 18)}
              </button>
            </div>
            ${viewers.length === 0
              ? html`<p class="mut">No views yet.</p>`
              : viewers.map((v) => html`
                <div class="user-row" key=${v.uid}>
                  <${Avatar} name=${v.name} photo=${v.photo} size=${36} />
                  <div class="sp">
                    <div style="font-weight:600">${v.name}</div>
                    <div class="mut" style="font-size:12px">@${v.username}</div>
                  </div>
                  <span class="mut" style="font-size:12px">${formatAgo(v.viewedAt)}</span>
                </div>
              `)}
          </div>
        </div>
      `}
    </div>
  `;
}
