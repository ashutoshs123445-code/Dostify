/* ============================================================================
 * Dostify Calls — LiveKit Audio/Video Calling + Incoming Call Overlay + Logs
 * Uses backend POST /api/livekit/token (never stores LiveKit secrets in client).
 * ========================================================================== */
import {
  html, useState, useEffect, useRef,
  db, collection, doc, addDoc, updateDoc, deleteDoc, getDoc,
  query, where, orderBy, limit, onSnapshot, serverTimestamp, writeBatch,
  apiFetch, sendPushNotify, startRingtone, toast, errText, showDialog,
  formatAgo, formatDuration, toMillis, openDirectChat, useUser, Avatar, Skeleton, Icon,
} from './config.js';

let livekitModulePromise = null;
const loadLiveKit = () => {
  if (!livekitModulePromise) {
    livekitModulePromise = import('https://cdn.jsdelivr.net/npm/livekit-client@2.7.5/dist/livekit-client.esm.mjs');
  }
  return livekitModulePromise;
};

/* ---------- Append Automatic Call Event Bubble Inside Chat ---------- */
async function postCallBubble(profile, callData, status, duration = 0) {
  if (!callData?.chatId) return;
  try {
    const label = callData.kind === 'video' ? 'Video call' : 'Voice call';
    const summary = status === 'missed'
      ? `Missed ${label.toLowerCase()}`
      : status === 'rejected'
        ? `Declined ${label.toLowerCase()}`
        : `${label} · ${formatDuration(duration)}`;
    const chatRef = doc(db, 'chats', callData.chatId);
    const msgRef = doc(collection(db, 'chats', callData.chatId, 'messages'));
    const batch = writeBatch(db);
    batch.set(msgRef, {
      senderId: profile.uid,
      senderName: profile.name,
      type: 'call',
      text: summary,
      callInfo: {
        callId: callData.id || '',
        kind: callData.kind,
        status,
        duration: Math.max(0, Math.round(duration)),
      },
      reactions: {},
      starredBy: [],
      deletedFor: [],
      deleted: false,
      edited: false,
      createdAt: serverTimestamp(),
    });
    batch.update(chatRef, {
      lastMessage: summary,
      lastMessageType: 'call',
      lastMessageId: msgRef.id,
      lastSender: profile.uid,
      lastAt: serverTimestamp(),
    });
    await batch.commit();
  } catch {}
}

