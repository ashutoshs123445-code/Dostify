/* ============================================================================
 * Dostify Social — Campus Feed, Friends Discovery & Profile Editor
 * Real author photos everywhere, Cloudinary media uploads, in-app modals.
 * ========================================================================== */
import {
  html, useState, useEffect, useRef,
  auth, db, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc,
  query, where, orderBy, limit, startAfter,
  serverTimestamp, writeBatch, increment, signOut,
  nav, pairId, toast, errText, showDialog, sendPushNotify,
  formatAgo, getUser, getUsers, primeUserCache, invalidateUserCache,
  openDirectChat, Avatar, Skeleton, Icon,
} from './config.js';
import { uploadMediaFile, Lightbox } from './media.js';

/* ---------- Feed Post Card ---------- */
function PostCard({ post, profile, onUpdate, onDelete }) {
  const [openComments, setOpenComments] = useState(false);
  const [comments, setComments] = useState(null);
  const [commentText, setCommentText] = useState('');
  const [likeBusy, setLikeBusy] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  const mine = post.uid === profile.uid;

  const toggleLike = async () => {
    if (likeBusy) return;
    setLikeBusy(true);
    const delta = post.liked ? -1 : 1;
    const batch = writeBatch(db);
    const likeRef = doc(db, 'posts', post.id, 'likes', profile.uid);
    if (post.liked) batch.delete(likeRef);
    else batch.set(likeRef, { at: serverTimestamp() });
    batch.update(doc(db, 'posts', post.id), { likeCount: increment(delta) });
    try {
      await batch.commit();
      onUpdate({ liked: !post.liked, likeCount: Math.max(0, (post.likeCount || 0) + delta) });
    } catch (e) {
      toast(errText(e), true);
    }
    setLikeBusy(false);
  };

  const toggleComments = async () => {
    const next = !openComments;
    setOpenComments(next);
    if (next && comments === null) {
      try {
        const snap = await getDocs(
          query(collection(db, 'posts', post.id, 'comments'), orderBy('createdAt', 'asc'), limit(40))
        );
        setComments(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      } catch (e) {
        toast(errText(e), true);
        setComments([]);
      }
    }
  };

  const addComment = async (e) => {
    e.preventDefault();
    const clean = commentText.trim().slice(0, 500);
    if (!clean) return;
    try {
      const ref = await addDoc(collection(db, 'posts', post.id, 'comments'), {
        uid: profile.uid,
        username: profile.username,
        name: profile.name.slice(0, 50),
        photo: (profile.photo && profile.photo.startsWith('https://')) ? profile.photo : '',
        text: clean,
        createdAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'posts', post.id), { commentCount: increment(1) }).catch(() => {});
      setComments((prev) => [...(prev || []), {
        id: ref.id,
        uid: profile.uid,
        username: profile.username,
        name: profile.name,
        photo: profile.photo,
        text: clean,
      }]);
      onUpdate({ commentCount: (post.commentCount || 0) + 1 });
      setCommentText('');
    } catch (e) {
      toast(errText(e), true);
    }
  };

  const deleteComment = async (cid) => {
    const ok = await showDialog({ title: 'Delete comment?', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'posts', post.id, 'comments', cid));
      await updateDoc(doc(db, 'posts', post.id), { commentCount: increment(-1) }).catch(() => {});
      setComments((prev) => (prev || []).filter((c) => c.id !== cid));
      onUpdate({ commentCount: Math.max(0, (post.commentCount || 0) - 1) });
    } catch (e) { toast(errText(e), true); }
  };

  const editPost = async () => {
    const next = await showDialog({
      title: 'Edit post',
      input: true,
      initialValue: post.text || '',
      confirmLabel: 'Save',
    });
    if (next === null || !next.trim()) return;
    const clean = next.trim().slice(0, 2000);
    try {
      await updateDoc(doc(db, 'posts', post.id), {
        text: clean,
        edited: true,
        updatedAt: serverTimestamp(),
      });
      onUpdate({ text: clean, edited: true });
      toast('Post updated.');
    } catch (e) { toast(errText(e), true); }
  };

  const deletePost = async () => {
    const ok = await showDialog({ title: 'Delete post?', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'posts', post.id));
      onDelete();
      toast('Post deleted.');
    } catch (e) { toast(errText(e), true); }
  };

  return html`
    <article class="post-card">
      <div class="row">
        <${Avatar} name=${post.name} photo=${post.photo} size=${42} />
        <a href=${'#/profile/' + post.username} class="sp">
          <div style="font-weight:700">${post.name}</div>
          <div class="mut" style="font-size:12.5px">
            @${post.username} · ${formatAgo(post.createdAt)}${post.edited ? ' · edited' : ''}
          </div>
        </a>
        ${mine && html`
          <button class="icon-btn sm" onClick=${editPost} aria-label="Edit post">${Icon('edit', 16)}</button>
          <button class="icon-btn sm" onClick=${deletePost} aria-label="Delete post">${Icon('trash', 16)}</button>
        `}
      </div>

      ${post.text && html`
        <p style="margin-top:12px;white-space:pre-wrap;word-break:break-word;line-height:1.55">${post.text}</p>
      `}

      ${post.mediaUrl && html`
        <div class="post-media" style=${{ cursor: post.mediaType === 'image' ? 'pointer' : 'default' }}
          onClick=${() => post.mediaType === 'image' && setLightbox({ url: post.mediaUrl, caption: post.text })}>
          ${post.mediaType === 'video'
            ? html`<video src=${post.mediaUrl} controls playsInline preload="metadata"></video>`
            : html`<img src=${post.mediaUrl} alt="Post media" loading="lazy" referrerPolicy="no-referrer" />`}
        </div>
      `}

      <div class="post-actions">
        <button class=${'icon-btn sm' + (post.liked ? ' liked' : '')}
          style="width:auto;padding:0 10px;border-radius:10px;gap:6px"
          disabled=${likeBusy} onClick=${toggleLike} aria-label="Like post">
          ${Icon('heart', 18)} <span class="num" style="font-size:13px">${post.likeCount || 0}</span>
        </button>
        <button class="icon-btn sm" style="width:auto;padding:0 10px;border-radius:10px;gap:6px"
          onClick=${toggleComments}>
          ${Icon('chat', 17)} <span class="num" style="font-size:13px">${post.commentCount || 0}</span>
        </button>
      </div>

      ${openComments && html`
        <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--bd)">
          ${comments === null ? html`<${Skeleton} lines=${2} />`
            : comments.map((c) => html`
              <div key=${c.id} class="row" style="padding:6px 0;align-items:flex-start">
                <${Avatar} name=${c.name || c.username} photo=${c.photo} size=${28} />
                <div class="sp" style="font-size:13.5px;word-break:break-word">
                  <b>${c.name || '@' + c.username}</b> ${c.text}
                </div>
                ${(c.uid === profile.uid || mine) && html`
                  <button class="icon-btn sm" onClick=${() => deleteComment(c.id)} aria-label="Delete comment">
                    ${Icon('trash', 13)}
                  </button>
                `}
              </div>
            `)}
          <form class="row" style="margin-top:8px" onSubmit=${addComment}>
            <input class="input" maxLength="500" placeholder="Write a comment…"
              value=${commentText} onInput=${(e) => setCommentText(e.target.value)} />
            <button type="submit" class="btn pri sm">Post</button>
          </form>
        </div>
      `}

      ${lightbox && html`<${Lightbox} url=${lightbox.url} caption=${lightbox.caption} onClose=${() => setLightbox(null)} />`}
    </article>
  `;
}

