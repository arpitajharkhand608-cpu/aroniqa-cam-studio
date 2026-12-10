import React from 'react';
import { Palette, Captions, Check, Cpu, ShieldCheck, Sparkles, X } from 'lucide-react';
import type {
  AspectKey,
  ColorGrade,
  DeviceProfile,
  OverlayGuide,
  PerformanceMode,
  SubtitleLanguage,
  SubtitleSettings,
} from '../types/studio';
import { COLOR_GRADE_FILTERS } from '../utils/hardwareTier';
import {
  getAutoNextTrendingPreset,
  SUBTITLE_COLOR_SWATCHES,
  SUBTITLE_FONTS,
  SUBTITLE_PRESETS,
} from '../utils/subtitleThemes';

interface FormatSheetProps {
  open: boolean;
  aspect: AspectKey;
  fps: 30 | 60;
  performanceMode: PerformanceMode;
  colorGrade: ColorGrade;
  overlayGuide: OverlayGuide;
  countdownSec: 0 | 3 | 5;
  subtitles: SubtitleSettings;
  deviceProfile: DeviceProfile;
  recording: boolean;
  onClose: () => void;
  onChangeAspect: (a: AspectKey) => void;
  onChangeFps: (f: 30 | 60) => void;
  onChangePerformance: (m: PerformanceMode) => void;
  onChangeColorGrade: (c: ColorGrade) => void;
  onChangeOverlay: (o: OverlayGuide) => void;
  onChangeCountdown: (s: 0 | 3 | 5) => void;
  onChangeSubtitles: (patch: Partial<SubtitleSettings>) => void;
}

const ASPECTS: Array<{ key: AspectKey; label: string; hint: string }> = [
  { key: '9:16', label: '9:16', hint: 'Reels / Shorts' },
  { key: '4:5', label: '4:5', hint: 'IG Feed' },
  { key: '1:1', label: '1:1', hint: 'Square' },
  { key: '16:9', label: '16:9', hint: 'YouTube' },
];

const PERF_OPTIONS: Array<{ key: PerformanceMode; title: string; detail: string }> = [
  {
    key: 'auto',
    title: 'Auto Hardware',
    detail: 'Matches RAM & CPU automatically for smooth zero-drop takes',
  },
  {
    key: 'lite-1gb',
    title: '1GB RAM Lite (720p)',
    detail: '720p · 30fps · 6.5 Mbps · Direct sensor stream & zero blur',
  },
  {
    key: 'ig-master',
    title: 'IG Master (1080p)',
    detail: '1080p · 15–20 Mbps H.264 — Next-to-iPhone zero-compression sweet-spot',
  },
  {
    key: 'whatsapp-hd',
    title: 'WhatsApp Full Video (1080p)',
    detail: '1080p · 30fps · 3.5 Mbps · Full 15–60 min fits WhatsApp Document (<2 GB)',
  },
  {
    key: 'long-1hr',
    title: '1-Hour Studio (1080p)',
    detail: '1080p · 30fps · 5.5 Mbps · Direct stream safe for 60-min YouTube shoots',
  },
  {
    key: 'pro-4k',
    title: 'Pro 4K Flagship',
    detail: '2160p UHD · 28–36 Mbps (best for YouTube 4K; IG Reels downscales to 1080p)',
  },
];

