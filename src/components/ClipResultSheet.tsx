import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  CheckCircle2,
  Copy,
  Download,
  FileVideo,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Palette,
  Pencil,
  Plus,
  Share2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AudioMixTrack,
  RecordedClip,
  SubtitleAppearance,
  SubtitleCue,
  SubtitleFont,
  SubtitleLanguage,
  SubtitleStyle,
  VoiceoverTrack,
} from '../types/studio';
import { AudioTrackMixerCard } from './AudioTrackMixerCard';
import { exportVideoWithCaptions } from '../utils/captionExport';
import { formatBytes, formatDuration } from '../utils/hardwareTier';
import {
  cuesToSrt,
  expandLongCuesForReels,
  extractCompactWavChunks,
  parseTimestampedTranscriptToCues,
  type ExtractedWavChunk,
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

interface ClipResultSheetProps {
  clip: RecordedClip | null;
  allowDelete?: boolean;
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
  onSubtitlesUpdated?: (clipId: string, cues: SubtitleCue[]) => void;
  onClipExported?: (exported: RecordedClip) => void;
  onAppearanceChange?: (appearance: SubtitleAppearance) => void;
  onLanguageChange?: (language: SubtitleLanguage) => void;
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
  batchInfo = null,
  defaultLanguage = 'en-IN',
  defaultStyle = 'viral-gold',
  defaultFont = 'auto',
  defaultAccentColor = 'auto',
  studioAiVoiceover = null,
  onSubtitlesUpdated,
  onClipExported,
  onAppearanceChange,
  onLanguageChange,
  onClose,
  onDeleted,
  onToast,
}) => {
  const [videoUrl, setVideoUrl] = useState<string>('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [confirmDiscardLarge, setConfirmDiscardLarge] = useState(false);
  const [shareMenuTarget, setShareMenuTarget] = useState<'raw' | 'captioned' | null>(null);
  const [verifiedDuration, setVerifiedDuration] = useState<number | null>(null);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [showPreviewCaptions, setShowPreviewCaptions] = useState(true);
  const [activeCue, setActiveCue] = useState<{ text: string; progress: number } | null>(null);
  const [syncOffsetSec, setSyncOffsetSec] = useState(0);
  const [showCueEditor, setShowCueEditor] = useState(false);
  const [captionLang, setCaptionLang] = useState<SubtitleLanguage>(defaultLanguage);
  const [captionStyle, setCaptionStyle] = useState<SubtitleStyle>(defaultStyle);
  const [captionFont, setCaptionFont] = useState<SubtitleFont>(defaultFont);
  const [captionColor, setCaptionColor] = useState<string>(defaultAccentColor);
  const [isGeneratingCaptions, setIsGeneratingCaptions] = useState(false);
  const [captionStatus, setCaptionStatus] = useState('');
  const [captionError, setCaptionError] = useState('');

  const [captionedClip, setCaptionedClip] = useState<RecordedClip | null>(null);
  const [captionedCacheKey, setCaptionedCacheKey] = useState('');
  const [isExportingCaptioned, setIsExportingCaptioned] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ pct: number; cur: number; total: number } | null>(
    null,
  );

  const [videoFrameBox, setVideoFrameBox] = useState<{ width: number; height: number } | null>(null);
  const [isPreviewPlaying, setIsPreviewPlaying] = useState(false);
  const [isPreviewFullscreen, setIsPreviewFullscreen] = useState(false);

  const [originalAudioVol, setOriginalAudioVol] = useState(1);
  const [bgmTrack, setBgmTrack] = useState<AudioMixTrack | null>(null);
  const [extraVoTrack, setExtraVoTrack] = useState<AudioMixTrack | null>(null);
  const [bgmUrl, setBgmUrl] = useState('');
  const [extraVoUrl, setExtraVoUrl] = useState('');

  const previewStageRef = useRef<HTMLDivElement | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const firstCueInputRef = useRef<HTMLInputElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);
  const voAudioRef = useRef<HTMLAudioElement | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const measureVideoFrameBox = () => {
    const vid = previewVideoRef.current;
    if (!vid || !clip) return;
    const vw = vid.videoWidth || clip.width || 1080;
    const vh = vid.videoHeight || clip.height || 1920;
    const bw = vid.clientWidth;
    const bh = vid.clientHeight;
    if (bw > 0 && bh > 0 && vw > 0 && vh > 0) {
      const scale = Math.min(bw / vw, bh / vh);
      const nextW = Math.max(1, Math.round(vw * scale));
      const nextH = Math.max(1, Math.round(vh * scale));
      setVideoFrameBox((prev) =>
        prev && prev.width === nextW && prev.height === nextH
          ? prev
          : { width: nextW, height: nextH },
      );
    }
  };

  const clipRef = useRef(clip);
  clipRef.current = clip;
  const defaultPrefsRef = useRef({
    language: defaultLanguage,
    style: defaultStyle,
    font: defaultFont,
    accentColor: defaultAccentColor,
  });
  defaultPrefsRef.current = {
    language: defaultLanguage,
    style: defaultStyle,
    font: defaultFont,
    accentColor: defaultAccentColor,
  };

  const clipIdKey = clip?.id ?? '';
  const clipBlobKey = clip?.blob instanceof Blob ? clip.blob : null;

  useEffect(() => {
    const active = clipRef.current;
    const defaults = defaultPrefsRef.current;
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    setConfirmDelete(false);
    setSavedLocally(false);
    setConfirmDiscardLarge(false);
    setShareMenuTarget(null);
    setVerifiedDuration(null);
    setCues(active?.subtitles || []);
    setShowPreviewCaptions(true);
    setActiveCue(null);
    setSyncOffsetSec(0);
    setShowCueEditor(false);
    setCaptionLang(defaults.language);
    setCaptionStyle(defaults.style);
    setCaptionFont(defaults.font);
    setCaptionColor(defaults.accentColor);
    setIsGeneratingCaptions(false);
    setCaptionStatus('');
    setCaptionError('');
    setCaptionedClip(null);
    setCaptionedCacheKey('');
    setIsExportingCaptioned(false);
    setExportProgress(null);
    setVideoFrameBox(null);
    setIsPreviewPlaying(false);
    setOriginalAudioVol(1);
    setBgmTrack(null);
    setExtraVoTrack(null);

    if (!active || !(active.blob instanceof Blob)) {
      setVideoUrl('');
      return;
    }
    const url = URL.createObjectURL(active.blob);
    setVideoUrl(url);
    return () => {
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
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
  }, [clipBlobKey, clipIdKey]);

  useEffect(() => {
    const vid = previewVideoRef.current;
    if (!vid || !videoUrl || !clip) return;
    const measure = () => {
      const vw = vid.videoWidth || clip.width || 1080;
      const vh = vid.videoHeight || clip.height || 1920;
      const bw = vid.clientWidth;
      const bh = vid.clientHeight;
      if (bw > 0 && bh > 0 && vw > 0 && vh > 0) {
        const scale = Math.min(bw / vw, bh / vh);
        const nextW = Math.max(1, Math.round(vw * scale));
        const nextH = Math.max(1, Math.round(vh * scale));
        setVideoFrameBox((prev) =>
          prev && prev.width === nextW && prev.height === nextH
            ? prev
            : { width: nextW, height: nextH },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(vid);
    return () => ro.disconnect();
  }, [videoUrl, clip?.id, clip?.width, clip?.height, isPreviewFullscreen]);

  useEffect(() => {
    const handleFsChange = () => {
      const stage = previewStageRef.current;
      const fsEl = document.fullscreenElement;
      setIsPreviewFullscreen(Boolean(stage && fsEl === stage));
      requestAnimationFrame(() => measureVideoFrameBox());
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const togglePreviewFullscreen = async () => {
    const stage = previewStageRef.current;
    if (!stage) return;
    try {
      if (document.fullscreenElement === stage) {
        await document.exitFullscreen();
      } else if (stage.requestFullscreen) {
        await stage.requestFullscreen();
      } else {
        onToast('Fullscreen is unsupported on this browser.');
      }
    } catch {
      onToast('Fullscreen toggle blocked by browser.');
    }
  };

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

  const effectiveCues = useMemo(() => {
    if (!cues.length) return [];
    if (Math.abs(syncOffsetSec) < 0.01) return cues;
    return cues.map((c) => {
      const startSec = Math.max(0, Number((c.startSec + syncOffsetSec).toFixed(3)));
      const endSec = Math.max(startSec + 0.25, Number((c.endSec + syncOffsetSec).toFixed(3)));
      return { ...c, startSec, endSec };
    });
  }, [cues, syncOffsetSec]);

  const playbackCues = useMemo(() => expandLongCuesForReels(effectiveCues), [effectiveCues]);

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
    const vid = previewVideoRef.current;
    if (vid) {
      vid.volume = Math.max(0, Math.min(1, originalAudioVol));
      vid.muted = originalAudioVol < 0.01;
    }
    if (bgmAudioRef.current && bgmTrack) {
      bgmAudioRef.current.volume = Math.max(0, Math.min(1, bgmTrack.volume));
    }
    if (voAudioRef.current && extraVoTrack) {
      voAudioRef.current.volume = Math.max(0, Math.min(1, extraVoTrack.volume));
    }
  }, [bgmTrack, extraVoTrack, originalAudioVol]);

  const cuesCacheKey = useMemo(() => {
    if (!clip || (!effectiveCues.length && !bgmTrack && !extraVoTrack && originalAudioVol >= 0.99)) {
      return '';
    }
    const joined = effectiveCues.map((c) => `${c.startSec}-${c.endSec}:${c.text}`).join('|');
    return `${clip.id}:${captionStyle}:${captionFont}:${captionColor}:${originalAudioVol}:${bgmTrack?.id || ''}:${bgmTrack?.volume || 0}:${extraVoTrack?.id || ''}:${extraVoTrack?.volume || 0}:${joined}`;
  }, [
    bgmTrack,
    captionColor,
    captionFont,
    captionStyle,
    clip,
    effectiveCues,
    extraVoTrack,
    originalAudioVol,
  ]);

  const hasCachedCaptioned = Boolean(captionedClip && captionedCacheKey === cuesCacheKey);
  const activeStyleLabel =
    SUBTITLE_PRESETS.find((p) => p.key === captionStyle)?.label || captionStyle;

  const updateAppearance = (patch: Partial<SubtitleAppearance>) => {
    setShareMenuTarget(null);
    const nextStyle = patch.style ?? captionStyle;
    const nextFont = patch.font ?? captionFont;
    const nextColor = patch.accentColor ?? captionColor;
    if (patch.style !== undefined) setCaptionStyle(patch.style);
    if (patch.font !== undefined) setCaptionFont(patch.font);
    if (patch.accentColor !== undefined) setCaptionColor(patch.accentColor);
    onAppearanceChange?.({
      style: nextStyle,
      font: nextFont,
      accentColor: nextColor,
    });
  };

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

  const triggerClipDownload = (target: RecordedClip, isCaptioned: boolean, customToast?: string) => {
    const url = URL.createObjectURL(target.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = target.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    setSavedLocally(true);
    setConfirmDiscardLarge(false);
    onToast(
      customToast ||
        (isCaptioned
          ? `Saved Captioned ${target.isMp4 ? 'MP4' : 'Video'} (${activeStyleLabel})`
          : target.isMp4
            ? 'Raw Master MP4 saved to Downloads (0% compression)'
            : 'Raw Video saved to Downloads'),
    );
  };

  const hasAudioMix = Boolean(bgmTrack || extraVoTrack || originalAudioVol < 0.99);

  const ensureCaptionedClip = async (): Promise<RecordedClip | null> => {
    const exportCues = effectiveCues.filter((c) => c.text.trim().length > 0);
    if (!exportCues.length && !hasAudioMix) {
      onToast(
        effectiveCues.length > 0
          ? 'Caption box me apna text likhein pehle'
          : 'Pehle AI Captions generate karein, Write se likhein, ya BGM/Voiceover add karein',
      );
      if (effectiveCues.length > 0) {
        setShowCueEditor(true);
        requestAnimationFrame(() => firstCueInputRef.current?.focus());
      }
      return null;
    }
    if (captionedClip && captionedCacheKey === cuesCacheKey) {
      return captionedClip;
    }
    if (isExportingCaptioned) {
      return null;
    }

    const controller = new AbortController();
    exportAbortRef.current = controller;
    setIsExportingCaptioned(true);
    setExportProgress({ pct: 1, cur: 0, total: Math.max(1, displayDuration) });

    try {
      const rendered = await exportVideoWithCaptions({
        clip,
        cues: exportCues,
        appearance: currentAppearance,
        originalAudioVolume: originalAudioVol,
        bgmTrack,
        voiceoverTrack: extraVoTrack,
        signal: controller.signal,
        onProgress: (pct, cur, total) => setExportProgress({ pct, cur, total }),
      });
      setCaptionedClip(rendered);
      setCaptionedCacheKey(cuesCacheKey);
      onClipExported?.(rendered);
      return rendered;
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        onToast('Caption video export cancelled');
        return null;
      }
      const msg = err instanceof Error ? err.message : 'Could not render captioned video.';
      onToast(msg);
      return null;
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      setIsExportingCaptioned(false);
      setExportProgress(null);
    }
  };

  const handleDownloadRaw = (customToast?: string) => {
    triggerClipDownload(clip, false, customToast);
  };

  const handleDownloadCaptioned = async (customToast?: string) => {
    const rendered = await ensureCaptionedClip();
    if (!rendered) return;
    triggerClipDownload(rendered, true, customToast);
  };

  const handleDirectNativeShare = async (target: RecordedClip, isCaptioned: boolean) => {
    setShareMenuTarget(null);
    const tooLargeForShare = target.size > 300 * 1024 * 1024;
    if (!mobile || !navigator.share || tooLargeForShare) {
      triggerClipDownload(
        target,
        isCaptioned,
        tooLargeForShare
          ? `Saved! WhatsApp me 📎 → Document → ${target.name} chunein (full video, no 7s cut)`
          : undefined,
      );
      return;
    }
    try {
      const cleanMime = (target.mime || 'video/mp4').split(';')[0];
      const file = new File([target.blob], target.name, { type: cleanMime });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: isCaptioned ? 'Aroniqa Cam (With Captions)' : 'Aroniqa Cam (Raw Video)',
        });
        return;
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    }
    triggerClipDownload(target, isCaptioned);
  };

  const handleShareRawClick = () => {
    if (!mobile || !navigator.share) {
      handleDownloadRaw();
      return;
    }
    setShareMenuTarget((prev) => (prev === 'raw' ? null : 'raw'));
  };

  const handleShareCaptionedClick = async () => {
    const rendered = await ensureCaptionedClip();
    if (!rendered) return;
    if (!mobile || !navigator.share) {
      triggerClipDownload(rendered, true);
      return;
    }
    setShareMenuTarget((prev) => (prev === 'captioned' ? null : 'captioned'));
  };

  const handleAttemptClose = () => {
    if (needsSaveGuard && !confirmDiscardLarge) {
      setConfirmDiscardLarge(true);
      return;
    }
    exportAbortRef.current?.abort();
    onClose();
  };

  const lookupActiveCue = (list: SubtitleCue[], sec: number): { text: string; progress: number } | null => {
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (sec >= c.startSec && sec <= c.endSec) {
        const span = Math.max(0.15, c.endSec - c.startSec);
        const progress = Math.max(0, Math.min(1, (sec - c.startSec) / span));
        return { text: c.text, progress };
      }
    }
    return null;
  };

  const syncCueAtTime = (sec: number) => {
    if (!playbackCues.length) {
      setActiveCue((prev) => (prev ? null : prev));
      return;
    }
    const next = lookupActiveCue(playbackCues, sec);
    setActiveCue((prev) => {
      if (!next && !prev) return prev;
      if (next && prev && prev.text === next.text && Math.abs(prev.progress - next.progress) < 0.015) {
        return prev;
      }
      return next;
    });
  };

  useEffect(() => {
    if (!isPreviewPlaying || !videoUrl || !playbackCues.length) return;
    let rafId = 0;
    const step = () => {
      const vid = previewVideoRef.current;
      if (vid && !vid.paused && !vid.ended) {
        const sec = vid.currentTime || 0;
        const next = lookupActiveCue(playbackCues, sec);
        setActiveCue((prev) => {
          if (!next && !prev) return prev;
          if (next && prev && prev.text === next.text && Math.abs(prev.progress - next.progress) < 0.015) {
            return prev;
          }
          return next;
        });
        rafId = requestAnimationFrame(step);
      }
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [playbackCues, isPreviewPlaying, videoUrl]);

  const handleGenerateAiCaptions = async (targetLang?: SubtitleLanguage) => {
    if (isGeneratingCaptions || isExportingCaptioned) return;
    const effectiveLang = targetLang ?? captionLang;
    const langLabel =
      effectiveLang === 'hi-IN' ? 'Hindi' : effectiveLang === 'en-US' ? 'English' : 'Hinglish';
    setIsGeneratingCaptions(true);
    setCaptionError('');
    setShareMenuTarget(null);
    setCaptionStatus(`Extracting audio (${langLabel})...`);
    try {
      let extracted: { chunks: ExtractedWavChunk[]; totalDurationSec: number } | null = null;
      let usedVoiceoverSource = false;
      if (clip.audioBlob && clip.audioBlob.size > 512) {
        try {
          extracted = await extractCompactWavChunks(clip.audioBlob);
        } catch {
          extracted = null;
        }
      }
      if (!extracted) {
        try {
          extracted = await extractCompactWavChunks(clip.blob);
        } catch (videoAudioErr) {
          if (extraVoTrack?.blob && extraVoTrack.blob.size > 512) {
            setCaptionStatus(`Extracting Voiceover (${langLabel})...`);
            extracted = await extractCompactWavChunks(extraVoTrack.blob);
            usedVoiceoverSource = true;
          } else {
            const msg = videoAudioErr instanceof Error ? videoAudioErr.message : '';
            if (msg.toLowerCase().includes('silent') || msg.toLowerCase().includes('no spoken audio')) {
              throw new Error(
                'Is video me speech audio nahi hai — Voiceover add karein ya "Write" button se manual caption likhein.',
              );
            }
            throw videoAudioErr;
          }
        }
      }

      const { chunks } = extracted;
      const merged: SubtitleCue[] = [];

      for (let i = 0; i < chunks.length; i++) {
        setCaptionStatus(
          chunks.length > 1
            ? `${langLabel} Captions ${i + 1}/${chunks.length}...`
            : `Generating ${langLabel} Captions...`,
        );
        const res = await fetch('/api/captions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: chunks[i].audioBase64,
            mimeType: 'audio/wav',
            languageHint: effectiveLang,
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
        throw new Error('No clear speech detected in this audio.');
      }

      setCaptionedClip(null);
      setCaptionedCacheKey('');
      setSyncOffsetSec(0);
      setCues(numbered);
      setShowPreviewCaptions(true);
      setShowCueEditor(true);
      onSubtitlesUpdated?.(clip.id, numbered);
      if (previewVideoRef.current) {
        const cur = previewVideoRef.current.currentTime || 0;
        setActiveCue(lookupActiveCue(expandLongCuesForReels(numbered), cur));
      }
      onToast(
        usedVoiceoverSource
          ? `Generated ${numbered.length} ${langLabel} captions from Voiceover!`
          : `Generated ${numbered.length} ${langLabel} caption lines — ready for .SRT & Video Export`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Caption generation failed.';
      setCaptionError(msg);
      onToast(msg);
    } finally {
      setIsGeneratingCaptions(false);
      setCaptionStatus('');
    }
  };

  const handleSelectLanguage = (nextLang: SubtitleLanguage) => {
    if (isGeneratingCaptions || isExportingCaptioned) return;
    const changed = nextLang !== captionLang;
    setCaptionLang(nextLang);
    onLanguageChange?.(nextLang);
    if (changed && cues.length > 0) {
      void handleGenerateAiCaptions(nextLang);
    }
  };

  const applyCuesUpdate = (nextCues: SubtitleCue[], nextOffset = syncOffsetSec) => {
    setCaptionedClip(null);
    setCaptionedCacheKey('');
    setCues(nextCues);
    onSubtitlesUpdated?.(clip.id, nextCues);
    const cur = previewVideoRef.current?.currentTime || 0;
    const shifted =
      Math.abs(nextOffset) < 0.01
        ? nextCues
        : nextCues.map((c) => {
            const s = Math.max(0, Number((c.startSec + nextOffset).toFixed(3)));
            const e = Math.max(s + 0.25, Number((c.endSec + nextOffset).toFixed(3)));
            return { ...c, startSec: s, endSec: e };
          });
    setActiveCue(lookupActiveCue(expandLongCuesForReels(shifted), cur));
  };

  const handleSplitLongCuesIntoBeats = () => {
    const split = expandLongCuesForReels(cues);
    if (split.length <= cues.length) return;
    applyCuesUpdate(split);
    onToast(`Split into ${split.length} crisp caption beats!`);
  };

  const handleAddManualCue = () => {
    const dur = Math.max(2, displayDuration || 5);
    const cur = previewVideoRef.current?.currentTime || 0;
    const startSec = cur > 0.2 && cur < dur - 0.5 ? Number(cur.toFixed(1)) : 0;
    const endSec = Number(Math.min(dur, Math.max(startSec + 2.5, startSec + Math.min(dur, 4))).toFixed(1));
    const sample: SubtitleCue[] = [{ id: 1, startSec, endSec, text: '' }];
    setSyncOffsetSec(0);
    setShowPreviewCaptions(true);
    setShowCueEditor(true);
    applyCuesUpdate(sample, 0);
    requestAnimationFrame(() => {
      firstCueInputRef.current?.focus();
    });
  };

  const handleAppendCueLine = () => {
    const dur = Math.max(2, displayDuration || 5);
    const last = cues[cues.length - 1];
    const startSec = last ? Number(Math.min(dur - 0.5, last.endSec).toFixed(1)) : 0;
    const endSec = Number(Math.min(dur, startSec + 3).toFixed(1));
    const nextId = cues.reduce((m, c) => Math.max(m, c.id), 0) + 1;
    const next = [...cues, { id: nextId, startSec, endSec: Math.max(startSec + 0.5, endSec), text: '' }];
    setShowPreviewCaptions(true);
    setShowCueEditor(true);
    applyCuesUpdate(next);
  };

  const handleDeleteCueLine = (cueId: number) => {
    const remaining = cues.filter((c) => c.id !== cueId).map((c, idx) => ({ ...c, id: idx + 1 }));
    if (remaining.length === 0) {
      setShowCueEditor(false);
    }
    applyCuesUpdate(remaining);
  };

  const handleCueTimeEdit = (cueId: number, field: 'startSec' | 'endSec', rawVal: string) => {
    const num = Number(rawVal);
    if (!Number.isFinite(num) || num < 0) return;
    const dur = Math.max(1, displayDuration || 60);
    const clamped = Math.min(dur, Number(num.toFixed(1)));
    const next = cues.map((c) => {
      if (c.id !== cueId) return c;
      if (field === 'startSec') {
        const s = clamped;
        const e = Math.max(s + 0.3, c.endSec);
        return { ...c, startSec: s, endSec: e };
      }
      const e = Math.max(c.startSec + 0.3, clamped);
      return { ...c, endSec: e };
    });
    applyCuesUpdate(next);
  };

  const syncExtraAudioPlayback = (playing: boolean, currentSec: number) => {
    const bgmEl = bgmAudioRef.current;
    if (bgmEl && bgmUrl && bgmTrack) {
      bgmEl.volume = Math.max(0, Math.min(1, bgmTrack.volume));
      const bgmDur = Number.isFinite(bgmEl.duration) && bgmEl.duration > 0 ? bgmEl.duration : 0;
      if (bgmDur > 0) {
        bgmEl.currentTime = currentSec % bgmDur;
      }
      if (playing) bgmEl.play().catch(() => {});
      else bgmEl.pause();
    }
    const voEl = voAudioRef.current;
    if (voEl && extraVoUrl && extraVoTrack) {
      voEl.volume = Math.max(0, Math.min(1, extraVoTrack.volume));
      const voDur = Number.isFinite(voEl.duration) && voEl.duration > 0 ? voEl.duration : 9999;
      if (currentSec < voDur) {
        voEl.currentTime = currentSec;
        if (playing) voEl.play().catch(() => {});
        else voEl.pause();
      } else {
        voEl.pause();
      }
    }
  };

  const handleCueTextEdit = (cueId: number, nextText: string) => {
    const updated = cues.map((c) => (c.id === cueId ? { ...c, text: nextText } : c));
    applyCuesUpdate(updated);
  };

  const handleAdjustSyncOffset = (deltaSec: number) => {
    setCaptionedClip(null);
    setCaptionedCacheKey('');
    const next = Math.max(-1.5, Math.min(1.5, Number((syncOffsetSec + deltaSec).toFixed(1))));
    setSyncOffsetSec(next);
    if (previewVideoRef.current) {
      const cur = previewVideoRef.current.currentTime || 0;
      const shifted = cues.map((c) => {
        const s = Math.max(0, Number((c.startSec + next).toFixed(3)));
        const e = Math.max(s + 0.25, Number((c.endSec + next).toFixed(3)));
        return { ...c, startSec: s, endSec: e };
      });
      setActiveCue(lookupActiveCue(expandLongCuesForReels(shifted), cur));
    }
  };

  const handleDownloadSrt = () => {
    if (!playbackCues.length) return;
    const srtContent = cuesToSrt(playbackCues);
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
    if (!playbackCues.length) return;
    const plain = playbackCues.map((c) => c.text).join('\n');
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
    exportAbortRef.current?.abort();
    onDeleted?.(clip.id);
  };

  const activeShareTargetClip =
    shareMenuTarget === 'captioned' && captionedClip ? captionedClip : clip;
  const activeShareIsCaptioned = shareMenuTarget === 'captioned' && Boolean(captionedClip);

  return (
    <div
      onClick={handleAttemptClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-[#131317] max-h-[92dvh] md:max-w-3xl md:rounded-2xl lg:max-w-4xl"
      >
        {/* Pinned Header */}
        <div className="shrink-0 border-b border-white/10 px-4 pt-3 pb-3 sm:px-5 md:px-6 md:pt-4">
          <div className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-white/20 md:hidden" />

          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate font-display text-base font-bold text-white">
                {allowDelete ? clip.name : 'Reel Ready'}
              </h2>
              <p className="mt-0.5 truncate font-mono-num text-xs text-white/60">
                {clip.width}×{clip.height} · {clip.fps} FPS
                {bitrateMbps ? ` · ${bitrateMbps}` : ''} · {formatBytes(clip.size)} ·{' '}
                {clip.isMp4 ? 'H.264 MP4' : 'WebM'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleAttemptClose}
              aria-label="Close preview"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {batchInfo && batchInfo.total > 1 && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-[#c8ff2e]/30 bg-[#c8ff2e]/10 px-2.5 py-1.5 text-[11px]">
              <button
                type="button"
                disabled={batchInfo.index <= 0 || isExportingCaptioned || isGeneratingCaptions}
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
                disabled={batchInfo.index >= batchInfo.total - 1 || isExportingCaptioned || isGeneratingCaptions}
                onClick={() => batchInfo.onSelectIndex(batchInfo.index + 1)}
                className="rounded-lg border border-white/15 bg-black/45 px-2.5 py-1 font-semibold text-white hover:bg-white/10 disabled:opacity-40"
              >
                Next →
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Middle Content (1-col Mobile, 2-col Laptop Studio) */}
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-3 sm:px-5 md:px-6">
          <div className="space-y-3 md:grid md:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] md:items-start md:gap-5 md:space-y-0">
            {/* Left Column: Preview, Specs & Platform Status */}
            <div className="space-y-3">
              {confirmDiscardLarge && (
                <div className="rounded-2xl border border-amber-400/50 bg-amber-500/15 p-3 text-left">
                  <div className="flex items-start gap-2 text-xs text-amber-100">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <div>
                      <p className="font-bold text-amber-200">
                        Long Master ({formatBytes(clip.size)}) abhi phone me save nahi hui hai!
                      </p>
                      <p className="mt-0.5 text-[11px] text-white/80">
                        250 MB+ files browser Gallery me save nahi hoti — band karne se pehle Download dabayein.
                      </p>
                    </div>
                  </div>
                  <div className="mt-2.5 flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleDownloadRaw()}
                      className="flex-1 rounded-xl bg-[#c8ff2e] px-3 py-2 text-xs font-bold text-black hover:bg-[#d5ff5c]"
                    >
                      Download Raw MP4
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        exportAbortRef.current?.abort();
                        onClose();
                      }}
                      className="rounded-xl border border-white/20 bg-black/40 px-3 py-2 text-xs font-semibold text-white/80 hover:text-white"
                    >
                      Discard &amp; Close
                    </button>
                  </div>
                </div>
              )}

              {videoUrl && (
                <div
                  ref={previewStageRef}
                  className={`relative overflow-hidden bg-black ${
                    isPreviewFullscreen ? 'flex h-screen w-screen items-center justify-center' : 'rounded-2xl'
                  }`}
                >
                  {bgmUrl && <audio ref={bgmAudioRef} src={bgmUrl} loop preload="auto" className="hidden" />}
                  {extraVoUrl && <audio ref={voAudioRef} src={extraVoUrl} preload="auto" className="hidden" />}
                  {playbackCues.length > 0 && showPreviewCaptions && (
                    <span className="pointer-events-none absolute top-2 left-2 z-10 rounded-full border border-[#c8ff2e]/40 bg-black/70 px-2 py-0.5 text-[10px] font-bold text-[#c8ff2e] backdrop-blur-sm">
                      Live Preview
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void togglePreviewFullscreen()}
                    aria-label={isPreviewFullscreen ? 'Exit Fullscreen' : 'Fullscreen with Captions'}
                    title={isPreviewFullscreen ? 'Exit Fullscreen' : 'Fullscreen with Captions'}
                    className="absolute top-2 right-2 z-10 flex h-8 items-center gap-1 rounded-full border border-white/20 bg-black/70 px-2.5 text-[10px] font-semibold text-white backdrop-blur-sm hover:bg-black/90"
                  >
                    {isPreviewFullscreen ? <Minimize2 className="h-3.5 w-3.5 text-[#c8ff2e]" /> : <Maximize2 className="h-3.5 w-3.5 text-[#c8ff2e]" />}
                    <span>{isPreviewFullscreen ? 'Exit' : 'Full'}</span>
                  </button>
              <video
                ref={previewVideoRef}
                src={videoUrl}
                poster={clip.thumb || undefined}
                controls
                controlsList="nofullscreen"
                playsInline
                preload="auto"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0.2) {
                    setVerifiedDuration(d);
                  }
                  e.currentTarget.volume = Math.max(0, Math.min(1, originalAudioVol));
                  e.currentTarget.muted = originalAudioVol < 0.01;
                  measureVideoFrameBox();
                }}
                onPlay={(e) => {
                  const cur = e.currentTarget.currentTime || 0;
                  setIsPreviewPlaying(true);
                  syncCueAtTime(cur);
                  syncExtraAudioPlayback(true, cur);
                }}
                onPause={(e) => {
                  setIsPreviewPlaying(false);
                  syncExtraAudioPlayback(false, e.currentTarget.currentTime || 0);
                }}
                onEnded={() => {
                  setIsPreviewPlaying(false);
                  syncExtraAudioPlayback(false, 0);
                }}
                onTimeUpdate={(e) => syncCueAtTime(e.currentTarget.currentTime)}
                onSeeked={(e) => {
                  syncCueAtTime(e.currentTarget.currentTime);
                  syncExtraAudioPlayback(!e.currentTarget.paused, e.currentTarget.currentTime || 0);
                }}
                className={
                  isPreviewFullscreen
                    ? 'h-full w-full bg-black object-contain'
                    : 'max-h-[26dvh] w-full bg-black object-contain sm:max-h-[32vh] md:max-h-[42vh]'
                }
              />
              {showPreviewCaptions &&
                ((activeCue?.text && activeCue.text.trim()) ||
                  (!isPreviewPlaying &&
                  (previewVideoRef.current?.currentTime || 0) < 0.25 &&
                  playbackCues.length > 0 &&
                  playbackCues[0].text.trim()
                    ? playbackCues[0].text
                    : '')) &&
                videoFrameBox &&
                videoFrameBox.width > 0 && (() => {
                  const previewRaw =
                    (activeCue?.text && activeCue.text.trim()) ||
                    (!isPreviewPlaying &&
                    (previewVideoRef.current?.currentTime || 0) < 0.25 &&
                    playbackCues.length > 0
                      ? playbackCues[0].text
                      : '');
                  if (!previewRaw.trim()) return null;
                  const hasTwoTone =
                    resolvedVisuals.highlightColor.toLowerCase() !==
                    resolvedVisuals.textColor.toLowerCase();
                  const parts = splitCaptionForLiveWord(previewRaw, activeCue?.progress);
                  const activeBgChip = !hasTwoTone && resolvedVisuals.bgType !== 'none';
                  return (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                      <div
                        style={{
                          width: `${videoFrameBox.width}px`,
                          height: `${videoFrameBox.height}px`,
                        }}
                        className="relative overflow-hidden"
                      >
                        <div
                          style={{
                            bottom: `${Math.max(52, Math.round(videoFrameBox.height * 0.25))}px`,
                          }}
                          className="absolute right-[8%] left-[8%] flex justify-center"
                        >
                          <span
                            style={{
                              ...previewTextStyle,
                              fontSize: `${Math.max(
                                9.5,
                                Math.min(
                                  isPreviewFullscreen ? 28 : 13.5,
                                  videoFrameBox.width * (resolvedVisuals.uppercase ? 0.06 : 0.056),
                                ),
                              ).toFixed(1)}px`,
                            }}
                            className={`max-w-full break-words rounded-md text-center leading-tight ${
                              resolvedVisuals.bgType === 'none' ? 'px-1 py-0.5' : 'px-2 py-0.5 shadow-lg'
                            }`}
                          >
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
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 text-center">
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
              <span className={`block truncate text-xs font-bold ${clip.isMp4 ? 'text-[#c8ff2e]' : 'text-amber-400'}`}>
                {clip.isMp4 ? 'IG H.264 MP4' : 'WebM'}
              </span>
            </div>
          </div>

          {durationMismatch && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <p>
                Video container plays <span className="font-semibold text-white">{formatDuration(displayDuration)}</span>{' '}
                (timer was {formatDuration(clip.duration)}). Check preview before uploading.
              </p>
            </div>
          )}

              {/* Platform Readiness Strip: WhatsApp · Instagram · YouTube (shown in left column on Laptop) */}
              <div className="hidden md:grid grid-cols-3 gap-1.5 text-center text-[10px]">
                <div className="rounded-xl border border-white/10 bg-black/35 px-2 py-1.5">
                  <div className="text-white/50">WhatsApp</div>
                  <div className={`mt-0.5 font-bold ${overWhatsAppDocLimit ? 'text-amber-300' : 'text-[#c8ff2e]'}`}>
                    {overWhatsAppDocLimit ? '>2 GB Limit' : needsWhatsAppDoc ? 'Use 📎 Document' : 'Ready'}
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-black/35 px-2 py-1.5">
                  <div className="text-white/50">Instagram</div>
                  <div className={`mt-0.5 font-bold ${overIgReelsLimit ? 'text-amber-300' : clip.isMp4 ? 'text-[#c8ff2e]' : 'text-amber-300'}`}>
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
            </div>

            {/* Right Column: Captions, Styles, BGM & Extra Voiceover */}
            <div className="space-y-3">
              {/* Subtitles, Style & AI .SRT Generator */}
              <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Captions className="h-4 w-4 text-[#c8ff2e]" />
                <span className="text-xs font-semibold text-white">Captions &amp; .SRT</span>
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
                    disabled={isGeneratingCaptions || isExportingCaptioned}
                    onClick={() => handleSelectLanguage(lang.k)}
                    className={`h-7 rounded-md px-2 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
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
                disabled={isGeneratingCaptions || isExportingCaptioned}
                onClick={() => void handleGenerateAiCaptions()}
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#c8ff2e] px-3 text-xs font-bold text-black transition-colors hover:bg-[#d5ff5c] disabled:opacity-60 whitespace-nowrap"
              >
                {isGeneratingCaptions ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{captionStatus || 'Generating...'}</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{cues.length > 0 ? 'Regenerate AI Captions' : 'Generate AI Captions'}</span>
                  </>
                )}
              </button>

              {cues.length === 0 && (
                <button
                  type="button"
                  disabled={isGeneratingCaptions || isExportingCaptioned}
                  onClick={handleAddManualCue}
                  className="flex h-10 items-center gap-1 rounded-xl border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 whitespace-nowrap"
                >
                  <Pencil className="h-3.5 w-3.5 text-[#c8ff2e]" />
                  <span>Write</span>
                </button>
              )}

              {cues.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleDownloadSrt}
                    className="flex h-10 items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5 text-[#c8ff2e]" />
                    <span>.SRT</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyCaptions}
                    aria-label="Copy captions text"
                    title="Copy captions text"
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-black/40 text-white/80 hover:bg-white/10"
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPreviewCaptions((v) => !v)}
                    className={`flex h-10 items-center rounded-xl border px-3 text-xs font-bold transition-colors ${
                      showPreviewCaptions
                        ? 'border-[#c8ff2e]/60 bg-[#c8ff2e]/15 text-[#c8ff2e]'
                        : 'border-white/15 bg-black/40 text-white/60'
                    }`}
                  >
                    CC
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCueEditor((v) => !v)}
                    aria-label="Edit caption lines and sync timing"
                    title="Edit text & timing"
                    className={`flex h-10 items-center gap-1 rounded-xl border px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      showCueEditor
                        ? 'border-white bg-white text-black'
                        : 'border-white/15 bg-black/40 text-white/80 hover:bg-white/10'
                    }`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Edit</span>
                  </button>
                </>
              )}
            </div>

            {cues.length > 0 && (
              <div className="mt-2.5 space-y-2.5 border-t border-white/10 pt-2.5">
                {showCueEditor && (
                  <div className="space-y-2 rounded-xl border border-[#c8ff2e]/35 bg-black/55 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-[#c8ff2e]">
                        Manual &amp; Line Editor ({effectiveCues.length})
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        {playbackCues.length > effectiveCues.length && (
                          <button
                            type="button"
                            onClick={handleSplitLongCuesIntoBeats}
                            title="Split long paragraph into editable 1-2 line timed beats"
                            className="flex h-7 items-center gap-1 rounded-md border border-[#c8ff2e]/50 bg-[#c8ff2e]/15 px-2 text-[10px] font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/25"
                          >
                            Split ({playbackCues.length})
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleAppendCueLine}
                          className="flex h-7 items-center gap-1 rounded-md bg-[#c8ff2e] px-2 text-[11px] font-bold text-black hover:bg-[#d5ff5c]"
                        >
                          <Plus className="h-3 w-3" />
                          Add Line
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAdjustSyncOffset(-0.1)}
                          title="Shift all lines 0.1s earlier"
                          className="flex h-7 items-center gap-0.5 rounded-md border border-white/15 bg-white/10 px-1.5 text-[10px] font-semibold text-white hover:bg-white/15"
                        >
                          <Minus className="h-3 w-3" />
                          0.1s
                        </button>
                        {Math.abs(syncOffsetSec) >= 0.05 && (
                          <button
                            type="button"
                            onClick={() => handleAdjustSyncOffset(-syncOffsetSec)}
                            className="h-7 rounded-md border border-white/10 px-1.5 text-[10px] font-semibold text-white/65 hover:text-white"
                          >
                            Reset
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleAdjustSyncOffset(0.1)}
                          title="Shift all lines 0.1s later"
                          className="flex h-7 items-center gap-0.5 rounded-md border border-white/15 bg-white/10 px-1.5 text-[10px] font-semibold text-white hover:bg-white/15"
                        >
                          <Plus className="h-3 w-3" />
                          0.1s
                        </button>
                      </div>
                    </div>

                    <div className="max-h-44 space-y-2 overflow-y-auto pr-0.5">
                      {cues.map((cue, idx) => (
                        <div key={cue.id} className="space-y-1 rounded-lg border border-white/10 bg-white/[0.03] p-1.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              ref={idx === 0 ? firstCueInputRef : undefined}
                              type="text"
                              value={cue.text}
                              placeholder="Apna caption yahan likhein..."
                              onChange={(e) => handleCueTextEdit(cue.id, e.target.value)}
                              className="h-8 min-w-0 flex-1 rounded-md border border-white/20 bg-black/70 px-2.5 text-xs text-white placeholder:text-white/40 outline-none focus:border-[#c8ff2e]"
                            />
                            <button
                              type="button"
                              aria-label="Delete caption line"
                              title="Delete line"
                              onClick={() => handleDeleteCueLine(cue.id)}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-white/15 bg-black/50 text-white/65 hover:border-[#ff4d6d]/60 hover:text-[#ff8aa0]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-white/65">
                            <div className="flex items-center gap-1 font-mono-num">
                              <span>Start</span>
                              <input
                                type="number"
                                step="0.1"
                                min="0"
                                value={cue.startSec}
                                onChange={(e) => handleCueTimeEdit(cue.id, 'startSec', e.target.value)}
                                className="h-6 w-14 rounded border border-white/15 bg-black/60 px-1.5 text-[10px] text-white outline-none focus:border-[#c8ff2e]"
                              />
                              <span>s → End</span>
                              <input
                                type="number"
                                step="0.1"
                                min="0.3"
                                value={cue.endSec}
                                onChange={(e) => handleCueTimeEdit(cue.id, 'endSec', e.target.value)}
                                className="h-6 w-14 rounded border border-white/15 bg-black/60 px-1.5 text-[10px] text-white outline-none focus:border-[#c8ff2e]"
                              />
                              <span>s</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (previewVideoRef.current) {
                                  const t = Math.max(0, cue.startSec + syncOffsetSec + 0.02);
                                  previewVideoRef.current.currentTime = t;
                                  syncCueAtTime(t);
                                }
                              }}
                              className="rounded bg-white/10 px-2 py-0.5 font-semibold text-[#c8ff2e] hover:bg-white/20"
                            >
                              Preview @ {(cue.startSec + syncOffsetSec).toFixed(1)}s
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-white/70">Trending Styles</span>
                  <button
                    type="button"
                    disabled={isExportingCaptioned}
                    onClick={() => updateAppearance(getAutoNextTrendingPreset(captionStyle))}
                    className="flex items-center gap-1 rounded-md border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 px-2 py-0.5 text-[10px] font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20 disabled:opacity-50"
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
                      disabled={isExportingCaptioned}
                      onClick={() => updateAppearance({ style: st.key })}
                      className={`flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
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
                      disabled={isExportingCaptioned}
                      onClick={() => updateAppearance({ font: f.key })}
                      style={
                        f.key !== 'auto'
                          ? { fontFamily: f.cssFamily, fontStyle: f.italic ? 'italic' : 'normal' }
                          : undefined
                      }
                      className={`h-7 rounded-md border px-2 text-[11px] font-bold transition-colors disabled:opacity-50 ${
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
                        disabled={isExportingCaptioned}
                        title={sw.label}
                        onClick={() => updateAppearance({ accentColor: sw.value })}
                        className={`flex h-7 items-center gap-1 rounded-full border px-2 text-[10px] font-semibold transition-all disabled:opacity-50 ${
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
                      disabled={isExportingCaptioned}
                      value={captionColor !== 'auto' ? captionColor : '#FFE600'}
                      onChange={(e) => updateAppearance({ accentColor: e.target.value.toUpperCase() })}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>
            )}

            {captionError && (
              <p className="mt-2 text-[11px] leading-relaxed text-[#ff8aa0]">{captionError}</p>
            )}
            {playbackCues.length > 0 && !captionError && (
              <p className="mt-2 text-[11px] text-white/60">
                {playbackCues.length > effectiveCues.length
                  ? `${playbackCues.length} sequential 1-2 line beats ready (poora caption bina video dhake chalega).`
                  : showCueEditor
                    ? `${playbackCues.filter((c) => c.text.trim()).length} caption line${playbackCues.filter((c) => c.text.trim()).length === 1 ? '' : 's'} ready.`
                    : `${playbackCues.filter((c) => c.text.trim()).length} caption line${playbackCues.filter((c) => c.text.trim()).length === 1 ? '' : 's'} ready — tap Edit above to view or adjust timing.`}
              </p>
            )}
          </div>

          <AudioTrackMixerCard
            showOriginalSlider
            originalVolume={originalAudioVol}
            onChangeOriginalVolume={(v) => {
              setCaptionedClip(null);
              setCaptionedCacheKey('');
              setOriginalAudioVol(v);
            }}
            bgmTrack={bgmTrack}
            onChangeBgmTrack={(track) => {
              setCaptionedClip(null);
              setCaptionedCacheKey('');
              setBgmTrack(track);
            }}
            voiceoverTrack={extraVoTrack}
            onChangeVoiceoverTrack={(track) => {
              setCaptionedClip(null);
              setCaptionedCacheKey('');
              setExtraVoTrack(track);
            }}
            studioAiVoiceover={studioAiVoiceover}
            disabled={isExportingCaptioned || isGeneratingCaptions}
            onToast={onToast}
          />

              {/* Platform Readiness Strip: WhatsApp · Instagram · YouTube (Mobile position) */}
              <div className="grid grid-cols-3 gap-1.5 text-center text-[10px] md:hidden">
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

              <div className="flex items-start gap-2 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-[11px] leading-relaxed text-white/70">
                <CheckCircle2 className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${clip.isMp4 ? 'text-[#c8ff2e]' : 'text-amber-400'}`} />
                <div>
                  {clip.isMp4 ? (
                    <>
                      Raw stays 100% uncompressed ({bitrateMbps || 'master bitrate'}).{' '}
                      {needsWhatsAppDoc && !overWhatsAppDocLimit
                        ? 'WhatsApp full video ke liye Save → 📎 Document bhejein (no 7s cut).'
                        : isUhd4k
                          ? '4K is best for YouTube; IG Reels auto-scales 4K to 1080p.'
                          : 'Use both Raw & Captioned exports freely across Instagram, WhatsApp & YouTube.'}
                    </>
                  ) : (
                    'Browser recorded WebM. Use Chrome on Android or Safari on iOS for native H.264 MP4.'
                  )}
                </div>
              </div>

              {allowDelete && (
                <button
                  type="button"
                  onClick={handleDeleteClick}
                  className={`flex h-11 w-full items-center justify-center gap-2 rounded-xl border px-4 text-xs font-bold transition-colors ${
                    confirmDelete
                      ? 'border-[#ff2d55] bg-[#ff2d55] text-white'
                      : 'border-[#ff2d55]/45 text-[#ff8aa0] hover:bg-[#ff2d55]/10'
                  }`}
                >
                  <Trash2 className="h-4 w-4" />
                  {confirmDelete ? 'Tap again to Delete Clip' : 'Delete Clip'}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Pinned Dual Export Footer: Raw Video + Video with Captions */}
        <div className="shrink-0 border-t border-white/10 bg-[#101014] px-4 py-2.5 pb-safe sm:px-5 md:px-6 md:py-3">
          {shareMenuTarget && mobile && (
            <div className="mb-2 space-y-1.5 rounded-xl border border-[#c8ff2e]/35 bg-[#c8ff2e]/10 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-white">
                  Share {activeShareIsCaptioned ? 'Captioned Video' : 'Raw Video'} (best quality):
                </p>
                <button
                  type="button"
                  onClick={() => setShareMenuTarget(null)}
                  className="text-[11px] font-semibold text-white/65 hover:text-white"
                >
                  Close
                </button>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShareMenuTarget(null);
                  triggerClipDownload(
                    activeShareTargetClip,
                    activeShareIsCaptioned,
                    `Saved! WhatsApp me 📎 → Document → ${activeShareTargetClip.name} select karein (no 7s cut)`,
                  );
                }}
                className={`flex h-10 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-xs font-bold ${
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
                  setShareMenuTarget(null);
                  triggerClipDownload(
                    activeShareTargetClip,
                    activeShareIsCaptioned,
                    overIgReelsLimit
                      ? 'Saved MP4! Open Instagram / YouTube app → + → pick from Gallery'
                      : 'Saved MP4! Open Instagram → + → pick from Gallery (Upload at highest quality)',
                  );
                }}
                className={`flex h-10 w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-xs font-bold ${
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
              {!unsafeForBrowserShare && (
                <button
                  type="button"
                  onClick={() => void handleDirectNativeShare(activeShareTargetClip, activeShareIsCaptioned)}
                  className="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-white/15 bg-black/40 px-3 text-left text-xs font-semibold text-white hover:bg-black/60"
                >
                  <span>Direct Share Sheet</span>
                  <Share2 className="h-3.5 w-3.5 shrink-0 text-white/70" />
                </button>
              )}
            </div>
          )}

          <div className="flex flex-col gap-2 md:flex-row md:items-stretch md:gap-3">
          {/* Option 1: Raw Video (Original 0% compression) */}
          <div className="flex-1 min-w-0 rounded-xl border border-white/10 bg-black/45 p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-bold text-white">1. Raw Video (No Captions)</span>
              <span className="shrink-0 font-mono-num text-white/55">
                {formatBytes(clip.size)} · Original
              </span>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={isExportingCaptioned}
                onClick={() => handleDownloadRaw()}
                className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-white px-2.5 text-xs font-bold text-black hover:bg-white/90 disabled:opacity-50 sm:px-3"
              >
                <Download className="h-4 w-4 shrink-0" />
                <span className="truncate">Download Raw {clip.isMp4 ? 'MP4' : 'Video'}</span>
              </button>
              <button
                type="button"
                disabled={isExportingCaptioned}
                onClick={handleShareRawClick}
                className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3 text-xs font-bold text-white hover:bg-white/15 disabled:opacity-50 whitespace-nowrap sm:px-3.5"
              >
                <Share2 className="h-4 w-4 shrink-0" />
                <span>Share</span>
              </button>
            </div>
          </div>

          {/* Option 2: Video with Captions &/or BGM + Voiceover */}
          {(cues.length > 0 || hasAudioMix) && (
            <div className="flex-1 min-w-0 rounded-xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/[0.08] p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-bold text-[#c8ff2e]">
                  {cues.length > 0 && hasAudioMix
                    ? '2. Video with Captions & Audio Mix'
                    : cues.length > 0
                      ? '2. Video with Captions'
                      : originalAudioVol < 0.99 && !bgmTrack && !extraVoTrack
                        ? '2. Video with Muted Audio'
                        : '2. Video with BGM / Voiceover'}
                </span>
                <span className="shrink-0 font-mono-num text-white/75">
                  {hasCachedCaptioned && captionedClip
                    ? `Ready · ${formatBytes(captionedClip.size)}`
                    : cues.length > 0
                      ? `${cues.length} lines · ${activeStyleLabel}`
                      : bgmTrack || extraVoTrack
                        ? `${bgmTrack ? 'BGM' : ''}${bgmTrack && extraVoTrack ? ' + ' : ''}${extraVoTrack ? 'VO' : ''}`
                        : `Orig ${Math.round(originalAudioVol * 100)}%`}
                </span>
              </div>

              {isExportingCaptioned && exportProgress ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-white/85">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#c8ff2e]" />
                      {cues.length > 0 ? 'Rendering captions & audio' : 'Mixing audio'} ({exportProgress.pct}%)
                    </span>
                    <span className="font-mono-num text-white/65">
                      {formatDuration(exportProgress.cur)} / {formatDuration(exportProgress.total)}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
                    <div
                      style={{ width: `${exportProgress.pct}%` }}
                      className="h-full rounded-full bg-[#c8ff2e] transition-all duration-150"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => exportAbortRef.current?.abort()}
                    className="flex h-10 w-full items-center justify-center rounded-xl border border-white/20 bg-black/50 text-xs font-semibold text-white/85 hover:bg-white/10"
                  >
                    Cancel Export
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={isGeneratingCaptions}
                    onClick={() => void handleDownloadCaptioned()}
                    className="flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#c8ff2e] px-2.5 text-xs font-bold text-black hover:bg-[#d5ff5c] disabled:opacity-50 sm:px-3"
                  >
                    <Download className="h-4 w-4 shrink-0" />
                    <span className="truncate">
                      {cues.length > 0 && hasAudioMix
                        ? 'Download + Captions & Mix'
                        : cues.length > 0
                          ? 'Download + Captions'
                          : 'Download Mixed Video'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isGeneratingCaptions}
                    onClick={() => void handleShareCaptionedClick()}
                    className="flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-[#c8ff2e]/55 bg-[#c8ff2e]/15 px-3 text-xs font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/25 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Share2 className="h-4 w-4 shrink-0" />
                    <span>Share</span>
                  </button>
                </div>
              )}
            </div>
          )}
          </div>
        </div>
      </div>
    </div>
  );
};