/* ---------- Campus Feed Tab ---------- */
export function FeedView({ profile }) {
  const [posts, setPosts] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [text, setText] = useState('');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const fileRef = useRef(null);

  const load = async (reset = false) => {
    const q = query(
      collection(db, 'posts'),
      orderBy('createdAt', 'desc'),
      ...(reset || !cursor ? [] : [startAfter(cursor)]),
      limit(10)
    );
    const snap = await getDocs(q);
    const items = await Promise.all(
      snap.docs.map(async (d) => ({
        id: d.id,
        ...d.data(),
        liked: (await getDoc(doc(db, 'posts', d.id, 'likes', profile.uid))).exists(),
      }))
    );
    setPosts((prev) => (reset ? items : [...(prev || []), ...items]));
    setCursor(snap.docs[snap.docs.length - 1] || cursor);
    setHasMore(snap.docs.length === 10);
  };

  useEffect(() => {
    load(true).catch((e) => { toast(errText(e), true); setPosts([]); });
  }, []);

  const submitPost = async (e) => {
    e.preventDefault();
    const clean = text.trim().slice(0, 2000);
    if (!clean && !file) return;
    setBusy(true);
    setUploadPct(0);
    try {
      let mediaUrl = '';
      let mediaPublicId = '';
      let mediaType = '';
      if (file) {
        mediaType = file.type.startsWith('video/') ? 'video' : 'image';
        const up = await uploadMediaFile(file, 'feed', (p) => setUploadPct(p));
        mediaUrl = up.url;
        mediaPublicId = up.publicId;
      }
      const data = {
        uid: profile.uid,
        username: profile.username,
        name: profile.name.slice(0, 50),
        photo: (profile.photo && profile.photo.startsWith('https://')) ? profile.photo : '',
        text: clean,
        mediaUrl,
        mediaPublicId,
        mediaType,
        likeCount: 0,
        commentCount: 0,
      };
      const ref = await addDoc(collection(db, 'posts'), { ...data, createdAt: serverTimestamp() });
      setPosts((prev) => [{ id: ref.id, ...data, createdAt: null, liked: false }, ...(prev || [])]);
      setText('');
      setFile(null);
      toast('Post shared.');
    } catch (err) {
      toast(errText(err), true);
    }
    setBusy(false);
    setUploadPct(0);
  };

  return html`
    <div class="page-scroll">
      <div class="page-inner">
        <div class="page-head">
          <h1>Campus feed</h1>
        </div>

        <form class="panel" onSubmit=${submitPost}>
          <div class="row" style="margin-bottom:10px">
            <${Avatar} name=${profile.name} photo=${profile.photo} size=${38} />
            <b>Share something with campus</b>
          </div>
          <textarea class="input" rows="3" maxLength="2000" placeholder="What's happening today?"
            value=${text} onInput=${(e) => setText(e.target.value)} />
          ${file && html`
            <div class="row" style="margin-top:8px">
              <span class="mut sp ell">${file.name}</span>
              <button type="button" class="link-btn" onClick=${() => setFile(null)}>Remove</button>
            </div>
          `}
          ${busy && file && html`
            <div class="upload-bar" style="margin-top:8px">
              <div class="upload-bar-fill" style=${{ width: uploadPct + '%' }}></div>
            </div>
          `}
          <div class="row" style="margin-top:10px">
            <button type="button" class="btn ghost sm" onClick=${() => fileRef.current?.click()}>
              ${Icon('image', 16)} Photo / video
            </button>
            <input ref=${fileRef} type="file" accept="image/*,video/mp4,video/webm,video/quicktime"
              style="display:none" onChange=${(e) => { setFile(e.target.files?.[0] || null); e.target.value = ''; }} />
            <span class="sp mut" style="text-align:right;font-size:12px">${text.length}/2000</span>
            <button type="submit" class="btn pri sm" disabled=${busy || (!text.trim() && !file)}>
              ${busy ? 'Sharing…' : 'Share'}
            </button>
          </div>
        </form>

        ${posts === null ? [1, 2].map((i) => html`<div class="panel" key=${i}><${Skeleton} lines=${4} /></div>`)
          : posts.length === 0 ? html`
            <div class="panel empty-state">
              <div class="empty-icon">${Icon('feed', 22)}</div>
              <h3>No posts yet</h3>
              <p>Be the first person in your batch to post an update or photo.</p>
            </div>
          ` : posts.map((p) => html`
            <${PostCard} key=${p.id} post=${p} profile=${profile}
              onUpdate=${(patch) => setPosts((arr) => arr.map((x) => x.id === p.id ? { ...x, ...patch } : x))}
              onDelete=${() => setPosts((arr) => arr.filter((x) => x.id !== p.id))} />
          `)}

        ${hasMore && html`
          <button class="btn ghost full" onClick=${() => load(false).catch((e) => toast(errText(e), true))}>
            Load more posts
          </button>
        `}
      </div>
    </div>
  `;
}