/* ---------- Create Outgoing Call Doc & Open Call UI ---------- */
export async function initiateCall({ profile, chat, callee, kind, onActiveCall }) {
  if (!chat?.id) return;
  const isGroup = chat.type === 'group';
  const calleeUid = isGroup ? '' : (callee?.uid || chat.members.find((m) => m !== profile.uid) || '');
  if (!isGroup && !calleeUid) return;

  const memberUids = isGroup ? chat.members.slice(0, 20) : [profile.uid, calleeUid];
  const roomName = `dostify_${chat.id}_${Date.now()}`.slice(0, 120);

  try {
    const docPayload = {
      callerUid: profile.uid,
      callerName: profile.name.slice(0, 50),
      callerPhoto: (profile.photo && profile.photo.startsWith('https://')) ? profile.photo : '',
      calleeUid,
      calleeName: isGroup ? (chat.name || 'Group') : (callee?.name || 'Friend'),
      calleePhoto: isGroup ? (chat.photo || '') : ((callee?.photo && callee.photo.startsWith('https://')) ? callee.photo : ''),
      memberUids,
      chatId: chat.id,
      chatType: isGroup ? 'group' : 'direct',
      chatName: isGroup ? (chat.name || 'Group') : '',
      kind: kind === 'video' ? 'video' : 'audio',
      status: 'ringing',
      roomName,
      duration: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const ref = await addDoc(collection(db, 'calls'), docPayload);
    sendPushNotify({ type: 'call', chatId: chat.id, callId: ref.id, kind: docPayload.kind });
    onActiveCall({ id: ref.id, ...docPayload, role: 'caller' });
  } catch (e) {
    toast(errText(e), true);
  }
}

/* ---------- Global Incoming Call Watcher & Floating Overlay ---------- */
export function IncomingCallWatcher({ profile, activeCall, onAccept }) {
  const [incoming, setIncoming] = useState(null);
  const stopRingRef = useRef(null);

  useEffect(() => {
    if (!profile?.uid) return;
    const q = query(
      collection(db, 'calls'),
      where('memberUids', 'array-contains', profile.uid),
      where('status', '==', 'ringing'),
      limit(10)
    );
    return onSnapshot(q, (snap) => {
      const now = Date.now();
      const candidates = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((c) => {
          if (c.callerUid === profile.uid) return false;
          if (activeCall && activeCall.id === c.id) return false;
          const age = now - toMillis(c.createdAt);
          return !c.createdAt || age < 45000;
        })
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

      setIncoming(candidates[0] || null);
    }, () => {});
  }, [profile?.uid, activeCall?.id]);

  useEffect(() => {
    if (incoming && !activeCall) {
      stopRingRef.current = startRingtone();
      return () => {
        if (stopRingRef.current) { stopRingRef.current(); stopRingRef.current = null; }
      };
    }
    if (stopRingRef.current) { stopRingRef.current(); stopRingRef.current = null; }
  }, [incoming?.id, !!activeCall]);

  if (!incoming || activeCall) return null;

  const accept = async () => {
    try {
      await updateDoc(doc(db, 'calls', incoming.id), {
        status: 'accepted',
        startedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      onAccept({ ...incoming, status: 'accepted', role: 'callee' });
      setIncoming(null);
    } catch (e) {
      toast(errText(e), true);
    }
  };

  const decline = async () => {
    try {
      await updateDoc(doc(db, 'calls', incoming.id), {
        status: 'rejected',
        endedAt: serverTimestamp(),
        endedBy: profile.uid,
        updatedAt: serverTimestamp(),
      });
      await postCallBubble(profile, incoming, 'rejected', 0);
      setIncoming(null);
    } catch (e) {
      toast(errText(e), true);
      setIncoming(null);
    }
  };

  return html`
    <div class="incoming-call" role="alertdialog" aria-label="Incoming call">
      <div class="row">
        <${Avatar} name=${incoming.callerName} photo=${incoming.callerPhoto} size=${48} />
        <div class="sp">
          <div style="font-weight:700;font-size:15.5px" class="ell">${incoming.callerName || 'Dostify user'}</div>
          <div style="font-size:12.5px;color:#8696a0">
            Incoming ${incoming.kind === 'video' ? 'video' : 'voice'} call${incoming.chatType === 'group' ? ` · ${incoming.chatName}` : ''}
          </div>
        </div>
      </div>
      <div class="incoming-actions">
        <button type="button" class="btn danger sm" onClick=${decline}>
          ${Icon('phoneOff', 16)} Decline
        </button>
        <button type="button" class="btn pri sm" onClick=${accept}>
          ${Icon(incoming.kind === 'video' ? 'video' : 'phone', 16)} Accept
        </button>
      </div>
    </div>
  `;
}

/* ---------- Full-Screen Active Call Screen (LiveKit) ---------- */
export function ActiveCallScreen({ profile, call, onClose }) {
  const [status, setStatus] = useState(call.status || 'ringing');
  const [seconds, setSeconds] = useState(0);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(call.kind === 'video');
  const [facing, setFacing] = useState('user');
  const [remoteCount, setRemoteCount] = useState(0);
  const [connecting, setConnecting] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const roomRef = useRef(null);
  const remoteStageRef = useRef(null);
  const localPipRef = useRef(null);
  const audioSinkRef = useRef(null);
  const closedRef = useRef(false);
  const secondsRef = useRef(0);
  const statusRef = useRef(call.status || 'ringing');
  secondsRef.current = seconds;
  statusRef.current = status;

  const isVideo = call.kind === 'video';
  const displayName = call.role === 'caller' ? (call.calleeName || 'Friend') : (call.callerName || 'Friend');
  const displayPhoto = call.role === 'caller' ? call.calleePhoto : call.callerPhoto;

  const endLocally = () => {
    if (closedRef.current) return;
    closedRef.current = true;
    const room = roomRef.current;
    roomRef.current = null;
    if (room) {
      try {
        room.localParticipant.tracks?.forEach?.((pub) => pub.track?.stop?.());
        room.disconnect();
      } catch {}
    }
    onClose();
  };

  const hangup = async (forcedStatus) => {
    if (closedRef.current) return;
    const finalStatus = forcedStatus || (statusRef.current === 'accepted' ? 'ended' : 'missed');
    const dur = finalStatus === 'ended' ? secondsRef.current : 0;
    try {
      const snap = await getDoc(doc(db, 'calls', call.id));
      if (snap.exists() && !['rejected', 'ended', 'missed'].includes(snap.data().status)) {
        await updateDoc(doc(db, 'calls', call.id), {
          status: finalStatus,
          duration: dur,
          endedAt: serverTimestamp(),
          endedBy: profile.uid,
          updatedAt: serverTimestamp(),
        });
        await postCallBubble(profile, call, finalStatus, dur);
      }
    } catch {}
    endLocally();
  };

  // Watch Firestore call doc for remote reject/accept/end
  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'calls', call.id), (snap) => {
      if (!snap.exists()) { endLocally(); return; }
      const d = snap.data();
      setStatus(d.status);
      if (['rejected', 'ended', 'missed'].includes(d.status)) {
        if (d.status === 'rejected') toast(`${displayName} declined the call.`);
        endLocally();
      }
    }, () => {});
    return unsub;
  }, [call.id]);

  // 35s missed-call auto-timeout for caller
  useEffect(() => {
    if (call.role !== 'caller' || status !== 'ringing') return;
    const timer = setTimeout(() => {
      if (statusRef.current === 'ringing') {
        toast('No answer.');
        hangup('missed');
      }
    }, 35000);
    return () => clearTimeout(timer);
  }, [call.role, status]);

  // Live call timer
  useEffect(() => {
    if (status !== 'accepted') return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [status]);

  // Connect to LiveKit room
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/livekit/token', {
          method: 'POST',
          body: JSON.stringify({
            chatId: call.chatId,
            callId: call.id,
            kind: call.kind,
            participantName: profile.name,
          }),
        });
        if (cancelled) return;
        const { Room, RoomEvent, Track } = await loadLiveKit();
        if (cancelled) return;

        const room = new Room({ adaptiveStream: true, dynacast: true });
        roomRef.current = room;

        const attachRemoteTrack = (track, participant) => {
          if (track.kind === Track.Kind.Audio) {
            const el = track.attach();
            el.autoplay = true;
            el.dataset.trackId = track.sid || '';
            audioSinkRef.current?.appendChild(el);
            return;
          }
          if (track.kind === Track.Kind.Video && remoteStageRef.current) {
            const id = `tile-${participant.identity}`;
            let tile = remoteStageRef.current.querySelector(`[data-tile="${id}"]`);
            if (!tile) {
              tile = document.createElement('div');
              tile.className = 'call-tile';
              tile.dataset.tile = id;
              const label = document.createElement('span');
              label.className = 'call-tile-label';
              label.textContent = participant.name || 'Participant';
              tile.appendChild(label);
              remoteStageRef.current.appendChild(tile);
            }
            const videoEl = track.attach();
            videoEl.autoplay = true;
            videoEl.playsInline = true;
            videoEl.dataset.trackId = track.sid || '';
            tile.insertBefore(videoEl, tile.firstChild);
          }
        };

        const detachTrack = (track) => {
          track.detach().forEach((el) => el.remove());
        };

        const updateCount = () => {
          setRemoteCount(room.remoteParticipants.size);
        };

        room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
          attachRemoteTrack(track, participant);
        });
        room.on(RoomEvent.TrackUnsubscribed, (track) => detachTrack(track));
        room.on(RoomEvent.ParticipantConnected, () => updateCount());
        room.on(RoomEvent.ParticipantDisconnected, (participant) => {
          updateCount();
          const tile = remoteStageRef.current?.querySelector(`[data-tile="tile-${participant.identity}"]`);
          tile?.remove();
          if (call.chatType !== 'group' && room.remoteParticipants.size === 0 && statusRef.current === 'accepted') {
            hangup('ended');
          }
        });
        room.on(RoomEvent.Disconnected, () => {
          if (!closedRef.current) endLocally();
        });

        await room.connect(res.url, res.token);
        if (cancelled) { room.disconnect(); return; }

        await room.localParticipant.setMicrophoneEnabled(true);
        if (isVideo) {
          await room.localParticipant.setCameraEnabled(true);
          room.localParticipant.videoTrackPublications.forEach((pub) => {
            if (pub.track && localPipRef.current) {
              localPipRef.current.innerHTML = '';
              const v = pub.track.attach();
              v.muted = true;
              v.playsInline = true;
              localPipRef.current.appendChild(v);
            }
          });
        }
        updateCount();
        setConnecting(false);
      } catch (e) {
        if (!cancelled) {
          setConnecting(false);
          setErrorMsg(e.message || 'Could not connect call.');
        }
      }
    })();

    return () => {
      cancelled = true;
      if (roomRef.current) {
        try { roomRef.current.disconnect(); } catch {}
        roomRef.current = null;
      }
    };
  }, [call.id]);

  const toggleMic = async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !micOn;
    try {
      await room.localParticipant.setMicrophoneEnabled(next);
      setMicOn(next);
    } catch (e) {
      toast(e.message || 'Could not toggle microphone.', true);
    }
  };

  const toggleCam = async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !camOn;
    try {
      await room.localParticipant.setCameraEnabled(next);
      setCamOn(next);
      if (next && localPipRef.current) {
        localPipRef.current.innerHTML = '';
        room.localParticipant.videoTrackPublications.forEach((pub) => {
          if (pub.track) {
            const v = pub.track.attach();
            v.muted = true;
            v.playsInline = true;
            localPipRef.current.appendChild(v);
          }
        });
      }
    } catch (e) {
      toast(e.message || 'Could not toggle camera.', true);
    }
  };

  const flipCamera = async () => {
    const room = roomRef.current;
    if (!room || !camOn) return;
    const nextFacing = facing === 'user' ? 'environment' : 'user';
    try {
      const pub = [...room.localParticipant.videoTrackPublications.values()][0];
      if (pub?.track?.restartTrack) {
        await pub.track.restartTrack({ facingMode: nextFacing });
        setFacing(nextFacing);
      }
    } catch (e) {
      toast('Could not switch camera on this device.', true);
    }
  };

  const subtitle = errorMsg
    ? errorMsg
    : connecting
      ? 'Connecting…'
      : status === 'ringing'
        ? 'Ringing…'
        : `${formatDuration(seconds)}${remoteCount > 0 ? '' : ' · Waiting for participant'}`;

  return html`
    <div class="call-screen">
      <div class="call-top">
        <div>
          <div style="font-size:18px;font-weight:700">${displayName}</div>
          <div class="num" style="font-size:13px;opacity:0.8;margin-top:2px">${subtitle}</div>
        </div>
        <span style="font-size:12.5px;opacity:0.75">${isVideo ? 'Video call' : 'Voice call'}</span>
      </div>

      <div class="call-stage">
        <div ref=${remoteStageRef} class="call-grid" style=${{ display: isVideo && remoteCount > 0 ? 'grid' : 'none' }}></div>
        <div ref=${audioSinkRef} style="display:none"></div>

        ${(!isVideo || remoteCount === 0) && html`
          <div class="col" style="align-items:center;gap:18px;text-align:center">
            <div class=${status === 'ringing' || !isVideo ? 'audio-pulse-ring' : ''}>
              <${Avatar} name=${displayName} photo=${displayPhoto} size=${112} />
            </div>
            <div>
              <div style="font-size:22px;font-weight:700">${displayName}</div>
              <div class="num" style="color:#8696a0;margin-top:6px;font-size:14px">${subtitle}</div>
            </div>
          </div>
        `}

        ${isVideo && camOn && html`<div ref=${localPipRef} class="call-pip"></div>`}
      </div>

      <div class="call-controls">
        <button type="button" class=${'call-ctrl-btn' + (!micOn ? ' off' : '')}
          onClick=${toggleMic} aria-label=${micOn ? 'Mute microphone' : 'Unmute microphone'}>
          ${Icon(micOn ? 'mic' : 'micOff', 22)}
        </button>

        ${isVideo && html`
          <button type="button" class=${'call-ctrl-btn' + (!camOn ? ' off' : '')}
            onClick=${toggleCam} aria-label=${camOn ? 'Turn camera off' : 'Turn camera on'}>
            ${Icon(camOn ? 'video' : 'videoOff', 22)}
          </button>
          <button type="button" class="call-ctrl-btn"
            onClick=${flipCamera} aria-label="Switch camera">
            ${Icon('flipCam', 22)}
          </button>
        `}

        <button type="button" class="call-ctrl-btn end"
          onClick=${() => hangup()} aria-label="End call">
          ${Icon('phoneOff', 24)}
        </button>
      </div>
    </div>
  `;
}

