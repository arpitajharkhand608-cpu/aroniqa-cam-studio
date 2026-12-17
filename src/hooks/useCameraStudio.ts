import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AspectKey,
  ColorGrade,
  DeviceProfile,
  PerformanceMode,
  RecordedClip,
  SubtitleCue,
  SubtitleFont,
  SubtitleStyle,
  VoiceoverTrack,
} from '../types/studio';
import {
  COLOR_GRADE_FILTERS,
  detectDeviceProfile,
  getSupportedRecordingMimes,
  resolveExportSpec,
} from '../utils/hardwareTier';
import { keepAwake } from '../utils/keepAwake';
import { autoHealEngine } from '../utils/autoHealEngine';
import { clearChunks, getChunks, putChunk, saveClip } from '../utils/storage';
import { repairMp4FirstChunkDuration } from '../utils/mp4Fix';
import { drawSubtitleOverlay } from '../utils/subtitles';

const LAST_THUMB_KEY = 'procam-last-thumb-v1';

export interface CameraHardwareCaps {
  torchSupported: boolean;
  hwZoomMin: number | null;
  hwZoomMax: number | null;
  exposureMin: number | null;
  exposureMax: number | null;
  exposureStep: number;
}

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
  kindLabel: string;
}

export interface VideoDeviceOption {
  deviceId: string;
  label: string;
  kindLabel: string;
}

export type MirrorMode = 'auto' | 'mirror' | 'true';
export type CompanionLayoutMode = 'none' | 'remote' | 'phone-cam' | 'dual-pip' | 'dual-split';

interface UseCameraStudioOptions {
  aspect: AspectKey;
  fps: 30 | 60;
  performanceMode: PerformanceMode;
  colorGrade: ColorGrade;
  voiceoverTrack: VoiceoverTrack | null;
  useVoiceoverInTake: boolean;
  muteMicDuringVoiceover: boolean;
  previewPaused?: boolean;
  subtitleBurnIn?: boolean;
  subtitleStyle?: SubtitleStyle;
  subtitleFont?: SubtitleFont;
  subtitleAccentColor?: string;
  liveSubtitleTextRef?: { current: string };
  companionStream?: MediaStream | null;
  companionLayout?: CompanionLayoutMode;
  companionFacing?: 'user' | 'environment';
  onFinalizeSubtitles?: (durationSec: number) => SubtitleCue[];
  onToast: (msg: string) => void;
  onClipReady: (clip: RecordedClip) => void;
  onRecordingStateChange?: (recording: boolean) => void;
  onAutoDownshift?: () => void;
}

function classifyMic(label: string): string {
  const lower = label.toLowerCase();
  if (lower.includes('bluetooth') || lower.includes('bt ')) return 'Bluetooth';
  if (lower.includes('usb')) return 'USB';
  if (lower.includes('headset') || lower.includes('wired')) return 'Wired';
  return 'Built-in';
}

function classifyVideoDevice(label: string): string {
  const lower = label.toLowerCase();
  if (/continuity|iphone|camo|iriun|droidcam|epoccam|ndi|obs/.test(lower)) return 'Phone / Virtual';
  if (/usb|logitech|brio|c920|c922|elgato|capture|external|sony|canon/.test(lower)) return 'External USB';
  if (/back|rear|environment/.test(lower)) return 'Rear Lens';
  if (/front|user|selfie|facetime/.test(lower)) return 'Front Cam';
  return 'Built-in Cam';
}

const IS_TOUCH_MOBILE =
  typeof navigator !== 'undefined' &&
  (/android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /macintosh|linux/i.test(navigator.userAgent)));

const IS_DESKTOP_UA = typeof navigator !== 'undefined' && !IS_TOUCH_MOBILE;

function getDesiredLandscapeDims(
  caps: { width?: { max?: number }; height?: { max?: number } },
  spec: { width: number; height: number; presetName: string },
  isLowRam: boolean,
): { width: number; height: number } | null {
  const maxW = caps.width?.max || 0;
  const maxH = caps.height?.max || 0;
  if (!maxW || !maxH) return null;

  const isLite = spec.presetName.includes('Lite');
  const isLong = spec.presetName.includes('1-Hour');
  const want4k = spec.width > 2000 || spec.height > 2000;
  const needsPortraitCropOversample = spec.height >= spec.width;

  let targetW: number;
  let targetH: number;
  if (isLite) {
    targetW = 1280;
    targetH = 720;
  } else if (want4k) {
    targetW = 3840;
    targetH = 2160;
  } else if (needsPortraitCropOversample && !isLowRam && !isLong && maxH >= 1440) {
    // Oversample at 1440p for crisp portrait crop from landscape sensor without 4K heat
    targetW = 2560;
    targetH = 1440;
  } else {
    // Lock Full HD 1080p on 1080p laptop webcams / external USB cams / 16:9 shoots
    targetW = 1920;
    targetH = 1080;
  }

  return {
    width: Math.min(targetW, maxW),
    height: Math.min(targetH, maxH),
  };
}