/* ---------- Friends Tab (Exact @username Search Only — No Public Listing) ---------- */
export function FriendsView({ profile }) {
  const [searchQ, setSearchQ] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState(null);
  const [incoming, setIncoming] = useState(null);
  const [outgoing, setOutgoing] = useState(null);
  const [friends, setFriends] = useState(null);

  const outgoingIds = (outgoing || []).map((u) => u.uid);

  const loadAll = async () => {
    try {
      const [inSnap, outSnap, frSnap] = await Promise.all([
        getDocs(query(collection(db, 'requests'), where('to', '==', profile.uid))),
        getDocs(query(collection(db, 'requests'), where('from', '==', profile.uid))),
        getDocs(query(collection(db, 'friendships'), where('members', 'array-contains', profile.uid))),
      ]);
      const [inUsers, outUsers, frUsers] = await Promise.all([
        getUsers(inSnap.docs.map((d) => d.data().from)),
        getUsers(outSnap.docs.map((d) => d.data().to)),
        getUsers(frSnap.docs.map((d) => d.data().members.find((m) => m !== profile.uid))),
      ]);
      const mkFallback = (uid, name, username) => ({
        uid,
        name: name || (username ? `@${username}` : 'Dostify User'),
        username: username || String(uid || '').slice(0, 8),
        photo: '',
      });
      setIncoming(
        inSnap.docs.map((d, i) => {
          const data = d.data();
          return inUsers[i] || mkFallback(data.from, data.fromName, data.fromUsername);
        }),
      );
      setOutgoing(
        outSnap.docs.map((d, i) => {
          const data = d.data();
          return outUsers[i] || mkFallback(data.to, data.toName, data.toUsername);
        }),
      );
      setFriends(frUsers.filter(Boolean));
    } catch (e) {
      toast(errText(e), true);
      setIncoming([]);
      setOutgoing([]);
      setFriends([]);
    }
  };

  useEffect(() => { loadAll(); }, [profile.uid]);

  const search = async (e) => {
    e.preventDefault();
    const s = searchQ.trim().toLowerCase().replace(/^@/, '');
    if (!/^[a-z0-9_]{3,20}$/.test(s)) {
      toast('Enter an exact username (3–20 letters, numbers, or _).', true);
      return;
    }
    setSearching(true);
    try {
      const unameSnap = await getDoc(doc(db, 'usernames', s));
      if (!unameSnap.exists()) {
        setResults([]);
      } else {
        const targetUid = unameSnap.data()?.uid;
        if (!targetUid || targetUid === profile.uid) {
          setResults([]);
        } else {
          const found = await getUser(targetUid, true);
          setResults(found ? [found] : []);
        }
      }
    } catch (err) {
      toast(errText(err), true);
      setResults([]);
    }
    setSearching(false);
  };

  const sendRequest = async (u) => {
    try {
      const frSnap = await getDoc(doc(db, 'friendships', pairId(profile.uid, u.uid)));
      if (frSnap.exists()) {
        toast(`You are already friends with @${u.username}`);
        await loadAll();
        return;
      }
      const revSnap = await getDoc(doc(db, 'requests', `${u.uid}_${profile.uid}`));
      if (revSnap.exists()) {
        await acceptRequest(u);
        return;
      }
      await setDoc(doc(db, 'requests', `${profile.uid}_${u.uid}`), {
        from: profile.uid,
        to: u.uid,
        fromName: String(profile.name || '').slice(0, 60),
        fromUsername: String(profile.username || '').slice(0, 24),
        toName: String(u.name || '').slice(0, 60),
        toUsername: String(u.username || '').slice(0, 24),
        createdAt: serverTimestamp(),
      });
      sendPushNotify({ type: 'friend_request', recipientUid: u.uid });
      toast(`Friend request sent to @${u.username}`);
      await loadAll();
    } catch (e) { toast(errText(e), true); }
  };

  const cancelRequest = async (u) => {
    try {
      await deleteDoc(doc(db, 'requests', `${profile.uid}_${u.uid}`));
      toast(`Cancelled request to @${u.username}`);
      await loadAll();
    } catch (e) { toast(errText(e), true); }
  };

  const acceptRequest = async (u) => {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'friendships', pairId(profile.uid, u.uid)), {
        members: [profile.uid, u.uid],
        createdAt: serverTimestamp(),
      });
      batch.delete(doc(db, 'requests', `${u.uid}_${profile.uid}`));
      await batch.commit();
      toast(`You and ${u.name} are now friends!`);
      await loadAll();
    } catch (e) { toast(errText(e), true); }
  };

  const declineRequest = async (u) => {
    try {
      await deleteDoc(doc(db, 'requests', `${u.uid}_${profile.uid}`));
      await loadAll();
    } catch (e) { toast(errText(e), true); }
  };

  const removeFriend = async (u) => {
    const ok = await showDialog({
      title: `Remove @${u.username}?`,
      message: 'You will need to add them again to send direct messages.',
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'friendships', pairId(profile.uid, u.uid)));
      await loadAll();
      toast('Friend removed.');
    } catch (e) { toast(errText(e), true); }
  };

  const renderAction = (u) => {
    if ((friends || []).some((f) => f.uid === u.uid)) {
      return html`<button class="btn pri sm" onClick=${() => openDirectChat(profile.uid, u.uid)}>Message</button>`;
    }
    if ((incoming || []).some((i) => i.uid === u.uid)) {
      return html`<button class="btn pri sm" onClick=${() => acceptRequest(u)}>Accept</button>`;
    }
    if (outgoingIds.includes(u.uid)) {
      return html`<button class="btn ghost sm" onClick=${() => cancelRequest(u)}>Requested</button>`;
    }
    return html`<button class="btn pri sm" onClick=${() => sendRequest(u)}>Send request</button>`;
  };

  return html`
    <div class="page-scroll">
      <div class="page-inner">
        <div class="page-head">
          <h1>Friends</h1>
        </div>

        <form class="panel row" onSubmit=${search}>
          <div class="search-box sp">
            ${Icon('search', 16)}
            <input placeholder="Enter exact @username to find user"
              value=${searchQ} onInput=${(e) => setSearchQ(e.target.value)} />
          </div>
          <button type="submit" class="btn pri sm" disabled=${searching}>
            ${searching ? 'Finding…' : 'Search'}
          </button>
        </form>

        ${results !== null && html`
          <div class="panel">
            <div class="field-label" style="margin-bottom:6px">Exact match</div>
            ${results.length === 0
              ? html`<p class="mut">No user found with exact username "@${searchQ.trim().replace(/^@/, '')}".</p>`
              : results.map((u) => html`
                <div class="user-row" key=${u.uid}>
                  <${Avatar} name=${u.name} photo=${u.photo} size=${42} online=${Boolean(u.online)} />
                  <a href=${'#/profile/' + u.username} class="sp">
                    <div style="font-weight:600">${u.name}</div>
                    <div class="mut ell">@${u.username}${u.college ? ' · ' + u.college : ''}</div>
                  </a>
                  ${renderAction(u)}
                </div>
              `)}
          </div>
        `}

        <div class="panel">
          <div class="field-label" style="margin-bottom:6px">Friend requests</div>
          ${incoming === null ? html`<${Skeleton} lines=${2} />`
            : incoming.length === 0 ? html`<p class="mut">No pending friend requests.</p>`
            : incoming.map((u) => html`
              <div class="user-row" key=${u.uid}>
                <${Avatar} name=${u.name} photo=${u.photo} size=${42} />
                <a href=${'#/profile/' + u.username} class="sp">
                  <div style="font-weight:600">${u.name}</div>
                  <div class="mut ell">@${u.username}</div>
                </a>
                <button class="btn pri sm" onClick=${() => acceptRequest(u)}>Accept</button>
                <button class="btn ghost sm" onClick=${() => declineRequest(u)}>Decline</button>
              </div>
            `)}
        </div>

        ${outgoing && outgoing.length > 0 && html`
          <div class="panel">
            <div class="field-label" style="margin-bottom:6px">Sent requests (${outgoing.length})</div>
            ${outgoing.map((u) => html`
              <div class="user-row" key=${u.uid}>
                <${Avatar} name=${u.name} photo=${u.photo} size=${42} />
                <a href=${'#/profile/' + u.username} class="sp">
                  <div style="font-weight:600">${u.name}</div>
                  <div class="mut ell">@${u.username}</div>
                </a>
                <button class="btn ghost sm" onClick=${() => cancelRequest(u)}>Cancel</button>
              </div>
            `)}
          </div>
        `}

        <div class="panel">
          <div class="field-label" style="margin-bottom:6px">Your friends (${friends?.length || 0})</div>
          ${friends === null ? html`<${Skeleton} lines=${3} />`
            : friends.length === 0 ? html`
              <div class="empty-state" style="padding:24px 12px">
                <div class="empty-icon">${Icon('users', 22)}</div>
                <h3>Private by default</h3>
                <p>No public suggestions are shown. Search an exact @username above to send a request.</p>
              </div>
            ` : friends.map((u) => html`
              <div class="user-row" key=${u.uid}>
                <${Avatar} name=${u.name} photo=${u.photo} size=${44} online=${Boolean(u.online)} />
                <a href=${'#/profile/' + u.username} class="sp">
                  <div style="font-weight:600">${u.name}</div>
                  <div class="mut ell">@${u.username}${u.college ? ' · ' + u.college : ''}</div>
                </a>
                <button class="btn pri sm" onClick=${() => openDirectChat(profile.uid, u.uid)}>Message</button>
                <button class="icon-btn sm" onClick=${() => removeFriend(u)} aria-label="Remove friend">
                  ${Icon('trash', 16)}
                </button>
              </div>
            `)}
        </div>
      </div>
    </div>
  `;
}