/* ---------- Calls History Tab ---------- */
export function CallsView({ profile, onActiveCall }) {
  const [logs, setLogs] = useState(null);

  useEffect(() => {
    const q = query(
      collection(db, 'calls'),
      where('memberUids', 'array-contains', profile.uid),
      orderBy('createdAt', 'desc'),
      limit(40)
    );
    return onSnapshot(q, (snap) => {
      setLogs(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    }, (e) => {
      toast(errText(e), true);
      setLogs([]);
    });
  }, [profile.uid]);

  const callBack = async (log) => {
    try {
      const chatSnap = await getDoc(doc(db, 'chats', log.chatId));
      if (!chatSnap.exists()) {
        toast('Original chat is no longer available.', true);
        return;
      }
      const chat = { id: chatSnap.id, ...chatSnap.data() };
      const otherUid = chat.type === 'group' ? '' : (log.callerUid === profile.uid ? log.calleeUid : log.callerUid);
      const otherUser = otherUid ? {
        uid: otherUid,
        name: log.callerUid === profile.uid ? log.calleeName : log.callerName,
        photo: log.callerUid === profile.uid ? log.calleePhoto : log.callerPhoto,
      } : null;
      await initiateCall({ profile, chat, callee: otherUser, kind: log.kind, onActiveCall });
    } catch (e) {
      toast(errText(e), true);
    }
  };

  const removeLog = async (log) => {
    const ok = await showDialog({
      title: 'Delete call log?',
      message: 'Remove this entry from call history.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteDoc(doc(db, 'calls', log.id));
    } catch (e) {
      toast(errText(e), true);
    }
  };

  return html`
    <div class="page-scroll">
      <div class="page-inner">
        <div class="page-head">
          <h1>Calls</h1>
        </div>

        <div class="panel">
          ${logs === null ? html`<${Skeleton} lines=${5} />` : logs.length === 0 ? html`
            <div class="empty-state">
              <div class="empty-icon">${Icon('phone', 24)}</div>
              <h3>No calls yet</h3>
              <p>Start a voice or video call from any chat to see your history here.</p>
            </div>
          ` : logs.map((c) => {
            const outgoing = c.callerUid === profile.uid;
            const missed = !outgoing && (c.status === 'missed' || c.status === 'rejected');
            const name = c.chatType === 'group'
              ? (c.chatName || 'Group call')
              : (outgoing ? (c.calleeName || 'Friend') : (c.callerName || 'Friend'));
            const photo = c.chatType === 'group'
              ? ''
              : (outgoing ? c.calleePhoto : c.callerPhoto);
            return html`
              <div class="call-row" key=${c.id}>
                <${Avatar} name=${name} photo=${photo} size=${44} />
                <div class="sp">
                  <div class="ell" style=${{ fontWeight: 600, color: missed ? 'var(--danger)' : 'var(--tx)' }}>
                    ${name}
                  </div>
                  <div class="row mut" style="gap:5px;font-size:12.5px">
                    <span style=${{ color: missed ? 'var(--danger)' : 'var(--accent)', display: 'inline-flex' }}>
                      ${Icon(outgoing ? 'outArrow' : 'inArrow', 13)}
                    </span>
                    <span>${outgoing ? 'Outgoing' : (missed ? 'Missed' : 'Incoming')}</span>
                    <span>·</span>
                    <span>${formatAgo(c.createdAt)}</span>
                    ${c.duration > 0 && html`<span>· ${formatDuration(c.duration)}</span>`}
                  </div>
                </div>
                <button class="icon-btn" onClick=${() => callBack(c)} title="Call back" aria-label="Call back">
                  ${Icon(c.kind === 'video' ? 'video' : 'phone', 19)}
                </button>
                <button class="icon-btn sm" onClick=${() => removeLog(c)} title="Delete log" aria-label="Delete log">
                  ${Icon('trash', 16)}
                </button>
              </div>
            `;
          })}
        </div>
      </div>
    </div>
  `;
}
