import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Captions,
  Check,
  Download,
  FileText,
  FlipHorizontal2,
  Grid3X3,
  Image as ImageIcon,
  Layers,
  Loader2,
  Mic,
  MicOff,
  QrCode,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  SplitSquareVertical,
  SunMedium,
  SwitchCamera,
  Unplug,
  Upload,
  Usb,
  Video,
  WifiOff,
  Zap,
  ZapOff,
} from 'lucide-react';
import {
  useCameraStudio,
  type CompanionLayoutMode,
  type MirrorMode,
} from './hooks/useCameraStudio';
import { useCompanionPair, type CompanionMode } from './hooks/useCompanionPair';
import { useLiveCaptions } from './hooks/useLiveCaptions';

const ClipResultSheet = lazy(() =>
  import('./components/ClipResultSheet').then((m) => ({ default: m.ClipResultSheet })),
);
const FormatSheet = lazy(() =>
  import('./components/FormatSheet').then((m) => ({ default: m.FormatSheet })),
);
const GalleryModal = lazy(() =>
  import('./components/GalleryModal').then((m) => ({ default: m.GalleryModal })),
);
const InstallSheet = lazy(() =>
  import('./components/InstallSheet').then((m) => ({ default: m.InstallSheet })),
);
const MicSheet = lazy(() =>
  import('./components/MicSheet').then((m) => ({ default: m.MicSheet })),
);
const PairPhoneModal = lazy(() =>
  import('./components/PairPhoneModal').then((m) => ({ default: m.PairPhoneModal })),
);
const ScriptVoiceoverModal = lazy(() =>
  import('./components/ScriptVoiceoverModal').then((m) => ({ default: m.ScriptVoiceoverModal })),
);
const CableConnectModal = lazy(() =>
  import('./components/CableConnectModal').then((m) => ({ default: m.CableConnectModal })),
);
const QrScanModal = lazy(() =>
  import('./components/QrScanModal').then((m) => ({ default: m.QrScanModal })),
);
const TeleprompterOverlay = lazy(() =>
  import('./components/TeleprompterOverlay').then((m) => ({ default: m.TeleprompterOverlay })),
);
const PhotoCaptionSheet = lazy(() =>
  import('./components/PhotoCaptionSheet').then((m) => ({ default: m.PhotoCaptionSheet })),
);
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { usePWAInstall } from './hooks/usePWAInstall';
import type {
  AspectKey,
  ColorGrade,
  ImportedPhoto,
  OverlayGuide,
  PerformanceMode,
  RecordedClip,
  SubtitleCue,
  SubtitleFont,
  SubtitleLanguage,
  SubtitleSettings,
  SubtitleStyle,
  TeleprompterSettings,
  VoiceoverTrack,
} from './types/studio';
import { COLOR_GRADE_FILTERS, detectDeviceProfile, formatDuration } from './utils/hardwareTier';
import {
  importExternalImageFile,
  importExternalVideoFile,
  isImageFile,
  isVideoFile,
} from './utils/mediaImport';
import { extractPairCode, getInitialPairCodeFromWindow } from './utils/pairLink';
import { deleteClipById, listClips, saveClip } from './utils/storage';
import {
  buildDomPreviewStyle,
  resolveSubtitleVisuals,
  splitCaptionHighlight,
} from './utils/subtitleThemes';

const SETTINGS_KEY = 'procam-studio-v2';
const SCRIPT_STORAGE_KEY = 'procam-script-v2';

interface SavedPreferences {
  aspect: AspectKey;
  fps: 30 | 60;
  performanceMode: PerformanceMode;
  colorGrade: ColorGrade;
  overlayGuide: OverlayGuide;
  countdownSec: 0 | 3 | 5;
  teleprompter: TeleprompterSettings;
  subtitles: SubtitleSettings;
}

const DEFAULT_PREFS: SavedPreferences = {
  aspect: '9:16',
  fps: 30,
  performanceMode: 'auto',
  colorGrade: 'natural',
  overlayGuide: 'ig-safe',
  countdownSec: 3,
  teleprompter: {
    enabled: false,
    playing: false,
    autoStartOnRecord: true,
    lensLock: true,
    distanceMode: 'close',
    voiceSync: true,
    voiceThreshold: 0.055,
    speed: 34,
    fontSize: 18,
    bgOpacity: 0.62,
    script:
      'Stop scrolling! Here is how to shoot crisp, zero-compression Reels right from your phone.\n\nTap Edit to write your script or generate an AI Voiceover.',
  },
  subtitles: {
    enabled: false,
    burnIn: false,
    source: 'speech',
    language: 'en-IN',
    style: 'viral-gold',
    font: 'auto',
    accentColor: 'auto',
  },
};

const VALID_ASPECTS = new Set<AspectKey>(['9:16', '16:9', '1:1', '4:5']);
const VALID_PERF = new Set<PerformanceMode>(['auto', 'lite-1gb', 'ig-master', 'whatsapp-hd', 'long-1hr', 'pro-4k']);
const VALID_GRADES = new Set<ColorGrade>(['natural', 'iphone-vivid', 'cinema-warm', 'crisp-studio']);
const VALID_GUIDES = new Set<OverlayGuide>(['none', 'grid', 'ig-safe', 'both']);
const VALID_SUB_LANGS = new Set<SubtitleLanguage>(['en-IN', 'hi-IN', 'en-US']);
const VALID_SUB_STYLES = new Set<SubtitleStyle>([
  'viral-gold',
  'lime-pop',
  'coral-sunset',
  'luxury-serif',
  'cyan-glow',
  'bold-pill',
  'clean-shadow',
]);
const VALID_SUB_FONTS = new Set<SubtitleFont>(['auto', 'montserrat', 'outfit', 'playfair', 'anton']);

function loadPreferences(): SavedPreferences {
  const lowRam = detectDeviceProfile().isLowRam;
  const fallback: SavedPreferences = {
    ...DEFAULT_PREFS,
    colorGrade: lowRam ? 'natural' : DEFAULT_PREFS.colorGrade,
  };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const savedScript = localStorage.getItem(SCRIPT_STORAGE_KEY);
    if (!raw) {
      return savedScript
        ? { ...fallback, teleprompter: { ...fallback.teleprompter, script: savedScript } }
        : fallback;
    }
    const parsed = JSON.parse(raw) as Partial<SavedPreferences>;
    const rawTp: Partial<TeleprompterSettings> =
      parsed.teleprompter && typeof parsed.teleprompter === 'object' ? parsed.teleprompter : {};
    const rawSub: Partial<SubtitleSettings> =
      parsed.subtitles && typeof parsed.subtitles === 'object' ? parsed.subtitles : {};
    return {
      aspect: parsed.aspect && VALID_ASPECTS.has(parsed.aspect) ? parsed.aspect : fallback.aspect,
      fps: parsed.fps === 60 ? 60 : 30,
      performanceMode:
        parsed.performanceMode && VALID_PERF.has(parsed.performanceMode)
          ? parsed.performanceMode
          : fallback.performanceMode,
      colorGrade:
        parsed.colorGrade && VALID_GRADES.has(parsed.colorGrade)
          ? parsed.colorGrade
          : fallback.colorGrade,
      overlayGuide:
        parsed.overlayGuide && VALID_GUIDES.has(parsed.overlayGuide)
          ? parsed.overlayGuide
          : fallback.overlayGuide,
      countdownSec: parsed.countdownSec === 0 || parsed.countdownSec === 5 ? parsed.countdownSec : 3,
      teleprompter: {
        ...fallback.teleprompter,
        ...rawTp,
        speed:
          typeof rawTp.speed === 'number' && Number.isFinite(rawTp.speed)
            ? Math.min(160, Math.max(8, rawTp.speed))
            : fallback.teleprompter.speed,
        fontSize:
          typeof rawTp.fontSize === 'number' && Number.isFinite(rawTp.fontSize)
            ? Math.min(44, Math.max(14, rawTp.fontSize))
            : fallback.teleprompter.fontSize,
        bgOpacity:
          typeof rawTp.bgOpacity === 'number' && Number.isFinite(rawTp.bgOpacity)
            ? Math.min(0.9, Math.max(0.2, rawTp.bgOpacity))
            : fallback.teleprompter.bgOpacity,
        script:
          savedScript !== null
            ? savedScript
            : typeof rawTp.script === 'string'
              ? rawTp.script
              : fallback.teleprompter.script,
        autoStartOnRecord: rawTp.autoStartOnRecord ?? true,
        lensLock: rawTp.lensLock ?? true,
        distanceMode: rawTp.distanceMode === 'tripod' ? 'tripod' : 'close',
        voiceSync: rawTp.voiceSync ?? true,
        voiceThreshold:
          typeof rawTp.voiceThreshold === 'number' && Number.isFinite(rawTp.voiceThreshold)
            ? Math.min(0.18, Math.max(0.02, rawTp.voiceThreshold))
            : fallback.teleprompter.voiceThreshold,
        playing: false,
      },
      subtitles: {
        enabled: Boolean(rawSub.enabled),
        burnIn: Boolean(rawSub.burnIn),
        source: rawSub.source === 'teleprompter' ? 'teleprompter' : 'speech',
        language:
          rawSub.language && VALID_SUB_LANGS.has(rawSub.language)
            ? rawSub.language
            : fallback.subtitles.language,
        style:
          rawSub.style && VALID_SUB_STYLES.has(rawSub.style)
            ? rawSub.style
            : fallback.subtitles.style,
        font:
          rawSub.font && VALID_SUB_FONTS.has(rawSub.font)
            ? rawSub.font
            : fallback.subtitles.font,
        accentColor:
          typeof rawSub.accentColor === 'string' &&
          (rawSub.accentColor === 'auto' || /^#[0-9a-fA-F]{6}$/.test(rawSub.accentColor))
            ? rawSub.accentColor
            : fallback.subtitles.accentColor,
      },
    };
  } catch {
    return fallback;
  }
}

