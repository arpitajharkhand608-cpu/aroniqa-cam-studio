import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Layers,
  RefreshCw,
  Share2,
  Smartphone,
  SplitSquareVertical,
  SwitchCamera,
  Unplug,
  Video,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import type { CompanionMode, CompanionPhoneStatus } from '../hooks/useCompanionPair';
import { buildPairUrl } from '../utils/pairLink';

interface PairPhoneModalProps {
  open: boolean;
  roomCode: string;
  wsConnected: boolean;
  phoneConnected: boolean;
  rtcState: 'idle' | 'connecting' | 'live' | 'reconnecting';
  usingRelayFallback?: boolean;
  mode: CompanionMode;
  phoneStatus: CompanionPhoneStatus;
  onClose: () => void;
  onChangeMode: (mode: CompanionMode) => void;
  onFlipPhone: () => void;
  onDisconnect: () => void;
  onToast: (msg: string) => void;
}

export const PairPhoneModal: React.FC<PairPhoneModalProps> = ({
  open,
  roomCode,
  wsConnected,
  phoneConnected,
  rtcState,
  usingRelayFallback = false,
  mode,
  phoneStatus,
  onClose,
  onChangeMode,
  onFlipPhone,
  onDisconnect,
  onToast,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const pairUrl = roomCode ? buildPairUrl(roomCode) : '';
  const isPrivateDevPreview =
    typeof window !== 'undefined' && window.location.hostname.startsWith('ais-dev-');

  useEffect(() => {
    if (!open || !pairUrl) return;
    let cancelled = false;
    QRCode.toDataURL(pairUrl, {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#070709',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, pairUrl]);

  if (!open) return null;

  const handleCopy = () => {
    if (!pairUrl) return;
    navigator.clipboard
      ?.writeText(pairUrl)
      .then(() => {
        setCopied(true);
        onToast('Phone link copied');
        window.setTimeout(() => setCopied(false), 1800);
      })
      .catch(() => {
        onToast('Copy failed — use the 6-letter code manually');
      });
  };

  const handleShare = () => {
    if (!pairUrl) return;
    if (navigator.share) {
      void navigator
        .share({
          title: 'Aroniqa Cam Connect',
          text: `Open in Phone Chrome to connect (${roomCode}):`,
          url: pairUrl,
        })
        .catch(() => {});
      return;
    }
    handleCopy();
  };

  const step1Done = wsConnected && Boolean(roomCode);
  const step2Done = phoneConnected;
  const step3Done = phoneConnected && rtcState === 'live';

  const steps = [
    { label: '1. Ready', done: step1Done, active: !step1Done },
    { label: '2. Phone Joined', done: step2Done, active: step1Done && !step2Done },
    { label: '3. Camera Live', done: step3Done, active: step2Done && !step3Done },
  ];

  const modes: Array<{
    key: CompanionMode;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'dual-pip',
      title: '1. Cam-in-Cam PiP (Laptop Save)',
      subtitle: 'Mobile Camera full screen + Laptop webcam corner · Save on Laptop',
      icon: <Layers className="h-4 w-4 shrink-0" />,
    },
    {
      key: 'phone-cam',
      title: '2. Mobile Camera Only (Laptop Save)',
      subtitle: 'Use Mobile Camera instead of Laptop webcam · Save & Edit on Laptop',
      icon: <Video className="h-4 w-4 shrink-0" />,
    },
    {
      key: 'dual-split',
      title: '3. Dual-Cam 50/50 Split (Laptop Save)',
      subtitle: 'Mobile + Laptop webcam side-by-side in 1 Reel',
      icon: <SplitSquareVertical className="h-4 w-4 shrink-0" />,
    },
    {
      key: 'remote',
      title: '4. Studio Remote (True 4K on Phone)',
      subtitle: '100% raw sensor 4K records & saves directly inside Phone',
      icon: <Smartphone className="h-4 w-4 shrink-0" />,
    },
  ];

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/75 md:items-center md:p-5"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-t-3xl border border-white/10 bg-[#131317] px-5 pt-4 pb-5 md:rounded-2xl md:p-5"
      >
        {/* Clean Header + 1-Line Live Status */}
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-white">
              Scan &amp; Connect Mobile
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-white/65">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  step3Done
                    ? usingRelayFallback
                      ? 'bg-amber-400'
                      : 'bg-[#c8ff2e]'
                    : wsConnected
                      ? 'animate-pulse bg-[#c8ff2e]'
                      : 'bg-white/40'
                }`}
              />
              {phoneConnected
                ? rtcState === 'live'
                  ? usingRelayFallback
                    ? `Relay Active · Use same Wi-Fi/USB or Phone 4K for HD`
                    : `Connected · ${phoneStatus.facing === 'user' ? 'Front' : 'Rear'} HD WebRTC live`
                  : 'Phone joined! Tap Allow Camera on your phone...'
                : wsConnected
                  ? 'Google Lens se QR scan karein — Cam-in-Cam auto-connect hoga'
                  : 'Starting pairing room...'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close phone pairing"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Compact Untruncated 3-Step Strip */}
        <div
          aria-label="Pairing connection progress"
          className="mb-3.5 flex items-center justify-between gap-1.5 rounded-xl border border-white/10 bg-black/35 px-3 py-2 text-[11px] font-semibold"
        >
          {steps.map((s) => (
            <div
              key={s.label}
              className={`flex items-center gap-1.5 whitespace-nowrap ${
                s.done ? 'text-[#c8ff2e]' : s.active ? 'text-white' : 'text-white/45'
              }`}
            >
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                  s.done
                    ? 'bg-[#c8ff2e] text-black'
                    : s.active
                      ? 'bg-white/20 text-white'
                      : 'bg-white/10 text-white/40'
                }`}
              >
                {s.done ? (
                  <Check className="h-2.5 w-2.5 stroke-[3]" />
                ) : (
                  <span className={`h-1.5 w-1.5 rounded-full ${s.active ? 'animate-pulse bg-[#c8ff2e]' : 'bg-white/40'}`} />
                )}
              </span>
              <span>{s.label}</span>
            </div>
          ))}
        </div>

        {/* Clean Paytm-Style QR + Code Card */}
        <div className="mb-3.5 flex flex-col items-center gap-4 rounded-2xl border border-white/10 bg-black/40 p-3.5 sm:flex-row sm:items-center">
          <div className="flex h-[142px] w-[142px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white p-1.5">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="Scan with phone camera" className="h-full w-full" />
            ) : (
              <RefreshCw className="h-5 w-5 animate-spin text-black/60" />
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col items-center text-center sm:items-start sm:text-left">
            <span className="text-[11px] font-medium text-white/55">Pairing Code</span>
            <div className="mt-0.5 font-mono-num text-2xl font-extrabold tracking-[0.22em] text-[#c8ff2e]">
              {roomCode || '------'}
            </div>
            <p className="mt-1 text-[11px] leading-snug text-white/70">
              {phoneConnected
                ? 'Phone live hai! Switch Front/Back camera aur record karein.'
                : 'Google Lens ya Phone Aroniqa Cam ("Scan Laptop QR") se scan karein — seedha auto-connect hoga.'}
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                disabled={!pairUrl}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-45 whitespace-nowrap"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[#c8ff2e]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy Link'}
              </button>

              {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                <button
                  type="button"
                  onClick={handleShare}
                  disabled={!pairUrl}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-45 whitespace-nowrap"
                >
                  <Share2 className="h-3.5 w-3.5 text-[#c8ff2e]" />
                  Send to Phone
                </button>
              )}

              {phoneConnected && (
                <button
                  type="button"
                  onClick={onFlipPhone}
                  disabled={phoneStatus.recording}
                  className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[#c8ff2e]/45 bg-[#c8ff2e]/12 px-3 text-xs font-semibold text-[#c8ff2e] hover:bg-[#c8ff2e]/20 disabled:opacity-45 whitespace-nowrap"
                >
                  <SwitchCamera className="h-3.5 w-3.5" />
                  Flip ({phoneStatus.facing === 'user' ? 'Front' : 'Rear'})
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Simple Mode Selector */}
        <div className="space-y-1.5">
          {modes.map((m) => {
            const selected = mode === m.key;
            return (
              <button
                key={m.key}
                type="button"
                onClick={() => onChangeMode(m.key)}
                className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                  selected
                    ? 'border-[#c8ff2e] bg-[#c8ff2e]/10 text-white'
                    : 'border-white/10 bg-black/25 text-white/80 hover:border-white/25'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className={selected ? 'text-[#c8ff2e]' : 'text-white/55'}>{m.icon}</span>
                  <div className="min-w-0">
                    <div className={`text-xs font-bold ${selected ? 'text-[#c8ff2e]' : 'text-white'}`}>
                      {m.title}
                    </div>
                    <div className="text-[11px] leading-snug text-white/55 truncate">{m.subtitle}</div>
                  </div>
                </div>
                {selected && <Check className="h-4 w-4 shrink-0 text-[#c8ff2e]" />}
              </button>
            );
          })}
        </div>

        {isPrivateDevPreview && !phoneConnected && (
          <p className="mt-3 text-center text-[11px] text-white/55">
            Tip: Google Lens me login maange to AI Studio <span className="font-semibold text-white/80">Share</span> link se kholein, ya <span className="font-semibold text-white/80">Copy Link</span> karke Phone Chrome me paste karein.
          </p>
        )}

        {/* Footer Actions */}
        <div className="mt-3.5 flex items-center justify-between gap-3 border-t border-white/10 pt-3">
          <button
            type="button"
            onClick={() => {
              onDisconnect();
              onClose();
            }}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#ff2d55]/40 bg-[#ff2d55]/10 px-3.5 text-xs font-semibold text-[#ff8aa0] hover:bg-[#ff2d55]/20"
          >
            <Unplug className="h-3.5 w-3.5" />
            Disconnect Pair
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-white px-4 text-xs font-bold text-black hover:bg-white/90"
          >
            <Video className="h-3.5 w-3.5" />
            {phoneConnected ? 'Back to Studio' : 'Wait in Studio'}
          </button>
        </div>
      </div>
    </div>
  );
};
