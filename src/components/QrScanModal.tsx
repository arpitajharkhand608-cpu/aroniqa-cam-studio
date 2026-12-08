import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Loader2, QrCode, X, Zap, ZapOff } from 'lucide-react';
import { extractPairCode } from '../utils/pairLink';

interface QrScanModalProps {
  open: boolean;
  onClose: () => void;
  onScanned: (code: string) => void;
  onToast: (msg: string) => void;
}

interface BarcodeDetectorLike {
  detect: (source: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
}

export const QrScanModal: React.FC<QrScanModalProps> = ({
  open,
  onClose,
  onScanned,
  onToast,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const completedRef = useRef(false);

  const [starting, setStarting] = useState(true);
  const [camError, setCamError] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torch, setTorch] = useState(false);
  const [manualInput, setManualInput] = useState('');

  const stopScannerCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // noop
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorch(false);
    setTorchSupported(false);
  }, []);

  const acceptRawResult = useCallback(
    (rawValue: string): boolean => {
      if (completedRef.current) return true;
      const code = extractPairCode(rawValue);
      if (!code) return false;

      completedRef.current = true;
      stopScannerCamera();
      try {
        navigator.vibrate?.(45);
      } catch {
        // ignore vibration unsupported
      }
      onScanned(code);
      return true;
    },
    [onScanned, stopScannerCamera],
  );

  useEffect(() => {
    if (!open) {
      stopScannerCamera();
      completedRef.current = false;
      setCamError('');
      return;
    }

    let disposed = false;
    let pollTimer = 0;
    completedRef.current = false;
    setStarting(true);
    setCamError('');

    const openScannerStream = async () => {
      const constraints: MediaStreamConstraints = {
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      };
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err: unknown) {
        const name = (err as { name?: string })?.name;
        if (name === 'NotReadableError' || name === 'AbortError') {
          await new Promise((r) => setTimeout(r, 260));
          return await navigator.mediaDevices.getUserMedia(constraints);
        }
        throw err;
      }
    };

    const start = async () => {
      try {
        const stream = await openScannerStream();

        if (disposed) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        const caps = (track?.getCapabilities?.() || {}) as { torch?: boolean };
        setTorchSupported(Boolean(caps.torch));

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        setStarting(false);

        let nativeDetector: BarcodeDetectorLike | null = null;
        try {
          const BD = (window as unknown as {
            BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
          }).BarcodeDetector;
          if (BD) {
            nativeDetector = new BD({ formats: ['qr_code'] });
          }
        } catch {
          nativeDetector = null;
        }

        let scanning = false;
        pollTimer = window.setInterval(async () => {
          if (disposed || completedRef.current || scanning) return;
          const v = videoRef.current;
          if (!v || v.readyState < 2 || v.videoWidth < 16 || v.videoHeight < 16) return;

          scanning = true;
          try {
            const maxDim = 640;
            const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
            const w = Math.max(32, Math.round(v.videoWidth * scale));
            const h = Math.max(32, Math.round(v.videoHeight * scale));

            const canvas = canvasRef.current || document.createElement('canvas');
            canvasRef.current = canvas;
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) return;

            ctx.drawImage(v, 0, 0, w, h);

            if (nativeDetector) {
              try {
                const hits = await nativeDetector.detect(canvas);
                for (const hit of hits) {
                  if (hit.rawValue && acceptRawResult(hit.rawValue)) {
                    return;
                  }
                }
              } catch {
                nativeDetector = null;
              }
            }

            const imgData = ctx.getImageData(0, 0, w, h);
            const qr = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
            if (qr?.data) {
              if (!acceptRawResult(qr.data)) {
                onToast('Yeh Aroniqa Cam ka QR nahi hai — Laptop par dikh raha QR scan karein');
              }
            }
          } finally {
            scanning = false;
          }
        }, 140);
      } catch {
        if (!disposed) {
          setStarting(false);
          setCamError('Camera permission denied — allow Camera access or paste Laptop code below.');
        }
      }
    };

    void start();

    return () => {
      disposed = true;
      if (pollTimer) window.clearInterval(pollTimer);
      stopScannerCamera();
    };
  }, [acceptRawResult, onToast, open, stopScannerCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track || !torchSupported) return;
    const next = !torch;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorch(next);
    } catch {
      setTorch(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#070709] text-white">
      {/* Top Bar */}
      <div className="pt-safe flex items-center justify-between border-b border-white/10 bg-black/80 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/12 text-[#c8ff2e]">
            <QrCode className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-display text-sm font-bold text-white">Scan Laptop QR</h2>
            <p className="text-[11px] text-white/60">
              Scan hote hi automatic connect &amp; live ho jayega
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {torchSupported && (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              aria-label="Toggle flash"
              className={`flex h-10 w-10 items-center justify-center rounded-xl border transition-colors ${
                torch
                  ? 'border-[#c8ff2e] bg-[#c8ff2e] text-black'
                  : 'border-white/15 bg-black/50 text-white/85'
              }`}
            >
              {torch ? <Zap className="h-4 w-4" /> : <ZapOff className="h-4 w-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR scanner"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-black/50 text-white/85 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Live Scanner Viewfinder */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          className="h-full w-full object-cover"
        />

        {/* Paytm-style Framing Box */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
          <div className="relative h-64 w-64 rounded-3xl shadow-[0_0_0_9999px_rgba(7,7,9,0.58)] sm:h-72 sm:w-72">
            <span className="absolute -top-0.5 -left-0.5 h-8 w-8 rounded-tl-2xl border-t-4 border-l-4 border-[#c8ff2e]" />
            <span className="absolute -top-0.5 -right-0.5 h-8 w-8 rounded-tr-2xl border-t-4 border-r-4 border-[#c8ff2e]" />
            <span className="absolute -bottom-0.5 -left-0.5 h-8 w-8 rounded-bl-2xl border-b-4 border-l-4 border-[#c8ff2e]" />
            <span className="absolute -bottom-0.5 -right-0.5 h-8 w-8 rounded-br-2xl border-b-4 border-r-4 border-[#c8ff2e]" />
            <div className="absolute inset-x-4 top-1/2 h-0.5 -translate-y-1/2 animate-pulse bg-[#c8ff2e]/85 shadow-[0_0_12px_#c8ff2e]" />
          </div>
          <p className="mt-5 rounded-full bg-black/75 px-4 py-1.5 text-xs font-medium text-white/90">
            Laptop screen par dikh raha Aroniqa Cam QR box me rakhein
          </p>
        </div>

        {starting && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/75">
            <div className="flex items-center gap-2 rounded-2xl border border-white/15 bg-[#131317] px-4 py-3 text-xs font-semibold text-white">
              <Loader2 className="h-4 w-4 animate-spin text-[#c8ff2e]" />
              <span>Opening scanner camera...</span>
            </div>
          </div>
        )}

        {camError && (
          <div className="absolute inset-x-4 top-6 rounded-2xl border border-[#ff2d55]/45 bg-[#131317]/95 p-4 text-center text-xs text-[#ff9bb0]">
            {camError}
          </div>
        )}
      </div>

      {/* Bottom Quick Paste / Manual Code Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const code = extractPairCode(manualInput);
          if (!code) {
            onToast('Laptop par dikh raha 6-letter code ya QR link paste karein');
            return;
          }
          acceptRawResult(code);
        }}
        className="pb-safe flex items-center gap-2 border-t border-white/10 bg-[#131317] px-4 py-3"
      >
        <input
          type="text"
          value={manualInput}
          onChange={(e) => setManualInput(e.target.value)}
          placeholder="6-letter code ya copied QR link paste karein..."
          className="h-10 min-w-0 flex-1 rounded-xl border border-white/15 bg-[#070709] px-3 text-xs text-white placeholder:text-white/40 focus:border-[#c8ff2e] focus:outline-none"
        />
        <button
          type="submit"
          className="h-10 shrink-0 rounded-xl bg-[#c8ff2e] px-4 text-xs font-bold text-black hover:bg-[#d5ff5c]"
        >
          Connect
        </button>
      </form>
    </div>
  );
};