export const FormatSheet: React.FC<FormatSheetProps> = ({
  open,
  aspect,
  fps,
  performanceMode,
  colorGrade,
  overlayGuide,
  countdownSec,
  subtitles,
  deviceProfile,
  recording,
  onClose,
  onChangeAspect,
  onChangeFps,
  onChangePerformance,
  onChangeColorGrade,
  onChangeOverlay,
  onChangeCountdown,
  onChangeSubtitles,
}) => {
  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/65 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-t-3xl border border-white/10 bg-[#131317] px-4 pt-3 pb-safe sm:px-5 md:rounded-2xl md:p-6 max-h-[88dvh] overflow-y-auto overflow-x-hidden"
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 md:hidden" />

        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-bold text-white">Camera & Export Studio</h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-white/55">
              <Cpu className="h-3.5 w-3.5 text-[#c8ff2e]" />
              <span>Detected: {deviceProfile.label}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* One-Tap Platform Presets */}
        <section className="mb-4">
          <span className="mb-2 block text-xs font-semibold text-white/80">
            Quick Platform Preset
          </span>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {[
              {
                label: 'IG Reels',
                sub: '9:16 · 15 Mbps',
                isActive:
                  aspect === '9:16' &&
                  overlayGuide !== 'none' &&
                  (performanceMode === 'ig-master' || performanceMode === 'auto'),
                apply: () => {
                  onChangeAspect('9:16');
                  onChangePerformance('ig-master');
                  onChangeOverlay('ig-safe');
                },
              },
              {
                label: 'WhatsApp 15m+',
                sub: '1080p · Full File',
                isActive: performanceMode === 'whatsapp-hd',
                apply: () => {
                  onChangePerformance('whatsapp-hd');
                  onChangeFps(30);
                },
              },
              {
                label: 'YouTube 16:9',
                sub: '1080p / 4K',
                isActive: aspect === '16:9' && performanceMode !== 'whatsapp-hd',
                apply: () => {
                  onChangeAspect('16:9');
                  if (performanceMode === 'whatsapp-hd') onChangePerformance('ig-master');
                },
              },
              {
                label: 'YT Shorts',
                sub: '9:16 · Crisp',
                isActive:
                  aspect === '9:16' &&
                  overlayGuide === 'none' &&
                  (performanceMode === 'ig-master' || performanceMode === 'auto'),
                apply: () => {
                  onChangeAspect('9:16');
                  onChangePerformance('ig-master');
                  onChangeOverlay('none');
                },
              },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={recording}
                onClick={p.apply}
                className={`rounded-xl border px-2.5 py-2 text-left transition-colors disabled:opacity-50 ${
                  p.isActive
                    ? 'border-[#c8ff2e] bg-[#c8ff2e]/12 text-white'
                    : 'border-white/10 bg-black/30 text-white/80 hover:border-white/25'
                }`}
              >
                <div className={`text-[11px] font-bold ${p.isActive ? 'text-[#c8ff2e]' : 'text-white'}`}>
                  {p.label}
                </div>
                <div className="mt-0.5 text-[10px] text-white/50">{p.sub}</div>
              </button>
            ))}
          </div>
        </section>

        {/* Hardware & Anti-Compression Profile */}
        <section className="mb-5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-white/80">Hardware & Instagram Quality</span>
            <span className="flex items-center gap-1 text-[11px] text-[#c8ff2e]">
              <ShieldCheck className="h-3.5 w-3.5" />
              IG Sweet-Spot
            </span>
          </div>
          <div className="grid gap-2">
            {PERF_OPTIONS.map((opt) => {
              const active = performanceMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  disabled={recording}
                  onClick={() => onChangePerformance(opt.key)}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors disabled:opacity-50 ${
                    active
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/10 text-white'
                      : 'border-white/10 bg-black/25 text-white/75 hover:border-white/25'
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold">{opt.title}</div>
                    <div className="mt-0.5 text-[11px] text-white/55">{opt.detail}</div>
                  </div>
                  {active && <Check className="h-4 w-4 shrink-0 text-[#c8ff2e]" />}
                </button>
              );
            })}
          </div>
        </section>

        {/* Aspect Ratio */}
        <section className="mb-5">
          <span className="mb-2 block text-xs font-semibold text-white/80">Aspect Ratio</span>
          <div className="grid grid-cols-4 gap-2">
            {ASPECTS.map((a) => {
              const active = aspect === a.key;
              return (
                <button
                  key={a.key}
                  type="button"
                  disabled={recording}
                  onClick={() => onChangeAspect(a.key)}
                  className={`flex h-12 flex-col items-center justify-center rounded-xl border text-center transition-colors disabled:opacity-50 ${
                    active
                      ? 'border-white bg-white text-black'
                      : 'border-white/12 bg-black/25 text-white/80 hover:border-white/30'
                  }`}
                >
                  <span className="font-mono-num text-xs font-bold">{a.label}</span>
                  <span className={`text-[10px] ${active ? 'text-black/70' : 'text-white/45'}`}>{a.hint}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* FPS + Countdown Row */}
        <div className="mb-5 grid grid-cols-2 gap-3">
          <div>
            <span className="mb-2 block text-xs font-semibold text-white/80">Frame Rate</span>
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-black/35 p-1">
              {([30, 60] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  disabled={
                    recording ||
                    performanceMode === 'lite-1gb' ||
                    performanceMode === 'whatsapp-hd' ||
                    performanceMode === 'long-1hr'
                  }
                  onClick={() => onChangeFps(f)}
                  className={`h-10 rounded-lg font-mono-num text-xs font-bold transition-colors disabled:opacity-45 ${
                    fps === f ? 'bg-white text-black' : 'text-white/70 hover:text-white'
                  }`}
                >
                  {f} FPS
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-2 block text-xs font-semibold text-white/80">Countdown</span>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-black/35 p-1">
              {([0, 3, 5] as const).map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => onChangeCountdown(sec)}
                  className={`h-10 rounded-lg font-mono-num text-xs font-bold transition-colors ${
                    countdownSec === sec ? 'bg-white text-black' : 'text-white/70 hover:text-white'
                  }`}
                >
                  {sec === 0 ? 'Off' : `${sec}s`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* iPhone-Inspired Color Profile */}
        <section className="mb-5">
          <span className="mb-2 block text-xs font-semibold text-white/80">Cinema Color Profile</span>
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(COLOR_GRADE_FILTERS) as ColorGrade[]).map((key) => {
              const cfg = COLOR_GRADE_FILTERS[key];
              const active = colorGrade === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onChangeColorGrade(key)}
                  className={`rounded-xl border px-3 py-2 text-left transition-colors ${
                    active
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/12 text-white'
                      : 'border-white/10 bg-black/25 text-white/75 hover:border-white/25'
                  }`}
                >
                  <div className="text-xs font-semibold">{cfg.label}</div>
                  <div className="mt-0.5 line-clamp-1 text-[10px] text-white/50">{cfg.description}</div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Framing Guides */}
        <section className="mb-5">
          <span className="mb-2 block text-xs font-semibold text-white/80">Framing & Reels Safe-Zone</span>
          <div className="grid grid-cols-4 gap-1.5 rounded-xl bg-black/35 p-1">
            {(
              [
                { k: 'none', label: 'Off' },
                { k: 'grid', label: '3×3 Grid' },
                { k: 'ig-safe', label: 'IG Safe' },
                { k: 'both', label: 'Both' },
              ] as const
            ).map((g) => (
              <button
                key={g.k}
                type="button"
                onClick={() => onChangeOverlay(g.k)}
                className={`h-10 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  overlayGuide === g.k ? 'bg-[#c8ff2e] text-black' : 'text-white/75 hover:text-white'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>
        </section>

        {/* Live Captions & Video Burn-in */}
        <section className="mb-2">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-white/80">
              <Captions className="h-3.5 w-3.5 text-[#c8ff2e]" />
              Live Subtitles (Reels Safe-Zone)
            </span>
            <span className="text-[11px] text-white/50">
              {subtitles.enabled && subtitles.burnIn
                ? 'Baked into video'
                : subtitles.enabled
                  ? 'Preview + .SRT'
                  : 'Off'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-black/35 p-1">
            <button
              type="button"
              disabled={recording}
              onClick={() => onChangeSubtitles({ enabled: false, burnIn: false })}
              className={`h-10 rounded-lg text-xs font-semibold transition-colors disabled:opacity-45 ${
                !subtitles.enabled ? 'bg-white text-black' : 'text-white/75 hover:text-white'
              }`}
            >
              Off
            </button>
            <button
              type="button"
              disabled={recording}
              onClick={() => onChangeSubtitles({ enabled: true, burnIn: false })}
              className={`h-10 rounded-lg text-xs font-semibold transition-colors disabled:opacity-45 ${
                subtitles.enabled && !subtitles.burnIn
                  ? 'bg-[#c8ff2e] text-black'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              Preview + .SRT
            </button>
            <button
              type="button"
              disabled={recording}
              onClick={() => onChangeSubtitles({ enabled: true, burnIn: true })}
              className={`h-10 rounded-lg text-xs font-semibold transition-colors disabled:opacity-45 ${
                subtitles.enabled && subtitles.burnIn
                  ? 'bg-[#c8ff2e] text-black'
                  : 'text-white/75 hover:text-white'
              }`}
            >
              Burn into Video
            </button>
          </div>

          {subtitles.enabled && (
            <div className="mt-2.5 space-y-2.5 rounded-xl border border-white/10 bg-black/25 p-3">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeSubtitles({ source: 'speech' })}
                  className={`h-9 rounded-lg border text-xs font-semibold transition-colors ${
                    subtitles.source === 'speech'
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/10 bg-black/30 text-white/75'
                  }`}
                >
                  Live Voice (STT)
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSubtitles({ source: 'teleprompter' })}
                  className={`h-9 rounded-lg border text-xs font-semibold transition-colors ${
                    subtitles.source === 'teleprompter'
                      ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                      : 'border-white/10 bg-black/30 text-white/75'
                  }`}
                >
                  Script Sync
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { k: 'en-IN', label: 'Hinglish' },
                    { k: 'hi-IN', label: 'Hindi' },
                    { k: 'en-US', label: 'English' },
                  ] as Array<{ k: SubtitleLanguage; label: string }>
                ).map((lang) => (
                  <button
                    key={lang.k}
                    type="button"
                    onClick={() => onChangeSubtitles({ language: lang.k })}
                    className={`h-8 rounded-lg text-[11px] font-semibold transition-colors ${
                      subtitles.language === lang.k
                        ? 'bg-white text-black'
                        : 'bg-black/35 text-white/70 hover:text-white'
                    }`}
                  >
                    {lang.label}
                  </button>
                ))}
              </div>

              <div className="space-y-2 pt-0.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-white/65">Trending Style</span>
                  <button
                    type="button"
                    onClick={() => onChangeSubtitles(getAutoNextTrendingPreset(subtitles.style))}
                    className="flex items-center gap-1 rounded-md border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 px-2 py-0.5 text-[10px] font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20"
                  >
                    <Sparkles className="h-3 w-3" />
                    Auto Combo
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                  {SUBTITLE_PRESETS.map((st) => (
                    <button
                      key={st.key}
                      type="button"
                      onClick={() => onChangeSubtitles({ style: st.key })}
                      className={`flex h-8 items-center gap-1.5 rounded-lg px-2 text-[11px] font-semibold transition-colors ${
                        subtitles.style === st.key
                          ? 'border border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                          : 'border border-white/10 bg-black/35 text-white/75 hover:text-white'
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
                      onClick={() => onChangeSubtitles({ font: f.key })}
                      style={f.key !== 'auto' ? { fontFamily: f.cssFamily, fontStyle: f.italic ? 'italic' : 'normal' } : undefined}
                      className={`h-7 rounded-md border px-2 text-[11px] font-bold transition-colors ${
                        subtitles.font === f.key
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
                    const active = subtitles.accentColor.toLowerCase() === sw.value.toLowerCase();
                    return (
                      <button
                        key={sw.value}
                        type="button"
                        title={sw.label}
                        onClick={() => onChangeSubtitles({ accentColor: sw.value })}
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
                      value={subtitles.accentColor !== 'auto' ? subtitles.accentColor : '#FFE600'}
                      onChange={(e) => onChangeSubtitles({ accentColor: e.target.value.toUpperCase() })}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-white/55">
                {subtitles.burnIn
                  ? 'Captions burn directly into the recorded MP4 above IG’s bottom safe-zone. Script Sync avoids mic contention on Bluetooth headsets.'
                  : 'Direct sensor bypass stays active with zero extra CPU heat. You can also generate AI .SRT captions right after recording stops.'}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
