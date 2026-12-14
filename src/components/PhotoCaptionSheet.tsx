import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  Download,
  Film,
  Image as ImageIcon,
  Loader2,
  Palette,
  Pause,
  Play,
  Share2,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AudioMixTrack,
  ImportedPhoto,
  RecordedClip,
  SubtitleAppearance,
  SubtitleCue,
  SubtitleFont,
  SubtitleLanguage,
  SubtitleStyle,
  VoiceoverTrack,
} from '../types/studio';
import {
  exportPhotoAsReelVideo,
  exportPhotoWithCaptionAsPng,
} from '../utils/captionExport';
import { formatBytes } from '../utils/hardwareTier';
import { compressImageToJpegBase64 } from '../utils/mediaImport';
import {
  cuesToSrt,
  extractCompactWavChunks,
  parseTimestampedTranscriptToCues,
} from '../utils/subtitles';
import {
  buildDomPreviewStyle,
  getAutoNextTrendingPreset,
  resolveSubtitleVisuals,
  splitCaptionForLiveWord,
  SUBTITLE_COLOR_SWATCHES,
  SUBTITLE_FONTS,
  SUBTITLE_PRESETS,
} from '../utils/subtitleThemes';
import { AudioTrackMixerCard } from './AudioTrackMixerCard';

interface PhotoCaptionSheetProps {
  photo: ImportedPhoto | null;
  batchInfo?: {
    index: number;
    total: number;
    label?: string;
    onSelectIndex: (idx: number) => void;
  } | null;
  defaultLanguage?: SubtitleLanguage;
  defaultStyle?: SubtitleStyle;
  defaultFont?: SubtitleFont;
  defaultAccentColor?: string;
  studioAiVoiceover?: VoiceoverTrack | null;
  onAppearanceChange?: (appearance: SubtitleAppearance) => void;
  onLanguageChange?: (language: SubtitleLanguage) => void;
  onReelExported?: (exported: RecordedClip) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

function isMobileDevice(): boolean {
  return /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);
}

