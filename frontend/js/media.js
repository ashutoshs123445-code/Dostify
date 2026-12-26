/* ============================================================================
 * Dostify Media & Voice Engine
 * Backend-signed Cloudinary uploads with live XHR progress bar,
 * MediaRecorder voice note recording, custom inline audio player,
 * and full-screen photo lightbox viewer.
 * ========================================================================== */
import {
  html, useState, useEffect, useRef,
  apiFetch, formatBytes, formatDuration, Icon,
} from './config.js';

export function detectResourceType(file) {
  const mime = String(file?.type || '');
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/') || mime.startsWith('audio/')) return 'video'; // Cloudinary uses /video/upload for audio too
  return 'raw';
}

export async function uploadMediaFile(file, purpose = 'chat', onProgress) {
  if (!file) throw new Error('No file selected.');
  const resourceType = detectResourceType(file);
  const sig = await apiFetch('/api/media/signature', {
    method: 'POST',
    body: JSON.stringify({
      purpose,
      resourceType,
      fileSize: file.size || 0,
    }),
  });

  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    form.append('api_key', sig.apiKey);
    form.append('timestamp', String(sig.timestamp));
    form.append('signature', sig.signature);
    form.append('folder', sig.folder);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', sig.uploadUrl);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      let body = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && body.secure_url) {
        resolve({
          url: body.secure_url,
          publicId: body.public_id || '',
          bytes: body.bytes || file.size || 0,
          duration: Math.round(Number(body.duration) || 0),
          mime: file.type || '',
          fileName: file.name || 'file',
          resourceType,
        });
      } else {
        reject(new Error(body?.error?.message || `Upload failed (HTTP ${xhr.status}).`));
      }
    };
    xhr.onerror = () => reject(new Error('Upload network error. Check your connection.'));
    xhr.send(form);
  });
}

/* ---------- MediaRecorder Voice Note Recorder ---------- */
export function pickAudioMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

export function useVoiceRecorder() {
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const startMsRef = useRef(0);

  const cleanup = () => {
    clearInterval(timerRef.current);
    timerRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    recorderRef.current = null;
    chunksRef.current = [];
    setRecording(false);
    setElapsed(0);
  };

  useEffect(() => () => cleanup(), []);

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      throw new Error('Voice recording is not supported on this browser.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    streamRef.current = stream;
    chunksRef.current = [];

    const mimeType = pickAudioMimeType();
    const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    recorderRef.current = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    rec.start(250);
    startMsRef.current = Date.now();
    setRecording(true);
    setElapsed(0);
    timerRef.current = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startMsRef.current) / 1000));
    }, 300);
  };

  const stop = () =>
    new Promise((resolve) => {
      const rec = recorderRef.current;
      if (!rec) { cleanup(); resolve(null); return; }
      const duration = Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000));
      const mime = rec.mimeType || 'audio/webm';
      const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
      rec.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: mime });
        cleanup();
        if (blob.size < 200) { resolve(null); return; }
        resolve({
          file: new File([blob], `voice-${Date.now()}.${ext}`, { type: mime }),
          duration,
        });
      };
      try { rec.stop(); } catch { cleanup(); resolve(null); }
    });

  const cancel = () => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.onstop = null;
      try { rec.stop(); } catch {}
    }
    cleanup();
  };

  return { recording, elapsed, start, stop, cancel };
}

/* ---------- Custom Inline Voice Note Audio Player ---------- */
export function AudioPlayer({ src, durationHint = 0 }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [total, setTotal] = useState(durationHint || 0);
  const [rate, setRate] = useState(1);

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) a.pause();
    else a.play().catch(() => {});
  };

  const cycleSpeed = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  const onSeek = (e) => {
    const a = audioRef.current;
    if (!a || !total) return;
    const val = Number(e.target.value);
    a.currentTime = val;
    setCurrent(val);
  };

  return html`
    <div class="audio-player">
      <audio
        ref=${audioRef}
        src=${src}
        preload="metadata"
        onPlay=${() => setPlaying(true)}
        onPause=${() => setPlaying(false)}
        onEnded=${() => { setPlaying(false); setCurrent(0); }}
        onLoadedMetadata=${(e) => {
          const d = e.target.duration;
          if (Number.isFinite(d) && d > 0) setTotal(d);
        }}
        onTimeUpdate=${(e) => setCurrent(e.target.currentTime)}
      />
      <button type="button" class="audio-play-btn" onClick=${toggle}
        aria-label=${playing ? 'Pause voice message' : 'Play voice message'}>
        ${Icon(playing ? 'pause' : 'play', 16)}
      </button>
      <div class="audio-body">
        <input
          type="range"
          class="audio-range"
          min="0"
          max=${Math.max(1, total)}
          step="0.1"
          value=${current}
          onInput=${onSeek}
          aria-label="Seek voice message"
        />
        <div class="audio-meta">
          <span>${formatDuration(playing ? current : total)}</span>
          <button type="button" class="speed-btn" onClick=${cycleSpeed}>${rate}x</button>
        </div>
      </div>
    </div>
  `;
}

/* ---------- Full-Screen Photo Lightbox ---------- */
export function Lightbox({ url, caption, onClose }) {
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!url) return null;

  return html`
    <div class="lightbox" onClick=${onClose}>
      <div class="lightbox-top" onClick=${(e) => e.stopPropagation()}>
        <span class="sp ell" style="font-weight:600">${caption || 'Photo'}</span>
        <button class="icon-btn" style="color:#fff" onClick=${() => setZoomed((z) => !z)}
          aria-label="Toggle zoom">${Icon('zoom', 20)}</button>
        <a class="icon-btn" style="color:#fff" href=${url} download target="_blank" rel="noopener noreferrer"
          aria-label="Download photo">${Icon('download', 20)}</a>
        <button class="icon-btn" style="color:#fff" onClick=${onClose}
          aria-label="Close viewer">${Icon('x', 22)}</button>
      </div>
      <div class="lightbox-body" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <img
          src=${url}
          alt=${caption || 'Shared photo'}
          referrerPolicy="no-referrer"
          onClick=${() => setZoomed((z) => !z)}
          style=${{ transform: zoomed ? 'scale(1.85)' : 'scale(1)', cursor: zoomed ? 'zoom-out' : 'zoom-in' }}
        />
      </div>
    </div>
  `;
}

/* ---------- Document Attachment Card ---------- */
export function DocumentCard({ fileName, fileSize, url }) {
  const ext = String(fileName || 'FILE').split('.').pop().toUpperCase().slice(0, 4);
  return html`
    <div class="bubble-doc">
      <div class="doc-icon">${ext}</div>
      <div class="sp">
        <div class="ell" style="font-weight:600;font-size:13.5px">${fileName || 'Document'}</div>
        <div class="mut num" style="font-size:11.5px">${formatBytes(fileSize)}</div>
      </div>
      <a class="icon-btn sm" href=${url} target="_blank" rel="noopener noreferrer" download
        aria-label="Download file">
        ${Icon('download', 17)}
      </a>
    </div>
  `;
}