export function useCameraStudio(options: UseCameraStudioOptions) {
  const {
    aspect,
    fps,
    performanceMode,
    colorGrade,
    voiceoverTrack,
    useVoiceoverInTake,
    muteMicDuringVoiceover,
    previewPaused = false,
    subtitleBurnIn = false,
    subtitleStyle = 'viral-gold',
    subtitleFont = 'auto',
    subtitleAccentColor = 'auto',
    liveSubtitleTextRef,
    companionStream = null,
    companionLayout = 'none',
    companionFacing = 'environment',
    onFinalizeSubtitles,
    onToast,
    onClipReady,
    onRecordingStateChange,
    onAutoDownshift,
  } = options;

  const [deviceProfile] = useState<DeviceProfile>(() => detectDeviceProfile());
  const exportSpec = resolveExportSpec(performanceMode, aspect, fps, deviceProfile);

  const [cameraReady, setCameraReady] = useState(false);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [cameraBlockedInFrame, setCameraBlockedInFrame] = useState(false);
  const [facing, setFacing] = useState<'user' | 'environment'>('environment');
  const [mirrorMode, setMirrorMode] = useState<MirrorMode>('auto');
  const [streamEpoch, setStreamEpoch] = useState(0);
  const [isFlipping, setIsFlipping] = useState(false);
  const [torch, setTorch] = useState(false);
  const [zoom, setZoom] = useState<number>(1);
  const [exposure, setExposure] = useState<number>(0);
  const [recording, setRecording] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [recSeconds, setRecSeconds] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [micMuted, setMicMuted] = useState(false);
  const [mics, setMics] = useState<AudioDeviceOption[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>('');
  const [cameras, setCameras] = useState<VideoDeviceOption[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [lastThumb, setLastThumb] = useState<string>(() => {
    try {
      return localStorage.getItem(LAST_THUMB_KEY) || '';
    } catch {
      return '';
    }
  });
  const [sensorLabel, setSensorLabel] = useState<string>('');
  const [directBypassActive, setDirectBypassActive] = useState(false);
  const [caps, setCaps] = useState<CameraHardwareCaps>({
    torchSupported: false,
    hwZoomMin: null,
    hwZoomMax: null,
    exposureMin: null,
    exposureMax: null,
    exposureStep: 0.1,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const micGainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const liveAudioRmsRef = useRef(0);
  const rawAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const audioTrackRef = useRef<MediaStreamTrack | null>(null);
  const voiceAudioElRef = useRef<HTMLAudioElement | null>(null);
  const voiceSourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const sideAudioRecRef = useRef<MediaRecorder | null>(null);
  const sideAudioChunksRef = useRef<Blob[]>([]);
  const sideAudioDoneRef = useRef<Promise<Blob | undefined> | null>(null);
  const chunksFallbackRef = useRef<Blob[]>([]);
  const chunkSinkRef = useRef<{
    clipId: string;
    seq: number;
    pending: Promise<void>;
    failed: boolean;
  } | null>(null);
  const finalizingRef = useRef(false);
  const finalizeStartedAtRef = useRef(0);
  const startedAtRef = useRef(0);
  const timerIdRef = useRef<number>(0);
  const rafIdRef = useRef<number>(0);
  const lastDrawRef = useRef(0);
  const countdownTimerRef = useRef<number>(0);
  const flippingRef = useRef(false);
  const flipStartedAtRef = useRef(0);
  const startingCameraRef = useRef(false);
  const oversampledTrackIdRef = useRef('');
  const lastAppliedSpecKeyRef = useRef('');
  const syntheticVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const stopFallbackTimerRef = useRef<number>(0);
  const frontDeviceIdRef = useRef('');
  const rearDeviceIdRef = useRef('');
  const knownFacingMapRef = useRef<Map<string, 'user' | 'environment'>>(new Map());
  const directBypassActiveRef = useRef(false);
  const previewPausedRef = useRef(previewPaused);
  previewPausedRef.current = previewPaused;
  const facingRef = useRef<'user' | 'environment'>(facing);
  facingRef.current = facing;
  const companionStreamRef = useRef<MediaStream | null>(companionStream);
  companionStreamRef.current = companionStream;
  const selectedMicIdRef = useRef(selectedMicId);
  selectedMicIdRef.current = selectedMicId;
  const knownMicIdsRef = useRef<Set<string>>(new Set());
  const micAutoRecoveringRef = useRef(false);

  const onFinalizeSubtitlesRef = useRef(onFinalizeSubtitles);
  onFinalizeSubtitlesRef.current = onFinalizeSubtitles;

  // Latest mutable refs for animation loop
  const stateRef = useRef({
    facing,
    mirrorMode,
    zoom,
    colorGrade,
    recording,
    exportSpec,
    micMuted,
    useVoiceoverInTake,
    muteMicDuringVoiceover,
    subtitleBurnIn,
    subtitleStyle,
    subtitleFont,
    subtitleAccentColor,
    companionLayout,
    companionFacing,
  });
  stateRef.current = {
    facing,
    mirrorMode,
    zoom,
    colorGrade,
    recording,
    exportSpec,
    micMuted,
    useVoiceoverInTake,
    muteMicDuringVoiceover,
    subtitleBurnIn,
    subtitleStyle,
    subtitleFont,
    subtitleAccentColor,
    companionLayout,
    companionFacing,
  };

  // Sync .perf-lite & .is-recording classes on <html> so GPU backdrop blurs pause during takes
  useEffect(() => {
    document.documentElement.classList.toggle(
      'perf-lite',
      exportSpec.disableBlur || autoHealEngine.getShouldUseLiteCanvas(),
    );
  }, [exportSpec.disableBlur]);

  useEffect(() => {
    document.documentElement.classList.toggle('is-recording', recording);
    return () => {
      document.documentElement.classList.remove('is-recording');
    };
  }, [recording]);

  // Pause hidden camera decoder while fullscreen modals / clip playback cover the stage (saves SoC heat & decoder contention)
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !streamRef.current || recording) return;
    if (previewPaused) {
      if (!v.paused) v.pause();
    } else if (v.srcObject && v.paused) {
      v.play().catch(() => {});
    }
  }, [previewPaused, recording]);

  // Update mic gain & hardware track enabled state live when mute or voiceover-only changes
  useEffect(() => {
    const shouldMuteMic = micMuted || (recording && useVoiceoverInTake && muteMicDuringVoiceover);
    if (rawAudioTrackRef.current && (!recording || !useVoiceoverInTake)) {
      rawAudioTrackRef.current.enabled = !micMuted;
    }
    if (!micGainRef.current || !audioCtxRef.current) return;
    micGainRef.current.gain.setTargetAtTime(shouldMuteMic ? 0 : 1, audioCtxRef.current.currentTime, 0.02);
  }, [micMuted, recording, useVoiceoverInTake, muteMicDuringVoiceover]);

  const stopMic = useCallback(() => {
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    rawAudioTrackRef.current = null;
    audioTrackRef.current = null;
    try {
      audioDestRef.current?.stream.getTracks().forEach((t) => t.stop());
    } catch {
      // noop
    }
    audioDestRef.current = null;
    micGainRef.current = null;
    analyserRef.current = null;
    liveAudioRmsRef.current = 0;
    if (voiceAudioElRef.current) {
      voiceAudioElRef.current.pause();
      voiceAudioElRef.current.removeAttribute('src');
      voiceAudioElRef.current.load();
      voiceAudioElRef.current = null;
    }
    voiceSourceNodeRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
  }, []);

  const attachMicStream = useCallback(
    async (ms: MediaStream) => {
      micStreamRef.current = ms;
      const hwTrack = ms.getAudioTracks()[0] || null;
      if (hwTrack) {
        hwTrack.enabled = !stateRef.current.micMuted;
      }
      rawAudioTrackRef.current = hwTrack;
      const isBt = /bluetooth|bt |hands-free|hfp|airpods|buds|earbuds|headset/i.test(
        hwTrack?.label || '',
      );

      try {
        const Ctx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        if (ctx.state === 'suspended') await ctx.resume();

        const src = ctx.createMediaStreamSource(ms);
        const gain = ctx.createGain();
        gain.gain.value = stateRef.current.micMuted ? 0 : 1;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = deviceProfile.isLowRam || isBt ? 64 : 128;
        analyser.smoothingTimeConstant = 0.65;

        const dest = ctx.createMediaStreamDestination();

        if (deviceProfile.isLowRam || isBt) {
          // Ultra-lightweight zero-lag path for low-RAM & Bluetooth SCO/HFP headsets
          src.connect(gain);
          gain.connect(analyser);
          analyser.connect(dest);
        } else {
          const highpass = ctx.createBiquadFilter();
          highpass.type = 'highpass';
          highpass.frequency.value = 90;

          const lowpass = ctx.createBiquadFilter();
          lowpass.type = 'lowpass';
          lowpass.frequency.value = 12000;

          const comp = ctx.createDynamicsCompressor();
          comp.threshold.value = -24;
          comp.knee.value = 24;
          comp.ratio.value = 3;
          comp.attack.value = 0.003;
          comp.release.value = 0.25;

          src.connect(highpass);
          highpass.connect(lowpass);
          lowpass.connect(comp);
          comp.connect(gain);
          gain.connect(analyser);
          analyser.connect(dest);
        }

        audioCtxRef.current = ctx;
        micGainRef.current = gain;
        analyserRef.current = analyser;
        audioDestRef.current = dest;
        audioTrackRef.current = dest.stream.getAudioTracks()[0] || hwTrack;
      } catch {
        audioTrackRef.current = hwTrack;
      }
    },
    [deviceProfile.isLowRam],
  );

  const startMic = useCallback(
    async (deviceId?: string): Promise<boolean> => {
      stopMic();
      const attempts: MediaTrackConstraints[] = deviceId
        ? [
            // First try clean device-specific constraints without forcing 48kHz (faster & safer on Bluetooth HFP/SCO)
            {
              deviceId: { exact: deviceId },
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            {
              deviceId: { exact: deviceId },
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              sampleRate: { ideal: 48000 },
              channelCount: { ideal: 1 },
            },
            { deviceId: { ideal: deviceId } },
            {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          ]
        : [
            {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: { ideal: 1 },
            },
            {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          ];

      for (const audioConstraints of attempts) {
        try {
          const ms = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
          await attachMicStream(ms);
          return Boolean(ms.getAudioTracks()[0]);
        } catch {
          // Try next fallback constraint so Bluetooth SCO never leaves mic dead
        }
      }

      try {
        const ms = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        await attachMicStream(ms);
        return Boolean(ms.getAudioTracks()[0]);
      } catch {
        micStreamRef.current = null;
        rawAudioTrackRef.current = null;
        audioTrackRef.current = null;
        return false;
      }
    },
    [attachMicStream, stopMic],
  );

  const readTrackCapabilities = useCallback(() => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    const settings = track.getSettings?.() || {};
    const w = settings.width || 0;
    const h = settings.height || 0;
    setSensorLabel(w && h ? `${w}×${h}` : '');

    type ExtendedCaps = MediaTrackCapabilities & {
      torch?: boolean;
      zoom?: { min?: number; max?: number; step?: number };
      exposureCompensation?: { min?: number; max?: number; step?: number };
      focusMode?: string[];
      exposureMode?: string[];
      whiteBalanceMode?: string[];
      width?: { min?: number; max?: number };
      height?: { min?: number; max?: number };
    };
    const rawCaps = (track.getCapabilities?.() || {}) as ExtendedCaps;

    setCaps({
      torchSupported: !!rawCaps.torch,
      hwZoomMin: typeof rawCaps.zoom?.min === 'number' ? rawCaps.zoom.min : null,
      hwZoomMax: typeof rawCaps.zoom?.max === 'number' ? rawCaps.zoom.max : null,
      exposureMin:
        typeof rawCaps.exposureCompensation?.min === 'number' ? rawCaps.exposureCompensation.min : null,
      exposureMax:
        typeof rawCaps.exposureCompensation?.max === 'number' ? rawCaps.exposureCompensation.max : null,
      exposureStep:
        typeof rawCaps.exposureCompensation?.step === 'number' ? rawCaps.exposureCompensation.step : 0.1,
    });

    // Enable continuous autofocus, auto-exposure, and white balance for crisp iPhone-like lock
    const proAdv: Record<string, string> = {};
    if (rawCaps.focusMode?.includes('continuous')) proAdv.focusMode = 'continuous';
    if (rawCaps.exposureMode?.includes('continuous')) proAdv.exposureMode = 'continuous';
    if (rawCaps.whiteBalanceMode?.includes('continuous')) proAdv.whiteBalanceMode = 'continuous';
    if (Object.keys(proAdv).length > 0) {
      track.applyConstraints({ advanced: [proAdv as MediaTrackConstraintSet] }).catch(() => {});
    }

    // Upgrade camera sensors (portrait mobile AND landscape webcams/phones) so 1080p/1440p/4K
    // hardware capabilities are never left stuck at 720p/480p.
    const spec = stateRef.current.exportSpec;
    const isLiteMode = spec.presetName.includes('Lite');
    const isPortraitTrack = h > w;
    const landscapeDesired = getDesiredLandscapeDims(rawCaps, spec, deviceProfile.isLowRam);
    const desired = isPortraitTrack
      ? {
          width: Math.min(spec.width > 2000 ? 2160 : 1080, rawCaps.width?.max || 2160),
          height: Math.min(spec.height > 2000 ? 3840 : 1920, rawCaps.height?.max || 3840),
        }
      : landscapeDesired;
    const curFps = Math.round(settings.frameRate || 0);
    const needsUpgrade = Boolean(
      desired &&
        (w < desired.width - 8 ||
          h < desired.height - 8 ||
          (spec.fps === 60 && curFps > 0 && curFps < 55)),
    );
    if (
      track.id &&
      track.id !== oversampledTrackIdRef.current &&
      !deviceProfile.isLowRam &&
      !isLiteMode &&
      desired &&
      needsUpgrade
    ) {
      oversampledTrackIdRef.current = track.id;
      track
        .applyConstraints({
          width: { ideal: desired.width },
          height: { ideal: desired.height },
          frameRate: { ideal: spec.fps },
        })
        .then(() => {
          if (track.readyState !== 'live' || flippingRef.current) return;
          const updated = track.getSettings?.() || {};
          if (updated.width && updated.height) {
            setSensorLabel(`${updated.width}×${updated.height}`);
          }
        })
        .catch(() => {});
    }
  }, [deviceProfile.isLowRam]);

  const buildVideoConstraints = useCallback(
    (targetFacing: 'user' | 'environment', exactFacing = false, includeAspect = true): MediaTrackConstraints => {
      // On desktop/laptop webcams, request landscape dimensions so UVC drivers negotiate 1080p/1440p/4K
      // cleanly instead of rejecting portrait 1080x1920 and falling back to 640x480/720p.
      const desktopLandscapeW = exportSpec.width > 2000 || exportSpec.height > 2000 ? 3840 : 1920;
      const desktopLandscapeH = exportSpec.width > 2000 || exportSpec.height > 2000 ? 2160 : 1080;
      const idealW = IS_DESKTOP_UA ? Math.max(exportSpec.width, desktopLandscapeW) : exportSpec.width;
      const idealH =
        IS_DESKTOP_UA && exportSpec.height > exportSpec.width
          ? desktopLandscapeH
          : exportSpec.height;
      const includeFacing = exactFacing || !IS_DESKTOP_UA;

      return {
        ...(includeFacing ? { facingMode: exactFacing ? { exact: targetFacing } : { ideal: targetFacing } } : {}),
        width: { ideal: idealW },
        height: { ideal: idealH },
        ...(includeAspect && !IS_DESKTOP_UA ? { aspectRatio: { ideal: exportSpec.width / exportSpec.height } } : {}),
        frameRate: { ideal: exportSpec.fps },
      };
    },
    [exportSpec],
  );

  const detectExplicitFacing = useCallback(
    (track: MediaStreamTrack | undefined): 'user' | 'environment' | null => {
      const fm = track?.getSettings?.()?.facingMode;
      if (fm === 'user' || fm === 'environment') return fm;
      const lbl = (track?.label || '').toLowerCase();
      if (/front|user|selfie|facetime/.test(lbl)) return 'user';
      if (/back|rear|environment|world|ultrawide|ultra wide|telephoto|macro/.test(lbl)) return 'environment';
      return null;
    },
    [],
  );

  const inferTrackFacing = useCallback(
    (track: MediaStreamTrack | undefined, fallback: 'user' | 'environment'): 'user' | 'environment' => {
      return detectExplicitFacing(track) ?? fallback;
    },
    [detectExplicitFacing],
  );

  const classifyInputDevice = useCallback(
    (d: MediaDeviceInfo): 'user' | 'environment' | 'unknown' => {
      if (d.deviceId) {
        const cached = knownFacingMapRef.current.get(d.deviceId);
        if (cached) return cached;
      }
      const capObj = (
        d as MediaDeviceInfo & { getCapabilities?: () => { facingMode?: string[] } }
      ).getCapabilities?.();
      const capFm = capObj?.facingMode || [];
      if (capFm.includes('user')) return 'user';
      if (capFm.includes('environment')) return 'environment';
      const lbl = (d.label || '').toLowerCase();
      if (/front|user|selfie|facetime/.test(lbl)) return 'user';
      if (/back|rear|environment|world|ultrawide|ultra wide|telephoto|macro/.test(lbl)) return 'environment';
      return 'unknown';
    },
    [],
  );

  // Mount tiny DOM-attached <video> nodes once so browsers never throttle or sleep off-DOM video frames
  useEffect(() => {
    const v = document.createElement('video');
    v.playsInline = true;
    v.muted = true;
    v.autoplay = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('aria-hidden', 'true');
    v.className = 'pointer-events-none fixed bottom-0 left-0 h-[2px] w-[2px] opacity-[0.004]';
    document.body.appendChild(v);

    const rv = document.createElement('video');
    rv.playsInline = true;
    rv.muted = true;
    rv.autoplay = true;
    rv.setAttribute('playsinline', '');
    rv.setAttribute('aria-hidden', 'true');
    rv.className = 'pointer-events-none fixed bottom-0 left-1 h-[2px] w-[2px] opacity-[0.004]';
    document.body.appendChild(rv);

    const nudge = () => {
      if (streamRef.current && !flippingRef.current && !previewPausedRef.current && v.srcObject) {
        v.play().catch(() => {});
      }
      if (rv.srcObject && rv.paused) {
        rv.play().catch(() => {});
      }
    };
    v.addEventListener('stalled', nudge);
    v.addEventListener('pause', nudge);
    rv.addEventListener('stalled', nudge);
    rv.addEventListener('pause', nudge);
    videoRef.current = v;
    remoteVideoRef.current = rv;
    return () => {
      v.removeEventListener('stalled', nudge);
      v.removeEventListener('pause', nudge);
      rv.removeEventListener('stalled', nudge);
      rv.removeEventListener('pause', nudge);
      v.pause();
      v.srcObject = null;
      v.remove();
      rv.pause();
      rv.srcObject = null;
      rv.remove();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      syntheticVideoTrackRef.current?.stop();
      syntheticVideoTrackRef.current = null;
      stopMic();
      keepAwake.release();
      cancelAnimationFrame(rafIdRef.current);
      clearInterval(timerIdRef.current);
      clearInterval(countdownTimerRef.current);
      clearTimeout(stopFallbackTimerRef.current);
    };
  }, [stopMic]);

  // Attach paired remote WebRTC stream when active on Laptop
  useEffect(() => {
    const rv = remoteVideoRef.current;
    if (!rv) return;
    rv.srcObject = companionStream || null;
    if (companionStream) {
      rv.play().catch(() => {});
    }
  }, [companionStream]);

  // Frame loop + VU meter polling
  useEffect(() => {
    if (!cameraReady) return;
    const freqBuf = new Uint8Array(64);
    let lastMeterTs = 0;
    let lastRmsTs = 0;
    let lastMeterVal = -1;
    let cachedCtx: CanvasRenderingContext2D | null = null;
    let cachedCanvas: HTMLCanvasElement | null = null;

    const tick = (ts: number) => {
      rafIdRef.current = requestAnimationFrame(tick);
      if (document.hidden || previewPausedRef.current) return;

      const spec = stateRef.current.exportSpec;
      // Thermal-smart canvas cadence:
      // - Direct Hardware Bypass recording: hardware MediaRecorder captures untouched 30/60fps stream directly,
      //   so preview canvas only needs 24fps on normal phones (cuts GPU heat with 0% export quality loss).
      // - Idle viewfinder: cap at 30fps so standby framing stays cool before hitting Record.
      // - Canvas-encoded recording: run at full spec.fps for accurate video capture.
      const isRec = stateRef.current.recording;
      const isDirectRec = isRec && directBypassActiveRef.current;
      const effectiveDrawFps = isDirectRec
        ? deviceProfile.isLowRam
          ? 15
          : 24
        : isRec
          ? spec.fps
          : deviceProfile.isLowRam
            ? 24
            : Math.min(30, spec.fps);
      const minGap = 1000 / effectiveDrawFps - 5.5;
      const dt = lastDrawRef.current ? ts - lastDrawRef.current : 0;
      if (dt > 0 && dt < minGap) return;
      if (dt > 0) autoHealEngine.recordFrameDelta(dt, effectiveDrawFps);
      lastDrawRef.current = ts;

      // Fast (~45ms) ref-only mic RMS for instant steady-volume Voice Sync (0 React re-renders),
      // while visual VU meter React state stays throttled (~160ms with deadband).
      if (!stateRef.current.micMuted && analyserRef.current && ts - lastRmsTs > 45) {
        lastRmsTs = ts;
        analyserRef.current.getByteTimeDomainData(freqBuf);
        let sum = 0;
        for (let i = 0; i < freqBuf.length; i++) {
          const val = (freqBuf[i] - 128) / 128;
          sum += val * val;
        }
        const rms = Math.min(1, Math.sqrt(sum / freqBuf.length) * 3.2);
        liveAudioRmsRef.current = rms;
        if (ts - lastMeterTs > 160 && (Math.abs(rms - lastMeterVal) >= 0.05 || (rms === 0 && lastMeterVal !== 0))) {
          lastMeterTs = ts;
          lastMeterVal = rms;
          setAudioLevel(rms);
        }
      } else if (stateRef.current.micMuted) {
        liveAudioRmsRef.current = 0;
        if (lastMeterVal !== 0) {
          lastMeterVal = 0;
          setAudioLevel(0);
        }
      }

      const canvas = canvasRef.current;
      const v = videoRef.current;
      const rv = remoteVideoRef.current;
      const compLayout = stateRef.current.companionLayout;
      const hasRemote = Boolean(
        compLayout !== 'none' &&
          rv &&
          rv.readyState >= 2 &&
          rv.videoWidth > 0 &&
          rv.videoHeight > 0,
      );
      const hasLocal = Boolean(v && v.videoWidth > 0 && v.videoHeight > 0);
      if (!canvas || (!hasLocal && !hasRemote)) return;

      if (canvas.width !== spec.width) canvas.width = spec.width;
      if (canvas.height !== spec.height) canvas.height = spec.height;

      const cw = canvas.width;
      const ch = canvas.height;

      if (cachedCanvas !== canvas) {
        cachedCanvas = canvas;
        cachedCtx = canvas.getContext('2d', { alpha: false });
      }
      if (cachedCtx) {
        cachedCtx.imageSmoothingEnabled = true;
        if (isDirectRec) {
          cachedCtx.imageSmoothingQuality = 'low';
        } else if (spec.disableBlur || autoHealEngine.getShouldUseLiteCanvas()) {
          cachedCtx.imageSmoothingQuality = 'medium';
        } else {
          cachedCtx.imageSmoothingQuality = 'high';
        }
      }
      const ctx = cachedCtx;
      if (!ctx) return;

      const filterStr = COLOR_GRADE_FILTERS[stateRef.current.colorGrade].filter;
      const z = caps.hwZoomMax ? 1 : Math.max(1, stateRef.current.zoom);
      const localMirrored =
        stateRef.current.mirrorMode === 'mirror'
          ? true
          : stateRef.current.mirrorMode === 'true'
            ? false
            : stateRef.current.facing === 'user';
      const remoteMirrored =
        stateRef.current.mirrorMode === 'mirror'
          ? true
          : stateRef.current.mirrorMode === 'true'
            ? false
            : stateRef.current.companionFacing === 'user';

      const drawVideoCover = (
        srcVid: HTMLVideoElement,
        dx: number,
        dy: number,
        dw: number,
        dh: number,
        zoomFactor: number,
        mirrored: boolean,
      ) => {
        const vw = srcVid.videoWidth;
        const vh = srcVid.videoHeight;
        if (!vw || !vh) return;
        const targetRatio = dw / dh;
        const srcRatio = vw / vh;

        let sw: number;
        let sh: number;
        if (srcRatio > targetRatio) {
          sh = vh;
          sw = sh * targetRatio;
        } else {
          sw = vw;
          sh = sw / targetRatio;
        }
        sw /= zoomFactor;
        sh /= zoomFactor;
        const sx = (vw - sw) / 2;
        const sy = (vh - sh) / 2;

        ctx.save();
        if ('filter' in ctx && filterStr !== 'none') {
          ctx.filter = filterStr;
        }
        if (mirrored) {
          ctx.translate(dx + dw, dy);
          ctx.scale(-1, 1);
          ctx.drawImage(srcVid, sx, sy, sw, sh, 0, 0, dw, dh);
        } else {
          ctx.drawImage(srcVid, sx, sy, sw, sh, dx, dy, dw, dh);
        }
        ctx.restore();
      };

      if ((compLayout === 'remote' || compLayout === 'phone-cam') && hasRemote && rv) {
        drawVideoCover(rv, 0, 0, cw, ch, z, remoteMirrored);
      } else if (compLayout === 'dual-pip' && hasRemote && rv) {
        drawVideoCover(rv, 0, 0, cw, ch, 1, remoteMirrored);
        if (hasLocal && v) {
          const isPortrait = ch >= cw;
          const pipW = Math.round(cw * (isPortrait ? 0.3 : 0.24));
          const pipH = Math.round(pipW * (isPortrait ? 1.28 : 0.62));
          const marginX = Math.round(cw * 0.045);
          const marginBottom = isPortrait ? Math.round(ch * 0.165) : Math.round(ch * 0.055);
          const pipX = cw - pipW - marginX;
          const pipY = ch - pipH - marginBottom;
          const rad = Math.round(pipW * 0.12);

          ctx.save();
          ctx.shadowColor = 'rgba(0,0,0,0.55)';
          ctx.shadowBlur = Math.round(pipW * 0.1);
          ctx.shadowOffsetY = Math.round(pipW * 0.03);
          ctx.beginPath();
          ctx.roundRect(pipX, pipY, pipW, pipH, rad);
          ctx.fillStyle = '#000000';
          ctx.fill();
          ctx.restore();

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(pipX, pipY, pipW, pipH, rad);
          ctx.clip();
          drawVideoCover(v, pipX, pipY, pipW, pipH, z, localMirrored);
          ctx.restore();

          ctx.save();
          ctx.beginPath();
          ctx.roundRect(pipX, pipY, pipW, pipH, rad);
          ctx.lineWidth = Math.max(2, Math.round(cw * 0.004));
          ctx.strokeStyle = 'rgba(255,255,255,0.9)';
          ctx.stroke();
          ctx.restore();
        }
      } else if (compLayout === 'dual-split' && hasRemote && rv) {
        const isPortrait = ch >= cw;
        if (isPortrait) {
          const halfH = Math.floor(ch / 2);
          drawVideoCover(rv, 0, 0, cw, halfH, 1, remoteMirrored);
          if (hasLocal && v) {
            drawVideoCover(v, 0, halfH, cw, ch - halfH, z, localMirrored);
          }
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(0, halfH - 1, cw, 2);
        } else {
          const halfW = Math.floor(cw / 2);
          drawVideoCover(rv, 0, 0, halfW, ch, 1, remoteMirrored);
          if (hasLocal && v) {
            drawVideoCover(v, halfW, 0, cw - halfW, ch, z, localMirrored);
          }
          ctx.fillStyle = 'rgba(255,255,255,0.22)';
          ctx.fillRect(halfW - 1, 0, 2, ch);
        }
      } else if (hasLocal && v) {
        drawVideoCover(v, 0, 0, cw, ch, z, localMirrored);
      }

      if (stateRef.current.subtitleBurnIn) {
        const capText = liveSubtitleTextRef?.current;
        if (capText) {
          drawSubtitleOverlay(ctx, cw, ch, capText, {
            style: stateRef.current.subtitleStyle,
            font: stateRef.current.subtitleFont,
            accentColor: stateRef.current.subtitleAccentColor,
          });
        }
      }
    };

    rafIdRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafIdRef.current);
  }, [cameraReady, caps.hwZoomMax, liveSubtitleTextRef]);

  const openVideoStreamWithFallback = useCallback(
    async (targetFacing: 'user' | 'environment', preferredDeviceId?: string): Promise<MediaStream> => {
      const base = buildVideoConstraints(targetFacing, false, false);
      const attempts: MediaStreamConstraints[] = [
        ...(preferredDeviceId
          ? [
              {
                video: {
                  deviceId: { exact: preferredDeviceId },
                  width: base.width,
                  height: base.height,
                  frameRate: base.frameRate,
                },
                audio: false,
              },
              { video: { deviceId: { exact: preferredDeviceId } }, audio: false },
            ]
          : []),
        { video: base, audio: false },
        { video: { facingMode: targetFacing }, audio: false },
        { video: true, audio: false },
      ];
      let lastErr: unknown;
      for (let i = 0; i < attempts.length; i++) {
        try {
          return await navigator.mediaDevices.getUserMedia(attempts[i]);
        } catch (err: unknown) {
          lastErr = err;
          const name = (err as { name?: string })?.name;
          if (name === 'NotAllowedError' || name === 'SecurityError') {
            throw err;
          }
          await new Promise((r) => setTimeout(r, name === 'NotReadableError' ? 260 : 60));
        }
      }
      throw lastErr || new Error('Camera unavailable');
    },
    [buildVideoConstraints],
  );

  const startCameraWithOptions = useCallback(async (silentOnBlocked: boolean): Promise<boolean> => {
    const inIframe = (() => {
      try {
        return window.self !== window.top;
      } catch {
        return true;
      }
    })();

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      if (!silentOnBlocked) {
        const msg = 'Could not access camera — open this link over HTTPS (not plain HTTP) and allow Camera & Mic permissions.';
        setCameraBlockedInFrame(inIframe);
        setCameraError(msg);
        onToast(msg);
      }
      return false;
    }
    if (startingCameraRef.current) return false;
    startingCameraRef.current = true;
    setIsStartingCamera(true);
    setCameraError('');
    setCameraBlockedInFrame(false);
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      stopMic();

      // Single combined prompt for Camera + Mic (opens both simultaneously in 1 prompt)
      let videoStream: MediaStream | null = null;
      let combinedAudioStream: MediaStream | null = null;

      try {
        const combined = await navigator.mediaDevices.getUserMedia({
          video: buildVideoConstraints(facingRef.current, false, false),
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            ...(selectedMicId ? { deviceId: { ideal: selectedMicId } } : {}),
          },
        });
        const vTracks = combined.getVideoTracks();
        const aTracks = combined.getAudioTracks();
        if (vTracks.length > 0) {
          videoStream = new MediaStream(vTracks);
        }
        if (aTracks.length > 0) {
          combinedAudioStream = new MediaStream(aTracks);
        }
      } catch (combErr: unknown) {
        const cname = (combErr as { name?: string })?.name;
        if (cname === 'SecurityError') {
          throw combErr;
        }
        // Fallback: open video cleanly if combined constraints fail on Realme/Android
        videoStream = await openVideoStreamWithFallback(facingRef.current);
        try {
          const fallbackAudio = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          if (fallbackAudio.getAudioTracks().length > 0) {
            combinedAudioStream = fallbackAudio;
          }
        } catch {
          // ignore mic fallback failure
        }
      }

      if (!videoStream || !videoStream.getVideoTracks().length) {
        throw new Error('No live camera track');
      }

      streamRef.current = videoStream;
      if (videoRef.current) {
        videoRef.current.srcObject = videoStream;
        await videoRef.current.play().catch(() => {});
      }

      const track = videoStream.getVideoTracks()?.[0];
      const detectedFacing = inferTrackFacing(track, facingRef.current);
      const openedId = track?.getSettings?.()?.deviceId || '';
      if (openedId) {
        setSelectedCameraId(openedId);
        knownFacingMapRef.current.set(openedId, detectedFacing);
        if (detectedFacing === 'user') frontDeviceIdRef.current = openedId;
        else rearDeviceIdRef.current = openedId;
      }
      facingRef.current = detectedFacing;
      setFacing(detectedFacing);

      lastAppliedSpecKeyRef.current = `${stateRef.current.exportSpec.width}x${stateRef.current.exportSpec.height}@${stateRef.current.exportSpec.fps}`;
      oversampledTrackIdRef.current = '';
      readTrackCapabilities();
      setStreamEpoch((n) => n + 1);
      setCameraReady(true);

      // Attach audio & enumerate camera/mic lists after camera preview is already visible (0ms UI block)
      if (combinedAudioStream) {
        void attachMicStream(combinedAudioStream);
      } else {
        void startMic(selectedMicId || undefined);
      }

      void navigator.mediaDevices
        .enumerateDevices()
        .then((devs) => {
          const audioInputs = devs
            .filter((d) => d.kind === 'audioinput')
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label || `Microphone ${idx + 1}`,
              kindLabel: classifyMic(d.label || ''),
            }));
          setMics(audioInputs);
          knownMicIdsRef.current = new Set(audioInputs.map((m) => m.deviceId).filter(Boolean));
          const activeAudioId =
            combinedAudioStream?.getAudioTracks()?.[0]?.getSettings?.()?.deviceId ||
            rawAudioTrackRef.current?.getSettings?.()?.deviceId ||
            '';
          setSelectedMicId((prev) => activeAudioId || prev || audioInputs[0]?.deviceId || '');

          const videoInputs = devs
            .filter((d) => d.kind === 'videoinput' && d.deviceId)
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label || `Camera ${idx + 1}`,
              kindLabel: classifyVideoDevice(d.label || ''),
            }));
          setCameras(videoInputs);
          setSelectedCameraId((prev) => prev || openedId || videoInputs[0]?.deviceId || '');

          for (const d of devs) {
            if (d.kind !== 'videoinput' || !d.deviceId) continue;
            const kind = classifyInputDevice(d);
            if (kind === 'user' && !frontDeviceIdRef.current) frontDeviceIdRef.current = d.deviceId;
            if (kind === 'environment' && !rearDeviceIdRef.current) rearDeviceIdRef.current = d.deviceId;
          }
        })
        .catch(() => {});
      return true;
    } catch (err: unknown) {
      if (!silentOnBlocked) {
        const name = (err as { name?: string })?.name;
        const errMsg = err instanceof Error ? err.message.toLowerCase() : '';
        const policyOrPermission =
          name === 'NotAllowedError' ||
          name === 'SecurityError' ||
          errMsg.includes('permission') ||
          errMsg.includes('policy');
        const blockedByFrame = inIframe && policyOrPermission;
        setCameraBlockedInFrame(blockedByFrame);
        const msg = blockedByFrame
          ? 'Camera is blocked inside the in-app Preview frame. Copy the direct app link below and open it in a normal Chrome tab to enable Camera, Mic & Install.'
          : policyOrPermission
            ? 'Camera/Mic permission denied — tap the lock icon near the URL bar, allow Camera & Microphone, then tap Retry.'
            : 'Camera is busy or blocked — close any background camera app and tap Start again.';
        setCameraError(msg);
        onToast(msg);
      }
      return false;
    } finally {
      startingCameraRef.current = false;
      setIsStartingCamera(false);
    }
  }, [
    attachMicStream,
    buildVideoConstraints,
    classifyInputDevice,
    inferTrackFacing,
    onToast,
    openVideoStreamWithFallback,
    readTrackCapabilities,
    selectedMicId,
    startMic,
    stopMic,
  ]);

  const startCamera = useCallback(() => {
    void startCameraWithOptions(false);
  }, [startCameraWithOptions]);

  const tryAutoStartCamera = useCallback(() => {
    return startCameraWithOptions(true);
  }, [startCameraWithOptions]);

  const refreshDevices = useCallback(async () => {
    try {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = devs
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Microphone ${idx + 1}`,
          kindLabel: classifyMic(d.label || ''),
        }));
      setMics(audioInputs);

      const prevIds = knownMicIdsRef.current;
      const nextIds = new Set(audioInputs.map((m) => m.deviceId).filter(Boolean));
      const newlyAddedExternal =
        prevIds.size > 0
          ? audioInputs.find(
              (m) =>
                m.deviceId &&
                m.deviceId !== 'default' &&
                !prevIds.has(m.deviceId) &&
                (m.kindLabel === 'Bluetooth' || m.kindLabel === 'USB' || m.kindLabel === 'Wired'),
            )
          : undefined;
      knownMicIdsRef.current = nextIds;

      const currentMicId = selectedMicIdRef.current;
      const currentStillExists = !currentMicId || audioInputs.some((m) => m.deviceId === currentMicId);
      const trackDead = rawAudioTrackRef.current?.readyState === 'ended';

      if (!stateRef.current.recording && !micAutoRecoveringRef.current && audioInputs.length > 0) {
        if (newlyAddedExternal && newlyAddedExternal.deviceId !== currentMicId) {
          micAutoRecoveringRef.current = true;
          try {
            const ok = await startMic(newlyAddedExternal.deviceId);
            if (ok) {
              setSelectedMicId(newlyAddedExternal.deviceId);
              onToast(`Mic connected: ${newlyAddedExternal.label}`);
            }
          } finally {
            micAutoRecoveringRef.current = false;
          }
        } else if (!currentStillExists || trackDead) {
          micAutoRecoveringRef.current = true;
          try {
            const fallback =
              audioInputs.find((m) => m.kindLabel === 'Built-in') ||
              audioInputs.find((m) => m.deviceId === 'default') ||
              audioInputs[0];
            if (fallback) {
              const ok = await startMic(fallback.deviceId);
              if (ok) {
                setSelectedMicId(fallback.deviceId);
                onToast(`Mic switched to ${fallback.label}`);
              }
            }
          } finally {
            micAutoRecoveringRef.current = false;
          }
        } else {
          setSelectedMicId((prev) => {
            if (prev && audioInputs.some((m) => m.deviceId === prev)) return prev;
            return audioInputs[0]?.deviceId || '';
          });
        }
      } else {
        setSelectedMicId((prev) => {
          if (prev && audioInputs.some((m) => m.deviceId === prev)) return prev;
          return audioInputs[0]?.deviceId || '';
        });
      }

      const videoInputs = devs
        .filter((d) => d.kind === 'videoinput' && d.deviceId)
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
          kindLabel: classifyVideoDevice(d.label || ''),
        }));
      setCameras(videoInputs);
      const liveCamId = streamRef.current?.getVideoTracks()?.[0]?.getSettings?.()?.deviceId || '';
      setSelectedCameraId((prev) => {
        if (liveCamId && videoInputs.some((c) => c.deviceId === liveCamId)) return liveCamId;
        if (prev && videoInputs.some((c) => c.deviceId === prev)) return prev;
        return videoInputs[0]?.deviceId || '';
      });
    } catch {
      // ignore enumeration failure
    }
  }, [onToast, startMic]);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => {
      void refreshDevices();
    };
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [refreshDevices]);

  const releaseCameraTrack = useCallback(() => {
    streamRef.current?.getVideoTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // noop
      }
    });
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const ensurePreviewActive = useCallback(async () => {
    const v = videoRef.current;
    const activeVideoTrack = streamRef.current?.getVideoTracks()?.[0];
    if (!activeVideoTrack || activeVideoTrack.readyState !== 'live') {
      try {
        const fresh = await openVideoStreamWithFallback(facingRef.current, selectedCameraId || undefined);
        streamRef.current = fresh;
        if (v) {
          v.srcObject = fresh;
          await v.play().catch(() => {});
        }
        readTrackCapabilities();
        setStreamEpoch((n) => n + 1);
      } catch {
        // leave current state if camera unavailable
      }
    } else if (v && v.paused) {
      await v.play().catch(() => {});
    }

    if (audioCtxRef.current?.state === 'suspended') {
      await audioCtxRef.current.resume().catch(() => {});
    }
  }, [openVideoStreamWithFallback, readTrackCapabilities, selectedCameraId]);

  // Re-apply resolution/FPS constraints only when aspect/fps/mode actually changes (never strip oversampled 1440p/4K sensor lock on recording stop)
  useEffect(() => {
    if (!cameraReady || recording || flippingRef.current) return;
    const nextKey = `${exportSpec.width}x${exportSpec.height}@${exportSpec.fps}`;
    if (lastAppliedSpecKeyRef.current === nextKey) return;
    lastAppliedSpecKeyRef.current = nextKey;
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track) return;
    oversampledTrackIdRef.current = '';

    const curSettings = track.getSettings?.() || {};
    const curCaps = (track.getCapabilities?.() || {}) as {
      width?: { max?: number };
      height?: { max?: number };
    };
    const isLandscapeTrack = (curSettings.width || 0) >= (curSettings.height || 0);
    const desiredLandscape =
      IS_DESKTOP_UA || isLandscapeTrack
        ? getDesiredLandscapeDims(curCaps, exportSpec, deviceProfile.isLowRam)
        : null;

    track
      .applyConstraints({
        width: { ideal: desiredLandscape ? desiredLandscape.width : exportSpec.width },
        height: { ideal: desiredLandscape ? desiredLandscape.height : exportSpec.height },
        frameRate: { ideal: exportSpec.fps },
      })
      .then(readTrackCapabilities)
      .catch(() => {});
  }, [cameraReady, deviceProfile.isLowRam, exportSpec, recording, readTrackCapabilities]);

  const flipCamera = useCallback(async () => {
    if (recording) {
      onToast('Stop recording to switch camera');
      return;
    }
    if (flippingRef.current) return;

    flippingRef.current = true;
    flipStartedAtRef.current = Date.now();
    setIsFlipping(true);

    const prevFacing = facingRef.current;
    const nextFacing: 'user' | 'environment' = prevFacing === 'user' ? 'environment' : 'user';
    const prevTrack = streamRef.current?.getVideoTracks()[0];
    const prevDeviceId = prevTrack?.getSettings?.()?.deviceId || '';
    if (prevDeviceId) {
      knownFacingMapRef.current.set(prevDeviceId, prevFacing);
      if (prevFacing === 'user') frontDeviceIdRef.current = prevDeviceId;
      else rearDeviceIdRef.current = prevDeviceId;
    }

    const openVideoWithRetry = async (videoConstraints: MediaTrackConstraints): Promise<MediaStream> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
        } catch (err: unknown) {
          lastErr = err;
          const errName = (err as { name?: string })?.name;
          // Android Camera2 HAL often needs extra time to release previous camera session
          if (errName === 'NotReadableError' || errName === 'AbortError') {
            await new Promise((r) => setTimeout(r, 280));
            continue;
          }
          throw err;
        }
      }
      throw lastErr;
    };

    const stopAndDetachCurrent = async () => {
      streamRef.current?.getVideoTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // noop
        }
      });
      streamRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      // Give Android Camera2 HAL enough time to cleanly release the active sensor
      await new Promise((r) => setTimeout(r, IS_TOUCH_MOBILE ? 300 : 180));
    };

    try {
      const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
      const videoInputs = devices.filter((d) => d.kind === 'videoinput');

      await stopAndDetachCurrent();

      let nextStream: MediaStream | null = null;
      const cachedTargetId =
        nextFacing === 'user' ? frontDeviceIdRef.current : rearDeviceIdRef.current;
      const rejectedIds = new Set<string>();
      if (prevDeviceId && videoInputs.length >= 2) rejectedIds.add(prevDeviceId);

      // Pass 0: If we already know the primary target sensor's deviceId, open it directly so
      // multi-lens phones never drift onto secondary macro/ultrawide sensors.
      if (cachedTargetId && cachedTargetId !== prevDeviceId) {
        for (const withIdealDims of [true, false]) {
          if (nextStream) break;
          try {
            const candidate = await openVideoWithRetry(
              withIdealDims
                ? {
                    deviceId: { exact: cachedTargetId },
                    width: { ideal: exportSpec.width },
                    height: { ideal: exportSpec.height },
                    frameRate: { ideal: exportSpec.fps },
                  }
                : { deviceId: { exact: cachedTargetId } },
            );
            const candTrack = candidate.getVideoTracks()[0];
            const candId = candTrack?.getSettings?.()?.deviceId || cachedTargetId;
            const explicit = detectExplicitFacing(candTrack);
            if (explicit) knownFacingMapRef.current.set(candId, explicit);
            if (explicit !== null && explicit !== nextFacing && videoInputs.length >= 2) {
              rejectedIds.add(candId);
              candidate.getTracks().forEach((t) => t.stop());
              await new Promise((r) => setTimeout(r, 150));
            } else {
              nextStream = candidate;
              break;
            }
          } catch {
            await new Promise((r) => setTimeout(r, 120));
          }
        }
      }

      // Pass 1A: Try exact facingMode (first with ideal dimensions, then bare constraint)
      for (const withIdealDims of [true, false]) {
        if (nextStream) break;
        try {
          const candidate = await openVideoWithRetry(
            withIdealDims
              ? buildVideoConstraints(nextFacing, true, false)
              : { facingMode: { exact: nextFacing } },
          );
          const candTrack = candidate.getVideoTracks()[0];
          const newId = candTrack?.getSettings?.()?.deviceId || '';
          const explicit = detectExplicitFacing(candTrack);
          if (newId && explicit) knownFacingMapRef.current.set(newId, explicit);
          const wrongDirection = explicit !== null && explicit !== nextFacing && videoInputs.length >= 2;
          const sameSensor = Boolean(prevDeviceId && newId && newId === prevDeviceId && videoInputs.length >= 2);

          if (!wrongDirection && !sameSensor) {
            nextStream = candidate;
            break;
          }
          if (newId) rejectedIds.add(newId);
          candidate.getTracks().forEach((t) => t.stop());
          await new Promise((r) => setTimeout(r, 150));
        } catch {
          await new Promise((r) => setTimeout(r, 120));
        }
      }

      // Pass 1B: Try ideal facingMode (fallback for Android WebViews/drivers that reject `exact` with OverconstrainedError)
      if (!nextStream) {
        try {
          const candidate = await openVideoWithRetry({ facingMode: { ideal: nextFacing } });
          const candTrack = candidate.getVideoTracks()[0];
          const newId = candTrack?.getSettings?.()?.deviceId || '';
          const explicit = detectExplicitFacing(candTrack);
          if (newId && explicit) knownFacingMapRef.current.set(newId, explicit);
          const wrongDirection = explicit !== null && explicit !== nextFacing && videoInputs.length >= 2;
          const sameSensor = Boolean(prevDeviceId && newId && newId === prevDeviceId && videoInputs.length >= 2);

          if (!wrongDirection && !sameSensor) {
            nextStream = candidate;
          } else {
            if (newId) rejectedIds.add(newId);
            candidate.getTracks().forEach((t) => t.stop());
            await new Promise((r) => setTimeout(r, 150));
          }
        } catch {
          // continue to Pass 2 device sweep
        }
      }

      // Pass 2: Sweep across ALL candidate videoInputs by priority (explicit target class first, then unknown lenses),
      // skipping known opposite lenses and stopping secondary lenses if they turn out to be ultrawide/macro rear cams.
      if (!nextStream && videoInputs.length >= 2) {
        const candidates = videoInputs
          .filter((d) => {
            if (!d.deviceId || d.deviceId === prevDeviceId || rejectedIds.has(d.deviceId)) return false;
            const cls = classifyInputDevice(d);
            // Only skip known opposite-direction lenses when there are more than 2 cameras
            if (videoInputs.length > 2 && cls === prevFacing) return false;
            return true;
          })
          .sort((a, b) => {
            const ca = classifyInputDevice(a);
            const cb = classifyInputDevice(b);
            const sa = ca === nextFacing ? 0 : ca === 'unknown' ? 1 : 2;
            const sb = cb === nextFacing ? 0 : cb === 'unknown' ? 1 : 2;
            return sa - sb;
          });

        for (let idx = 0; idx < candidates.length && idx < 6; idx++) {
          if (nextStream) break;
          const targetDevice = candidates[idx];
          for (const bare of [false, true]) {
            try {
              const candidate = await openVideoWithRetry(
                bare
                  ? { deviceId: { exact: targetDevice.deviceId } }
                  : {
                      deviceId: { exact: targetDevice.deviceId },
                      width: { ideal: exportSpec.width },
                      height: { ideal: exportSpec.height },
                      frameRate: { ideal: exportSpec.fps },
                    },
              );
              const candTrack = candidate.getVideoTracks()[0];
              const candId = candTrack?.getSettings?.()?.deviceId || targetDevice.deviceId;
              const explicit = detectExplicitFacing(candTrack);
              if (explicit) knownFacingMapRef.current.set(candId, explicit);

              if (explicit === prevFacing && idx < candidates.length - 1) {
                // Probed a secondary rear lens (ultrawide/macro) while looking for front — reject & keep sweeping
                rejectedIds.add(candId);
                candidate.getTracks().forEach((t) => t.stop());
                await new Promise((r) => setTimeout(r, 150));
                break;
              }
              nextStream = candidate;
              break;
            } catch {
              await new Promise((r) => setTimeout(r, 150));
            }
          }
        }
      }

      if (nextStream) {
        const newTrack = nextStream.getVideoTracks()[0];
        const newDeviceId = newTrack?.getSettings?.()?.deviceId || '';
        const switchedPhysical = !prevDeviceId || !newDeviceId || newDeviceId !== prevDeviceId;

        streamRef.current = nextStream;
        if (videoRef.current) {
          videoRef.current.srcObject = nextStream;
          await videoRef.current.play().catch(() => {});
        }

        const resolvedFacing = switchedPhysical
          ? inferTrackFacing(newTrack, nextFacing)
          : inferTrackFacing(newTrack, prevFacing);

        if (newDeviceId) {
          setSelectedCameraId(newDeviceId);
          knownFacingMapRef.current.set(newDeviceId, resolvedFacing);
          if (resolvedFacing === 'user') frontDeviceIdRef.current = newDeviceId;
          else rearDeviceIdRef.current = newDeviceId;
        }

        facingRef.current = resolvedFacing;
        setFacing(resolvedFacing);
        setTorch(false);
        setZoom(1);
        setExposure(0);
        lastAppliedSpecKeyRef.current = `${stateRef.current.exportSpec.width}x${stateRef.current.exportSpec.height}@${stateRef.current.exportSpec.fps}`;
        oversampledTrackIdRef.current = '';
        readTrackCapabilities();
        setStreamEpoch((n) => n + 1);
        void refreshDevices();
        onToast(
          switchedPhysical
            ? resolvedFacing === 'user'
              ? 'Switched to Front camera'
              : 'Switched to Rear camera'
            : 'Only 1 camera detected on this device',
        );
        return;
      }

      // Pass 3: Recover original camera on single-camera devices
      const fallback = await openVideoWithRetry(
        prevDeviceId
          ? { deviceId: { exact: prevDeviceId } }
          : buildVideoConstraints(prevFacing, false, false),
      );
      streamRef.current = fallback;
      if (videoRef.current) {
        videoRef.current.srcObject = fallback;
        await videoRef.current.play().catch(() => {});
      }
      readTrackCapabilities();
      onToast('Only 1 camera available on this device');
    } catch {
      // Final recovery attempt with generic video constraint so screen never stays black
      try {
        const emergency = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        streamRef.current = emergency;
        if (videoRef.current) {
          videoRef.current.srcObject = emergency;
          await videoRef.current.play().catch(() => {});
        }
        readTrackCapabilities();
      } catch {
        // noop
      }
      onToast('Could not switch camera on this device');
    } finally {
      flippingRef.current = false;
      setIsFlipping(false);
    }
  }, [
    buildVideoConstraints,
    classifyInputDevice,
    detectExplicitFacing,
    exportSpec.fps,
    exportSpec.height,
    exportSpec.width,
    inferTrackFacing,
    onToast,
    readTrackCapabilities,
    recording,
    refreshDevices,
  ]);

  const selectCamera = useCallback(
    async (deviceId: string) => {
      if (recording) {
        onToast('Stop recording to change camera source');
        return;
      }
      if (!deviceId || flippingRef.current) return;
      if (deviceId === selectedCameraId) return;

      flippingRef.current = true;
      flipStartedAtRef.current = Date.now();
      setIsFlipping(true);

      const prevDeviceId = streamRef.current?.getVideoTracks()?.[0]?.getSettings?.()?.deviceId || '';
      const prevFacing = facingRef.current;

      try {
        streamRef.current?.getVideoTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // noop
          }
        });
        streamRef.current = null;
        if (videoRef.current) {
          videoRef.current.srcObject = null;
        }
        await new Promise((r) => setTimeout(r, 180));

        const spec = stateRef.current.exportSpec;
        const desktopW = spec.width > 2000 || spec.height > 2000 ? 3840 : 1920;
        const desktopH = spec.width > 2000 || spec.height > 2000 ? 2160 : 1080;
        const idealW = IS_DESKTOP_UA ? Math.max(spec.width, desktopW) : spec.width;
        const idealH = IS_DESKTOP_UA && spec.height > spec.width ? desktopH : spec.height;

        let nextStream: MediaStream | null = null;
        for (const bare of [false, true]) {
          if (nextStream) break;
          try {
            nextStream = await navigator.mediaDevices.getUserMedia({
              video: bare
                ? { deviceId: { exact: deviceId } }
                : {
                    deviceId: { exact: deviceId },
                    width: { ideal: idealW },
                    height: { ideal: idealH },
                    frameRate: { ideal: spec.fps },
                  },
              audio: false,
            });
          } catch {
            await new Promise((r) => setTimeout(r, 120));
          }
        }

        if (!nextStream) {
          throw new Error('Could not open selected camera');
        }

        const newTrack = nextStream.getVideoTracks()[0];
        const openedId = newTrack?.getSettings?.()?.deviceId || deviceId;
        const resolvedFacing = inferTrackFacing(newTrack, 'environment');

        streamRef.current = nextStream;
        if (videoRef.current) {
          videoRef.current.srcObject = nextStream;
          await videoRef.current.play().catch(() => {});
        }

        setSelectedCameraId(openedId);
        knownFacingMapRef.current.set(openedId, resolvedFacing);
        facingRef.current = resolvedFacing;
        setFacing(resolvedFacing);
        setTorch(false);
        setZoom(1);
        setExposure(0);
        lastAppliedSpecKeyRef.current = `${spec.width}x${spec.height}@${spec.fps}`;
        oversampledTrackIdRef.current = '';
        readTrackCapabilities();
        setStreamEpoch((n) => n + 1);
        void refreshDevices();
        onToast(newTrack?.label ? `Camera active: ${newTrack.label}` : 'Camera source switched');
      } catch {
        try {
          const recover = await navigator.mediaDevices.getUserMedia({
            video: prevDeviceId
              ? { deviceId: { exact: prevDeviceId } }
              : buildVideoConstraints(prevFacing, false, false),
            audio: false,
          });
          streamRef.current = recover;
          if (videoRef.current) {
            videoRef.current.srcObject = recover;
            await videoRef.current.play().catch(() => {});
          }
          readTrackCapabilities();
        } catch {
          // noop
        }
        onToast('Could not open selected camera — busy or unsupported');
      } finally {
        flippingRef.current = false;
        setIsFlipping(false);
      }
    },
    [
      buildVideoConstraints,
      inferTrackFacing,
      onToast,
      readTrackCapabilities,
      recording,
      refreshDevices,
      selectedCameraId,
    ],
  );

  const toggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()?.[0];
    if (!track || !caps.torchSupported) {
      onToast('Flash is not supported on this lens');
      return;
    }
    const next = !torch;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorch(next);
    } catch {
      setTorch(false);
      onToast('Could not toggle torch');
    }
  }, [caps.torchSupported, onToast, torch]);

  const applyZoom = useCallback(
    async (nextZoom: number) => {
      setZoom(nextZoom);
      const track = streamRef.current?.getVideoTracks()?.[0];
      if (!track || caps.hwZoomMin === null || caps.hwZoomMax === null) return;
      const clamped = Math.min(caps.hwZoomMax, Math.max(caps.hwZoomMin, nextZoom));
      try {
        await track.applyConstraints({ advanced: [{ zoom: clamped } as MediaTrackConstraintSet] });
      } catch {
        // Fallback handled digitally on canvas
      }
    },
    [caps.hwZoomMax, caps.hwZoomMin],
  );

  const applyExposure = useCallback(
    async (ev: number) => {
      setExposure(ev);
      const track = streamRef.current?.getVideoTracks()?.[0];
      if (!track || caps.exposureMin === null || caps.exposureMax === null) return;
      const clamped = Math.min(caps.exposureMax, Math.max(caps.exposureMin, ev));
      try {
        await track.applyConstraints({
          advanced: [{ exposureCompensation: clamped } as MediaTrackConstraintSet],
        });
      } catch {
        // ignore unsupported sensor step
      }
    },
    [caps.exposureMax, caps.exposureMin],
  );

  const selectMic = useCallback(
    async (deviceId: string) => {
      if (stateRef.current.recording) {
        onToast('Stop recording before switching microphone');
        return;
      }
      setSelectedMicId(deviceId);
      const ok = await startMic(deviceId);
      const activeLabel = rawAudioTrackRef.current?.label || '';
      onToast(ok ? (activeLabel ? `Mic active: ${activeLabel}` : 'Microphone switched') : 'Could not open selected mic');
    },
    [onToast, startMic],
  );

  const makeThumb = useCallback((): string => {
    const c = canvasRef.current;
    if (!c) return '';
    try {
      const t = document.createElement('canvas');
      t.width = 216;
      t.height = Math.round(216 * (c.height / c.width));
      t.getContext('2d')?.drawImage(c, 0, 0, t.width, t.height);
      return t.toDataURL('image/jpeg', 0.65);
    } catch {
      return '';
    }
  }, []);

  const stopVoiceoverPlayback = useCallback(() => {
    if (voiceAudioElRef.current) {
      voiceAudioElRef.current.pause();
      voiceAudioElRef.current.currentTime = 0;
    }
  }, []);

  const finalizeRecording = useCallback(async () => {
    clearTimeout(stopFallbackTimerRef.current);
    stopFallbackTimerRef.current = 0;
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    setIsFinalizing(true);
    finalizeStartedAtRef.current = Date.now();
    clearInterval(timerIdRef.current);
    keepAwake.release();
    setRecording(false);
    onRecordingStateChange?.(false);
    stopVoiceoverPlayback();
    try {
      const duration = startedAtRef.current ? (performance.now() - startedAtRef.current) / 1000 : 0;
      const rec = recorderRef.current;
      const sink = chunkSinkRef.current;
      const clipId = sink?.clipId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const type = rec?.mimeType || chunksFallbackRef.current[0]?.type || 'video/webm';

      recorderRef.current = null;
      chunkSinkRef.current = null;

      if (sink) await sink.pending;
      let parts = chunksFallbackRef.current;
      if (sink) {
        try {
          const stored = await getChunks(clipId);
          parts = stored.concat(chunksFallbackRef.current);
        } catch {
          // keep fallback parts
        }
      }

      const isMp4 = type.includes('mp4');
      if (isMp4 && parts.length > 0 && duration > 1) {
        parts[0] = await repairMp4FirstChunkDuration(parts[0], duration, type);
      }

      const blob = new Blob(parts, { type });
      chunksFallbackRef.current = [];
      if (sink) clearChunks(clipId).catch(() => {});

      if (!blob.size) {
        onToast('Recording was empty');
        return;
      }

      if (sideAudioRecRef.current && sideAudioRecRef.current.state !== 'inactive') {
        try {
          sideAudioRecRef.current.stop();
        } catch {
          // noop
        }
      }
      const sideAudioPromise = sideAudioDoneRef.current;
      sideAudioRecRef.current = null;
      sideAudioDoneRef.current = null;
      const sideAudioBlob = sideAudioPromise
        ? await Promise.race([
            sideAudioPromise,
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 450)),
          ])
        : undefined;
      sideAudioChunksRef.current = [];

      const actualBitrateBps = duration > 0.2 ? Math.round((blob.size * 8) / duration) : stateRef.current.exportSpec.videoBps;
      const thumb = makeThumb();
      const capturedSubtitles = onFinalizeSubtitlesRef.current?.(duration) || [];
      const clip: RecordedClip = {
        id: clipId,
        name: `REEL_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${isMp4 ? 'mp4' : 'webm'}`,
        mime: type,
        size: blob.size,
        date: Date.now(),
        duration,
        width: stateRef.current.exportSpec.width,
        height: stateRef.current.exportSpec.height,
        fps: stateRef.current.exportSpec.fps,
        aspect,
        presetLabel: stateRef.current.exportSpec.presetName,
        isMp4,
        actualBitrateBps,
        thumb,
        blob,
        ...(sideAudioBlob && sideAudioBlob.size > 0 ? { audioBlob: sideAudioBlob } : {}),
        ...(capturedSubtitles.length > 0 ? { subtitles: capturedSubtitles } : {}),
      };

      let canStoreClip = blob.size <= 250 * 1024 * 1024;
      if (canStoreClip && blob.size > 120 * 1024 * 1024 && navigator.storage?.estimate) {
        try {
          const { usage = 0, quota = 0 } = await navigator.storage.estimate();
          if (quota > 0 && quota - usage < blob.size * 1.4) {
            canStoreClip = false;
          }
        } catch {
          canStoreClip = false;
        }
      }

      if (canStoreClip) {
        try {
          await saveClip(clip);
        } catch {
          onToast('Saved in session only — tap Save Original MP4 to save to phone');
        }
      } else {
        onToast('Long Master video ready — tap Save Original MP4 to save to phone');
      }

      if (thumb) {
        setLastThumb(thumb);
        try {
          localStorage.setItem(LAST_THUMB_KEY, thumb);
        } catch {
          // ignore quota
        }
      }
      onClipReady(clip);
    } finally {
      syntheticVideoTrackRef.current?.stop();
      syntheticVideoTrackRef.current = null;
      finalizingRef.current = false;
      setIsFinalizing(false);
      finalizeStartedAtRef.current = 0;
      autoHealEngine.runMaintenance();
    }
  }, [aspect, makeThumb, onClipReady, onRecordingStateChange, onToast, stopVoiceoverPlayback]);

  const stopRecording = useCallback(() => {
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = 0;
      setCountdown(null);
    }
    keepAwake.release();
    if (!recorderRef.current) return;
    setRecording(false);
    setIsFinalizing(true);
    onRecordingStateChange?.(false);
    clearInterval(timerIdRef.current);
    stopVoiceoverPlayback();
    if (sideAudioRecRef.current && sideAudioRecRef.current.state !== 'inactive') {
      try {
        sideAudioRecRef.current.stop();
      } catch {
        // noop
      }
    }
    try {
      if (recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      } else {
        void finalizeRecording();
        return;
      }
    } catch {
      void finalizeRecording();
      return;
    }
    clearTimeout(stopFallbackTimerRef.current);
    // Allow hardware MediaCodec muxer up to 15s to flush long IG Master MP4 headers cleanly
    stopFallbackTimerRef.current = window.setTimeout(() => {
      if (!finalizingRef.current && recorderRef.current) {
        void finalizeRecording();
      }
    }, 15_000);
  }, [finalizeRecording, onRecordingStateChange, stopVoiceoverPlayback]);

  const beginCaptureNow = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas || recorderRef.current) return;

    if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
      keepAwake.release();
      onToast('Video recording is not supported in this browser.');
      return;
    }

    if (finalizingRef.current) {
      keepAwake.release();
      onToast('Finalizing previous Master video — please wait a second');
      return;
    }

    const compLayoutNow = stateRef.current.companionLayout;
    const compVideoTrack = companionStreamRef.current?.getVideoTracks()?.[0];
    const hasLiveCompanion = Boolean(
      (compLayoutNow === 'phone-cam' || compLayoutNow === 'dual-pip' || compLayoutNow === 'dual-split') &&
        compVideoTrack &&
        compVideoTrack.readyState === 'live',
    );

    // Recover camera stream, <video> playback, AudioContext, and mic track if Android
    // paused or reclaimed them while playing the previous recorded clip!
    if (compLayoutNow !== 'phone-cam') {
      await ensurePreviewActive();
    }
    const rawStream = streamRef.current;
    const liveVideoTrack = rawStream?.getVideoTracks()?.[0];
    if ((!rawStream || !liveVideoTrack || liveVideoTrack.readyState !== 'live') && !hasLiveCompanion) {
      keepAwake.release();
      onToast('Camera paused — tap Start again');
      return;
    }

    if (!rawAudioTrackRef.current || rawAudioTrackRef.current.readyState !== 'live') {
      await startMic(selectedMicId || undefined);
      // Give Android Bluetooth HFP/SCO ~200ms to deliver live audio frames
      if (rawAudioTrackRef.current && rawAudioTrackRef.current.muted) {
        await new Promise((r) => setTimeout(r, 220));
      }
    }
    if (audioCtxRef.current?.state === 'suspended') {
      await audioCtxRef.current.resume().catch(() => {});
    }

    try {
      await navigator.storage?.persist?.();
    } catch {
      // noop
    }

    const spec = stateRef.current.exportSpec;
    if (canvas.width !== spec.width) canvas.width = spec.width;
    if (canvas.height !== spec.height) canvas.height = spec.height;

    const clipId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    chunksFallbackRef.current = [];
    chunkSinkRef.current = { clipId, seq: 0, pending: Promise.resolve(), failed: false };
    finalizingRef.current = false;

    const v = videoRef.current;
    const vw = v?.videoWidth || 0;
    const vh = v?.videoHeight || 0;
    const srcRatio = vw && vh ? vw / vh : 0;
    const targetRatio = spec.width / spec.height;
    const ratiosMatch = srcRatio > 0 && Math.abs(srcRatio - targetRatio) < 0.12;

    const localMirroredForBypass =
      stateRef.current.mirrorMode === 'mirror'
        ? true
        : stateRef.current.mirrorMode === 'true'
          ? false
          : stateRef.current.facing === 'user';

    const canBypass =
      stateRef.current.companionLayout === 'none' &&
      spec.allowDirectStreamBypass &&
      stateRef.current.colorGrade === 'natural' &&
      stateRef.current.zoom === 1 &&
      !localMirroredForBypass &&
      ratiosMatch &&
      !stateRef.current.subtitleBurnIn;

    // Route AI Voiceover into audio graph only when voiceover take mixing is active
    let usingMixedVoiceover = false;
    if (
      stateRef.current.useVoiceoverInTake &&
      voiceoverTrack &&
      audioCtxRef.current &&
      audioDestRef.current
    ) {
      try {
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume();
        }
        if (!voiceAudioElRef.current) {
          const el = new Audio();
          el.crossOrigin = 'anonymous';
          voiceAudioElRef.current = el;
        }
        const el = voiceAudioElRef.current;
        if (el.src !== voiceoverTrack.audioUrl) {
          el.src = voiceoverTrack.audioUrl;
        }
        if (!voiceSourceNodeRef.current) {
          const srcNode = audioCtxRef.current.createMediaElementSource(el);
          srcNode.connect(audioDestRef.current);
          srcNode.connect(audioCtxRef.current.destination);
          voiceSourceNodeRef.current = srcNode;
        }
        el.currentTime = 0;
        el.play().catch(() => {});
        usingMixedVoiceover = true;
      } catch {
        onToast('Could not attach voiceover track — recording mic only');
      }
    }

    // Use direct hardware/Bluetooth mic track for normal takes so WebAudio destination quirks
    // or Bluetooth HFP sample-rate switching never produce silent recordings.
    const rawTrack =
      rawAudioTrackRef.current && rawAudioTrackRef.current.readyState === 'live'
        ? rawAudioTrackRef.current
        : null;
    const mixedTrack =
      audioTrackRef.current && audioTrackRef.current.readyState === 'live'
        ? audioTrackRef.current
        : null;

    if (rawTrack && !usingMixedVoiceover) {
      rawTrack.enabled = !stateRef.current.micMuted;
    }

    const liveAudioTrack = usingMixedVoiceover ? mixedTrack || rawTrack : rawTrack || mixedTrack;
    if (!liveAudioTrack) {
      onToast('Microphone unavailable — recording video only');
    }

    const mimes = getSupportedRecordingMimes();
    const buildCaptureStream = (mode: 'bypass' | 'canvas', withAudio: boolean): MediaStream => {
      syntheticVideoTrackRef.current?.stop();
      syntheticVideoTrackRef.current = null;
      let stream: MediaStream;
      if (mode === 'bypass' && liveVideoTrack) {
        stream = new MediaStream([liveVideoTrack]);
      } else {
        stream = canvas.captureStream(spec.fps);
        syntheticVideoTrackRef.current = stream.getVideoTracks()[0] || null;
      }
      if (withAudio && liveAudioTrack) {
        stream.addTrack(liveAudioTrack);
      }
      return stream;
    };

    // Prioritize recording WITH audio across all video modes before ever dropping audio
    const startModes: Array<'bypass' | 'canvas'> = canBypass ? ['bypass', 'canvas'] : ['canvas'];
    const audioChoices = liveAudioTrack ? [true, false] : [false];
    let startedRecorder: MediaRecorder | null = null;
    let startedStream: MediaStream | null = null;
    let usedBypass = false;
    let usedAudio = false;

    for (const withAudio of audioChoices) {
      if (startedRecorder) break;
      for (const mode of startModes) {
        if (startedRecorder) break;
        const streamCandidate = buildCaptureStream(mode, withAudio);
        const encodeVideoBps =
          mode === 'canvas'
            ? Math.min(spec.videoBps, spec.fps === 60 ? 12_000_000 : 9_000_000)
            : spec.videoBps;
        const optionList: Array<MediaRecorderOptions | undefined> = [
          ...mimes.map((mimeType) => ({
            videoBitsPerSecond: encodeVideoBps,
            audioBitsPerSecond: spec.audioBps,
            mimeType,
          })),
          {
            videoBitsPerSecond: encodeVideoBps,
            audioBitsPerSecond: spec.audioBps,
          },
          undefined,
        ];

        for (const opts of optionList) {
          let candidateRec: MediaRecorder | null = null;
          try {
            candidateRec = opts
              ? new MediaRecorder(streamCandidate, opts)
              : new MediaRecorder(streamCandidate);

            candidateRec.ondataavailable = (e) => {
              if (!e.data || !e.data.size) return;
              const sink = chunkSinkRef.current;
              if (!sink || sink.failed) {
                chunksFallbackRef.current.push(e.data);
                return;
              }
              sink.pending = sink.pending
                .then(() => putChunk(sink.clipId, sink.seq++, e.data))
                .catch(() => {
                  sink.failed = true;
                  chunksFallbackRef.current.push(e.data);
                });
            };

            candidateRec.onstop = finalizeRecording;
            candidateRec.onerror = () => {
              onToast('Recorder interrupted — saving take');
              stopRecording();
            };

            // 2s GOP/fragment chunks flush cleanly without stalling encoder buffers or freezing playback start
            candidateRec.start(2_000);
            startedRecorder = candidateRec;
            startedStream = streamCandidate;
            usedBypass = mode === 'bypass';
            usedAudio = withAudio;
            break;
          } catch {
            if (candidateRec) {
              candidateRec.ondataavailable = null;
              candidateRec.onstop = null;
              candidateRec.onerror = null;
            }
          }
        }
      }
    }

    if (startedRecorder && liveAudioTrack && !usedAudio) {
      onToast('Codec dropped audio track — recorded video only');
    }

    if (!startedRecorder || !startedStream) {
      syntheticVideoTrackRef.current?.stop();
      syntheticVideoTrackRef.current = null;
      recorderRef.current = null;
      chunkSinkRef.current = null;
      keepAwake.release();
      setRecording(false);
      onRecordingStateChange?.(false);
      onToast('Could not start camera recorder — try switching camera or Lite 1GB mode');
      return;
    }

    directBypassActiveRef.current = usedBypass;
    setDirectBypassActive(usedBypass);

    const activeTrack = startedStream.getVideoTracks()[0];
    if (activeTrack) {
      const onEnded = () => {
        if (stateRef.current.recording) stopRecording();
      };
      activeTrack.addEventListener('ended', onEnded, { once: true });
    }

    recorderRef.current = startedRecorder;
    startedAtRef.current = performance.now();
    setRecSeconds(0);
    setRecording(true);
    onRecordingStateChange?.(true);

    // Lightweight 24kbps side audio recorder (~180KB/min) for instant post-record .SRT captions
    // even on 10–60 minute high-bitrate recordings; skips low-RAM phones and never touches raw hw mic.
    sideAudioChunksRef.current = [];
    sideAudioRecRef.current = null;
    sideAudioDoneRef.current = null;
    if (!deviceProfile.isLowRam && usedAudio && mixedTrack && mixedTrack.readyState === 'live') {
      try {
        const audioMimes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
        const audioMime = audioMimes.find((m) => MediaRecorder.isTypeSupported(m));
        const audioStream = new MediaStream([mixedTrack]);
        const sRec = audioMime
          ? new MediaRecorder(audioStream, { mimeType: audioMime, audioBitsPerSecond: 24_000 })
          : new MediaRecorder(audioStream, { audioBitsPerSecond: 24_000 });
        sideAudioDoneRef.current = new Promise<Blob | undefined>((resolve) => {
          sRec.ondataavailable = (e) => {
            if (e.data && e.data.size) sideAudioChunksRef.current.push(e.data);
          };
          sRec.onstop = () => {
            const parts = sideAudioChunksRef.current;
            if (!parts.length) {
              resolve(undefined);
              return;
            }
            resolve(new Blob(parts, { type: sRec.mimeType || audioMime || 'audio/webm' }));
          };
          sRec.onerror = () => resolve(undefined);
        });
        sRec.start(5_000);
        sideAudioRecRef.current = sRec;
      } catch {
        sideAudioRecRef.current = null;
        sideAudioDoneRef.current = null;
      }
    }

    clearInterval(timerIdRef.current);
    let lastShownSec = 0;
    let notifiedReelsLimit = false;
    timerIdRef.current = window.setInterval(() => {
      const elapsed = Math.floor((performance.now() - startedAtRef.current) / 1000);
      if (elapsed !== lastShownSec) {
        lastShownSec = elapsed;
        setRecSeconds(elapsed);
        if (!notifiedReelsLimit && elapsed >= 895 && aspect === '9:16') {
          notifiedReelsLimit = true;
          onToast('14:55 · IG Reels limit is 15m (YouTube & WhatsApp continue recording)');
        }
      }
    }, 500);
  }, [
    aspect,
    ensurePreviewActive,
    finalizeRecording,
    onRecordingStateChange,
    onToast,
    selectedMicId,
    startMic,
    stopRecording,
    voiceoverTrack,
  ]);

  const startRecording = useCallback(
    (countdownSeconds: 0 | 3 | 5) => {
      if (!cameraReady || recording || countdown !== null) return;
      // Acquire screen keep-awake synchronously inside user tap gesture
      void keepAwake.acquire();
      if (countdownSeconds === 0) {
        void beginCaptureNow();
        return;
      }
      let rem: number = countdownSeconds;
      setCountdown(rem);
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = window.setInterval(() => {
        rem -= 1;
        if (rem <= 0) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = 0;
          setCountdown(null);
          void beginCaptureNow();
        } else {
          setCountdown(rem);
        }
      }, 1000);
    },
    [beginCaptureNow, cameraReady, countdown, recording],
  );

  // Register smart auto-healing watchdog & lag mitigation once camera is active
  useEffect(() => {
    if (!cameraReady) return;
    autoHealEngine.registerHooks({
      onRecoverPreview: async () => {
        if (stateRef.current.companionLayout !== 'phone-cam') {
          await ensurePreviewActive();
        }
        const rv = remoteVideoRef.current;
        if (rv && rv.paused && rv.srcObject) {
          rv.play().catch(() => {});
        }
        if (stateRef.current.recording) {
          void keepAwake.acquire();
        }
      },
      onDownshiftPerformance: () => {
        onAutoDownshift?.();
      },
      onRestorePerformance: () => {
        if (!stateRef.current.exportSpec.disableBlur) {
          document.documentElement.classList.remove('perf-lite');
        }
      },
      onUnlockStuckState: () => {
        const now = Date.now();
        if (flippingRef.current && flipStartedAtRef.current && now - flipStartedAtRef.current > 6000) {
          flippingRef.current = false;
          setIsFlipping(false);
        }
        if (finalizingRef.current && finalizeStartedAtRef.current && now - finalizeStartedAtRef.current > 45_000) {
          finalizingRef.current = false;
          setIsFinalizing(false);
          recorderRef.current = null;
          chunkSinkRef.current = null;
        }
        const v = videoRef.current;
        const vt = streamRef.current?.getVideoTracks()?.[0];
        if (v && v.paused && vt?.readyState === 'live' && !flippingRef.current) {
          v.play().catch(() => {});
        }
        const rv = remoteVideoRef.current;
        if (rv && rv.paused && rv.srcObject) {
          rv.play().catch(() => {});
        }
        if (audioCtxRef.current?.state === 'suspended') {
          audioCtxRef.current.resume().catch(() => {});
        }
        if (!stateRef.current.recording && rawAudioTrackRef.current?.readyState === 'ended') {
          void refreshDevices();
        }
      },
      getActiveClipId: () => chunkSinkRef.current?.clipId || null,
      isRecording: () => stateRef.current.recording,
    });
    return () => {
      autoHealEngine.unregisterHooks();
    };
  }, [cameraReady, ensurePreviewActive, onAutoDownshift, refreshDevices]);

  const getActiveVideoStream = useCallback(() => streamRef.current, []);

  // Allows a desktop PC without a local webcam to enter Studio in Wireless Phone Mode 1
  const startRemoteStage = useCallback(() => {
    setCameraError('');
    setCameraBlockedInFrame(false);
    setSensorLabel('Wireless Phone');
    setCameraReady(true);
  }, []);

  return {
    canvasRef,
    deviceProfile,
    exportSpec,
    cameraReady,
    isStartingCamera,
    cameraError,
    cameraBlockedInFrame,
    facing,
    mirrorMode,
    setMirrorMode,
    streamEpoch,
    getActiveVideoStream,
    startRemoteStage,
    isFlipping,
    torch,
    zoom,
    exposure,
    recording,
    isFinalizing,
    countdown,
    recSeconds,
    audioLevel,
    liveAudioRmsRef,
    micMuted,
    setMicMuted,
    mics,
    selectedMicId,
    cameras,
    selectedCameraId,
    lastThumb,
    setLastThumb,
    sensorLabel,
    directBypassActive,
    caps,
    startCamera,
    tryAutoStartCamera,
    ensurePreviewActive,
    releaseCameraTrack,
    flipCamera,
    selectCamera,
    refreshDevices,
    toggleTorch,
    applyZoom,
    applyExposure,
    selectMic,
    startRecording,
    stopRecording,
  };
}