export const PhotoCaptionSheet: React.FC<PhotoCaptionSheetProps> = ({
  photo,
  batchInfo = null,
  defaultLanguage = 'en-IN',
  defaultStyle = 'viral-gold',
  defaultFont = 'auto',
  defaultAccentColor = 'auto',
  studioAiVoiceover = null,
  onAppearanceChange,
  onLanguageChange,
  onReelExported,
  onClose,
  onToast,
}) => {
  const [captionText, setCaptionText] = useState('');
  const [captionLang, setCaptionLang] = useState<SubtitleLanguage>(defaultLanguage);
  const [captionStyle, setCaptionStyle] = useState<SubtitleStyle>(defaultStyle);
  const [captionFont, setCaptionFont] = useState<SubtitleFont>(defaultFont);
  const [captionColor, setCaptionColor] = useState<string>(defaultAccentColor);
  const [position, setPosition] = useState<'bottom' | 'center' | 'top'>('bottom');
  const [aspectMode, setAspectMode] = useState<'original' | '9:16'>('9:16');
  const [reelDuration, setReelDuration] = useState<5 | 8 | 10>(8);
  const [autoMatchVoDuration, setAutoMatchVoDuration] = useState(true);
  const [previewFrameWidth, setPreviewFrameWidth] = useState(210);

  const [isAiBusy, setIsAiBusy] = useState(false);
  const [isGeneratingVoCues, setIsGeneratingVoCues] = useState(false);
  const [voCues, setVoCues] = useState<SubtitleCue[]>([]);
  const [activeVoCue, setActiveVoCue] = useState<{ text: string; progress: number } | null>(null);
  const [aiError, setAiError] = useState('');
  const [hasAiCaption, setHasAiCaption] = useState(false);

  const [bgmTrack, setBgmTrack] = useState<AudioMixTrack | null>(null);
  const [extraVoTrack, setExtraVoTrack] = useState<AudioMixTrack | null>(null);
  const [bgmUrl, setBgmUrl] = useState('');
  const [extraVoUrl, setExtraVoUrl] = useState('');
  const [isAudioPlaying, setIsAudioPlaying] = useState(false);

  const [isExportingPng, setIsExportingPng] = useState(false);
  const [isExportingReel, setIsExportingReel] = useState(false);
  const [reelPct, setReelPct] = useState(0);

  const photoRef = useRef(photo);
  photoRef.current = photo;
  const defaultsRef = useRef({
    language: defaultLanguage,
    style: defaultStyle,
    font: defaultFont,
    accentColor: defaultAccentColor,
  });
  defaultsRef.current = {
    language: defaultLanguage,
    style: defaultStyle,
    font: defaultFont,
    accentColor: defaultAccentColor,
  };

  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const voAudioRef = useRef<HTMLAudioElement | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const photoIdKey = photo?.id ?? '';

  useEffect(() => {
    const d = defaultsRef.current;
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    setCaptionText('');
    setCaptionLang(d.language);
    setCaptionStyle(d.style);
    setCaptionFont(d.font);
    setCaptionColor(d.accentColor);
    setPosition('bottom');
    setAspectMode('9:16');
    setReelDuration(8);
    setAutoMatchVoDuration(true);
    setIsAiBusy(false);
    setIsGeneratingVoCues(false);
    setVoCues([]);
    setActiveVoCue(null);
    setAiError('');
    setHasAiCaption(false);
    setBgmTrack(null);
    setExtraVoTrack(null);
    setIsAudioPlaying(false);
    setIsExportingPng(false);
    setIsExportingReel(false);
    setReelPct(0);

    return () => {
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
    };
  }, [photoIdKey]);

  useEffect(() => {
    if (!bgmTrack?.blob) {
      setBgmUrl('');
      return;
    }
    const u = URL.createObjectURL(bgmTrack.blob);
    setBgmUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [bgmTrack?.id, bgmTrack?.blob]);

  useEffect(() => {
    if (!extraVoTrack?.blob) {
      setExtraVoUrl('');
      return;
    }
    const u = URL.createObjectURL(extraVoTrack.blob);
    setExtraVoUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [extraVoTrack?.id, extraVoTrack?.blob]);

  useEffect(() => {
    if (bgmAudioRef.current && bgmTrack) {
      bgmAudioRef.current.volume = Math.max(0, Math.min(1, bgmTrack.volume));
    }
    if (voAudioRef.current && extraVoTrack) {
      voAudioRef.current.volume = Math.max(0, Math.min(1, extraVoTrack.volume));
    }
  }, [bgmTrack, extraVoTrack]);

  useEffect(() => {
    const el = previewFrameRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 20) setPreviewFrameWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [photoIdKey, aspectMode]);

  useEffect(() => {
    if (!isAudioPlaying || voCues.length === 0) {
      if (!isAudioPlaying) setActiveVoCue(null);
      return;
    }
    let rafId = 0;
    const step = () => {
      const sec = voAudioRef.current?.currentTime ?? bgmAudioRef.current?.currentTime ?? 0;
      let match: { text: string; progress: number } | null = null;
      for (let i = voCues.length - 1; i >= 0; i--) {
        const c = voCues[i];
        if (sec >= c.startSec && sec <= c.endSec) {
          const span = Math.max(0.15, c.endSec - c.startSec);
          match = {
            text: c.text,
            progress: Math.max(0, Math.min(1, (sec - c.startSec) / span)),
          };
          break;
        }
      }
      setActiveVoCue((prev) => {
        if (!match && !prev) return prev;
        if (match && prev && prev.text === match.text && Math.abs(prev.progress - match.progress) < 0.02) {
          return prev;
        }
        return match;
      });
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isAudioPlaying, voCues]);

  const currentAppearance: SubtitleAppearance = useMemo(
    () => ({
      style: captionStyle,
      font: captionFont,
      accentColor: captionColor,
    }),
    [captionColor, captionFont, captionStyle],
  );

  const resolvedVisuals = useMemo(
    () => resolveSubtitleVisuals(currentAppearance),
    [currentAppearance],
  );

  const previewTextStyle = useMemo(
    () => buildDomPreviewStyle(resolvedVisuals),
    [resolvedVisuals],
  );

  if (!photo) return null;

  const mobile = isMobileDevice();
  const voMatchSeconds =
    extraVoTrack?.durationSec && extraVoTrack.durationSec > 1
      ? Math.max(4, Math.min(60, Math.ceil(extraVoTrack.durationSec + 0.4)))
      : null;
  const effectiveReelDuration =
    autoMatchVoDuration && voMatchSeconds ? voMatchSeconds : reelDuration;

  const updateAppearance = (patch: Partial<SubtitleAppearance>) => {
    const nextStyle = patch.style ?? captionStyle;
    const nextFont = patch.font ?? captionFont;
    const nextColor = patch.accentColor ?? captionColor;
    if (patch.style !== undefined) setCaptionStyle(patch.style);
    if (patch.font !== undefined) setCaptionFont(patch.font);
    if (patch.accentColor !== undefined) setCaptionColor(patch.accentColor);
    onAppearanceChange?.({ style: nextStyle, font: nextFont, accentColor: nextColor });
  };

  const handleGenerateAiPhotoCaption = async (targetLang?: SubtitleLanguage) => {
    if (isAiBusy || isExportingPng || isExportingReel) return;
    const lang = targetLang ?? captionLang;
    const langLabel = lang === 'hi-IN' ? 'Hindi' : lang === 'en-US' ? 'English' : 'Hinglish';
    setIsAiBusy(true);
    setAiError('');
    try {
      const { base64, mimeType } = await compressImageToJpegBase64(photo.blob);
      const res = await fetch('/api/image-caption', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          languageHint: lang,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { caption?: string; error?: string };
      if (!res.ok) {
        throw new Error(data.error || 'Could not generate image caption.');
      }
      if (data.caption) {
        setCaptionText(data.caption.trim());
        setHasAiCaption(true);
        onToast(`${langLabel} photo caption ready!`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI caption failed.';
      setAiError(msg);
      onToast(msg);
    } finally {
      setIsAiBusy(false);
    }
  };

  const handleSelectLanguage = (nextLang: SubtitleLanguage) => {
    if (isAiBusy || isGeneratingVoCues || isExportingPng || isExportingReel) return;
    const changed = nextLang !== captionLang;
    setCaptionLang(nextLang);
    onLanguageChange?.(nextLang);
    if (changed && voCues.length > 0 && extraVoTrack?.blob) {
      void handleGenerateVoTimedCaptions(nextLang);
    } else if (changed && hasAiCaption) {
      void handleGenerateAiPhotoCaption(nextLang);
    }
  };

  const handleGenerateVoTimedCaptions = async (targetLang?: SubtitleLanguage) => {
    if (!extraVoTrack?.blob || isAiBusy || isGeneratingVoCues || isExportingPng || isExportingReel) {
      return;
    }
    const lang = targetLang ?? captionLang;
    const langLabel = lang === 'hi-IN' ? 'Hindi' : lang === 'en-US' ? 'English' : 'Hinglish';
    setIsGeneratingVoCues(true);
    setAiError('');
    try {
      const { chunks } = await extractCompactWavChunks(extraVoTrack.blob);
      const merged: SubtitleCue[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const res = await fetch('/api/captions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: chunks[i].audioBase64,
            mimeType: 'audio/wav',
            languageHint: lang,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          transcript?: string;
          error?: string;
        };
        if (!res.ok) throw new Error(data.error || 'Could not generate voiceover captions.');
        if (data.transcript) {
          merged.push(
            ...parseTimestampedTranscriptToCues(
              data.transcript,
              chunks[i].durationSec,
              chunks[i].offsetSec,
            ),
          );
        }
      }
      const numbered = merged.map((c, idx) => ({ ...c, id: idx + 1 }));
      if (!numbered.length) throw new Error('No clear speech detected in Voiceover.');
      setVoCues(numbered);
      setActiveVoCue({ text: numbered[0].text, progress: 0 });
      onToast(`${numbered.length} ${langLabel} timed Voiceover captions ready for Photo Reel!`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Voiceover caption generation failed.';
      setAiError(msg);
      onToast(msg);
    } finally {
      setIsGeneratingVoCues(false);
    }
  };

  const handleDownloadVoSrt = () => {
    if (!voCues.length) return;
    const srt = cuesToSrt(voCues);
    const blob = new Blob([srt], { type: 'application/x-subrip;charset=utf-8' });
    const base = photo.name.replace(/\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i, '');
    triggerDownload(blob, `${base}_voiceover.srt`, 'Voiceover subtitles saved (.srt)');
  };

  const toggleAudioPreview = () => {
    const next = !isAudioPlaying;
    setIsAudioPlaying(next);
    if (bgmAudioRef.current && bgmUrl && bgmTrack) {
      bgmAudioRef.current.volume = bgmTrack.volume;
      if (next) {
        bgmAudioRef.current.currentTime = 0;
        bgmAudioRef.current.play().catch(() => {});
      } else {
        bgmAudioRef.current.pause();
      }
    }
    if (voAudioRef.current && extraVoUrl && extraVoTrack) {
      voAudioRef.current.volume = extraVoTrack.volume;
      if (next) {
        voAudioRef.current.currentTime = 0;
        voAudioRef.current.play().catch(() => {});
      } else {
        voAudioRef.current.pause();
      }
    }
  };

  const triggerDownload = (blob: Blob, filename: string, toastMsg: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    onToast(toastMsg);
  };

  const handleExportPng = async (shareInstead = false) => {
    if (isExportingPng || isExportingReel) return;
    setIsExportingPng(true);
    try {
      const pngBlob = await exportPhotoWithCaptionAsPng({
        photo,
        captionText,
        appearance: currentAppearance,
        position,
        aspectMode,
      });
      const base = photo.name.replace(/\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i, '');
      const fileName = `${base}_captioned.png`;

      if (shareInstead && mobile && navigator.share) {
        try {
          const file = new File([pngBlob], fileName, { type: 'image/png' });
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], title: 'Aroniqa Cam Photo' });
            return;
          }
        } catch (err: unknown) {
          if ((err as { name?: string })?.name === 'AbortError') return;
        }
      }
      triggerDownload(pngBlob, fileName, 'Captioned PNG image saved!');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Image export failed.');
    } finally {
      setIsExportingPng(false);
    }
  };

  const handleExportReel = async (shareInstead = false) => {
    if (isExportingPng || isExportingReel) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setIsExportingReel(true);
    setReelPct(1);
    try {
      const clip = await exportPhotoAsReelVideo({
        photo,
        captionText,
        cues: voCues,
        appearance: currentAppearance,
        position,
        aspectMode,
        durationSec: effectiveReelDuration,
        bgmTrack,
        voiceoverTrack: extraVoTrack,
        signal: controller.signal,
        onProgress: (p) => setReelPct(p),
      });
      onReelExported?.(clip);

      if (shareInstead && mobile && navigator.share) {
        try {
          const cleanMime = (clip.mime || 'video/mp4').split(';')[0];
          const file = new File([clip.blob], clip.name, { type: cleanMime });
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], title: 'Aroniqa Photo Reel' });
            return;
          }
        } catch (err: unknown) {
          if ((err as { name?: string })?.name === 'AbortError') return;
        }
      }
      triggerDownload(
        clip.blob,
        clip.name,
        `Saved ${effectiveReelDuration}s Photo Reel (${clip.isMp4 ? 'MP4' : 'WebM'}) + added to Gallery!`,
      );
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        onToast('Photo Reel export cancelled');
      } else {
        onToast(err instanceof Error ? err.message : 'Photo Reel export failed.');
      }
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
      setIsExportingReel(false);
      setReelPct(0);
    }
  };

  const previewPositionClass =
    position === 'top'
      ? 'top-[10%]'
      : position === 'center'
        ? 'top-1/2 -translate-y-1/2'
        : 'bottom-[16%]';

  return (
    <div
      onClick={() => {
        exportAbortRef.current?.abort();
        onClose();
      }}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#131317] max-h-[92dvh] md:max-w-3xl md:rounded-2xl lg:max-w-4xl"
      >
        {bgmUrl && <audio ref={bgmAudioRef} src={bgmUrl} loop preload="auto" className="hidden" />}
        {extraVoUrl && (
          <audio
            ref={voAudioRef}
            src={extraVoUrl}
            preload="auto"
            onEnded={() => {
              if (!bgmUrl) setIsAudioPlaying(false);
            }}
            className="hidden"
          />
        )}

        {/* Pinned Header */}
        <div className="shrink-0 border-b border-white/10 px-4 pt-3 pb-3 sm:px-5 md:px-6 md:pt-4">
          <div className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-white/20 md:hidden" />
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-bold text-white">
                Photo &amp; Reel Caption Studio
              </h2>
              <p className="mt-0.5 truncate font-mono-num text-xs text-white/60">
                {photo.width}×{photo.height} · {formatBytes(photo.size)} · Image &amp; Reel Export
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                exportAbortRef.current?.abort();
                onClose();
              }}
              aria-label="Close photo studio"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {batchInfo && batchInfo.total > 1 && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-[#c8ff2e]/30 bg-[#c8ff2e]/10 px-2.5 py-1.5 text-[11px]">
              <button
                type="button"
                disabled={batchInfo.index <= 0 || isExportingPng || isExportingReel}
                onClick={() => batchInfo.onSelectIndex(batchInfo.index - 1)}
                className="rounded-lg border border-white/15 bg-black/45 px-2.5 py-1 font-semibold text-white hover:bg-white/10 disabled:opacity-40"
              >
                ← Prev
              </button>
              <span className="truncate font-mono-num font-bold text-[#c8ff2e]">
                File {batchInfo.index + 1} / {batchInfo.total}
                {batchInfo.label ? ` · ${batchInfo.label}` : ''}
              </span>
              <button
                type="button"
                disabled={batchInfo.index >= batchInfo.total - 1 || isExportingPng || isExportingReel}
                onClick={() => batchInfo.onSelectIndex(batchInfo.index + 1)}
                className="rounded-lg border border-white/15 bg-black/45 px-2.5 py-1 font-semibold text-white hover:bg-white/10 disabled:opacity-40"
              >
                Next →
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Content (1-col Mobile, 2-col Laptop Studio) */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-3 sm:px-5 md:px-6">
          <div className="space-y-3 md:grid md:grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)] md:items-start md:gap-5 md:space-y-0">
            {/* Preview Frame */}
            <div className="flex flex-col items-center gap-2 rounded-2xl bg-black/70 p-2.5">
              <div
                ref={previewFrameRef}
                className={`relative overflow-hidden rounded-xl bg-black ${
                  aspectMode === '9:16' ? 'aspect-[9/16] max-h-[26dvh] md:max-h-[42vh]' : 'max-h-[26dvh] w-full md:max-h-[42vh]'
                }`}
              >
                <img
                  src={photo.previewUrl}
                  alt={photo.name}
                  className={`h-full w-full ${
                    aspectMode === '9:16' ? 'object-cover' : 'max-h-[26dvh] object-contain md:max-h-[42vh]'
                  }`}
                />
                {(voCues.length > 0 || captionText.trim()) && (() => {
                  const displayRaw =
                    voCues.length > 0
                      ? activeVoCue?.text || voCues[0]?.text || ''
                      : captionText;
                  if (!displayRaw.trim()) return null;
                  const parts =
                    voCues.length > 0
                      ? splitCaptionForLiveWord(displayRaw, activeVoCue?.progress)
                      : null;
                  const hasTwoTone =
                    resolvedVisuals.highlightColor.toLowerCase() !==
                    resolvedVisuals.textColor.toLowerCase();
                  const activeBgChip = !hasTwoTone && resolvedVisuals.bgType !== 'none';
                  return (
                    <div className={`pointer-events-none absolute right-[8%] left-[8%] flex justify-center ${previewPositionClass}`}>
                      <span
                        style={{
                          ...previewTextStyle,
                          fontSize: `${Math.max(
                            10,
                            Math.min(15, previewFrameWidth * (resolvedVisuals.uppercase ? 0.06 : 0.056)),
                          ).toFixed(1)}px`,
                        }}
                        className={`max-w-full break-words rounded-md text-center leading-tight ${
                          resolvedVisuals.bgType === 'none' ? 'px-1 py-0.5' : 'px-2 py-0.5 shadow-lg'
                        }`}
                      >
                        {parts ? (
                          <>
                            {parts.before && <>{parts.before} </>}
                            {parts.active && (
                              <span
                                style={
                                  activeBgChip
                                    ? {
                                        backgroundColor:
                                          resolvedVisuals.textColor === '#070709'
                                            ? '#070709'
                                            : 'rgba(7, 7, 11, 0.72)',
                                        color:
                                          resolvedVisuals.textColor === '#070709'
                                            ? resolvedVisuals.bgStart
                                            : '#FFE600',
                                        borderRadius: '4px',
                                        padding: '0 3px',
                                      }
                                    : {
                                        color: hasTwoTone
                                          ? resolvedVisuals.highlightColor
                                          : '#FFE600',
                                      }
                                }
                              >
                                {parts.active}
                              </span>
                            )}
                            {parts.after && <> {parts.after}</>}
                          </>
                        ) : (
                          displayRaw
                        )}
                      </span>
                    </div>
                  );
                })()}
              </div>

              <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-1 rounded-lg bg-white/10 p-0.5">
                  <button
                    type="button"
                    onClick={() => setAspectMode('9:16')}
                    className={`rounded-md px-2 py-1 font-semibold ${
                      aspectMode === '9:16' ? 'bg-[#c8ff2e] text-black' : 'text-white/75'
                    }`}
                  >
                    9:16 Reel
                  </button>
                  <button
                    type="button"
                    onClick={() => setAspectMode('original')}
                    className={`rounded-md px-2 py-1 font-semibold ${
                      aspectMode === 'original' ? 'bg-[#c8ff2e] text-black' : 'text-white/75'
                    }`}
                  >
                    Original Size
                  </button>
                </div>

                {(bgmTrack || extraVoTrack) && (
                  <button
                    type="button"
                    onClick={toggleAudioPreview}
                    className="flex items-center gap-1 rounded-lg border border-[#c8ff2e]/50 bg-[#c8ff2e]/15 px-2.5 py-1 font-bold text-[#c8ff2e]"
                  >
                    {isAudioPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    <span>{isAudioPlaying ? 'Pause Mix' : 'Play Mix'}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Right Column: Caption Editor, Styles & Audio Mixer */}
            <div className="space-y-3">
              {/* Photo Caption Input & AI Helper */}
              <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Captions className="h-4 w-4 text-[#c8ff2e]" />
                <span className="text-xs font-semibold text-white">Photo Caption</span>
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
                    disabled={isAiBusy}
                    onClick={() => handleSelectLanguage(lang.k)}
                    className={`h-7 rounded-md px-2 text-[11px] font-semibold transition-colors ${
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

            <textarea
              rows={2}
              value={captionText}
              onChange={(e) => {
                setCaptionText(e.target.value);
                setHasAiCaption(false);
              }}
              placeholder="Apna caption likhein ya AI Caption dabayein..."
              className="w-full resize-none rounded-xl border border-white/15 bg-black/50 px-3 py-2 text-xs text-white placeholder:text-white/40 focus:border-[#c8ff2e] focus:outline-none"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isAiBusy || isGeneratingVoCues || isExportingPng || isExportingReel}
                onClick={() => void handleGenerateAiPhotoCaption()}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#c8ff2e] px-3 text-xs font-bold text-black hover:bg-[#d5ff5c] disabled:opacity-60 whitespace-nowrap"
              >
                {isAiBusy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Writing AI Caption...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{hasAiCaption ? 'Regenerate AI Caption' : 'AI Caption for Photo'}</span>
                  </>
                )}
              </button>

              {extraVoTrack?.blob && (
                <button
                  type="button"
                  disabled={isAiBusy || isGeneratingVoCues || isExportingPng || isExportingReel}
                  onClick={() => void handleGenerateVoTimedCaptions()}
                  className="flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[#c8ff2e]/50 bg-[#c8ff2e]/15 px-3 text-xs font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/25 disabled:opacity-60 whitespace-nowrap"
                >
                  {isGeneratingVoCues ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Syncing VO...</span>
                    </>
                  ) : (
                    <>
                      <Captions className="h-3.5 w-3.5" />
                      <span>{voCues.length > 0 ? 'Resync VO Captions' : 'VO Timed Captions'}</span>
                    </>
                  )}
                </button>
              )}

              <div className="flex items-center gap-1 rounded-xl bg-black/40 p-1 text-[10px]">
                {(['top', 'center', 'bottom'] as const).map((pos) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => setPosition(pos)}
                    className={`rounded-lg px-2 py-1 font-semibold capitalize ${
                      position === pos ? 'bg-white text-black' : 'text-white/65 hover:text-white'
                    }`}
                  >
                    {pos}
                  </button>
                ))}
              </div>
            </div>

            {voCues.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#c8ff2e]/30 bg-[#c8ff2e]/10 px-2.5 py-1.5 text-[11px]">
                <span className="font-semibold text-[#c8ff2e]">
                  {voCues.length} Voiceover-synced karaoke lines active for Reel MP4
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleDownloadVoSrt}
                    className="rounded-md border border-white/20 bg-black/45 px-2 py-0.5 font-semibold text-white hover:bg-white/10"
                  >
                    .SRT
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setVoCues([]);
                      setActiveVoCue(null);
                    }}
                    className="rounded-md border border-white/15 bg-black/40 px-2 py-0.5 text-white/75 hover:text-white"
                  >
                    Use 1-Line Caption
                  </button>
                </div>
              </div>
            )}

            {aiError && <p className="text-[11px] text-[#ff8aa0]">{aiError}</p>}

            {/* Trending Styles / Font / Color */}
            <div className="space-y-2 border-t border-white/10 pt-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-white/70">Trending Styles</span>
                <button
                  type="button"
                  onClick={() => updateAppearance(getAutoNextTrendingPreset(captionStyle))}
                  className="flex items-center gap-1 rounded-md border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 px-2 py-0.5 text-[10px] font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20"
                >
                  <Sparkles className="h-3 w-3" />
                  Auto Combo
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                {SUBTITLE_PRESETS.map((st) => (
                  <button
                    key={st.key}
                    type="button"
                    onClick={() => updateAppearance({ style: st.key })}
                    className={`flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      captionStyle === st.key
                        ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                        : 'border-white/10 bg-black/35 text-white/75 hover:text-white'
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/25"
                      style={{ background: `linear-gradient(135deg, ${st.swatchStart}, ${st.swatchEnd})` }}
                    />
                    <span className="truncate">{st.label}</span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-0.5 text-[10px] font-semibold text-white/50">Font:</span>
                {SUBTITLE_FONTS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => updateAppearance({ font: f.key })}
                    style={
                      f.key !== 'auto'
                        ? { fontFamily: f.cssFamily, fontStyle: f.italic ? 'italic' : 'normal' }
                        : undefined
                    }
                    className={`h-7 rounded-md border px-2 text-[11px] font-bold transition-colors ${
                      captionFont === f.key
                        ? 'border-white bg-white text-black'
                        : 'border-white/10 bg-black/35 text-white/75 hover:text-white'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-0.5 text-[10px] font-semibold text-white/50">Color:</span>
                {SUBTITLE_COLOR_SWATCHES.map((sw) => {
                  const active = captionColor.toLowerCase() === sw.value.toLowerCase();
                  return (
                    <button
                      key={sw.value}
                      type="button"
                      title={sw.label}
                      onClick={() => updateAppearance({ accentColor: sw.value })}
                      className={`flex h-7 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold transition-all ${
                        active
                          ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-white ring-1 ring-[#c8ff2e]/60'
                          : 'border-white/15 bg-black/40 text-white/70 hover:text-white'
                      }`}
                    >
                      <span
                        className="h-3 w-3 rounded-full border border-white/30"
                        style={{ background: sw.dot }}
                      />
                      {sw.value === 'auto' && <span>Auto</span>}
                    </button>
                  );
                })}
                <label
                  title="Pick custom caption color"
                  className="flex h-7 cursor-pointer items-center gap-1 rounded-full border border-white/15 bg-black/40 px-2 text-[10px] font-semibold text-white/75 hover:border-white/35"
                >
                  <Palette className="h-3 w-3 text-[#c8ff2e]" />
                  <span>Custom</span>
                  <input
                    type="color"
                    value={captionColor !== 'auto' ? captionColor : '#FFE600'}
                    onChange={(e) => updateAppearance({ accentColor: e.target.value.toUpperCase() })}
                    className="sr-only"
                  />
                </label>
              </div>
            </div>
          </div>

              <AudioTrackMixerCard
                bgmTrack={bgmTrack}
                onChangeBgmTrack={setBgmTrack}
                voiceoverTrack={extraVoTrack}
                onChangeVoiceoverTrack={(track) => {
                  setExtraVoTrack(track);
                  setVoCues([]);
                  setActiveVoCue(null);
                  if (track) setAutoMatchVoDuration(true);
                }}
                studioAiVoiceover={studioAiVoiceover}
                disabled={isExportingPng || isExportingReel}
                onToast={onToast}
              />
            </div>
          </div>
        </div>

        {/* Pinned Dual Export Footer: Captioned PNG + Reel MP4 Video */}
        <div className="shrink-0 border-t border-white/10 bg-[#101014] px-4 py-2.5 pb-safe sm:px-5 md:px-6 md:py-3">
          <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
          {/* 1. Image Export */}
          <div className="flex items-center gap-2 md:flex-1">
            <button
              type="button"
              disabled={isExportingPng || isExportingReel}
              onClick={() => void handleExportPng(false)}
              className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-3 text-xs font-bold text-black hover:bg-white/90 disabled:opacity-50"
            >
              {isExportingPng ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ImageIcon className="h-4 w-4 shrink-0" />
              )}
              <span className="truncate">Download Image (PNG)</span>
            </button>
            {mobile && (
              <button
                type="button"
                disabled={isExportingPng || isExportingReel}
                onClick={() => void handleExportPng(true)}
                className="flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3 text-xs font-bold text-white hover:bg-white/15 disabled:opacity-50"
              >
                <Share2 className="h-4 w-4" />
                <span>Share</span>
              </button>
            )}
          </div>

          {/* 2. Reel Video Export */}
          <div className="flex-1 min-w-0 rounded-xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/[0.08] p-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="flex items-center gap-1 font-bold text-[#c8ff2e]">
                <Film className="h-3.5 w-3.5" />
                Export as Reel Video (MP4)
              </span>
              <div className="flex items-center gap-1 rounded-md bg-black/45 p-0.5 font-mono-num text-[10px]">
                {([5, 8, 10] as const).map((sec) => {
                  const active = !(autoMatchVoDuration && voMatchSeconds) && reelDuration === sec;
                  return (
                    <button
                      key={sec}
                      type="button"
                      disabled={isExportingReel}
                      onClick={() => {
                        setAutoMatchVoDuration(false);
                        setReelDuration(sec);
                      }}
                      className={`rounded px-1.5 py-0.5 font-bold ${
                        active ? 'bg-[#c8ff2e] text-black' : 'text-white/70'
                      }`}
                    >
                      {sec}s
                    </button>
                  );
                })}
                {voMatchSeconds && (
                  <button
                    type="button"
                    disabled={isExportingReel}
                    onClick={() => setAutoMatchVoDuration(true)}
                    title="Match Voiceover length"
                    className={`rounded px-1.5 py-0.5 font-bold ${
                      autoMatchVoDuration ? 'bg-[#c8ff2e] text-black' : 'text-white/70'
                    }`}
                  >
                    VO {voMatchSeconds}s
                  </button>
                )}
              </div>
            </div>

            {isExportingReel ? (
              <div className="space-y-1.5">
                <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
                  <div
                    style={{ width: `${reelPct}%` }}
                    className="h-full rounded-full bg-[#c8ff2e] transition-all duration-150"
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-white/80">
                  <span>Creating {effectiveReelDuration}s Photo Reel ({reelPct}%)</span>
                  <button
                    type="button"
                    onClick={() => exportAbortRef.current?.abort()}
                    className="font-semibold text-[#ff8aa0] underline"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isExportingPng}
                  onClick={() => void handleExportReel(false)}
                  className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#c8ff2e] px-2.5 text-xs font-bold text-black hover:bg-[#d5ff5c] disabled:opacity-50 sm:px-3"
                >
                  <Download className="h-4 w-4 shrink-0" />
                  <span className="truncate">Download {effectiveReelDuration}s Reel MP4</span>
                </button>
                {mobile && (
                  <button
                    type="button"
                    disabled={isExportingPng}
                    onClick={() => void handleExportReel(true)}
                    className="flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#c8ff2e]/55 bg-[#c8ff2e]/15 px-3 text-xs font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/25 disabled:opacity-50"
                  >
                    <Share2 className="h-4 w-4" />
                    <span>Share</span>
                  </button>
                )}
              </div>
            )}
          </div>
          </div>
        </div>
      </div>
    </div>
  );
};
