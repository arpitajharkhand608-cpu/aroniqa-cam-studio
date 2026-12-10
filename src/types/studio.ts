export type AspectKey = '9:16' | '16:9' | '1:1' | '4:5';

export type PerformanceMode = 'auto' | 'lite-1gb' | 'ig-master' | 'whatsapp-hd' | 'long-1hr' | 'pro-4k';

export type ColorGrade = 'natural' | 'iphone-vivid' | 'cinema-warm' | 'crisp-studio';

export type OverlayGuide = 'none' | 'grid' | 'ig-safe' | 'both';

export type VoiceName = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';

export type SubtitleStyle =
  | 'viral-gold'
  | 'lime-pop'
  | 'coral-sunset'
  | 'luxury-serif'
  | 'cyan-glow'
  | 'bold-pill'
  | 'clean-shadow';

export type SubtitleFont = 'auto' | 'montserrat' | 'outfit' | 'playfair' | 'anton';

export interface SubtitleAppearance {
  style: SubtitleStyle;
  font: SubtitleFont;
  accentColor: string; // 'auto' or hex like '#FFE600'
}

export type SubtitleSource = 'speech' | 'teleprompter';

export type SubtitleLanguage = 'en-IN' | 'hi-IN' | 'en-US';

export interface SubtitleCue {
  id: number;
  startSec: number;
  endSec: number;
  text: string;
}

export interface SubtitleSettings {
  enabled: boolean;
  burnIn: boolean;
  source: SubtitleSource;
  language: SubtitleLanguage;
  style: SubtitleStyle;
  font: SubtitleFont;
  accentColor: string;
}

export interface DeviceProfile {
  deviceMemoryGb: number | null;
  cpuCores: number;
  recommendedMode: Exclude<PerformanceMode, 'auto'>;
  isLowRam: boolean;
  label: string;
}

export interface ExportSpec {
  width: number;
  height: number;
  fps: 30 | 60;
  videoBps: number;
  audioBps: number;
  disableBlur: boolean;
  allowDirectStreamBypass: boolean;
  presetName: string;
}

export type TeleprompterDistanceMode = 'close' | 'tripod';

export interface TeleprompterSettings {
  enabled: boolean;
  playing: boolean;
  autoStartOnRecord: boolean;
  lensLock: boolean;
  distanceMode: TeleprompterDistanceMode;
  voiceSync: boolean;
  voiceThreshold: number;
  speed: number;
  fontSize: number;
  bgOpacity: number;
  script: string;
}

export interface RecordedClip {
  id: string;
  name: string;
  mime: string;
  size: number;
  date: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  aspect: AspectKey;
  presetLabel: string;
  isMp4: boolean;
  actualBitrateBps?: number;
  thumb: string;
  blob: Blob;
  audioBlob?: Blob;
  subtitles?: SubtitleCue[];
}

export interface VoiceoverTrack {
  audioUrl: string;
  blob: Blob;
  voiceName: VoiceName;
  style: string;
  generatedAt: number;
  durationSec?: number;
  chunkCount?: number;
  totalChunks?: number;
  isPartial?: boolean;
}

export interface AudioMixTrack {
  id: string;
  name: string;
  blob: Blob;
  durationSec?: number;
  volume: number; // 0 to 1
}

export interface ImportedPhoto {
  id: string;
  name: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  aspect: AspectKey;
  blob: Blob;
  previewUrl: string;
}

