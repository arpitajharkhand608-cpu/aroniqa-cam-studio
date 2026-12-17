import type { AspectKey, ColorGrade, DeviceProfile, ExportSpec, PerformanceMode } from '../types/studio';

export const ASPECT_BASE: Record<AspectKey, { w: number; h: number }> = {
  '9:16': { w: 1080, h: 1920 },
  '16:9': { w: 1920, h: 1080 },
  '1:1': { w: 1080, h: 1080 },
  '4:5': { w: 1080, h: 1350 },
};

const LITE_BASE: Record<AspectKey, { w: number; h: number }> = {
  '9:16': { w: 720, h: 1280 },
  '16:9': { w: 1280, h: 720 },
  '1:1': { w: 720, h: 720 },
  '4:5': { w: 720, h: 900 },
};

const UHD_BASE: Record<AspectKey, { w: number; h: number }> = {
  '9:16': { w: 2160, h: 3840 },
  '16:9': { w: 3840, h: 2160 },
  '1:1': { w: 2160, h: 2160 },
  '4:5': { w: 1440, h: 1800 },
};

export const COLOR_GRADE_FILTERS: Record<ColorGrade, { label: string; filter: string; description: string }> = {
  natural: {
    label: 'Natural',
    filter: 'none',
    description: 'True sensor output without color grading',
  },
  'iphone-vivid': {
    label: 'Vivid Pro',
    filter: 'contrast(1.07) saturate(1.13) brightness(1.03)',
    description: 'iPhone-style Smart HDR punch, rich greens & warm skin tones',
  },
  'cinema-warm': {
    label: 'Cinema',
    filter: 'contrast(1.12) saturate(0.96) sepia(0.08) brightness(0.99)',
    description: 'Filmic shadow depth with subtle golden tone',
  },
  'crisp-studio': {
    label: 'Crisp Studio',
    filter: 'contrast(1.09) saturate(1.07) brightness(1.04)',
    description: 'Clean indoor lighting lift & sharp edge contrast',
  },
};

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2', // H.264 High L4.0 (1080p smooth hw decode & Instagram native sweet-spot)
  'video/mp4;codecs=avc1.64002a,mp4a.40.2', // H.264 High L4.2 (1080p60)
  'video/mp4;codecs=avc1.4D4028,mp4a.40.2', // H.264 Main L4.0
  'video/mp4;codecs=avc1.640033,mp4a.40.2', // H.264 High L5.1 (4K)
  'video/mp4;codecs=avc1.4D401F,mp4a.40.2', // H.264 Main L3.1
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2', // H.264 Baseline
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4;codecs=h264,aac',
  'video/mp4',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function detectDeviceProfile(): DeviceProfile {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const mem = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null;
  const cores = typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 4;
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);

  // Only engage 720p Lite automatically on confirmed <= 2GB RAM devices or <= 2 CPU cores
  const isLowRam = (mem !== null && mem <= 2) || (isMobile && cores <= 2);

  let recommendedMode: Exclude<PerformanceMode, 'auto'> = 'ig-master';
  if (isLowRam) {
    recommendedMode = 'lite-1gb';
  }

  const label = mem !== null
    ? `${mem} GB RAM · ${cores} cores`
    : `${cores} CPU cores`;

  return {
    deviceMemoryGb: mem,
    cpuCores: cores,
    recommendedMode,
    isLowRam,
    label,
  };
}

export function resolveExportSpec(
  mode: PerformanceMode,
  aspect: AspectKey,
  requestedFps: 30 | 60,
  device: DeviceProfile,
): ExportSpec {
  const effective = mode === 'auto' ? device.recommendedMode : mode;

  const safeAspect: AspectKey = aspect in ASPECT_BASE ? aspect : '9:16';

  if (effective === 'lite-1gb') {
    const dims = LITE_BASE[safeAspect];
    return {
      width: dims.w,
      height: dims.h,
      fps: 30, // Lock 30fps on low-RAM Android to eliminate frame drops
      videoBps: 6_500_000, // 6.5 Mbps H.264: crisp 720p, zero memory pressure
      audioBps: 128_000,
      disableBlur: true,
      allowDirectStreamBypass: true,
      presetName: '1GB RAM Lite · 720p',
    };
  }

  if (effective === 'whatsapp-hd') {
    const dims = ASPECT_BASE[safeAspect];
    return {
      width: dims.w,
      height: dims.h,
      fps: 30,
      videoBps: 3_500_000, // ~26 MB/min crisp 1080p H.264 (~390 MB for 15m; <2GB WhatsApp Document up to 60m+)
      audioBps: 128_000,
      disableBlur: true,
      allowDirectStreamBypass: true,
      presetName: 'WhatsApp Full · 1080p',
    };
  }

  if (effective === 'long-1hr') {
    const dims = ASPECT_BASE[safeAspect];
    return {
      width: dims.w,
      height: dims.h,
      fps: 30,
      videoBps: 5_500_000, // ~2.4 GB/hr crisp 1080p H.264 safe for 60-min shoots
      audioBps: 160_000,
      disableBlur: true,
      allowDirectStreamBypass: true,
      presetName: '1-Hour Long · 1080p',
    };
  }

  if (effective === 'pro-4k') {
    const dims = UHD_BASE[safeAspect];
    return {
      width: dims.w,
      height: dims.h,
      fps: requestedFps,
      videoBps: requestedFps === 60 ? 36_000_000 : 28_000_000,
      audioBps: 192_000,
      disableBlur: false,
      allowDirectStreamBypass: false,
      presetName: `Pro 4K · ${requestedFps}fps`,
    };
  }

  // Default: 'ig-master' — Flagship 1080p H.264 High Profile + 192kbps 48kHz AAC
  const dims = ASPECT_BASE[safeAspect];
  return {
    width: dims.w,
    height: dims.h,
    fps: requestedFps,
    videoBps: requestedFps === 60 ? 20_000_000 : 15_000_000,
    audioBps: 192_000,
    disableBlur: device.isLowRam,
    allowDirectStreamBypass: true,
    presetName: `IG Master 1080p · ${requestedFps}fps`,
  };
}

export function getSupportedRecordingMimes(): string[] {
  if (typeof MediaRecorder === 'undefined') {
    return [];
  }
  return MIME_CANDIDATES.filter((m) => {
    try {
      return MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  });
}

export function pickBestRecordingMime(): { mime: string; isMp4: boolean } {
  const list = getSupportedRecordingMimes();
  const found = list[0] || '';
  return {
    mime: found,
    isMp4: found.includes('mp4'),
  };
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb < 1000 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}
