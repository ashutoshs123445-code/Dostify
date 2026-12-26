import {
  ConnectionState,
  createLocalTracks,
  Room,
  RoomEvent,
  Track,
  type LocalTrack,
  type LocalVideoTrack,
} from 'livekit-client';
import type { CallKind, RtcConfigResponse } from './types';

export function buildWsUrl(wsPath = '/ws/rtc'): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${wsPath}`;
}

export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export async function fetchRtcConfig(): Promise<RtcConfigResponse> {
  try {
    const resp = await fetch('/api/rtc/config');
    if (!resp.ok) throw new Error('rtc config failed');
    return (await resp.json()) as RtcConfigResponse;
  } catch {
    return {
      ok: true,
      wsPath: '/ws/rtc',
      iceServers: [
        { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
      ],
      turnConfigured: false,
      livekitConfigured: false,
      livekitUrl: null,
    };
  }
}

export async function requestLiveKitToken(params: {
  roomName: string;
  identity: string;
  participantName: string;
  kind: CallKind;
}): Promise<{ ok: boolean; token?: string; url?: string; error?: string }> {
  const resp = await fetch('/api/livekit/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    url?: string;
    error?: string;
  };
  if (!resp.ok) {
    return { ok: false, error: data.error || 'LiveKit token unavailable.' };
  }
  return { ok: true, token: data.token, url: data.url };
}

/* Synthesized WhatsApp-like gentle ringtone via Web Audio API */
export function startRingtone(): () => void {
  let ctx: AudioContext | null = null;
  let stopped = false;
  let timerId: number | null = null;

  const playBurst = () => {
    if (stopped) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!ctx) ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});

      const now = ctx.currentTime;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(480, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.06, now + 0.08);
      gain.gain.setValueAtTime(0.06, now + 0.9);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.05);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 1.1);
      osc2.stop(now + 1.1);
    } catch {
      // Autoplay policies may block audio before first user gesture
    }
  };

  playBurst();
  timerId = window.setInterval(playBurst, 2600);

  return () => {
    stopped = true;
    if (timerId !== null) window.clearInterval(timerId);
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
    }
  };
}

export interface WebRTCEngineCallbacks {
  onSignal: (payload: Record<string, unknown>) => void;
  onLocalStream: (stream: MediaStream | null) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onConnectionState: (state: RTCPeerConnectionState) => void;
  onNotice?: (message: string) => void;
}

export class WebRTCCallEngine {
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private remoteStream: MediaStream | null = null;
  private iceServers: RTCIceServer[];
  private callbacks: WebRTCEngineCallbacks;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private facingMode: 'user' | 'environment' = 'user';
  private targetPeerId = '';
  private callId = '';

  constructor(iceServers: RTCIceServer[], callbacks: WebRTCEngineCallbacks) {
    this.iceServers = iceServers;
    this.callbacks = callbacks;
  }

  public async prepareMedia(kind: CallKind): Promise<MediaStream | null> {
    if (this.localStream) return this.localStream;

    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onNotice?.('Camera/microphone access requires HTTPS or localhost.');
      return null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: kind === 'video'
          ? { facingMode: this.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
          : false,
      });
      this.localStream = stream;
      this.callbacks.onLocalStream(stream);
      return stream;
    } catch {
      if (kind === 'video') {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          this.localStream = audioOnly;
          this.callbacks.onLocalStream(audioOnly);
          this.callbacks.onNotice?.('Camera unavailable — continuing with audio only.');
          return audioOnly;
        } catch {
          this.callbacks.onNotice?.('Microphone/camera permission blocked. Allow access to speak.');
          return null;
        }
      }
      this.callbacks.onNotice?.('Microphone permission blocked. Allow access to speak.');
      return null;
    }
  }

  private ensurePeerConnection(targetPeerId: string, callId: string): RTCPeerConnection {
    this.targetPeerId = targetPeerId;
    this.callId = callId;
    if (this.pc) return this.pc;

    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 6,
    });
    this.pc = pc;
    this.remoteStream = new MediaStream();

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.ontrack = (event) => {
      if (!this.remoteStream) this.remoteStream = new MediaStream();
      if (event.streams && event.streams[0]) {
        for (const track of event.streams[0].getTracks()) {
          if (!this.remoteStream.getTracks().some((t) => t.id === track.id)) {
            this.remoteStream.addTrack(track);
          }
        }
      } else {
        this.remoteStream.addTrack(event.track);
      }
      this.callbacks.onRemoteStream(new MediaStream(this.remoteStream.getTracks()));
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.callbacks.onSignal({
          type: 'rtc-ice',
          to: this.targetPeerId,
          callId: this.callId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      this.callbacks.onConnectionState(pc.connectionState);
    };

    return pc;
  }

  public async createOffer(targetPeerId: string, callId: string, kind: CallKind): Promise<void> {
    await this.prepareMedia(kind);
    const pc = this.ensurePeerConnection(targetPeerId, callId);
    const offer = await pc.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: kind === 'video',
    });
    await pc.setLocalDescription(offer);
    this.callbacks.onSignal({
      type: 'rtc-offer',
      to: targetPeerId,
      callId,
      kind,
      sdp: offer,
    });
  }

  public async handleOffer(
    fromPeerId: string,
    callId: string,
    kind: CallKind,
    sdp: RTCSessionDescriptionInit,
  ): Promise<void> {
    await this.prepareMedia(kind);
    const pc = this.ensurePeerConnection(fromPeerId, callId);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushCandidates();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    this.callbacks.onSignal({
      type: 'rtc-answer',
      to: fromPeerId,
      callId,
      sdp: answer,
    });
  }

  public async handleAnswer(sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(sdp));
    await this.flushCandidates();
  }

  public async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch {
      // Ignore stale ICE candidates from renegotiation
    }
  }

  private async flushCandidates(): Promise<void> {
    if (!this.pc) return;
    const queue = this.pendingCandidates.splice(0, this.pendingCandidates.length);
    for (const c of queue) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(c));
      } catch {
        // Ignore stale ICE candidate
      }
    }
  }

  public setMicEnabled(enabled: boolean): void {
    this.localStream?.getAudioTracks().forEach((track) => {
      track.enabled = enabled;
    });
  }

  public setCameraEnabled(enabled: boolean): void {
    this.localStream?.getVideoTracks().forEach((track) => {
      track.enabled = enabled;
    });
  }

  public async flipCamera(): Promise<boolean> {
    if (!navigator.mediaDevices?.getUserMedia || !this.localStream) return false;
    const nextFacing = this.facingMode === 'user' ? 'environment' : 'user';
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: nextFacing } },
        audio: false,
      });
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return false;

      const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);

      this.localStream.getVideoTracks().forEach((old) => {
        old.stop();
        this.localStream?.removeTrack(old);
      });
      this.localStream.addTrack(newTrack);
      this.facingMode = nextFacing;
      this.callbacks.onLocalStream(new MediaStream(this.localStream.getTracks()));
      return true;
    } catch {
      this.callbacks.onNotice?.('Could not switch camera on this device.');
      return false;
    }
  }

  public async toggleScreenShare(enable: boolean): Promise<boolean> {
    if (!navigator.mediaDevices?.getDisplayMedia || !this.pc) return false;
    const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) {
      this.callbacks.onNotice?.('Screen share is available during video calls.');
      return false;
    }

    if (enable) {
      try {
        const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
        const screenTrack = display.getVideoTracks()[0];
        if (!screenTrack) return false;
        this.screenStream = display;
        await sender.replaceTrack(screenTrack);
        screenTrack.onended = () => {
          this.toggleScreenShare(false).catch(() => {});
        };
        return true;
      } catch {
        return false;
      }
    }

    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    const camTrack = this.localStream?.getVideoTracks()[0];
    if (camTrack) {
      await sender.replaceTrack(camTrack);
    }
    return false;
  }

  public destroy(): void {
    this.pendingCandidates = [];
    if (this.screenStream) {
      this.screenStream.getTracks().forEach((t) => t.stop());
      this.screenStream = null;
    }
    if (this.localStream) {
      this.localStream.getTracks().forEach((t) => t.stop());
      this.localStream = null;
    }
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.remoteStream = null;
    this.callbacks.onLocalStream(null);
    this.callbacks.onRemoteStream(null);
  }
}

export interface LiveKitEngineCallbacks {
  onLocalStream: (stream: MediaStream | null) => void;
  onRemoteStream: (stream: MediaStream | null) => void;
  onConnectionState: (state: RTCPeerConnectionState) => void;
  onNotice?: (message: string) => void;
}

export class LiveKitCallEngine {
  private room: Room | null = null;
  private remoteStream = new MediaStream();
  private localStream = new MediaStream();
  private facingMode: 'user' | 'environment' = 'user';
  private callbacks: LiveKitEngineCallbacks;
  private disposed = false;
  private trackOpChain: Promise<unknown> = Promise.resolve();

  constructor(callbacks: LiveKitEngineCallbacks) {
    this.callbacks = callbacks;
  }

  private emitLocal(): void {
    if (this.disposed) return;
    const tracks = this.localStream.getTracks();
    this.callbacks.onLocalStream(tracks.length > 0 ? new MediaStream(tracks) : null);
  }

  private emitRemote(): void {
    if (this.disposed) return;
    const tracks = this.remoteStream.getTracks();
    this.callbacks.onRemoteStream(tracks.length > 0 ? new MediaStream(tracks) : null);
  }

  private isConnected(): boolean {
    return !this.disposed && this.room !== null && this.room.state === ConnectionState.Connected;
  }

  private enqueueTrackOp<T>(fn: () => Promise<T>): Promise<T | undefined> {
    const next = this.trackOpChain.then(
      () => (this.disposed ? undefined : fn()),
      () => (this.disposed ? undefined : fn()),
    );
    this.trackOpChain = next.catch(() => {});
    return next;
  }

  public async connect(params: {
    url: string;
    token: string;
    kind: CallKind;
  }): Promise<void> {
    this.disposed = false;
    this.callbacks.onConnectionState('connecting');

    // Acquire camera/mic before connecting so slow permission prompts never stall mid-publish.
    let preAcquiredTracks: LocalTrack[] = [];
    try {
      preAcquiredTracks = await createLocalTracks({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: params.kind === 'video' ? { facingMode: this.facingMode } : false,
      });
    } catch {
      if (params.kind === 'video') {
        try {
          preAcquiredTracks = await createLocalTracks({ audio: true, video: false });
          this.callbacks.onNotice?.('Camera unavailable — continuing with audio only.');
        } catch {
          this.callbacks.onNotice?.('Microphone permission blocked. Allow access to speak.');
        }
      } else {
        this.callbacks.onNotice?.('Microphone permission blocked. Allow access to speak.');
      }
    }

    if (this.disposed) {
      preAcquiredTracks.forEach((t) => t.stop());
      return;
    }

    // Show local camera preview immediately even while signaling connects.
    this.localStream = new MediaStream();
    for (const track of preAcquiredTracks) {
      if (track.kind === Track.Kind.Video && track.mediaStreamTrack) {
        this.localStream.addTrack(track.mediaStreamTrack);
      }
    }
    this.emitLocal();

    const room = new Room({ adaptiveStream: true, dynacast: true });
    this.room = room;

    room.on(RoomEvent.TrackSubscribed, (track) => {
      if (this.disposed) return;
      if (track.kind === Track.Kind.Audio || track.kind === Track.Kind.Video) {
        const mst = track.mediaStreamTrack;
        if (mst && !this.remoteStream.getTracks().some((t) => t.id === mst.id)) {
          this.remoteStream.addTrack(mst);
          this.emitRemote();
        }
      }
    });

    room.on(RoomEvent.TrackUnsubscribed, (track) => {
      if (this.disposed) return;
      const mst = track.mediaStreamTrack;
      if (mst) {
        this.remoteStream.getTracks().forEach((t) => {
          if (t.id === mst.id) this.remoteStream.removeTrack(t);
        });
        this.emitRemote();
      }
    });

    room.on(RoomEvent.ParticipantConnected, () => {
      if (!this.disposed) this.callbacks.onConnectionState('connected');
    });

    room.on(RoomEvent.Reconnecting, () => {
      if (!this.disposed) this.callbacks.onConnectionState('disconnected');
    });

    room.on(RoomEvent.Reconnected, () => {
      if (!this.disposed) this.callbacks.onConnectionState('connected');
    });

    room.on(RoomEvent.Disconnected, () => {
      if (!this.disposed) this.callbacks.onConnectionState('closed');
    });

    try {
      await room.connect(params.url, params.token);
    } catch (err) {
      preAcquiredTracks.forEach((t) => t.stop());
      if (this.room === room) this.room = null;
      throw err;
    }

    if (this.disposed || room.state !== ConnectionState.Connected) {
      preAcquiredTracks.forEach((t) => t.stop());
      await room.disconnect(true).catch(() => {});
      return;
    }

    // Publish tracks sequentially under the track queue so teardown never orphans a resolver.
    await this.enqueueTrackOp(async () => {
      for (const track of preAcquiredTracks) {
        if (!this.isConnected()) {
          track.stop();
          continue;
        }
        try {
          await room.localParticipant.publishTrack(track);
        } catch {
          track.stop();
        }
      }
    });

    if (!this.disposed && room.state === ConnectionState.Connected) {
      this.callbacks.onConnectionState('connected');
    }
  }

  public setMicEnabled(enabled: boolean): void {
    this.enqueueTrackOp(async () => {
      if (!this.isConnected() || !this.room) return;
      await this.room.localParticipant.setMicrophoneEnabled(enabled);
    }).catch(() => {});
  }

  public setCameraEnabled(enabled: boolean): void {
    this.enqueueTrackOp(async () => {
      if (!this.isConnected() || !this.room) return;
      await this.room.localParticipant.setCameraEnabled(enabled);
      if (!this.isConnected() || !this.room) return;
      this.localStream = new MediaStream();
      if (enabled) {
        this.room.localParticipant.videoTrackPublications.forEach((pub) => {
          const mst = pub.track?.mediaStreamTrack;
          if (mst) this.localStream.addTrack(mst);
        });
      }
      this.emitLocal();
    }).catch(() => {});
  }

  public async flipCamera(): Promise<boolean> {
    if (!this.isConnected() || !this.room) return false;
    const result = await this.enqueueTrackOp(async () => {
      if (!this.isConnected() || !this.room) return false;
      const nextFacing = this.facingMode === 'user' ? 'environment' : 'user';
      const pub = [...this.room.localParticipant.videoTrackPublications.values()][0];
      const videoTrack = pub?.track as LocalVideoTrack | undefined;
      if (!videoTrack?.restartTrack) return false;
      try {
        await videoTrack.restartTrack({ facingMode: nextFacing });
        this.facingMode = nextFacing;
        this.localStream = new MediaStream();
        if (videoTrack.mediaStreamTrack) this.localStream.addTrack(videoTrack.mediaStreamTrack);
        this.emitLocal();
        return true;
      } catch {
        this.callbacks.onNotice?.('Could not switch camera on this device.');
        return false;
      }
    });
    return Boolean(result);
  }

  public async toggleScreenShare(enable: boolean): Promise<boolean> {
    if (!this.isConnected() || !this.room) return false;
    const result = await this.enqueueTrackOp(async () => {
      if (!this.isConnected() || !this.room) return false;
      try {
        await this.room.localParticipant.setScreenShareEnabled(enable);
        return enable;
      } catch {
        return false;
      }
    });
    return Boolean(result);
  }

  public destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    const room = this.room;
    this.room = null;
    if (room) {
      room.removeAllListeners();
      // Let disconnect(true) stop local tracks and abort pending publish resolvers atomically.
      room.disconnect(true).catch(() => {});
    }
    this.localStream = new MediaStream();
    this.remoteStream = new MediaStream();
    this.callbacks.onLocalStream(null);
    this.callbacks.onRemoteStream(null);
  }
}
