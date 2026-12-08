import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  CheckCircle2,
  Copy,
  Download,
  FileVideo,
  Loader2,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { RecordedClip, SubtitleCue, SubtitleLanguage } from '../types/studio';
import { formatBytes, formatDuration } from '../utils/hardwareTier';
import {
  cuesToSrt,
  extractCompactWavChunks,
  parseTimestampedTranscriptToCues,
  type ExtractedWavChunk,
} from '../utils/subtitles';

interface ClipResultSheetProps {
  clip: RecordedClip | null;
  allowDelete?: boolean;
  defaultLanguage?: SubtitleLanguage;
  onSubtitlesUpdated?: (clipId: string, cues: SubtitleCue[]) => void;
  onClose: () => void;
  onDeleted?: (id: string) => void;
  onToast: (msg: string) => void;
}

function isMobileDevice(): boolean {
  return /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);
}

const IG_REELS_MAX_SECONDS = 15 * 60;

export const ClipResultSheet: React.FC<ClipResultSheetProps> = ({
  clip,
  allowDelete = false,
  defaultLanguage = 'en-IN',
  onSubtitlesUpdated,
  onClose,
  onDeleted,
  onToast,
}) => {
  const [videoUrl, setVideoUrl] = useState<string>('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [confirmDiscardLarge, setConfirmDiscardLarge] = useState(false);
  const [showShareOptions, setShowShareOptions] = useState(false);
  const [verifiedDuration, setVerifiedDuration] = useState<number | null>(null);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [showPreviewCaptions, setShowPreviewCaptions] = useState(true);
  const [activeCueText, setActiveCueText] = useState('');
  const [captionLang, setCaptionLang] = useState<SubtitleLanguage>(defaultLanguage);
  const [isGeneratingCaptions, setIsGeneratingCaptions] = useState(false);
  const [captionStatus, setCaptionStatus] = useState('');
  const [captionError, setCaptionError] = useState('');
  const previewVideoRef = React.useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setConfirmDelete(false);
    setSavedLocally(false);
    setConfirmDiscardLarge(false);
    setShowShareOptions(false);
    setVerifiedDuration(null);
    setCues(clip?.subtitles || []);
    setShowPreviewCaptions(true);
    setActiveCueText('');
    setCaptionLang(defaultLanguage);
    setIsGeneratingCaptions(false);
    setCaptionStatus('');
    setCaptionError('');
    if (!clip || !(clip.blob instanceof Blob)) {
      setVideoUrl('');
      return;
    }
    const url = URL.createObjectURL(clip.blob);
    setVideoUrl(url);
    return () => {
      const vid = previewVideoRef.current;
      if (vid) {
        try {
          vid.pause();
          vid.removeAttribute('src');
          vid.load();
        } catch {
          // noop
        }
      }
      URL.revokeObjectURL(url);
    };
  }, [clip, defaultLanguage]);

  if (!clip || !(clip.blob instanceof Blob)) return null;

  const mobile = isMobileDevice();
  const displayDuration = verifiedDuration !== null ? verifiedDuration : clip.duration;
  const durationMismatch =
    verifiedDuration !== null && clip.duration > 3 && verifiedDuration < clip.duration * 0.85;
  const overIgReelsLimit = displayDuration > IG_REELS_MAX_SECONDS;
  const needsWhatsAppDoc = clip.size > 40 * 1024 * 1024 || displayDuration > 120;
  const overWhatsAppDocLimit = clip.size > 2 * 1024 * 1024 * 1024;
  const unsafeForBrowserShare = clip.size > 300 * 1024 * 1024;
  const needsSaveGuard = !allowDelete && !savedLocally && clip.size > 200 * 1024 * 1024;
  const isUhd4k = clip.width > 2000 || clip.height > 2000;
  const bitrateMbps =
    clip.actualBitrateBps && clip.actualBitrateBps > 0
      ? `${(clip.actualBitrateBps / 1_000_000).toFixed(1)} Mbps`
      : null;

  const handleDownload = (customToast?: string) => {
    const url = URL.createObjectURL(clip.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = clip.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    setSavedLocally(true);
    setConfirmDiscardLarge(false);
    onToast(
      customToast ||
        (clip.isMp4 ? 'Original Master MP4 saved to Downloads (0% compression)' : 'Original video saved to Downloads'),
    );
  };

  const handleAttemptClose = () => {
    if (needsSaveGuard && !confirmDiscardLarge) {
      setConfirmDiscardLarge(true);
      return;
    }
    onClose();
  };

  const handleDirectNativeShare = async () => {
    setShowShareOptions(false);
    if (!mobile || !navigator.share || unsafeForBrowserShare) {
      handleDownload(
        unsafeForBrowserShare
          ? `Saved MP4! WhatsApp me 📎 → Document → ${clip.name} chunein (full video, no 7s cut)`
          : undefined,
      );
      return;
    }
    try {
      const cleanMime = (clip.mime || 'video/mp4').split(';')[0];
      const file = new File([clip.blob], clip.name, { type: cleanMime });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Aroniqa Cam Reel' });
        return;
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
    handleDownload();
  };

  const handleShareClick = () => {
    if (!mobile || !navigator.share) {
      handleDownload();
      return;
    }
    setShowShareOptions((prev) => !prev);
  };

  const syncCueAtTime = (sec: number) => {
    if (!cues.length) {
      if (activeCueText) setActiveCueText('');
      return;
    }
    const found = cues.find((c) => sec >= c.startSec && sec <= c.endSec);
    const next = found?.text || '';
    if (next !== activeCueText) setActiveCueText(next);
  };

  const handleGenerateAiCaptions = async () => {
    if (isGeneratingCaptions) return;
    setIsGeneratingCaptions(true);
    setCaptionError('');
    setCaptionStatus('Extracting audio...');
    try {
      let extracted: { chunks: ExtractedWavChunk[]; totalDurationSec: number } | null = null;
      if (clip.audioBlob && clip.audioBlob.size > 512) {
        try {
          extracted = await extractCompactWavChunks(clip.audioBlob);
        } catch {
          extracted = null;
        }
      }
      if (!extracted) {
        extracted = await extractCompactWavChunks(clip.blob);
      }

      const { chunks } = extracted;
      const merged: SubtitleCue[] = [];

      for (let i = 0; i < chunks.length; i++) {
        setCaptionStatus(
          chunks.length > 1 ? `AI Captions ${i + 1}/${chunks.length}...` : 'Generating AI Captions...',
        );
        const res = await fetch('/api/captions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: chunks[i].audioBase64,
            mimeType: 'audio/wav',
            languageHint: captionLang,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          transcript?: string;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || 'Could not generate captions.');
        }
        if (data.transcript) {
          const parsed = parseTimestampedTranscriptToCues(
            data.transcript,
            chunks[i].durationSec,
            chunks[i].offsetSec,
          );
          merged.push(...parsed);
        }
      }

      const numbered = merged.map((cue, idx) => ({ ...cue, id: idx + 1 }));
      if (!numbered.length) {
        throw new Error('No clear speech detected in this clip.');
      }

      setCues(numbered);
      setShowPreviewCaptions(true);
      onSubtitlesUpdated?.(clip.id, numbered);
      if (previewVideoRef.current) {
        syncCueAtTime(previewVideoRef.current.currentTime || 0);
      }
      onToast(`Generated ${numbered.length} caption lines (.srt ready)`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Caption generation failed.';
      setCaptionError(msg);
      onToast(msg);
    } finally {
      setIsGeneratingCaptions(false);
      setCaptionStatus('');
    }
  };

  const handleDownloadSrt = () => {
    if (!cues.length) return;
    const srtContent = cuesToSrt(cues);
    const srtBlob = new Blob([srtContent], { type: 'application/x-subrip;charset=utf-8' });
    const url = URL.createObjectURL(srtBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = clip.name.replace(/\.(mp4|webm)$/i, '') + '.srt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15_000);
    onToast('Subtitles saved (.srt)');
  };

  const handleCopyCaptions = async () => {
    if (!cues.length) return;
    const plain = cues.map((c) => c.text).join('\n');
    try {
      await navigator.clipboard.writeText(plain);
      onToast('Captions text copied!');
    } catch {
      onToast('Could not copy to clipboard');
    }
  };

  const handleDeleteClick = () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    onDeleted?.(clip.id);
  };

  return (
    <div
      onClick={handleAttemptClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-t-3xl border border-white/10 bg-[#131317] px-4 pt-3 pb-safe sm:px-5 md:rounded-2xl md:p-6 max-h-[90dvh] overflow-y-auto overflow-x-hidden"
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 md:hidden" />

        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="truncate font-display text-base font-bold text-white">
              {allowDelete ? clip.name : 'Reel Ready'}
            </h2>
            <p className="mt-0.5 font-mono-num text-xs text-white/60">
              {clip.width}×{clip.height} · {clip.fps} FPS
              {bitrateMbps ? ` · ${bitrateMbps}` : ''} · {formatBytes(clip.size)} ·{' '}
              {clip.isMp4 ? 'H.264 MP4' : 'WebM'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleAttemptClose}
            aria-label="Close preview"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {confirmDiscardLarge && (
          <div className="mb-3 rounded-2xl border border-amber-400/50 bg-amber-500/15 p-3 text-left">
            <div className="flex items-start gap-2 text-xs text-amber-100">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
              <div>
                <p className="font-bold text-amber-200">
                  Long Master ({formatBytes(clip.size)}) abhi phone me save nahi hui hai!
                </p>
                <p className="mt-0.5 text-[11px] text-white/80">
                  250 MB+ files browser Gallery me save nahi hoti — band karne se pehle Save Original MP4 dabayein.
                </p>
              </div>
            </div>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={() => handleDownload()}
                className="flex-1 rounded-xl bg-[#c8ff2e] px-3 py-2 text-xs font-bold text-black hover:bg-[#d5ff5c]"
              >
                Save Original MP4
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-white/20 bg-black/40 px-3 py-2 text-xs font-semibold text-white/80 hover:text-white"
              >
                Discard &amp; Close
              </button>
            </div>
          </div>
        )}

        {videoUrl && (
          <div className="relative overflow-hidden rounded-2xl bg-black">
            <video
              ref={previewVideoRef}
              src={videoUrl}
              poster={clip.thumb || undefined}
              controls
              playsInline
              preload="metadata"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0.2) {
                  setVerifiedDuration(d);
                }
              }}
              onTimeUpdate={(e) => syncCueAtTime(e.currentTarget.currentTime)}
              onSeeked={(e) => syncCueAtTime(e.currentTarget.currentTime)}
              className="max-h-[35vh] w-full bg-black object-contain"
            />
            {showPreviewCaptions && activeCueText && (
              <div className="pointer-events-none absolute right-4 bottom-12 left-4 flex justify-center">
                <span className="rounded-lg border border-white/15 bg-black/80 px-3 py-1 text-center text-xs font-bold leading-snug text-white shadow-lg">
                  {activeCueText}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-white/[0.05] px-2 py-2">
            <span className="block text-[11px] text-white/50">
              {verifiedDuration !== null ? 'Verified Length' : 'Duration'}
            </span>
            <span
              className={`font-mono-num text-xs font-bold ${
                durationMismatch ? 'text-amber-400' : 'text-white'
              }`}
            >
              {formatDuration(displayDuration)}
            </span>
          </div>
          <div className="rounded-xl bg-white/[0.05] px-2 py-2">
            <span className="block text-[11px] text-white/50">Bitrate</span>
            <span className="font-mono-num text-xs font-bold text-white">{bitrateMbps || `${clip.fps} FPS`}</span>
          </div>
          <div className="rounded-xl bg-white/[0.05] px-2 py-2">
            <span className="block text-[11px] text-white/50">Format</span>
            <span className={`truncate block text-xs font-bold ${clip.isMp4 ? 'text-[#c8ff2e]' : 'text-amber-400'}`}>
              {clip.isMp4 ? 'IG H.264 MP4' : 'WebM'}
            </span>
          </div>
        </div>

        {durationMismatch && (
          <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <p>
              Video container plays <span className="font-semibold text-white">{formatDuration(displayDuration)}</span>{' '}
              (timer was {formatDuration(clip.duration)}). Check preview before uploading.
            </p>
          </div>
        )}

        {/* Subtitles & Post-Record AI .SRT Generator */}
        <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.04] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Captions className="h-4 w-4 text-[#c8ff2e]" />
              <span className="text-xs font-semibold text-white">Reels Subtitles (.SRT)</span>
            </div>
            <div className="flex items-center gap-1">
              {(
                [
                  { k: 'en-IN', label: 'Hinglish' },
                  { k: 'hi-IN', label: 'Hindi' },
                  { k: 'en-US', label: 'Eng' },
                ] as Array<{ k: SubtitleLanguage; label: string }>
              ).map((lang) => (
                <button
                  key={lang.k}
                  type="button"
                  disabled={isGeneratingCaptions}
                  onClick={() => setCaptionLang(lang.k)}
                  className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                    captionLang === lang.k
                      ? 'bg-white text-black'
                      : 'bg-white/10 text-white/70 hover:text-white'
                  }`}
                >
                  {lang.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isGeneratingCaptions}
              onClick={handleGenerateAiCaptions}
              className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#c8ff2e] px-3 text-xs font-bold text-black transition-colors hover:bg-[#d5ff5c] disabled:opacity-60 whitespace-nowrap"
            >
              {isGeneratingCaptions ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{captionStatus || 'Generating...'}</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{cues.length > 0 ? 'Regenerate AI .SRT' : 'Generate AI Captions (.srt)'}</span>
                </>
              )}
            </button>

            {cues.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleDownloadSrt}
                  className="flex h-9 items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5 text-[#c8ff2e]" />
                  <span>.SRT</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyCaptions}
                  aria-label="Copy captions text"
                  title="Copy captions text"
                  className="flex h-9 w-9 items-center justify-center rounded-lg border border-white/15 bg-black/40 text-white/80 hover:bg-white/10"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreviewCaptions((v) => !v)}
                  className={`flex h-9 items-center rounded-lg border px-2.5 text-[11px] font-bold transition-colors ${
                    showPreviewCaptions
                      ? 'border-[#c8ff2e]/60 bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/15 bg-black/40 text-white/60'
                  }`}
                >
                  CC
                </button>
              </>
            )}
          </div>

          {captionError && (
            <p className="mt-2 text-[11px] leading-relaxed text-[#ff8aa0]">{captionError}</p>
          )}
          {cues.length > 0 && !captionError && (
            <p className="mt-2 text-[11px] text-white/55">
              {cues.length} synced lines ready — preview with CC above or import .srt into Instagram Edits / CapCut.
            </p>
          )}
        </div>

        {/* Platform Readiness Strip: WhatsApp · Instagram · YouTube */}
        <div className="mt-3 grid grid-cols-3 gap-1.5 text-center text-[10px]">
          <div className="rounded-xl border border-white/10 bg-black/35 px-2 py-1.5">
            <div className="text-white/50">WhatsApp</div>
            <div
              className={`mt-0.5 font-bold ${
                overWhatsAppDocLimit ? 'text-amber-300' : 'text-[#c8ff2e]'
              }`}
            >
              {overWhatsAppDocLimit
                ? '>2 GB Limit'
                : needsWhatsAppDoc
                  ? 'Use 📎 Document'
                  : 'Ready'}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/35 px-2 py-1.5">
            <div className="text-white/50">Instagram</div>
            <div
              className={`mt-0.5 font-bold ${
                overIgReelsLimit ? 'text-amber-300' : clip.isMp4 ? 'text-[#c8ff2e]' : 'text-amber-300'
              }`}
            >
              {overIgReelsLimit ? '15m+ (IG Post)' : clip.isMp4 ? 'Reels Ready' : 'WebM'}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/35 px-2 py-1.5">
            <div className="text-white/50">YouTube</div>
            <div className="mt-0.5 font-bold text-[#c8ff2e]">
              {clip.aspect === '9:16' && displayDuration <= 180 ? 'Shorts Ready' : 'Full Upload OK'}
            </div>
          </div>
        </div>

        <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-2.5 text-xs leading-relaxed text-white/75">
          <CheckCircle2 className={`mt-0.5 h-4 w-4 shrink-0 ${clip.isMp4 ? 'text-[#c8ff2e]' : 'text-amber-400'}`} />
          <div className="space-y-1">
            {clip.isMp4 ? (
              <>
                <p>
                  Master H.264 MP4 recorded at <span className="font-semibold text-white">{bitrateMbps || 'high bitrate'}</span>{' '}
                  (0% compression). <span className="font-semibold text-white">Save Original MP4</span> karke Instagram / YouTube App se upload karein.
                </p>
                {needsWhatsAppDoc && (
                  <p className={overWhatsAppDocLimit ? 'text-amber-300' : 'text-[#c8ff2e]'}>
                    {overWhatsAppDocLimit
                      ? 'WhatsApp Document limit 2 GB hai (Settings me WhatsApp 15m+ preset 60 min tak 2 GB ke andar rakhta hai).'
                      : 'WhatsApp 15+ min Full Video: Normal Share par WhatsApp file ko ~7s par trim karta hai — Save MP4 karke WhatsApp me 📎 → Document bhejein (0% cut, full quality).'}
                  </p>
                )}
                {isUhd4k && (
                  <p className="text-amber-300">
                    4K tip: Instagram Reels auto-downscales 4K to 1080p — YouTube 4K ke liye best hai.
                  </p>
                )}
                {overIgReelsLimit && (
                  <p className="text-amber-300">
                    Instagram Reels max 15 min hai — ye {formatDuration(displayDuration)} video IG Post ya YouTube ke liye ready hai.
                  </p>
                )}
              </>
            ) : (
              <p>
                Your browser recorded WebM instead of H.264 MP4. Use Chrome on Android or Safari on iOS for native crisp MP4 quality.
              </p>
            )}
          </div>
        </div>

        {showShareOptions && mobile && (
          <div className="mt-3 space-y-2 rounded-2xl border border-[#c8ff2e]/35 bg-[#c8ff2e]/10 p-3">
            <p className="text-xs font-semibold text-white">
              Choose upload method (full duration &amp; best quality):
            </p>
            <button
              type="button"
              onClick={() => {
                setShowShareOptions(false);
                handleDownload('Saved! WhatsApp me 📎 → Document → ' + clip.name + ' select karein (no 7s cut)');
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs font-bold ${
                needsWhatsAppDoc
                  ? 'bg-[#c8ff2e] text-black'
                  : 'border border-white/20 bg-white/10 text-white hover:bg-white/15'
              }`}
            >
              <span>WhatsApp Full Video (Save → 📎 Document)</span>
              <span className={`shrink-0 font-mono-num text-[10px] ${needsWhatsAppDoc ? 'text-black' : 'text-[#c8ff2e]'}`}>
                No 7s Cut
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowShareOptions(false);
                handleDownload(
                  overIgReelsLimit
                    ? 'Saved MP4! Open Instagram / YouTube app → + → pick from Gallery'
                    : 'Saved MP4! Open Instagram → + → pick from Gallery (Upload at highest quality)',
                );
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs font-bold ${
                !needsWhatsAppDoc
                  ? 'bg-[#c8ff2e] text-black'
                  : 'border border-white/20 bg-white/10 text-white hover:bg-white/15'
              }`}
            >
              <span className="flex items-center gap-2">
                <FileVideo className="h-4 w-4 shrink-0" />
                <span>Instagram / YouTube (Save → App Gallery)</span>
              </span>
              <span className="shrink-0 font-mono-num text-[10px] uppercase">Best Quality</span>
            </button>
            {!needsWhatsAppDoc && (
              <button
                type="button"
                onClick={handleDirectNativeShare}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-white/15 bg-black/40 px-3.5 py-2.5 text-left text-xs font-semibold text-white hover:bg-black/60"
              >
                <span>Direct Share Sheet (Short Clips)</span>
                <Share2 className="h-3.5 w-3.5 shrink-0 text-white/70" />
              </button>
            )}
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          {mobile ? (
            <>
              <button
                type="button"
                onClick={() => handleDownload()}
                className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-sm font-bold text-black hover:bg-white/90"
              >
                <Download className="h-4 w-4" />
                Save Original {clip.isMp4 ? 'MP4' : 'Video'}
              </button>
              <button
                type="button"
                onClick={handleShareClick}
                className="flex h-12 items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 text-sm font-semibold text-white hover:bg-white/10"
              >
                <Share2 className="h-4 w-4" />
                Share
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => handleDownload()}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-sm font-bold text-black hover:bg-white/90"
            >
              <Download className="h-4 w-4" />
              Save Original {clip.isMp4 ? 'MP4' : 'Video'}
            </button>
          )}

          {allowDelete && (
            <button
              type="button"
              onClick={handleDeleteClick}
              className={`flex h-12 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors ${
                confirmDelete
                  ? 'border-[#ff2d55] bg-[#ff2d55] text-white'
                  : 'border-[#ff2d55]/45 text-[#ff8aa0] hover:bg-[#ff2d55]/10'
              }`}
            >
              <Trash2 className="h-4 w-4" />
              {confirmDelete ? 'Tap to Delete' : 'Delete'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