export default function App() {
  const [initialPairCode] = useState<string>(getInitialPairCodeFromWindow);
  const [companionRole, setCompanionRole] = useState<'host' | 'phone'>(() =>
    initialPairCode ? 'phone' : 'host',
  );
  const [prefs, setPrefs] = useState<SavedPreferences>(loadPreferences);
  const [toastMsg, setToastMsg] = useState('');
  const [showFormatSheet, setShowFormatSheet] = useState(false);
  const [showMicSheet, setShowMicSheet] = useState(false);
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [showGallery, setShowGallery] = useState(false);
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [showPairModal, setShowPairModal] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [showCableModal, setShowCableModal] = useState(false);
  const [isUsbBusy, setIsUsbBusy] = useState(false);
  const [usbCompanion, setUsbCompanion] = useState<{
    stream: MediaStream | null;
    deviceId: string;
    mode: 'none' | 'dual-pip' | 'dual-split';
    label: string;
  }>({ stream: null, deviceId: '', mode: 'none', label: '' });
  const usbStreamRef = useRef<MediaStream | null>(null);
  usbStreamRef.current = usbCompanion.stream;
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [showJoinCodeBox, setShowJoinCodeBox] = useState(false);
  const [showExposureBar, setShowExposureBar] = useState(false);
  const [showDesktopCamList, setShowDesktopCamList] = useState(false);

  type ImportBatchItem =
    | { kind: 'video'; clip: RecordedClip; fromGallery: boolean }
    | { kind: 'photo'; photo: ImportedPhoto };

  const [galleryClips, setGalleryClips] = useState<RecordedClip[]>([]);
  const [activeClip, setActiveClip] = useState<{ clip: RecordedClip; fromGallery: boolean } | null>(null);
  const [importedPhoto, setImportedPhoto] = useState<ImportedPhoto | null>(null);
  const [importBatch, setImportBatch] = useState<ImportBatchItem[]>([]);
  const [importBatchIndex, setImportBatchIndex] = useState(0);
  const [isImportingMedia, setIsImportingMedia] = useState(false);
  const mediaImportInputRef = useRef<HTMLInputElement | null>(null);
  const [voiceoverTrack, setVoiceoverTrack] = useState<VoiceoverTrack | null>(null);
  const [useVoiceoverInTake, setUseVoiceoverInTake] = useState(false);
  const [muteMicDuringVoiceover, setMuteMicDuringVoiceover] = useState(true);
  const [phoneClipsSaved, setPhoneClipsSaved] = useState(0);
  const [hostCompanion, setHostCompanion] = useState<{
    stream: MediaStream | null;
    layout: CompanionLayoutMode;
    facing: 'user' | 'environment';
  }>({ stream: null, layout: 'none', facing: 'environment' });

  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageBox, setStageBox] = useState<{ w: number; h: number }>({ w: 360, h: 640 });
  const toastTimerRef = useRef<number>(0);

  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2600);
  }, []);

  useEffect(() => {
    return () => {
      clearTimeout(toastTimerRef.current);
      if (usbStreamRef.current) {
        usbStreamRef.current.getTracks().forEach((t) => t.stop());
        usbStreamRef.current = null;
      }
    };
  }, []);

  // Debounce lightweight prefs persistence (exclude giant 1-hour script text)
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const lightPrefs: SavedPreferences = {
          ...prefs,
          teleprompter: { ...prefs.teleprompter, script: '' },
        };
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(lightPrefs));
      } catch {
        // private mode
      }
    }, 250);
    return () => clearTimeout(id);
  }, [prefs]);

  // Persist script separately only when script text itself changes
  useEffect(() => {
    try {
      localStorage.setItem(SCRIPT_STORAGE_KEY, prefs.teleprompter.script);
    } catch {
      // private mode
    }
  }, [prefs.teleprompter.script]);

  const handleRecordingStateChange = useCallback((isRec: boolean) => {
    setPrefs((prev) => ({
      ...prev,
      teleprompter: {
        ...prev.teleprompter,
        playing:
          isRec && prev.teleprompter.enabled && prev.teleprompter.autoStartOnRecord ? true : false,
      },
    }));
  }, []);

  const handleClipReady = useCallback(
    (clip: RecordedClip) => {
      setActiveClip({ clip, fromGallery: false });
      if (companionRole === 'phone') {
        setPhoneClipsSaved((n) => n + 1);
      }
    },
    [companionRole],
  );

  const handleAutoDownshift = useCallback(() => {
    setPrefs((prev) => {
      if (prev.performanceMode === 'pro-4k') {
        return { ...prev, performanceMode: 'ig-master' };
      }
      if (prev.fps === 60) {
        return { ...prev, fps: 30 };
      }
      return prev;
    });
  }, []);

  const liveCaptionTextRef = useRef('');
  const finalizeSubtitlesRef = useRef<(dur: number) => SubtitleCue[]>(() => []);

  const effectiveCompanionStream =
    companionRole === 'host'
      ? usbCompanion.mode !== 'none' && usbCompanion.stream
        ? usbCompanion.stream
        : hostCompanion.stream
      : null;
  const effectiveCompanionLayout: CompanionLayoutMode =
    companionRole === 'host'
      ? usbCompanion.mode !== 'none'
        ? usbCompanion.mode
        : hostCompanion.layout
      : 'none';
  const effectiveCompanionFacing: 'user' | 'environment' =
    companionRole === 'host' && usbCompanion.mode === 'none' ? hostCompanion.facing : 'environment';

  const studio = useCameraStudio({
    aspect: prefs.aspect,
    fps: prefs.fps,
    performanceMode: prefs.performanceMode,
    colorGrade: prefs.colorGrade,
    voiceoverTrack,
    useVoiceoverInTake,
    muteMicDuringVoiceover,
    previewPaused: Boolean(activeClip || importedPhoto || showGallery || showScriptModal),
    subtitleBurnIn: prefs.subtitles.enabled && prefs.subtitles.burnIn,
    subtitleStyle: prefs.subtitles.style,
    subtitleFont: prefs.subtitles.font,
    subtitleAccentColor: prefs.subtitles.accentColor,
    liveSubtitleTextRef: liveCaptionTextRef,
    companionStream: effectiveCompanionStream,
    companionLayout: effectiveCompanionLayout,
    companionFacing: effectiveCompanionFacing,
    onFinalizeSubtitles: (dur) => finalizeSubtitlesRef.current(dur),
    onToast: showToast,
    onClipReady: handleClipReady,
    onRecordingStateChange: handleRecordingStateChange,
    onAutoDownshift: handleAutoDownshift,
  });

  const pair = useCompanionPair({
    role: companionRole,
    initialCode: companionRole === 'phone' ? initialPairCode : '',
    targetFps: prefs.fps,
    getActiveVideoStream: studio.getActiveVideoStream,
    streamEpoch: studio.streamEpoch,
    phoneStatus: {
      facing: studio.facing,
      sensorLabel: studio.sensorLabel,
      recording: studio.recording,
      recSeconds: studio.recSeconds,
      torchSupported: studio.caps.torchSupported,
      torch: studio.torch,
      clipsSaved: phoneClipsSaved,
    },
    onRemoteFlip: () => {
      void studio.flipCamera();
    },
    onRemoteTorch: () => {
      void studio.toggleTorch();
    },
    onRemoteRecordStart: (cd) => {
      studio.startRecording(cd);
    },
    onRemoteRecordStop: () => {
      studio.stopRecording();
    },
    onToast: showToast,
  });

  useEffect(() => {
    if (companionRole !== 'host' || !pair.active || !pair.phoneConnected) {
      setHostCompanion((prev) =>
        prev.stream === null && prev.layout === 'none'
          ? prev
          : { stream: null, layout: 'none', facing: 'environment' },
      );
      return;
    }
    setHostCompanion({
      stream: pair.remoteStream,
      layout: pair.mode,
      facing: pair.remotePhoneStatus.facing,
    });
  }, [
    companionRole,
    pair.active,
    pair.mode,
    pair.phoneConnected,
    pair.remotePhoneStatus.facing,
    pair.remoteStream,
  ]);

  const isRemoteStudioActive =
    companionRole === 'host' && pair.active && pair.phoneConnected && pair.mode === 'remote';
  const isPhonePrimaryCam =
    companionRole === 'host' &&
    pair.active &&
    pair.phoneConnected &&
    (pair.mode === 'remote' || pair.mode === 'phone-cam' || pair.mode === 'dual-pip');
  const isRemoteRecording = isRemoteStudioActive && pair.remotePhoneStatus.recording;
  const isEffectiveRecording = studio.recording || isRemoteRecording;

  const isAndroidInAppBrowser =
    typeof navigator !== 'undefined' &&
    /android/i.test(navigator.userAgent) &&
    /GSA\/|GoogleApp|\bwv\b|FBAN|FBAV|Instagram/i.test(navigator.userAgent);
  const openInChromeUrl =
    typeof window !== 'undefined' && isAndroidInAppBrowser
      ? `intent://${window.location.host}${window.location.pathname}${window.location.search}#Intent;scheme=${window.location.protocol === 'http:' ? 'http' : 'https'};package=com.android.chrome;end`
      : '';

  const hasUnsavedLargeTake = Boolean(
    activeClip && !activeClip.fromGallery && activeClip.clip.size > 200 * 1024 * 1024,
  );
  const shouldWarnBeforeUnload = isEffectiveRecording || hasUnsavedLargeTake;
  useEffect(() => {
    if (!shouldWarnBeforeUnload) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [shouldWarnBeforeUnload]);

  // Auto-start camera when phone scans QR (?pair=CODE) so pairing completes automatically
  const autoStartedPhoneRef = useRef(false);
  const tryAutoStartRef = useRef(studio.tryAutoStartCamera);
  tryAutoStartRef.current = studio.tryAutoStartCamera;
  useEffect(() => {
    if (companionRole !== 'phone' || autoStartedPhoneRef.current || studio.cameraReady) return;
    autoStartedPhoneRef.current = true;
    const t = window.setTimeout(() => {
      void tryAutoStartRef.current();
    }, 120);
    return () => clearTimeout(t);
  }, [companionRole, studio.cameraReady]);

  // Auto-complete pairing on Laptop host as soon as Phone live WebRTC stream arrives
  const isPairedLive =
    companionRole === 'host' && pair.active && pair.phoneConnected && pair.rtcState === 'live';
  const prevPairedLiveRef = useRef(false);
  const autoCompleteActionsRef = useRef({
    pairMode: pair.mode,
    setCompanionMode: pair.setCompanionMode,
    tryAutoStartCamera: studio.tryAutoStartCamera,
    startRemoteStage: studio.startRemoteStage,
    cameraReady: studio.cameraReady,
    showToast,
  });
  autoCompleteActionsRef.current = {
    pairMode: pair.mode,
    setCompanionMode: pair.setCompanionMode,
    tryAutoStartCamera: studio.tryAutoStartCamera,
    startRemoteStage: studio.startRemoteStage,
    cameraReady: studio.cameraReady,
    showToast,
  };

  useEffect(() => {
    if (!isPairedLive) {
      if (!pair.phoneConnected) {
        prevPairedLiveRef.current = false;
      }
      return;
    }
    if (prevPairedLiveRef.current) return;

    const timer = window.setTimeout(() => {
      prevPairedLiveRef.current = true;
      const acts = autoCompleteActionsRef.current;
      setShowPairModal(false);
      if (!acts.cameraReady) {
        void acts.tryAutoStartCamera().then((ok) => {
          if (ok) {
            if (acts.pairMode !== 'dual-pip' && acts.pairMode !== 'phone-cam' && acts.pairMode !== 'dual-split') {
              acts.setCompanionMode('dual-pip');
            }
            acts.showToast('Cam-in-Cam live! Mobile + Laptop ready');
          } else {
            acts.setCompanionMode('phone-cam');
            acts.startRemoteStage();
            acts.showToast('Mobile Camera live on Laptop! Ready to record');
          }
        });
      } else {
        acts.showToast(
          acts.pairMode === 'phone-cam'
            ? 'Mobile Camera live on Laptop!'
            : 'Cam-in-Cam PiP live! Mobile + Laptop ready',
        );
      }
    }, 450);

    return () => clearTimeout(timer);
  }, [isPairedLive, pair.phoneConnected]);

  // Sync Laptop Teleprompter auto-start/stop when Phone records remotely in Mode 1
  const prevRemoteRecRef = useRef(false);
  useEffect(() => {
    if (prevRemoteRecRef.current === isRemoteRecording) return;
    prevRemoteRecRef.current = isRemoteRecording;
    if (isRemoteStudioActive) {
      handleRecordingStateChange(isRemoteRecording);
    }
  }, [handleRecordingStateChange, isRemoteRecording, isRemoteStudioActive]);

  const liveCaptions = useLiveCaptions({
    settings: prefs.subtitles,
    cameraReady: studio.cameraReady,
    recording: isEffectiveRecording,
    script: prefs.teleprompter.script,
    scriptSpeed: prefs.teleprompter.speed,
    externalTextRef: liveCaptionTextRef,
    onToast: showToast,
  });
  finalizeSubtitlesRef.current = liveCaptions.consumeRecordedCues;

  // Fit stage cleanly inside available viewport space
  const recomputeStageSize = useCallback(() => {
    const wrap = stageWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const targetW = studio.exportSpec.width;
    const targetH = studio.exportSpec.height;
    const scale = Math.min(Math.max(120, rect.width - 16) / targetW, Math.max(160, rect.height - 16) / targetH);
    setStageBox({
      w: Math.floor(targetW * scale),
      h: Math.floor(targetH * scale),
    });
  }, [studio.exportSpec.height, studio.exportSpec.width]);

  useEffect(() => {
    recomputeStageSize();
    window.addEventListener('resize', recomputeStageSize);
    const wrap = stageWrapRef.current;
    const ro = wrap && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recomputeStageSize) : null;
    if (wrap && ro) ro.observe(wrap);
    return () => {
      window.removeEventListener('resize', recomputeStageSize);
      ro?.disconnect();
    };
  }, [recomputeStageSize, studio.cameraReady]);

  const updateTeleprompter = useCallback((patch: Partial<TeleprompterSettings>) => {
    setPrefs((prev) => ({
      ...prev,
      teleprompter: { ...prev.teleprompter, ...patch },
    }));
  }, []);

  const updateSubtitles = useCallback((patch: Partial<SubtitleSettings>) => {
    setPrefs((prev) => ({
      ...prev,
      subtitles: { ...prev.subtitles, ...patch },
    }));
  }, []);

  const cycleLiveSubtitles = useCallback(() => {
    if (studio.recording) {
      showToast('Stop recording to change burn-in captions');
      return;
    }
    setPrefs((prev) => {
      if (!prev.subtitles.enabled) {
        showToast('Live Subtitles On (Burn-in above IG Safe-Zone)');
        return { ...prev, subtitles: { ...prev.subtitles, enabled: true, burnIn: true } };
      }
      if (prev.subtitles.burnIn) {
        showToast('Subtitles: Preview + .SRT Only (Direct Bypass active)');
        return { ...prev, subtitles: { ...prev.subtitles, enabled: true, burnIn: false } };
      }
      showToast('Live Subtitles Off');
      return { ...prev, subtitles: { ...prev.subtitles, enabled: false, burnIn: false } };
    });
  }, [showToast, studio.recording]);

  const handleClipSubtitlesUpdated = useCallback((clipId: string, cues: SubtitleCue[]) => {
    setActiveClip((prev) => {
      if (!prev || prev.clip.id !== clipId) return prev;
      const updated = { ...prev.clip, subtitles: cues };
      if (updated.size <= 250 * 1024 * 1024) {
        saveClip(updated).catch(() => {});
      }
      return { ...prev, clip: updated };
    });
    setImportBatch((prev) =>
      prev.map((item) =>
        item.kind === 'video' && item.clip.id === clipId
          ? { ...item, clip: { ...item.clip, subtitles: cues } }
          : item,
      ),
    );
    setGalleryClips((prev) => prev.map((c) => (c.id === clipId ? { ...c, subtitles: cues } : c)));
  }, []);

  const handleSaveExportedClip = useCallback(
    (exported: RecordedClip) => {
      if (exported.size > 250 * 1024 * 1024) return;
      saveClip(exported).catch(() => {});
      setGalleryClips((prev) => [exported, ...prev.filter((c) => c.id !== exported.id)]);
      if (exported.thumb) {
        studio.setLastThumb(exported.thumb);
        try {
          localStorage.setItem('procam-last-thumb-v1', exported.thumb);
        } catch {
          // ignore storage quota errors
        }
      }
    },
    [studio],
  );

  const clearImportBatch = useCallback(() => {
    setImportBatch((prev) => {
      for (const item of prev) {
        if (item.kind === 'photo' && item.photo.previewUrl) {
          URL.revokeObjectURL(item.photo.previewUrl);
        }
      }
      return [];
    });
    setImportBatchIndex(0);
  }, []);

  const openBatchItemAt = useCallback((items: ImportBatchItem[], idx: number) => {
    const target = items[idx];
    if (!target) return;
    setImportBatchIndex(idx);
    setShowGallery(false);
    if (target.kind === 'video') {
      setImportedPhoto(null);
      setActiveClip({ clip: target.clip, fromGallery: target.fromGallery });
    } else {
      setActiveClip(null);
      setImportedPhoto(target.photo);
    }
  }, []);

  const openGallery = async () => {
    if (studio.recording) return;
    const items = await listClips();
    setGalleryClips(items);
    setShowGallery(true);
  };

  const triggerMediaImport = useCallback(() => {
    if (isEffectiveRecording || isImportingMedia) return;
    mediaImportInputRef.current?.click();
  }, [isEffectiveRecording, isImportingMedia]);

  const handleMediaFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    setIsImportingMedia(true);
    clearImportBatch();
    try {
      const savedClips: RecordedClip[] = [];
      const batchItems: ImportBatchItem[] = [];
      let firstImportError = '';
      let hasOversizeVideo = false;

      for (const file of files) {
        if (isVideoFile(file)) {
          try {
            showToast(`Loading gallery video: ${file.name}...`);
            const clip = await importExternalVideoFile(file);
            const savedToGallery = clip.size <= 250 * 1024 * 1024;
            if (savedToGallery) {
              saveClip(clip).catch(() => {});
              savedClips.push(clip);
              if (clip.thumb && !studio.lastThumb) {
                studio.setLastThumb(clip.thumb);
              }
            } else {
              hasOversizeVideo = true;
            }
            batchItems.push({ kind: 'video', clip, fromGallery: savedToGallery });
          } catch (err) {
            if (!firstImportError) {
              firstImportError = err instanceof Error ? err.message : `Could not open ${file.name}`;
            }
          }
        } else if (isImageFile(file)) {
          try {
            const photo = await importExternalImageFile(file);
            batchItems.push({ kind: 'photo', photo });
          } catch (err) {
            if (!firstImportError) {
              firstImportError = err instanceof Error ? err.message : `Could not open ${file.name}`;
            }
          }
        }
      }

      if (savedClips.length > 0) {
        setGalleryClips((prev) => [
          ...savedClips,
          ...prev.filter((c) => !savedClips.some((n) => n.id === c.id)),
        ]);
      }

      if (batchItems.length > 0) {
        setImportBatch(batchItems);
        openBatchItemAt(batchItems, 0);
        const first = batchItems[0];
        if (batchItems.length > 1) {
          showToast(
            `${batchItems.length} files imported! Header me Prev / Next se switch karein`,
          );
        } else if (first.kind === 'video') {
          showToast(
            hasOversizeVideo
              ? 'Large video loaded — captions banayein aur close karne se pehle Download karein'
              : 'Video ready! Language chunein aur AI Captions generate karein',
          );
        } else {
          showToast('Photo ready! Caption likhein ya AI Caption dabayein');
        }
        return;
      }

      showToast(firstImportError || 'Please select valid videos (MP4/MOV) or photos (JPG/PNG).');
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Could not import selected files.');
    } finally {
      setIsImportingMedia(false);
    }
  };

  const handleDeleteClip = async (id: string) => {
    await deleteClipById(id);
    const updated = await listClips();
    setGalleryClips(updated);
    const nextThumb = updated[0]?.thumb || '';
    studio.setLastThumb(nextThumb);
    try {
      if (nextThumb) localStorage.setItem('procam-last-thumb-v1', nextThumb);
      else localStorage.removeItem('procam-last-thumb-v1');
    } catch {
      // ignore storage error
    }
    clearImportBatch();
    setActiveClip(null);
    showToast('Clip deleted');
  };

  const handleInstallClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) showToast('Installing Aroniqa Cam Studio...');
      return;
    }
    setShowInstallGuide(true);
  };

  const cycleOverlayGuide = () => {
    const order: OverlayGuide[] = ['ig-safe', 'grid', 'both', 'none'];
    const idx = order.indexOf(prefs.overlayGuide);
    const next = order[(idx + 1) % order.length];
    setPrefs((p) => ({ ...p, overlayGuide: next }));
    const labels: Record<OverlayGuide, string> = {
      'ig-safe': 'Instagram Reels Safe-Zone On',
      grid: '3×3 Composition Grid On',
      both: 'Grid + Reels Safe-Zone On',
      none: 'Framing Guides Off',
    };
    showToast(labels[next]);
  };

  const cycleMirrorMode = () => {
    const order: MirrorMode[] = ['auto', 'true', 'mirror'];
    const next = order[(order.indexOf(studio.mirrorMode) + 1) % order.length];
    studio.setMirrorMode(next);
    const labels: Record<MirrorMode, string> = {
      auto: 'Mirror: Auto (Selfie mirrored, Rear true)',
      true: 'Mirror Off: True Unflipped (Text readable)',
      mirror: 'Mirror On: Horizontal Selfie Flip',
    };
    showToast(labels[next]);
  };

  const leavePhonePairMode = () => {
    pair.stopPairing();
    setCompanionRole('host');
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('pair');
      const cleanPath = url.pathname.replace(/\/p\/[A-Za-z2-9]{6}\/?$/i, '') || '/';
      window.history.replaceState({}, '', `${cleanPath}${url.search}${url.hash}`);
    } catch {
      // ignore history errors
    }
    showToast('Disconnected from laptop studio');
  };

  const connectAsPhoneWithCode = useCallback(
    (code: string) => {
      autoStartedPhoneRef.current = true;
      setShowQrScanner(false);
      setShowPairModal(false);
      setShowCableModal(false);
      setCompanionRole('phone');
      pair.joinRoom(code);
      try {
        window.history.replaceState({}, '', `/p/${code}`);
      } catch {
        // ignore history error
      }
      showToast(`QR paired (${code})! Connecting live...`);
      window.setTimeout(() => {
        if (studio.cameraReady) {
          void studio.ensurePreviewActive();
        } else {
          void studio.tryAutoStartCamera().then((ok) => {
            if (!ok) {
              studio.startCamera();
            }
          });
        }
      }, 240);
    },
    [pair, showToast, studio],
  );

  const disconnectUsbDualCam = useCallback(() => {
    if (usbStreamRef.current) {
      usbStreamRef.current.getTracks().forEach((t) => t.stop());
      usbStreamRef.current = null;
    }
    setUsbCompanion({ stream: null, deviceId: '', mode: 'none', label: '' });
  }, []);

  const probeUsbCameras = useCallback(async () => {
    setIsUsbBusy(true);
    try {
      await studio.refreshDevices();
      const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      const videos = devs.filter((d) => d.kind === 'videoinput');
      const needsPermission = videos.length === 0 || videos.every((d) => !d.label);
      if (needsPermission && navigator.mediaDevices?.getUserMedia) {
        const temp = await navigator.mediaDevices
          .getUserMedia({ video: true, audio: false })
          .catch(() => null);
        if (temp) {
          temp.getTracks().forEach((t) => t.stop());
          await studio.refreshDevices();
        }
      }
      showToast('USB & camera list refreshed');
    } finally {
      setIsUsbBusy(false);
    }
  }, [showToast, studio]);

  const handleUseUsbAsMainCam = useCallback(
    async (deviceId: string) => {
      if (studio.recording) {
        showToast('Stop recording before switching main camera');
        return;
      }
      setIsUsbBusy(true);
      try {
        if (usbCompanion.deviceId === deviceId) {
          disconnectUsbDualCam();
        }
        if (!studio.cameraReady) {
          const ok = await studio.tryAutoStartCamera();
          if (!ok) {
            showToast('Grant camera permission to open USB camera');
            return;
          }
        }
        await studio.selectCamera(deviceId);
        setShowCableModal(false);
      } finally {
        setIsUsbBusy(false);
      }
    },
    [disconnectUsbDualCam, showToast, studio, usbCompanion.deviceId],
  );

  const openUsbDualCam = useCallback(
    async (deviceId: string, label: string, mode: 'dual-pip' | 'dual-split') => {
      if (studio.recording) {
        showToast('Stop recording before changing Dual-Cam source');
        return;
      }
      setIsUsbBusy(true);
      try {
        if (
          usbStreamRef.current &&
          usbCompanion.deviceId === deviceId &&
          usbStreamRef.current.getVideoTracks().some((t) => t.readyState === 'live')
        ) {
          setUsbCompanion((prev) => ({ ...prev, mode }));
          showToast(`USB ${mode === 'dual-pip' ? 'Dual PiP' : 'Dual Split'} active`);
          setShowCableModal(false);
          return;
        }

        if (!studio.cameraReady) {
          await studio.tryAutoStartCamera();
        }
        // Prevent built-in webcam vs USB camera collision when opening USB Dual-Cam
        const otherMainCam = studio.cameras.find((c) => c.deviceId !== deviceId);
        if (studio.selectedCameraId === deviceId && otherMainCam) {
          await studio.selectCamera(otherMainCam.deviceId);
        }

        if (usbStreamRef.current) {
          usbStreamRef.current.getTracks().forEach((t) => t.stop());
          usbStreamRef.current = null;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            deviceId: { exact: deviceId },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        usbStreamRef.current = stream;
        setUsbCompanion({ stream, deviceId, mode, label });
        setShowCableModal(false);
        showToast(`USB Dual-Cam live: ${label}`);
      } catch {
        showToast('Could not open selected USB camera — busy or unsupported');
      } finally {
        setIsUsbBusy(false);
      }
    },
    [showToast, studio, usbCompanion.deviceId],
  );

  const activeFacing = isPhonePrimaryCam ? pair.remotePhoneStatus.facing : studio.facing;
  const activeTorch = isPhonePrimaryCam ? pair.remotePhoneStatus.torch : studio.torch;
  const activeTorchSupported = isPhonePrimaryCam
    ? pair.remotePhoneStatus.torchSupported
    : studio.caps.torchSupported;

  const handlePrimaryFlip = () => {
    if (isPhonePrimaryCam) {
      if (pair.remotePhoneStatus.recording) {
        showToast('Stop recording on phone before switching Front/Back camera');
        return;
      }
      pair.sendRemoteFlip();
      return;
    }
    void studio.flipCamera();
  };

  const handlePrimaryTorch = () => {
    if (isPhonePrimaryCam) {
      pair.sendRemoteTorch();
      return;
    }
    void studio.toggleTorch();
  };

  const handlePrimaryShutter = () => {
    if (isRemoteStudioActive) {
      if (isRemoteRecording) {
        pair.sendRemoteRecordStop();
      } else {
        pair.sendRemoteRecordStart(prefs.countdownSec);
      }
      return;
    }
    if (studio.recording || studio.countdown !== null) {
      studio.stopRecording();
    } else {
      studio.startRecording(prefs.countdownSec);
    }
  };

  const zoomOptions = studio.caps.hwZoomMax && studio.caps.hwZoomMax >= 3 ? [1, 2, 3] : [1, 2, 4];
  const showInstallBtn = !isInstalled && (isInstallable || isIOS || /android|mobile/i.test(navigator.userAgent));
  const showGrid = prefs.overlayGuide === 'grid' || prefs.overlayGuide === 'both';
  const showIgSafe = prefs.overlayGuide === 'ig-safe' || prefs.overlayGuide === 'both';
  const effectiveMode =
    prefs.performanceMode === 'auto' ? studio.deviceProfile.recommendedMode : prefs.performanceMode;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#070709] text-white md:flex-row">
      {/* Main Camera Viewport Area */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar (Compact <= 56px, fits >= 320px with zero overlap) */}
        <header className="pt-safe relative z-30 flex items-center justify-between gap-1.5 overflow-hidden px-2 pb-1.5 sm:gap-2 sm:px-4 sm:pb-2 lg:px-6">
          <div className="flex items-center shrink-0">
            <span className="font-display text-[11px] font-extrabold tracking-[0.06em] text-white whitespace-nowrap sm:text-sm sm:tracking-[0.14em]">
              ARONIQA<span className="hidden xl:inline"> CAM</span>
            </span>
          </div>

          {/* Unified Status / Format & Settings Trigger */}
          {studio.cameraReady && (
            <button
              type="button"
              disabled={isEffectiveRecording}
              onClick={() => setShowFormatSheet(true)}
              title="Open Camera Settings, Filters & Aspect"
              aria-label="Open camera settings and format"
              className="studio-blur flex h-8 shrink-0 items-center gap-1 overflow-hidden rounded-full border border-white/15 bg-black/55 px-2.5 text-[10px] font-semibold text-white backdrop-blur-md transition-colors hover:border-white/30 disabled:opacity-90 whitespace-nowrap sm:h-9 sm:gap-1.5 sm:px-3 sm:text-xs xl:h-10 xl:px-3.5"
            >
              {isEffectiveRecording ? (
                <>
                  <span className="h-2 w-2 shrink-0 rounded-full bg-[#ff2d55] animate-pulse" />
                  <span className="font-mono-num font-bold text-white">
                    {formatDuration(isRemoteRecording ? pair.remotePhoneStatus.recSeconds : studio.recSeconds)}
                  </span>
                  <span className="text-white/45">·</span>
                  <span className="font-mono-num text-white/75">
                    {isRemoteRecording ? 'Phone 4K' : `${studio.exportSpec.width}p`}
                  </span>
                </>
              ) : studio.isFinalizing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#c8ff2e]" />
                  <span className="font-mono-num font-bold text-[#c8ff2e]">Saving MP4...</span>
                </>
              ) : (
                <>
                  <SlidersHorizontal className="h-3 w-3 shrink-0 text-[#c8ff2e] sm:hidden" />
                  <span className="font-mono-num text-[#c8ff2e]">{prefs.aspect}</span>
                  <span className="text-white/35">·</span>
                  <span className="font-mono-num">
                    {studio.exportSpec.height > 2000
                      ? '4K'
                      : studio.exportSpec.width === 720 || studio.exportSpec.height === 720
                        ? '720p'
                        : '1080p'}
                  </span>
                  <span className="hidden text-white/35 xl:inline">·</span>
                  <span className="hidden font-mono-num xl:inline">{studio.exportSpec.fps}fps</span>
                </>
              )}
            </button>
          )}

          {/* Right Quick Actions */}
          <div className="flex items-center gap-1 shrink-0 sm:gap-1.5">
            <input
              ref={mediaImportInputRef}
              type="file"
              accept="video/*,image/*"
              multiple
              onChange={handleMediaFileSelected}
              className="hidden"
            />

            <button
              type="button"
              disabled={isEffectiveRecording || isImportingMedia}
              onClick={triggerMediaImport}
              title="Upload Video or Photo for Captions"
              aria-label="Upload video or photo for captions"
              className={`flex h-8 items-center justify-center gap-1 rounded-full border border-[#c8ff2e]/50 bg-[#c8ff2e]/12 text-[11px] font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20 disabled:opacity-40 sm:h-9 xl:h-10 xl:px-3 xl:text-xs whitespace-nowrap ${
                studio.cameraReady ? 'w-8 sm:w-9 xl:w-auto' : 'px-2.5'
              }`}
            >
              {isImportingMedia ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className={studio.cameraReady ? 'hidden xl:inline' : 'inline'}>Upload</span>
            </button>

            {showInstallBtn && (
              <button
                type="button"
                onClick={handleInstallClick}
                title="Install app"
                aria-label="Install app"
                className={`${
                  studio.cameraReady ? 'hidden xl:flex' : 'flex'
                } h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-black/50 text-[#c8ff2e] hover:bg-white/10 sm:h-9 sm:w-9 xl:h-10 xl:w-10`}
              >
                <Download className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </button>
            )}

            {studio.cameraReady && (
              <>
                {companionRole === 'host' && !pair.phoneConnected && (
                  <>
                    <button
                      type="button"
                      disabled={isEffectiveRecording}
                      onClick={() => {
                        if (!pair.active) pair.startPairing();
                        setShowPairModal(true);
                      }}
                      title="Show QR to connect Mobile Camera"
                      aria-label="Pair Phone QR"
                      className="hidden h-9 w-9 items-center justify-center gap-1.5 rounded-full border border-[#c8ff2e]/50 bg-[#c8ff2e]/12 text-xs font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20 disabled:opacity-35 md:flex xl:h-10 xl:w-auto xl:px-3 whitespace-nowrap"
                    >
                      <Smartphone className="h-3.5 w-3.5 shrink-0" />
                      <span className="hidden xl:inline">Pair QR</span>
                    </button>

                    <button
                      type="button"
                      disabled={isEffectiveRecording}
                      onClick={() => {
                        studio.releaseCameraTrack();
                        window.setTimeout(() => setShowQrScanner(true), 120);
                      }}
                      title="Scan Laptop QR to connect"
                      aria-label="Scan Laptop QR"
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-[#c8ff2e]/50 bg-[#c8ff2e]/12 text-[#c8ff2e] hover:bg-[#c8ff2e]/20 disabled:opacity-35 sm:h-9 sm:w-9 md:hidden"
                    >
                      <QrCode className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={cycleOverlayGuide}
                  title="Grid & Reels Safe-Zone"
                  aria-label="Toggle framing guides"
                  className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors sm:h-9 sm:w-9 xl:h-10 xl:w-10 ${
                    prefs.overlayGuide !== 'none'
                      ? 'border-[#c8ff2e]/70 bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/15 bg-black/50 text-white/80'
                  }`}
                >
                  <Grid3X3 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                </button>

                <button
                  type="button"
                  disabled={!activeTorchSupported}
                  onClick={handlePrimaryTorch}
                  title="Flash / Torch"
                  aria-label="Toggle torch"
                  className={`flex h-8 w-8 items-center justify-center rounded-full border transition-colors disabled:opacity-30 sm:h-9 sm:w-9 xl:h-10 xl:w-10 ${
                    activeTorch
                      ? 'border-[#c8ff2e] bg-[#c8ff2e] text-black'
                      : 'border-white/15 bg-black/50 text-white/80'
                  }`}
                >
                  {activeTorch ? <Zap className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> : <ZapOff className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
                </button>

                <button
                  type="button"
                  disabled={isEffectiveRecording || studio.isFlipping}
                  onClick={handlePrimaryFlip}
                  title={activeFacing === 'user' ? 'Switch to Rear camera' : 'Switch to Front camera'}
                  aria-label="Switch camera"
                  className={`hidden h-9 w-9 items-center justify-center gap-1 rounded-full border text-[11px] font-semibold transition-colors disabled:opacity-35 md:flex xl:h-10 xl:w-auto xl:px-3 ${
                    activeFacing === 'user'
                      ? 'border-[#c8ff2e]/70 bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/15 bg-black/50 text-white/90 hover:bg-white/10'
                  }`}
                >
                  <SwitchCamera className={`h-4 w-4 shrink-0 ${studio.isFlipping ? 'animate-spin' : ''}`} />
                  <span className="hidden whitespace-nowrap xl:inline">
                    {activeFacing === 'user' ? 'Front' : 'Rear'}
                  </span>
                </button>
              </>
            )}
          </div>
        </header>

        {/* Stage Viewport */}
        <div
          ref={stageWrapRef}
          className="relative flex flex-1 min-h-0 items-center justify-center overflow-hidden px-2 py-1"
        >
          {!studio.cameraReady ? (
            /* Onboarding / Permission Gate (Scrollable cleanly on 320px portrait & short landscape) */
            <div className="flex max-h-full w-full items-start justify-center overflow-y-auto py-1 sm:items-center">
              <div className="mx-auto flex w-full max-w-md flex-col items-center rounded-3xl border border-white/10 bg-[#131317] p-5 text-center shadow-2xl sm:p-7">
                <div className="mb-3.5 flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-[#c8ff2e] bg-[#070709] sm:mb-5 sm:h-16 sm:w-16">
                  <div className="h-5 w-5 rounded-full bg-[#ff2d55] sm:h-6 sm:w-6" />
                </div>
                <h1 className="font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
                  {companionRole === 'phone' ? 'Connect Phone Camera' : 'Aroniqa Cam Studio'}
                </h1>
                <p className="mt-1.5 text-xs leading-relaxed text-white/65 sm:mt-2 sm:text-sm">
                  {companionRole === 'phone'
                    ? 'Allow Camera dabayein — Phone ka Front aur Back camera seedha Laptop se connect ho jayega.'
                    : 'Next-to-iPhone Reels quality on any mobile, laptop webcam, or Phone + Laptop Dual-Cam setup.'}
                </p>

                {companionRole === 'host' && (
                  <div className="mt-4 grid w-full grid-cols-3 gap-1.5 text-left text-[10px] sm:mt-5 sm:gap-2 sm:text-[11px]">
                    <div className="rounded-xl border border-white/8 bg-black/35 p-2 sm:p-2.5">
                      <div className="font-semibold text-[#c8ff2e]">1GB+ Ready</div>
                      <div className="mt-0.5 text-white/55">Auto hardware tuning</div>
                    </div>
                    <div className="rounded-xl border border-white/8 bg-black/35 p-2 sm:p-2.5">
                      <div className="font-semibold text-[#c8ff2e]">IG H.264</div>
                      <div className="mt-0.5 text-white/55">15–36 Mbps master</div>
                    </div>
                    <div className="rounded-xl border border-white/8 bg-black/35 p-2 sm:p-2.5">
                      <div className="font-semibold text-[#c8ff2e]">Phone+Laptop</div>
                      <div className="mt-0.5 text-white/55">Remote 4K &amp; Dual-Cam</div>
                    </div>
                  </div>
                )}

                {studio.cameraError && (
                  <div className="mt-3.5 w-full space-y-2 rounded-2xl border border-[#ff2d55]/40 bg-[#ff2d55]/10 px-3 py-2.5 text-left text-xs leading-relaxed text-[#ff9bb0]">
                    <p>{studio.cameraError}</p>
                    <p className="text-[11px] text-white/80">
                      Google Lens me <span className="font-semibold text-white">Camera Allow</span> na dikhe to upar <span className="font-semibold text-white">⋮ → Open in Chrome</span> karein.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        const url = window.location.href;
                        navigator.clipboard
                          ?.writeText(url)
                          .then(() => showToast('Link copied! Paste in Chrome'))
                          .catch(() => showToast('Open link in Chrome browser'));
                      }}
                      className="w-full rounded-xl bg-white px-3 py-2 text-center text-xs font-bold text-black hover:bg-white/90"
                    >
                      {studio.cameraBlockedInFrame
                        ? 'Copy Direct App Link (Open in Chrome Tab)'
                        : 'Copy Link (Open in Chrome Browser)'}
                    </button>
                  </div>
                )}

                {companionRole === 'phone' && (
                  <div className="mt-3.5 w-full space-y-2">
                    <div className="flex w-full items-center justify-between gap-2 rounded-2xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 px-3.5 py-2.5 text-xs">
                      <span className="font-bold text-[#c8ff2e]">
                        {pair.hostConnected ? '✓ Laptop Connected' : 'Connecting Laptop'} · {pair.roomCode || initialPairCode}
                      </span>
                      <button
                        type="button"
                        onClick={leavePhonePairMode}
                        className="text-[11px] font-semibold text-white/75 underline underline-offset-2 hover:text-white"
                      >
                        Unpair
                      </button>
                    </div>
                    {isAndroidInAppBrowser && openInChromeUrl && (
                      <a
                        href={openInChromeUrl}
                        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-white px-3 text-xs font-bold text-black hover:bg-white/90"
                      >
                        Open in Chrome (Recommended for Google Lens)
                      </a>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={studio.isStartingCamera}
                  onClick={studio.startCamera}
                  className={`mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-full text-sm font-bold text-black transition-transform active:scale-[0.98] disabled:opacity-75 sm:mt-5 sm:h-12 ${
                    companionRole === 'phone'
                      ? 'bg-[#c8ff2e] hover:bg-[#d5ff5c]'
                      : 'bg-white hover:bg-white/90'
                  }`}
                >
                  {studio.isStartingCamera ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Opening Camera &amp; Mic...</span>
                    </>
                  ) : (
                    <span>
                      {studio.cameraError
                        ? 'Retry Camera & Mic'
                        : companionRole === 'phone'
                          ? 'Allow Camera & Connect Live'
                          : 'Start Camera Studio'}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isImportingMedia}
                  onClick={triggerMediaImport}
                  className="mt-2.5 flex h-11 w-full items-center justify-center gap-2 rounded-full border border-[#c8ff2e]/55 bg-[#c8ff2e]/12 px-4 text-xs font-bold text-[#c8ff2e] transition-colors hover:bg-[#c8ff2e]/20 disabled:opacity-60"
                >
                  {isImportingMedia ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Opening Media...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="h-4 w-4 shrink-0" />
                      <span>Upload Gallery Video / Photo for Captions</span>
                    </>
                  )}
                </button>

                {companionRole === 'host' && (
                  <div className="mt-2.5 flex w-full flex-col gap-2">
                    <div className="grid w-full grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setShowQrScanner(true)}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-full bg-[#c8ff2e] px-3 text-xs font-bold text-black transition-colors hover:bg-[#d5ff5c]"
                      >
                        <QrCode className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">Scan Laptop QR</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (!pair.active) pair.startPairing();
                          setShowPairModal(true);
                        }}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-black/40 px-3 text-xs font-semibold text-[#c8ff2e] transition-colors hover:border-[#c8ff2e]/60"
                      >
                        <Smartphone className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {pair.phoneConnected ? `Phone (${pair.roomCode})` : 'Pair Phone (QR)'}
                        </span>
                      </button>
                    </div>

                    <div className="grid w-full grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowCableModal(true);
                          void probeUsbCameras();
                        }}
                        className="flex h-10 items-center justify-center gap-1.5 rounded-full border border-white/15 bg-black/40 px-3 text-xs font-semibold text-white/90 transition-colors hover:border-[#c8ff2e]/60"
                      >
                        <Usb className="h-3.5 w-3.5 shrink-0 text-[#c8ff2e]" />
                        <span className="truncate">Connect USB Cable</span>
                      </button>

                      {pair.phoneConnected ? (
                        <button
                          type="button"
                          onClick={() => {
                            pair.setCompanionMode('dual-pip');
                            void studio.tryAutoStartCamera().then((ok) => {
                              if (!ok) {
                                pair.setCompanionMode('phone-cam');
                                studio.startRemoteStage();
                              }
                            });
                          }}
                          className="flex h-10 items-center justify-center rounded-full bg-[#c8ff2e] px-3 text-xs font-bold text-black hover:bg-[#d5ff5c]"
                        >
                          <span className="truncate">Open Cam-in-Cam</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowJoinCodeBox((v) => !v)}
                          className="flex h-10 items-center justify-center rounded-full border border-white/15 bg-black/40 px-3 text-xs font-semibold text-white/80 transition-colors hover:border-white/35"
                        >
                          <span className="truncate">
                            {showJoinCodeBox ? 'Hide Code Box' : 'Enter Code / Link'}
                          </span>
                        </button>
                      )}
                    </div>

                    {showJoinCodeBox && !pair.phoneConnected && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const clean = extractPairCode(joinCodeInput);
                          if (!clean) {
                            showToast('Enter 6-letter code or paste copied QR link');
                            return;
                          }
                          connectAsPhoneWithCode(clean);
                        }}
                        className="flex items-center gap-2 rounded-2xl border border-white/12 bg-black/40 p-2"
                      >
                        <input
                          type="text"
                          value={joinCodeInput}
                          onChange={(e) => setJoinCodeInput(e.target.value)}
                          placeholder="Code (K53LGH) ya QR Link paste karein"
                          className="h-9 min-w-0 flex-1 rounded-xl border border-white/15 bg-[#070709] px-3 text-center font-mono-num text-xs font-bold text-[#c8ff2e] placeholder:font-sans placeholder:font-normal placeholder:text-white/35 focus:border-[#c8ff2e] focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="h-9 shrink-0 rounded-xl bg-[#c8ff2e] px-3.5 text-xs font-bold text-black hover:bg-[#d5ff5c]"
                        >
                          Connect
                        </button>
                      </form>
                    )}
                  </div>
                )}

                {showInstallBtn && (
                  <button
                    type="button"
                    onClick={handleInstallClick}
                    className="mt-2.5 text-xs font-semibold text-[#c8ff2e] underline underline-offset-4"
                  >
                    Install as standalone app
                  </button>
                )}

                <p className="mt-3 font-mono-num text-[10px] text-white/45 sm:mt-4 sm:text-[11px]">
                  Device detected: {studio.deviceProfile.label} · 100% local video storage
                </p>
              </div>
            </div>
          ) : (
            /* Live Viewfinder Stage */
            <div
              ref={stageRef}
              style={{ width: `${stageBox.w}px`, height: `${stageBox.h}px` }}
              className="relative overflow-hidden rounded-2xl bg-black shadow-[0_20px_60px_rgba(0,0,0,0.75)] ring-1 ring-white/10"
            >
              <canvas ref={studio.canvasRef} className="block h-full w-full" />

              {/* 3x3 Rule-of-Thirds Grid */}
              {showGrid && (
                <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                  <div className="absolute top-0 bottom-0 left-1/3 w-px bg-white/25" />
                  <div className="absolute top-0 bottom-0 left-2/3 w-px bg-white/25" />
                  <div className="absolute right-0 left-0 top-1/3 h-px bg-white/25" />
                  <div className="absolute right-0 left-0 top-2/3 h-px bg-white/25" />
                </div>
              )}

              {/* Instagram Reels Safe-Zone Overlay */}
              {showIgSafe && (
                <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                  {/* Right-side Reels icons column */}
                  <div className="absolute right-2 bottom-16 flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-[#c8ff2e]/40 bg-black/20 px-1.5 py-2.5">
                    <span className="h-3.5 w-3.5 rounded-full border border-[#c8ff2e]/55" />
                    <span className="h-3.5 w-3.5 rounded-full border border-[#c8ff2e]/55" />
                    <span className="h-3.5 w-3.5 rounded-full border border-[#c8ff2e]/55" />
                  </div>
                  {/* Bottom caption & audio safe area */}
                  <div className="absolute right-12 bottom-2.5 left-2.5 rounded-xl border border-dashed border-[#c8ff2e]/40 bg-black/30 px-2.5 py-1.5">
                    <span className="block truncate text-[10px] font-medium text-[#c8ff2e]/90">
                      Reels caption zone — keep face above
                    </span>
                  </div>
                </div>
              )}

              {/* Live Audio VU Pill & Sensor Info */}
              <div className="pointer-events-none absolute top-3 left-3 right-3 flex items-center justify-between text-[11px]">
                <div className="flex items-center gap-1.5 rounded-lg bg-black/55 px-2 py-1 font-mono-num text-white/80">
                  {studio.micMuted ? (
                    <MicOff className="h-3.5 w-3.5 text-[#ff8aa0]" />
                  ) : (
                    <Mic className="h-3.5 w-3.5 text-[#c8ff2e]" />
                  )}
                  <div className="h-1.5 w-12 overflow-hidden rounded-full bg-white/15">
                    <div
                      style={{ width: `${studio.micMuted ? 0 : Math.round(studio.audioLevel * 100)}%` }}
                      className={`h-full rounded-full ${
                        studio.audioLevel > 0.85 ? 'bg-[#ff2d55]' : 'bg-[#c8ff2e]'
                      }`}
                    />
                  </div>
                </div>

                <div className="rounded-lg bg-black/55 px-2 py-1 font-mono-num text-white/75">
                  {companionRole === 'phone' ? (
                    <span className="text-[#c8ff2e]">
                      Paired ·{' '}
                      {pair.mode === 'remote'
                        ? 'Phone 4K Master'
                        : pair.mode === 'phone-cam'
                          ? 'Mobile Cam → Laptop'
                          : pair.mode === 'dual-pip'
                            ? 'Cam-in-Cam PiP'
                            : 'Dual Split'}
                    </span>
                  ) : companionRole === 'host' && usbCompanion.mode !== 'none' ? (
                    <span className="text-[#c8ff2e]">
                      USB {usbCompanion.mode === 'dual-pip' ? 'Dual PiP' : 'Dual Split'}
                    </span>
                  ) : companionRole === 'host' && pair.active && pair.phoneConnected ? (
                    <span className="text-[#c8ff2e]">
                      {pair.mode === 'remote'
                        ? `Phone 4K (${pair.remotePhoneStatus.facing === 'user' ? 'Front' : 'Rear'})`
                        : pair.mode === 'phone-cam'
                          ? 'Mobile Cam · Laptop Save'
                          : pair.mode === 'dual-pip'
                            ? 'Cam-in-Cam PiP'
                            : 'Dual-Cam Split'}
                    </span>
                  ) : (
                    <>
                      {COLOR_GRADE_FILTERS[prefs.colorGrade].label}
                      {studio.directBypassActive ? ' · Direct' : ''}
                    </>
                  )}
                </div>
              </div>

              {/* Host Quick Mode Bar & Quality Guard when Mobile QR Paired */}
              {companionRole === 'host' && pair.active && pair.phoneConnected && (
                <div className="absolute top-12 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 rounded-xl border border-white/15 bg-black/75 p-1 backdrop-blur-md">
                    {(
                      [
                        { key: 'dual-pip', label: 'Cam-in-Cam' },
                        { key: 'phone-cam', label: 'Mobile Cam' },
                        { key: 'dual-split', label: 'Split' },
                        { key: 'remote', label: 'Phone 4K' },
                      ] as Array<{ key: CompanionMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        disabled={isEffectiveRecording}
                        onClick={() => pair.setCompanionMode(m.key)}
                        className={`rounded-lg px-2 py-1 text-[10px] font-bold transition-colors disabled:opacity-45 ${
                          pair.mode === m.key
                            ? 'bg-[#c8ff2e] text-black'
                            : 'text-white/75 hover:bg-white/10'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {pair.usingRelayFallback && pair.mode !== 'remote' && (
                    <div className="rounded-lg border border-amber-400/50 bg-amber-500/20 px-2 py-1 text-[10px] font-semibold text-amber-200 backdrop-blur-md">
                      Weak Wi-Fi Relay · Use Hotspot, USB, or Phone 4K for HD
                    </div>
                  )}
                </div>
              )}

              {/* Phone Companion Mode Compact Disconnect Pill + Chrome link if opened via Google Lens WebView */}
              {companionRole === 'phone' && (
                <div className="absolute top-12 left-3 z-20 flex flex-wrap items-center gap-1.5 rounded-xl border border-[#c8ff2e]/40 bg-black/75 px-2.5 py-1 text-[11px] backdrop-blur-md">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      pair.rtcState === 'live' ? 'bg-[#c8ff2e]' : 'bg-amber-400 animate-pulse'
                    }`}
                  />
                  <span className="font-mono-num font-bold text-white">{pair.roomCode}</span>
                  <button
                    type="button"
                    onClick={leavePhonePairMode}
                    title="Disconnect from Laptop"
                    className="ml-1 flex items-center gap-1 rounded-lg bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/85 hover:bg-white/20"
                  >
                    <Unplug className="h-3 w-3" />
                    Unpair
                  </button>
                  {isAndroidInAppBrowser && openInChromeUrl && (
                    <a
                      href={openInChromeUrl}
                      className="rounded-lg bg-[#c8ff2e] px-2 py-0.5 text-[10px] font-bold text-black"
                    >
                      Open in Chrome
                    </a>
                  )}
                </div>
              )}

              {/* Exposure Slider Popover inside Stage */}
              {showExposureBar && studio.caps.exposureMin !== null && studio.caps.exposureMax !== null && (
                <div className="studio-blur absolute right-3 bottom-4 z-20 flex items-center gap-2.5 rounded-2xl border border-white/15 bg-black/70 px-3 py-2 backdrop-blur-md">
                  <SunMedium className="h-4 w-4 text-[#c8ff2e]" />
                  <input
                    type="range"
                    min={studio.caps.exposureMin}
                    max={studio.caps.exposureMax}
                    step={studio.caps.exposureStep}
                    value={studio.exposure}
                    onChange={(e) => studio.applyExposure(Number(e.target.value))}
                    className="w-28 accent-[#c8ff2e]"
                  />
                  <span className="font-mono-num text-xs text-white/85">
                    {studio.exposure > 0 ? `+${studio.exposure.toFixed(1)}` : studio.exposure.toFixed(1)}
                  </span>
                </div>
              )}

              {/* Live Preview Subtitle Pill (when Preview+.SRT mode active; Burn-in draws directly on canvas) */}
              {prefs.subtitles.enabled && !prefs.subtitles.burnIn && liveCaptions.liveText && (() => {
                const visuals = resolveSubtitleVisuals(prefs.subtitles);
                const cssProps = buildDomPreviewStyle(visuals);
                const hasTwoTone =
                  visuals.highlightColor.toLowerCase() !== visuals.textColor.toLowerCase();
                const parts = hasTwoTone
                  ? splitCaptionHighlight(liveCaptions.liveText)
                  : { lead: liveCaptions.liveText, accent: '' };
                return (
                  <div
                    aria-live="polite"
                    className="pointer-events-none absolute right-[8%] bottom-[24%] left-[8%] z-10 flex justify-center"
                  >
                    <span
                      style={cssProps}
                      className={`max-w-full break-words rounded-xl text-center text-sm leading-snug ${
                        visuals.bgType === 'none' ? 'px-2 py-1' : 'px-3.5 py-1.5 shadow-lg'
                      }`}
                    >
                      {parts.lead}
                      {parts.accent && (
                        <>
                          {parts.lead ? ' ' : ''}
                          <span style={{ color: visuals.highlightColor }}>{parts.accent}</span>
                        </>
                      )}
                    </span>
                  </div>
                );
              })()}

              {/* Draggable Teleprompter moved to stageWrapRef so narrow stages don't clip it */}

              {/* 3-2-1 Countdown Overlay */}
              {studio.countdown !== null && (
                <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/45">
                  <div className="font-display text-7xl font-extrabold text-[#c8ff2e] drop-shadow-lg">
                    {studio.countdown}
                  </div>
                </div>
              )}
            </div>
          )}

          {studio.cameraReady && prefs.teleprompter.enabled && (
            <Suspense fallback={null}>
              <TeleprompterOverlay
                settings={prefs.teleprompter}
                recording={isEffectiveRecording}
                audioLevel={studio.audioLevel}
                liveAudioRmsRef={studio.liveAudioRmsRef}
                micMuted={studio.micMuted}
                bypassVoiceGate={useVoiceoverInTake && muteMicDuringVoiceover}
                modalsOpen={Boolean(
                  showScriptModal ||
                    showFormatSheet ||
                    showMicSheet ||
                    showGallery ||
                    showInstallGuide ||
                    showPairModal ||
                    showQrScanner ||
                    showCableModal ||
                    activeClip,
                )}
                stageRef={stageWrapRef}
                onChange={updateTeleprompter}
                onOpenEditor={() => setShowScriptModal(true)}
              />
            </Suspense>
          )}
        </div>

        {/* Mobile Bottom Ergonomic Thumb Dock (Hidden on md: where side studio rail takes over) */}
        {studio.cameraReady && (
          <footer className="pb-safe relative z-30 flex flex-col gap-2 bg-gradient-to-t from-black via-black/90 to-transparent px-3 pt-2.5 sm:px-4 md:hidden">
            {/* Compact Utility Strip: Zoom + Exposure + CC + Prompt + Voice + Settings (wraps cleanly >=320px, zero hidden buttons) */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 sm:justify-between">
              <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-white/12 bg-black/60 p-0.5 sm:gap-1 sm:p-1">
                {zoomOptions.map((z) => (
                  <button
                    key={z}
                    type="button"
                    disabled={studio.recording}
                    onClick={() => studio.applyZoom(z)}
                    className={`h-8 min-w-[28px] rounded-full px-2 font-mono-num text-[11px] font-bold transition-colors disabled:opacity-45 sm:min-w-[34px] sm:px-2.5 sm:text-xs ${
                      studio.zoom === z ? 'bg-white text-black' : 'text-white/75'
                    }`}
                  >
                    {z}×
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-center gap-1 sm:gap-1.5">
                {studio.caps.exposureMin !== null && (
                  <button
                    type="button"
                    onClick={() => setShowExposureBar((v) => !v)}
                    aria-label="Exposure adjustment"
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors sm:h-10 sm:w-10 ${
                      showExposureBar
                        ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                        : 'border-white/15 bg-black/55 text-white/80'
                    }`}
                  >
                    <SunMedium className="h-4 w-4" />
                  </button>
                )}

                <button
                  type="button"
                  disabled={studio.recording}
                  onClick={cycleLiveSubtitles}
                  title="Live Subtitles (Off / Burn-in / Preview)"
                  className={`flex h-8 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition-colors disabled:opacity-45 whitespace-nowrap sm:h-10 sm:px-2.5 sm:text-xs ${
                    prefs.subtitles.enabled
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/15 bg-black/55 text-white/85'
                  }`}
                >
                  <Captions className="h-3.5 w-3.5" />
                  <span>CC</span>
                </button>

                <button
                  type="button"
                  onClick={() => updateTeleprompter({ enabled: !prefs.teleprompter.enabled })}
                  className={`flex h-8 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:h-10 sm:px-2.5 sm:text-xs ${
                    prefs.teleprompter.enabled
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/15 bg-black/55 text-white/85'
                  }`}
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Prompt</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowScriptModal(true)}
                  title="Script & AI Voiceover"
                  className={`flex h-8 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-semibold transition-colors whitespace-nowrap sm:h-10 sm:px-2.5 sm:text-xs ${
                    voiceoverTrack && useVoiceoverInTake
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/15 bg-black/55 text-white/85'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Voice</span>
                </button>
              </div>
            </div>

            {/* Primary Shutter Row (Gallery · Mic · Record · Front/Rear Flip) */}
            <div className="flex items-center justify-between px-2 py-1">
              <button
                type="button"
                disabled={studio.recording}
                onClick={openGallery}
                aria-label="Open reels gallery"
                className="relative flex h-11 w-11 items-center justify-center overflow-hidden rounded-full border border-white/25 bg-black/60 disabled:opacity-40"
              >
                {studio.lastThumb ? (
                  <img src={studio.lastThumb} alt="Latest clip" className="h-full w-full object-cover" />
                ) : (
                  <ImageIcon className="h-5 w-5 text-white/85" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowMicSheet(true)}
                aria-label="Audio & microphone settings"
                className={`flex h-11 w-11 items-center justify-center rounded-full border transition-colors ${
                  studio.micMuted
                    ? 'border-[#ff2d55]/60 bg-[#ff2d55]/15 text-[#ff8aa0]'
                    : 'border-white/25 bg-black/60 text-white/90'
                }`}
              >
                {studio.micMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </button>

              <button
                type="button"
                disabled={studio.isFinalizing}
                onClick={handlePrimaryShutter}
                aria-label={isEffectiveRecording ? 'Stop recording' : studio.isFinalizing ? 'Saving recording' : 'Start recording'}
                className={`flex h-[74px] w-[74px] items-center justify-center rounded-full border-4 transition-colors disabled:opacity-50 ${
                  isEffectiveRecording ? 'border-[#ff2d55]' : 'border-white'
                }`}
              >
                <span
                  className={`block bg-[#ff2d55] transition-all duration-150 ${
                    isEffectiveRecording ? 'h-7 w-7 rounded-md' : 'h-14 w-14 rounded-full'
                  }`}
                />
              </button>

              <button
                type="button"
                disabled={isEffectiveRecording || studio.isFlipping}
                onClick={handlePrimaryFlip}
                aria-label="Switch front or rear camera"
                className={`flex h-11 w-11 items-center justify-center rounded-full border transition-colors disabled:opacity-35 ${
                  activeFacing === 'user'
                    ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                    : 'border-white/25 bg-black/60 text-white/90'
                }`}
              >
                <SwitchCamera className={`h-5 w-5 ${studio.isFlipping ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </footer>
        )}
      </div>

      {/* Desktop / Tablet / Mobile-Landscape Studio Control Rail (>= 768px) */}
      {studio.cameraReady && (
        <aside className="hidden h-full min-h-0 w-[280px] shrink-0 flex-col justify-between overflow-hidden border-l border-white/10 bg-[#131317] p-3 md:flex lg:w-[348px] xl:w-[372px] lg:p-4">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1 lg:gap-4">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="font-display text-sm font-bold text-white">Studio Deck</h2>
                <p className="truncate font-mono-num text-[11px] text-white/50">
                  {studio.sensorLabel || 'Camera active'} · {effectiveMode}
                </p>
              </div>
              <button
                type="button"
                disabled={isEffectiveRecording}
                onClick={() => setShowFormatSheet(true)}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-black/30 px-2.5 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-45 lg:h-9 lg:px-3"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#c8ff2e]" />
                Settings
              </button>
            </div>

            {/* Aspect Ratio Selector */}
            <div>
              <span className="mb-1.5 block text-xs font-semibold text-white/70">Format</span>
              <div className="grid grid-cols-4 gap-1.5">
                {(['9:16', '4:5', '1:1', '16:9'] as AspectKey[]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    disabled={studio.recording}
                    onClick={() => setPrefs((p) => ({ ...p, aspect: a }))}
                    className={`h-9 rounded-xl font-mono-num text-xs font-bold transition-colors disabled:opacity-45 ${
                      prefs.aspect === a
                        ? 'bg-white text-black'
                        : 'border border-white/10 bg-black/25 text-white/75 hover:border-white/25'
                    }`}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>

            {/* Zoom & Exposure */}
            <div>
              <span className="mb-1.5 block text-xs font-semibold text-white/70">
                Lens Zoom {studio.caps.hwZoomMax ? '(Optical)' : '(Digital)'}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {zoomOptions.map((z) => (
                  <button
                    key={z}
                    type="button"
                    disabled={studio.recording}
                    onClick={() => studio.applyZoom(z)}
                    className={`h-9 rounded-xl font-mono-num text-xs font-bold transition-colors disabled:opacity-45 ${
                      studio.zoom === z
                        ? 'bg-white text-black'
                        : 'border border-white/10 bg-black/25 text-white/75 hover:border-white/25'
                    }`}
                  >
                    {z}×
                  </button>
                ))}
              </div>

              {studio.caps.exposureMin !== null && studio.caps.exposureMax !== null && (
                <div className="mt-2.5 rounded-xl border border-white/10 bg-black/25 p-2.5">
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="flex items-center gap-1.5 text-white/75">
                      <SunMedium className="h-3.5 w-3.5 text-[#c8ff2e]" />
                      Exposure
                    </span>
                    <span className="font-mono-num text-white">
                      {studio.exposure > 0 ? `+${studio.exposure.toFixed(1)}` : studio.exposure.toFixed(1)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={studio.caps.exposureMin}
                    max={studio.caps.exposureMax}
                    step={studio.caps.exposureStep}
                    value={studio.exposure}
                    onChange={(e) => studio.applyExposure(Number(e.target.value))}
                    className="w-full accent-[#c8ff2e]"
                  />
                </div>
              )}
            </div>

            {/* Compact 2-Column Quick Studio Controls so everything stays visible on 1280x720 Laptops */}
            <div className="grid gap-2">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => updateTeleprompter({ enabled: !prefs.teleprompter.enabled })}
                  className={`flex h-11 flex-col items-start justify-center rounded-xl border px-2.5 text-left transition-colors ${
                    prefs.teleprompter.enabled
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/12 text-[#c8ff2e]'
                      : 'border-white/12 bg-black/25 text-white/85 hover:border-white/25'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                    Teleprompter
                  </span>
                  <span className="font-mono-num text-[10px] opacity-75">
                    {prefs.teleprompter.enabled ? `On · ${prefs.teleprompter.speed}` : 'Off'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={studio.recording}
                  onClick={cycleLiveSubtitles}
                  className={`flex h-11 flex-col items-start justify-center rounded-xl border px-2.5 text-left transition-colors disabled:opacity-45 ${
                    prefs.subtitles.enabled
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/12 text-[#c8ff2e]'
                      : 'border-white/12 bg-black/25 text-white/85 hover:border-white/25'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <Captions className="h-3.5 w-3.5 shrink-0" />
                    Live CC
                  </span>
                  <span className="font-mono-num text-[10px] opacity-75">
                    {prefs.subtitles.enabled
                      ? prefs.subtitles.burnIn
                        ? 'Burn-in'
                        : 'Preview'
                      : 'Off'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowScriptModal(true)}
                  className="flex h-11 flex-col items-start justify-center rounded-xl border border-white/12 bg-black/25 px-2.5 text-left text-white/85 hover:border-white/25"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#c8ff2e]" />
                    Script &amp; VO
                  </span>
                  <span className="text-[10px] text-white/55">
                    {voiceoverTrack ? 'AI Voice Ready' : 'Write / TTS'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isEffectiveRecording || isImportingMedia}
                  onClick={triggerMediaImport}
                  className="flex h-11 flex-col items-start justify-center rounded-xl border border-[#c8ff2e]/35 bg-[#c8ff2e]/[0.08] px-2.5 text-left text-[#c8ff2e] hover:bg-[#c8ff2e]/15 disabled:opacity-45"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <Upload className="h-3.5 w-3.5 shrink-0" />
                    Upload Media
                  </span>
                  <span className="text-[10px] text-white/70">Captions + BGM</span>
                </button>

                <button
                  type="button"
                  disabled={isEffectiveRecording || studio.isFlipping}
                  onClick={handlePrimaryFlip}
                  className="flex h-11 flex-col items-start justify-center rounded-xl border border-white/12 bg-black/25 px-2.5 text-left text-white/85 hover:border-white/25 disabled:opacity-45"
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <SwitchCamera className={`h-3.5 w-3.5 shrink-0 text-[#c8ff2e] ${studio.isFlipping ? 'animate-spin' : ''}`} />
                    {isRemoteStudioActive ? 'Flip Phone' : 'Switch Cam'}
                  </span>
                  <span className="font-mono-num text-[10px] text-white/60">
                    {studio.isFlipping ? 'Switching...' : activeFacing === 'user' ? 'Front' : 'Rear'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isEffectiveRecording}
                  onClick={cycleMirrorMode}
                  className={`flex h-11 flex-col items-start justify-center rounded-xl border px-2.5 text-left transition-colors disabled:opacity-45 ${
                    studio.mirrorMode === 'true'
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/12 text-[#c8ff2e]'
                      : 'border-white/12 bg-black/25 text-white/85 hover:border-white/25'
                  }`}
                >
                  <span className="flex items-center gap-1.5 text-[11px] font-bold">
                    <FlipHorizontal2 className="h-3.5 w-3.5 shrink-0 text-[#c8ff2e]" />
                    Mirror View
                  </span>
                  <span className="font-mono-num text-[10px] opacity-75">
                    {studio.mirrorMode === 'auto'
                      ? 'Auto'
                      : studio.mirrorMode === 'true'
                        ? 'True View'
                        : 'Mirrored'}
                  </span>
                </button>
              </div>

              {/* Pair Any Mobile Camera (Wireless QR & USB Cable Camera) */}
              {companionRole === 'host' && (
                <div className="space-y-2.5 rounded-xl border border-white/12 bg-black/25 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Smartphone className="h-4 w-4 text-[#c8ff2e]" />
                      Pair Phone Camera
                    </span>
                    <button
                      type="button"
                      disabled={isEffectiveRecording}
                      onClick={() => {
                        if (!pair.active) pair.startPairing();
                        setShowPairModal(true);
                      }}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors disabled:opacity-45 ${
                        pair.phoneConnected
                          ? 'bg-[#c8ff2e]/20 text-[#c8ff2e] hover:bg-[#c8ff2e]/30'
                          : 'bg-white text-black hover:bg-white/90'
                      }`}
                    >
                      {pair.phoneConnected ? pair.roomCode : pair.active ? 'Show QR' : 'Pair QR'}
                    </button>
                  </div>

                  {pair.phoneConnected ? (
                    <div className="space-y-2 border-t border-white/10 pt-2.5">
                      <div className="grid grid-cols-2 gap-1">
                        {(
                          [
                            { key: 'dual-pip', label: 'Cam-in-Cam PiP', icon: <Layers className="h-3 w-3" /> },
                            { key: 'phone-cam', label: 'Mobile Cam Only', icon: <Video className="h-3 w-3" /> },
                            { key: 'dual-split', label: '50/50 Split', icon: <SplitSquareVertical className="h-3 w-3" /> },
                            { key: 'remote', label: 'Phone 4K', icon: <Smartphone className="h-3 w-3" /> },
                          ] as Array<{ key: CompanionMode; label: string; icon: React.ReactNode }>
                        ).map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            disabled={isEffectiveRecording}
                            onClick={() => pair.setCompanionMode(item.key)}
                            className={`flex h-8 items-center justify-center gap-1 rounded-lg border text-[10px] font-bold transition-colors disabled:opacity-45 ${
                              pair.mode === item.key
                                ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                                : 'border-white/10 bg-black/30 text-white/75 hover:border-white/25'
                            }`}
                          >
                            {item.icon}
                            <span>{item.label}</span>
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          disabled={pair.remotePhoneStatus.recording}
                          onClick={pair.sendRemoteFlip}
                          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/12 bg-black/30 text-[11px] font-semibold text-white/85 hover:border-white/30 disabled:opacity-45"
                        >
                          <SwitchCamera className="h-3.5 w-3.5 text-[#c8ff2e]" />
                          Flip Phone ({pair.remotePhoneStatus.facing === 'user' ? 'Front' : 'Rear'})
                        </button>
                        {pair.remotePhoneStatus.torchSupported && (
                          <button
                            type="button"
                            onClick={pair.sendRemoteTorch}
                            title="Toggle phone flash"
                            className={`flex h-8 w-8 items-center justify-center rounded-lg border transition-colors ${
                              pair.remotePhoneStatus.torch
                                ? 'border-[#c8ff2e] bg-[#c8ff2e] text-black'
                                : 'border-white/12 bg-black/30 text-white/80'
                            }`}
                          >
                            <Zap className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="text-[10px] leading-relaxed text-white/50">
                      Use Phone 4K lens with Laptop teleprompter, or record Laptop + Phone Dual-Cam together.
                    </p>
                  )}

                  <div className="border-t border-white/10 pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-xs font-semibold text-white">
                        <Usb className="h-4 w-4 text-[#c8ff2e]" />
                        USB Cable Camera
                      </span>
                      <button
                        type="button"
                        disabled={isEffectiveRecording}
                        onClick={() => {
                          setShowCableModal(true);
                          void probeUsbCameras();
                        }}
                        className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors disabled:opacity-45 ${
                          usbCompanion.mode !== 'none'
                            ? 'bg-[#c8ff2e]/20 text-[#c8ff2e] hover:bg-[#c8ff2e]/30'
                            : 'border border-white/15 bg-black/40 text-white/90 hover:border-white/35'
                        }`}
                      >
                        {usbCompanion.mode !== 'none' ? 'USB Active' : 'Connect USB'}
                      </button>
                    </div>
                    {usbCompanion.mode !== 'none' && (
                      <div className="mt-2 flex items-center justify-between gap-1.5 text-[10px]">
                        <span className="truncate text-[#c8ff2e]">
                          {usbCompanion.label} ({usbCompanion.mode})
                        </span>
                        <button
                          type="button"
                          disabled={isEffectiveRecording}
                          onClick={disconnectUsbDualCam}
                          className="shrink-0 rounded bg-[#ff2d55]/15 px-2 py-0.5 font-semibold text-[#ff8aa0] hover:bg-[#ff2d55]/25"
                        >
                          Stop
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {studio.cameras.length > 0 && (
                <div className="rounded-xl border border-white/12 bg-black/25">
                  <button
                    type="button"
                    disabled={studio.recording || studio.isFlipping}
                    onClick={() => setShowDesktopCamList((v) => !v)}
                    className="flex h-11 w-full items-center justify-between gap-2 px-3.5 text-xs font-semibold text-white/85 hover:text-white disabled:opacity-45"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Camera className="h-4 w-4 shrink-0 text-[#c8ff2e]" />
                      <span className="truncate">Camera Source</span>
                    </span>
                    <span className="max-w-[125px] truncate font-mono-num text-[11px] text-white/60">
                      {studio.cameras.find((c) => c.deviceId === studio.selectedCameraId)?.kindLabel ||
                        `${studio.cameras.length} detected`}
                    </span>
                  </button>

                  {showDesktopCamList && (
                    <div className="divide-y divide-white/8 border-t border-white/10 px-2 py-1">
                      {studio.cameras.map((cam) => {
                        const active = cam.deviceId === studio.selectedCameraId;
                        return (
                          <button
                            key={cam.deviceId}
                            type="button"
                            disabled={studio.recording || studio.isFlipping}
                            onClick={() => {
                              void studio.selectCamera(cam.deviceId);
                              setShowDesktopCamList(false);
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-white/[0.04] disabled:opacity-45"
                          >
                            <div className="min-w-0">
                              <div
                                className={`truncate text-xs font-semibold ${
                                  active ? 'text-[#c8ff2e]' : 'text-white/90'
                                }`}
                              >
                                {cam.label}
                              </div>
                              <div className="text-[10px] text-white/45">{cam.kindLabel}</div>
                            </div>
                            {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#c8ff2e]" />}
                          </button>
                        );
                      })}
                      {studio.cameras.length === 1 && (
                        <p className="px-2 py-1.5 text-[10px] leading-relaxed text-white/45">
                          Connect a USB webcam or use Pair Phone QR above for wireless Dual-Cam & 4K shots.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Desktop Shutter Dock (Shrinks cleanly on 375px landscape height) */}
          <div className="mt-2 flex shrink-0 flex-col gap-1.5 border-t border-white/10 pt-2.5 lg:mt-4 lg:gap-2 lg:pt-4">
            {isRemoteStudioActive && (
              <div className="text-center font-mono-num text-[11px] text-[#c8ff2e]">
                {isRemoteRecording
                  ? `Recording on Phone (${formatDuration(pair.remotePhoneStatus.recSeconds)})`
                  : 'Shutter records True 4K directly on paired Phone'}
              </div>
            )}
            <div className="flex items-center justify-around">
              <button
                type="button"
                disabled={isEffectiveRecording}
                onClick={openGallery}
                aria-label="Open reels gallery"
                className="relative flex h-10 w-10 items-center justify-center overflow-hidden rounded-full border border-white/25 bg-black/50 hover:border-white/45 disabled:opacity-40 lg:h-12 lg:w-12"
              >
                {studio.lastThumb ? (
                  <img src={studio.lastThumb} alt="Latest clip" className="h-full w-full object-cover" />
                ) : (
                  <ImageIcon className="h-4 w-4 text-white/85 lg:h-5 lg:w-5" />
                )}
              </button>

              <button
                type="button"
                disabled={studio.isFinalizing}
                onClick={handlePrimaryShutter}
                aria-label={isEffectiveRecording ? 'Stop recording' : studio.isFinalizing ? 'Saving recording' : 'Start recording'}
                className={`flex h-14 w-14 items-center justify-center rounded-full border-4 transition-colors disabled:opacity-50 lg:h-20 lg:w-20 ${
                  isEffectiveRecording ? 'border-[#ff2d55]' : 'border-white'
                }`}
              >
                <span
                  className={`block bg-[#ff2d55] transition-all duration-150 ${
                    isEffectiveRecording ? 'h-5 w-5 rounded-md lg:h-7 lg:w-7' : 'h-10 w-10 rounded-full lg:h-14 lg:w-14'
                  }`}
                />
              </button>

              <button
                type="button"
                onClick={() => setShowMicSheet(true)}
                aria-label="Audio settings"
                className={`flex h-10 w-10 items-center justify-center rounded-full border transition-colors lg:h-12 lg:w-12 ${
                  studio.micMuted
                    ? 'border-[#ff2d55]/60 bg-[#ff2d55]/15 text-[#ff8aa0]'
                    : 'border-white/25 bg-black/50 text-white/85 hover:border-white/45'
                }`}
              >
                {studio.micMuted ? <MicOff className="h-4 w-4 lg:h-5 lg:w-5" /> : <Mic className="h-4 w-4 lg:h-5 lg:w-5" />}
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Offline Banner */}
      {!isOnline && (
        <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-500 px-3 py-1.5 text-xs font-semibold text-black shadow-lg">
          <WifiOff className="h-3.5 w-3.5" />
          <span>Offline — Camera & local Reels still work</span>
        </div>
      )}

      {/* Toast */}
      {toastMsg && (
        <div className="fixed bottom-28 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-white/12 bg-[#1c1c22] px-4 py-2 text-center text-xs font-medium text-white shadow-xl md:bottom-8">
          {toastMsg}
        </div>
      )}

      {/* Sheets & Modals (lazy-loaded on demand for fast 1GB RAM boot) */}
      <Suspense fallback={null}>
        {showFormatSheet && (
          <FormatSheet
            open={showFormatSheet}
            aspect={prefs.aspect}
            fps={prefs.fps}
            performanceMode={prefs.performanceMode}
            colorGrade={prefs.colorGrade}
            overlayGuide={prefs.overlayGuide}
            countdownSec={prefs.countdownSec}
            subtitles={prefs.subtitles}
            deviceProfile={studio.deviceProfile}
            recording={studio.recording}
            onClose={() => setShowFormatSheet(false)}
            onChangeAspect={(aspect) => setPrefs((p) => ({ ...p, aspect }))}
            onChangeFps={(fps) => setPrefs((p) => ({ ...p, fps }))}
            onChangePerformance={(performanceMode) => setPrefs((p) => ({ ...p, performanceMode }))}
            onChangeColorGrade={(colorGrade) => setPrefs((p) => ({ ...p, colorGrade }))}
            onChangeOverlay={(overlayGuide) => setPrefs((p) => ({ ...p, overlayGuide }))}
            onChangeCountdown={(countdownSec) => setPrefs((p) => ({ ...p, countdownSec }))}
            onChangeSubtitles={updateSubtitles}
          />
        )}

        {showMicSheet && (
          <MicSheet
            open={showMicSheet}
            mics={studio.mics}
            selectedMicId={studio.selectedMicId}
            micMuted={studio.micMuted}
            audioLevel={studio.audioLevel}
            recording={studio.recording}
            voiceoverTrack={voiceoverTrack}
            useVoiceoverInTake={useVoiceoverInTake}
            onClose={() => setShowMicSheet(false)}
            onSelectMic={studio.selectMic}
            onToggleMute={studio.setMicMuted}
            onToggleUseVoiceover={setUseVoiceoverInTake}
          />
        )}

        {showScriptModal && (
          <ScriptVoiceoverModal
            open={showScriptModal}
            script={prefs.teleprompter.script}
            speed={prefs.teleprompter.speed}
            autoStartOnRecord={prefs.teleprompter.autoStartOnRecord}
            lensLock={prefs.teleprompter.lensLock}
            distanceMode={prefs.teleprompter.distanceMode}
            voiceSync={prefs.teleprompter.voiceSync}
            voiceover={voiceoverTrack}
            useVoiceoverInTake={useVoiceoverInTake}
            muteMicDuringVoiceover={muteMicDuringVoiceover}
            onClose={() => setShowScriptModal(false)}
            onSaveScript={(text) =>
              updateTeleprompter({
                script: text,
                enabled: text.trim().length > 0 ? true : prefs.teleprompter.enabled,
                playing: false,
              })
            }
            onChangeSpeed={(speed) => updateTeleprompter({ speed })}
            onToggleAutoStart={(autoStartOnRecord) => updateTeleprompter({ autoStartOnRecord })}
            onToggleLensLock={(lensLock) => updateTeleprompter({ lensLock })}
            onChangeDistanceMode={(distanceMode) =>
              updateTeleprompter({ distanceMode, lensLock: true })
            }
            onToggleVoiceSync={(voiceSync) => updateTeleprompter({ voiceSync })}
            onVoiceoverGenerated={setVoiceoverTrack}
            onToggleUseVoiceover={setUseVoiceoverInTake}
            onToggleMuteMic={setMuteMicDuringVoiceover}
            onToast={showToast}
          />
        )}

        {showGallery && (
          <GalleryModal
            open={showGallery}
            clips={galleryClips}
            onClose={() => setShowGallery(false)}
            onSelectClip={(clip) => {
              clearImportBatch();
              setActiveClip({ clip, fromGallery: true });
            }}
            onImportMedia={triggerMediaImport}
          />
        )}

        {activeClip && (
          <ClipResultSheet
            clip={activeClip?.clip || null}
            allowDelete={!!activeClip?.fromGallery}
            batchInfo={
              importBatch.length > 1
                ? {
                    index: importBatchIndex,
                    total: importBatch.length,
                    label: activeClip.clip.name,
                    onSelectIndex: (idx) => openBatchItemAt(importBatch, idx),
                  }
                : null
            }
            defaultLanguage={prefs.subtitles.language}
            defaultStyle={prefs.subtitles.style}
            defaultFont={prefs.subtitles.font}
            defaultAccentColor={prefs.subtitles.accentColor}
            studioAiVoiceover={voiceoverTrack}
            onSubtitlesUpdated={handleClipSubtitlesUpdated}
            onClipExported={handleSaveExportedClip}
            onAppearanceChange={updateSubtitles}
            onLanguageChange={(language) => updateSubtitles({ language })}
            onClose={() => {
              clearImportBatch();
              setActiveClip(null);
              studio.ensurePreviewActive();
            }}
            onDeleted={handleDeleteClip}
            onToast={showToast}
          />
        )}

        {importedPhoto && (
          <PhotoCaptionSheet
            photo={importedPhoto}
            batchInfo={
              importBatch.length > 1
                ? {
                    index: importBatchIndex,
                    total: importBatch.length,
                    label: importedPhoto.name,
                    onSelectIndex: (idx) => openBatchItemAt(importBatch, idx),
                  }
                : null
            }
            defaultLanguage={prefs.subtitles.language}
            defaultStyle={prefs.subtitles.style}
            defaultFont={prefs.subtitles.font}
            defaultAccentColor={prefs.subtitles.accentColor}
            studioAiVoiceover={voiceoverTrack}
            onAppearanceChange={updateSubtitles}
            onLanguageChange={(language) => updateSubtitles({ language })}
            onReelExported={handleSaveExportedClip}
            onClose={() => {
              clearImportBatch();
              setImportedPhoto(null);
              studio.ensurePreviewActive();
            }}
            onToast={showToast}
          />
        )}

        {showInstallGuide && (
          <InstallSheet
            open={showInstallGuide}
            isIOS={isIOS}
            onClose={() => setShowInstallGuide(false)}
          />
        )}

        {showPairModal && companionRole === 'host' && (
          <PairPhoneModal
            open={showPairModal}
            roomCode={pair.roomCode}
            wsConnected={pair.wsConnected}
            phoneConnected={pair.phoneConnected}
            rtcState={pair.rtcState}
            usingRelayFallback={pair.usingRelayFallback}
            mode={pair.mode}
            phoneStatus={pair.remotePhoneStatus}
            onClose={() => setShowPairModal(false)}
            onChangeMode={pair.setCompanionMode}
            onFlipPhone={pair.sendRemoteFlip}
            onDisconnect={() => {
              pair.stopPairing();
              showToast('Phone pairing disconnected');
            }}
            onToast={showToast}
          />
        )}

        {showCableModal && companionRole === 'host' && (
          <CableConnectModal
            open={showCableModal}
            cameras={studio.cameras}
            selectedCameraId={studio.selectedCameraId}
            usbCompanionDeviceId={usbCompanion.deviceId}
            usbCompanionMode={usbCompanion.mode}
            isBusy={isUsbBusy}
            onClose={() => setShowCableModal(false)}
            onScanUsb={() => {
              void probeUsbCameras();
            }}
            onUseAsMainCam={(deviceId) => {
              void handleUseUsbAsMainCam(deviceId);
            }}
            onUseUsbDualCam={(deviceId, label, mode) => {
              void openUsbDualCam(deviceId, label, mode);
            }}
            onDisconnectUsbDualCam={disconnectUsbDualCam}
            onOpenWirelessQr={() => {
              if (!pair.active) pair.startPairing();
              setShowPairModal(true);
            }}
          />
        )}

        {showQrScanner && (
          <QrScanModal
            open={showQrScanner}
            onClose={() => {
              setShowQrScanner(false);
              if (studio.cameraReady) {
                window.setTimeout(() => {
                  void studio.ensurePreviewActive();
                }, 200);
              }
            }}
            onScanned={connectAsPhoneWithCode}
            onToast={showToast}
          />
        )}
      </Suspense>
    </div>
  );
}
