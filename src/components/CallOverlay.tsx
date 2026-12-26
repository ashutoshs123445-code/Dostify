import React, { useEffect, useRef, useState } from 'react';
import {
  Check, Copy, Mic, MicOff, MonitorUp, Phone, PhoneOff,
  RefreshCw, Video, VideoOff,
} from 'lucide-react';
import type { ActiveCallSession } from '../lib/types';
import { formatDuration } from '../lib/webrtc';

interface CallOverlayProps {
  call: ActiveCallSession;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  connectionState: string;
  notice: string;
  seconds: number;
  inviteUrl: string;
  onToggleMic: (enabled: boolean) => void;
  onToggleCam: (enabled: boolean) => void;
  onFlipCam: () => void;
  onToggleScreen: (enable: boolean) => Promise<boolean>;
  onHangup: () => void;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({
  call,
  localStream,
  remoteStream,
  connectionState,
  notice,
  seconds,
  inviteUrl,
  onToggleMic,
  onToggleCam,
  onFlipCam,
  onToggleScreen,
  onHangup,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(call.kind === 'video');
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);

  const hasRemoteVideo = Boolean(remoteStream && remoteStream.getVideoTracks().length > 0);
  const hasLocalVideo = Boolean(localStream && localStream.getVideoTracks().length > 0 && camOn);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream || null;
    }
  }, [localStream, camOn]);

  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream || null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream || null;
      remoteAudioRef.current.play().catch(() => {});
    }
  }, [remoteStream]);

  const handleMic = () => {
    const next = !micOn;
    setMicOn(next);
    onToggleMic(next);
  };

  const handleCam = () => {
    const next = !camOn;
    setCamOn(next);
    onToggleCam(next);
  };

  const handleScreen = async () => {
    const next = !sharing;
    const ok = await onToggleScreen(next);
    setSharing(ok);
  };

  const copyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const subtitle = (() => {
    if (call.phase === 'connected' || connectionState === 'connected') {
      return formatDuration(seconds);
    }
    if (call.phase === 'connecting' || connectionState === 'connecting') {
      return 'Connecting…';
    }
    if (connectionState === 'disconnected' || connectionState === 'failed') {
      return 'Reconnecting…';
    }
    return call.role === 'caller' ? 'Ringing…' : 'Joining call…';
  })();

  const initial = (call.peerName.trim()[0] || 'D').toUpperCase();

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#0b141a] text-white">
      <audio ref={remoteAudioRef} autoPlay playsInline />

      {/* Top Call Bar */}
      <div className="z-10 flex items-center justify-between gap-3 bg-gradient-to-b from-black/70 to-transparent px-5 py-4">
        <div className="min-w-0">
          <div className="truncate text-lg font-bold tracking-tight">{call.peerName}</div>
          <div className="mt-0.5 text-xs font-medium text-[#9bb0bc] tabular-nums">
            {call.kind === 'video' ? 'HD Video Call' : 'Voice Call'} · {subtitle}
          </div>
        </div>

        <button
          type="button"
          onClick={copyInvite}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3.5 py-2 text-xs font-semibold text-white backdrop-blur transition hover:bg-white/20"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Link copied' : 'Invite link'}
        </button>
      </div>

      {/* Main Stage */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden px-4">
        {call.kind === 'video' && hasRemoteVideo ? (
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="h-full w-full rounded-2xl object-cover md:max-h-[78vh] md:max-w-[1100px]"
          />
        ) : (
          <div className="flex flex-col items-center text-center">
            <div
              className="flex h-32 w-32 items-center justify-center rounded-full text-5xl font-bold text-white shadow-2xl ring-4 ring-[#00a884]/35"
              style={{
                background: `linear-gradient(135deg, hsl(${call.hue} 58% 46%), hsl(${(call.hue + 28) % 360} 58% 34%))`,
              }}
            >
              {initial}
            </div>
            <div className="mt-5 text-2xl font-bold tracking-tight">{call.peerName}</div>
            <div className="mt-1.5 text-sm text-[#9bb0bc] tabular-nums">{subtitle}</div>
            {notice && (
              <div className="mt-4 max-w-sm rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                {notice}
              </div>
            )}
          </div>
        )}

        {/* Local Video PiP */}
        {call.kind === 'video' && (
          <div className="absolute right-5 bottom-5 h-40 w-28 overflow-hidden rounded-2xl border border-white/20 bg-[#1a262d] shadow-2xl md:h-48 md:w-36">
            {hasLocalVideo ? (
              <video
                ref={localVideoRef}
                autoPlay
                muted
                playsInline
                className="h-full w-full object-cover [transform:scaleX(-1)]"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center text-xs text-[#9bb0bc]">
                <VideoOff className="mb-1 h-5 w-5" />
                <span>Cam off</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="flex flex-wrap items-center justify-center gap-3.5 bg-gradient-to-t from-black/75 to-transparent px-4 py-6">
        <button
          type="button"
          onClick={handleMic}
          className={`flex h-13 w-13 items-center justify-center rounded-full transition ${
            micOn ? 'bg-white/15 hover:bg-white/25' : 'bg-white text-[#0b141a]'
          }`}
          aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'}
        >
          {micOn ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
        </button>

        {call.kind === 'video' && (
          <>
            <button
              type="button"
              onClick={handleCam}
              className={`flex h-13 w-13 items-center justify-center rounded-full transition ${
                camOn ? 'bg-white/15 hover:bg-white/25' : 'bg-white text-[#0b141a]'
              }`}
              aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
            >
              {camOn ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
            </button>
            <button
              type="button"
              onClick={onFlipCam}
              className="flex h-13 w-13 items-center justify-center rounded-full bg-white/15 transition hover:bg-white/25"
              aria-label="Switch camera"
            >
              <RefreshCw className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={handleScreen}
              className={`hidden h-13 w-13 items-center justify-center rounded-full transition sm:flex ${
                sharing ? 'bg-[#00a884] text-[#0b141a]' : 'bg-white/15 hover:bg-white/25'
              }`}
              aria-label={sharing ? 'Stop screen share' : 'Share screen'}
            >
              <MonitorUp className="h-5 w-5" />
            </button>
          </>
        )}

        <button
          type="button"
          onClick={onHangup}
          className="flex h-14 w-14 items-center justify-center rounded-full bg-[#d93848] text-white shadow-lg transition hover:bg-[#c52d3c]"
          aria-label="End call"
        >
          <PhoneOff className="h-6 w-6" />
        </button>
      </div>
    </div>
  );
};

interface IncomingCallCardProps {
  callerName: string;
  kind: 'audio' | 'video';
  onAccept: () => void;
  onDecline: () => void;
}

export const IncomingCallCard: React.FC<IncomingCallCardProps> = ({
  callerName,
  kind,
  onAccept,
  onDecline,
}) => {
  return (
    <div
      role="alertdialog"
      aria-label="Incoming call"
      className="fixed top-4 right-4 left-4 z-50 mx-auto max-w-sm rounded-2xl border border-[#2a3942] bg-[#111b21] p-4 text-white shadow-2xl md:left-auto"
    >
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#008069] to-[#00a884] text-lg font-bold">
          {(callerName.trim()[0] || 'D').toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-bold">{callerName}</div>
          <div className="text-xs text-[#8696a0]">
            Incoming {kind === 'video' ? 'video' : 'voice'} call
          </div>
        </div>
      </div>
      <div className="mt-4 flex gap-2.5">
        <button
          type="button"
          onClick={onDecline}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#d93848] py-2.5 text-sm font-semibold transition hover:bg-[#c52d3c]"
        >
          <PhoneOff className="h-4 w-4" /> Decline
        </button>
        <button
          type="button"
          onClick={onAccept}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#00a884] py-2.5 text-sm font-semibold text-[#0b141a] transition hover:bg-[#029c7a]"
        >
          {kind === 'video' ? <Video className="h-4 w-4" /> : <Phone className="h-4 w-4" />} Accept
        </button>
      </div>
    </div>
  );
};