/* ---------- Profile Tab ---------- */
export function ProfileView({ profile, setProfile, username, theme, onToggleTheme }) {
  const [user, setUser] = useState(undefined);
  const [relState, setRelState] = useState('none'); // 'friend' | 'incoming' | 'outgoing' | 'none'
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({});
  const [photoFile, setPhotoFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const mine = username === profile.username;

  const refreshRelation = async (targetUid) => {
    if (!targetUid || targetUid === profile.uid) { setRelState('none'); return; }
    try {
      const [frSnap, inSnap, outSnap] = await Promise.all([
        getDoc(doc(db, 'friendships', pairId(profile.uid, targetUid))),
        getDoc(doc(db, 'requests', `${targetUid}_${profile.uid}`)),
        getDoc(doc(db, 'requests', `${profile.uid}_${targetUid}`)),
      ]);
      if (frSnap.exists()) setRelState('friend');
      else if (inSnap.exists()) setRelState('incoming');
      else if (outSnap.exists()) setRelState('outgoing');
      else setRelState('none');
    } catch {
      setRelState('none');
    }
  };

  useEffect(() => {
    if (mine) { setUser(profile); setRelState('none'); return; }
    setUser(undefined);
    (async () => {
      try {
        const snap = await getDoc(doc(db, 'usernames', String(username || '').toLowerCase()));
        if (!snap.exists()) { setUser(null); return; }
        const targetUid = snap.data().uid;
        const [u] = await Promise.all([getUser(targetUid, true), refreshRelation(targetUid)]);
        setUser(u);
      } catch (e) {
        toast(errText(e), true);
        setUser(null);
      }
    })();
  }, [username, profile]);

  const startEdit = () => {
    setForm({
      name: user.name || '',
      about: user.about || user.bio || '',
      college: user.college || '',
      course: user.course || '',
      interests: (user.interests || []).join(', '),
      removePhoto: false,
    });
    setPhotoFile(null);
    setPreviewUrl('');
    setEditing(true);
  };

  const onPhotoChange = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!f.type.startsWith('image/')) return toast('Choose an image file.', true);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPhotoFile(f);
    setPreviewUrl(URL.createObjectURL(f));
    setForm((prev) => ({ ...prev, removePhoto: false }));
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      let photoUrl = user.photo || '';
      if (photoFile) {
        const up = await uploadMediaFile(photoFile, 'avatar');
        photoUrl = up.url;
      } else if (form.removePhoto) {
        photoUrl = '';
      }
      const patch = {
        name: form.name.trim().slice(0, 50) || profile.username,
        about: form.about.trim().slice(0, 200),
        bio: form.about.trim().slice(0, 200),
        photo: photoUrl,
        college: form.college.trim().slice(0, 80),
        course: form.course.trim().slice(0, 80),
        interests: form.interests.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10),
      };
      await updateDoc(doc(db, 'users', profile.uid), patch);
      const updated = { ...profile, ...patch };
      primeUserCache(updated);
      invalidateUserCache(profile.uid);
      primeUserCache(updated);
      setProfile(updated);
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      setPhotoFile(null);
      setPreviewUrl('');
      setEditing(false);
      toast('Profile updated.');
    } catch (err) {
      toast(errText(err), true);
    }
    setBusy(false);
  };

  return html`
    <div class="page-scroll">
      <div class="page-inner">
        <div class="page-head">
          <h1>${mine ? 'Profile' : '@' + username}</h1>
          ${mine && html`
            <button class="btn ghost sm" onClick=${onToggleTheme}>
              ${Icon(theme === 'dark' ? 'sun' : 'moon', 16)} ${theme === 'dark' ? 'Light mode' : 'Dark mode'}
            </button>
          `}
        </div>

        ${user === undefined ? html`<div class="panel"><${Skeleton} lines=${4} /></div>`
          : !user ? html`<div class="panel mut">No user found with username @${username}.</div>`
          : editing ? html`
            <form class="panel" onSubmit=${save}>
              <div class="row" style="gap:16px;margin-bottom:14px">
                <${Avatar} name=${form.name || user.name} photo=${previewUrl || (form.removePhoto ? '' : user.photo)} size=${76} />
                <div class="col" style="gap:6px">
                  <label class="btn ghost sm" style="cursor:pointer">
                    Change photo
                    <input type="file" accept="image/*" style="display:none" onChange=${onPhotoChange} />
                  </label>
                  ${(previewUrl || (user.photo && !form.removePhoto)) && html`
                    <button type="button" class="link-btn" style="text-align:left;color:var(--danger)"
                      onClick=${() => { setPhotoFile(null); setPreviewUrl(''); setForm((f) => ({ ...f, removePhoto: true })); }}>
                      Remove photo
                    </button>
                  `}
                </div>
              </div>

              <label class="field">
                <span class="field-label">Display name</span>
                <input class="input" required maxLength="50" value=${form.name}
                  onInput=${(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label class="field">
                <span class="field-label">About</span>
                <textarea class="input" rows="3" maxLength="200" value=${form.about}
                  onInput=${(e) => setForm({ ...form, about: e.target.value })} />
              </label>
              <div class="row">
                <label class="field sp">
                  <span class="field-label">College</span>
                  <input class="input" maxLength="80" value=${form.college}
                    onInput=${(e) => setForm({ ...form, college: e.target.value })} />
                </label>
                <label class="field sp">
                  <span class="field-label">Course</span>
                  <input class="input" maxLength="80" value=${form.course}
                    onInput=${(e) => setForm({ ...form, course: e.target.value })} />
                </label>
              </div>
              <label class="field">
                <span class="field-label">Interests (comma separated)</span>
                <input class="input" maxLength="140" value=${form.interests}
                  onInput=${(e) => setForm({ ...form, interests: e.target.value })} />
              </label>
              <div class="modal-actions">
                <button type="button" class="btn ghost sm" onClick=${() => setEditing(false)}>Cancel</button>
                <button type="submit" class="btn pri sm" disabled=${busy}>${busy ? 'Saving…' : 'Save profile'}</button>
              </div>
            </form>
          ` : html`
            <div class="panel">
              <div class="profile-hero">
                <${Avatar} name=${user.name} photo=${user.photo} size=${84} online=${Boolean(user.online)} />
                <div class="sp">
                  <h2 style="font-size:22px;font-weight:700">${user.name}</h2>
                  <div class="mut">@${user.username}</div>
                  ${(user.college || user.course) && html`
                    <div class="tx2" style="font-size:13.5px;margin-top:4px">
                      ${[user.college, user.course].filter(Boolean).join(' · ')}
                    </div>
                  `}
                </div>
                ${mine
                  ? html`<button class="btn ghost sm" onClick=${startEdit}>${Icon('edit', 15)} Edit profile</button>`
                  : relState === 'friend'
                    ? html`<button class="btn pri sm" onClick=${() => openDirectChat(profile.uid, user.uid)}>Message</button>`
                    : relState === 'incoming'
                      ? html`<button class="btn pri sm" onClick=${async () => {
                          try {
                            const batch = writeBatch(db);
                            batch.set(doc(db, 'friendships', pairId(profile.uid, user.uid)), {
                              members: [profile.uid, user.uid],
                              createdAt: serverTimestamp(),
                            });
                            batch.delete(doc(db, 'requests', `${user.uid}_${profile.uid}`));
                            await batch.commit();
                            setRelState('friend');
                            toast(`You and ${user.name} are now friends!`);
                          } catch (e) { toast(errText(e), true); }
                        }}>Accept request</button>`
                      : relState === 'outgoing'
                        ? html`<button class="btn ghost sm" onClick=${async () => {
                            try {
                              await deleteDoc(doc(db, 'requests', `${profile.uid}_${user.uid}`));
                              setRelState('none');
                              toast(`Cancelled request to @${user.username}`);
                            } catch (e) { toast(errText(e), true); }
                          }}>Requested</button>`
                        : html`<button class="btn pri sm" onClick=${async () => {
                            try {
                              await setDoc(doc(db, 'requests', `${profile.uid}_${user.uid}`), {
                                from: profile.uid,
                                to: user.uid,
                                fromName: String(profile.name || '').slice(0, 60),
                                fromUsername: String(profile.username || '').slice(0, 24),
                                toName: String(user.name || '').slice(0, 60),
                                toUsername: String(user.username || '').slice(0, 24),
                                createdAt: serverTimestamp(),
                              });
                              sendPushNotify({ type: 'friend_request', recipientUid: user.uid });
                              setRelState('outgoing');
                              toast(`Friend request sent to @${user.username}`);
                            } catch (e) { toast(errText(e), true); }
                          }}>Send request</button>`}
              </div>

              ${(user.about || user.bio) && html`
                <p style="margin-top:16px;white-space:pre-wrap;line-height:1.55">${user.about || user.bio}</p>
              `}

              ${Array.isArray(user.interests) && user.interests.length > 0 && html`
                <div class="interests-line">${user.interests.join(' · ')}</div>
              `}

              ${mine && html`
                <div style="margin-top:22px;padding-top:16px;border-top:1px solid var(--bd);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
                  <button class="btn ghost sm" onClick=${() => nav('/friends')}>
                    ${Icon('users', 16)} Friends &amp; requests
                  </button>
                  <button class="btn danger sm" onClick=${() => signOut(auth)}>
                    ${Icon('logout', 16)} Sign out
                  </button>
                </div>
              `}
            </div>
          `}
      </div>
    </div>
  `;
}
