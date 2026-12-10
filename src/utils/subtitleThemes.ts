import type { CSSProperties } from 'react';
import type { SubtitleAppearance, SubtitleFont, SubtitleStyle } from '../types/studio';

export interface SubtitlePresetMeta {
  key: SubtitleStyle;
  label: string;
  defaultFont: Exclude<SubtitleFont, 'auto'>;
  swatchStart: string;
  swatchEnd: string;
}

export const SUBTITLE_PRESETS: SubtitlePresetMeta[] = [
  {
    key: 'viral-gold',
    label: 'Viral Gold',
    defaultFont: 'montserrat',
    swatchStart: '#FFE600',
    swatchEnd: '#FF9F0A',
  },
  {
    key: 'lime-pop',
    label: 'Neon Lime',
    defaultFont: 'outfit',
    swatchStart: '#C8FF2E',
    swatchEnd: '#84CC16',
  },
  {
    key: 'coral-sunset',
    label: 'Sunset',
    defaultFont: 'outfit',
    swatchStart: '#FF5E7E',
    swatchEnd: '#FF9966',
  },
  {
    key: 'luxury-serif',
    label: 'Serif Lux',
    defaultFont: 'playfair',
    swatchStart: '#FDE68A',
    swatchEnd: '#D97706',
  },
  {
    key: 'cyan-glow',
    label: 'Cyber Glow',
    defaultFont: 'anton',
    swatchStart: '#38BDF8',
    swatchEnd: '#818CF8',
  },
  {
    key: 'bold-pill',
    label: 'Glass Pop',
    defaultFont: 'outfit',
    swatchStart: '#18181B',
    swatchEnd: '#C8FF2E',
  },
  {
    key: 'clean-shadow',
    label: 'Clean Outline',
    defaultFont: 'montserrat',
    swatchStart: '#FFFFFF',
    swatchEnd: '#94A3B8',
  },
];

export interface SubtitleFontMeta {
  key: SubtitleFont;
  label: string;
  cssFamily: string;
  weight: number;
  italic?: boolean;
  uppercase?: boolean;
}

export const SUBTITLE_FONTS: SubtitleFontMeta[] = [
  {
    key: 'auto',
    label: 'Auto',
    cssFamily: '"Montserrat", "Plus Jakarta Sans", system-ui, sans-serif',
    weight: 800,
  },
  {
    key: 'montserrat',
    label: 'Viral Bold',
    cssFamily: '"Montserrat", "Plus Jakarta Sans", system-ui, sans-serif',
    weight: 900,
  },
  {
    key: 'outfit',
    label: 'Modern',
    cssFamily: '"Outfit", "Plus Jakarta Sans", system-ui, sans-serif',
    weight: 800,
  },
  {
    key: 'playfair',
    label: 'Serif',
    cssFamily: '"Playfair Display", Georgia, serif',
    weight: 700,
    italic: true,
  },
  {
    key: 'anton',
    label: 'Impact',
    cssFamily: '"Anton", "Montserrat", Impact, sans-serif',
    weight: 400,
    uppercase: true,
  },
];

export interface SubtitleColorSwatch {
  value: string;
  label: string;
  dot: string;
}

export const SUBTITLE_COLOR_SWATCHES: SubtitleColorSwatch[] = [
  { value: 'auto', label: 'Auto', dot: 'linear-gradient(135deg, #FFE600 0%, #FF5E7E 50%, #38BDF8 100%)' },
  { value: '#FFE600', label: 'Viral Yellow', dot: '#FFE600' },
  { value: '#C8FF2E', label: 'Neon Lime', dot: '#C8FF2E' },
  { value: '#FF5E7E', label: 'Coral Pink', dot: '#FF5E7E' },
  { value: '#38BDF8', label: 'Electric Cyan', dot: '#38BDF8' },
  { value: '#FDE68A', label: 'Champagne Gold', dot: '#FDE68A' },
  { value: '#FFFFFF', label: 'Pure White', dot: '#FFFFFF' },
];

export interface ResolvedSubtitleVisuals {
  style: SubtitleStyle;
  resolvedFontKey: Exclude<SubtitleFont, 'auto'>;
  fontFamily: string;
  fontWeight: number;
  italic: boolean;
  uppercase: boolean;
  bgType: 'none' | 'solid' | 'gradient' | 'glass';
  bgStart: string;
  bgEnd: string;
  borderColor: string | null;
  textColor: string;
  highlightColor: string;
  strokeColor: string | null;
  glowColor: string | null;
}

function normalizeHex(raw: string): string | null {
  const m = raw.trim().match(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/);
  if (!m) return null;
  if (m[1].length === 3) {
    return `#${m[1][0]}${m[1][0]}${m[1][1]}${m[1][1]}${m[1][2]}${m[1][2]}`.toUpperCase();
  }
  return `#${m[1].toUpperCase()}`;
}

function relativeLuminance(hex: string): number {
  const clean = normalizeHex(hex);
  if (!clean) return 1;
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastInkForBg(bgHex: string): '#070709' | '#FFFFFF' {
  return relativeLuminance(bgHex) > 0.44 ? '#070709' : '#FFFFFF';
}

function mixWithWarmPartner(hex: string): string {
  const clean = normalizeHex(hex) || '#FF5E7E';
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const r2 = Math.min(255, Math.round(r * 0.85 + 45));
  const g2 = Math.min(255, Math.round(g * 0.75 + 75));
  const b2 = Math.max(0, Math.round(b * 0.75 + 25));
  return `#${r2.toString(16).padStart(2, '0')}${g2.toString(16).padStart(2, '0')}${b2.toString(16).padStart(2, '0')}`.toUpperCase();
}

export function normalizeSubtitleAppearance(
  input: SubtitleStyle | SubtitleAppearance | undefined,
): SubtitleAppearance {
  if (!input) {
    return { style: 'viral-gold', font: 'auto', accentColor: 'auto' };
  }
  if (typeof input === 'string') {
    return { style: input, font: 'auto', accentColor: 'auto' };
  }
  return {
    style: input.style || 'viral-gold',
    font: input.font || 'auto',
    accentColor: input.accentColor || 'auto',
  };
}

export function resolveSubtitleVisuals(
  input: SubtitleStyle | SubtitleAppearance | undefined,
): ResolvedSubtitleVisuals {
  const { style, font, accentColor } = normalizeSubtitleAppearance(input);
  const preset = SUBTITLE_PRESETS.find((p) => p.key === style) || SUBTITLE_PRESETS[0];
  const resolvedFontKey: Exclude<SubtitleFont, 'auto'> =
    font === 'auto' ? preset.defaultFont : font;
  const fontMeta = SUBTITLE_FONTS.find((f) => f.key === resolvedFontKey) || SUBTITLE_FONTS[1];
  const customHex = accentColor !== 'auto' ? normalizeHex(accentColor) : null;

  if (style === 'viral-gold') {
    const accent = customHex || '#FFE600';
    return {
      style,
      resolvedFontKey,
      fontFamily: fontMeta.cssFamily,
      fontWeight: fontMeta.weight,
      italic: Boolean(fontMeta.italic),
      uppercase: Boolean(fontMeta.uppercase),
      bgType: 'none',
      bgStart: 'transparent',
      bgEnd: 'transparent',
      borderColor: null,
      textColor: '#FFFFFF',
      highlightColor: accent,
      strokeColor: 'rgba(7, 7, 11, 0.96)',
      glowColor: 'rgba(0, 0, 0, 0.9)',
    };
  }

  if (style === 'lime-pop') {
    const bg = customHex || '#C8FF2E';
    const ink = contrastInkForBg(bg);
    return {
      style,
      resolvedFontKey,
      fontFamily: fontMeta.cssFamily,
      fontWeight: fontMeta.weight,
      italic: Boolean(fontMeta.italic),
      uppercase: Boolean(fontMeta.uppercase),
      bgType: 'solid',
      bgStart: bg,
      bgEnd: bg,
      borderColor: null,
      textColor: ink,
      highlightColor: ink,
      strokeColor: null,
      glowColor: null,
    };
  }

  if (style === 'coral-sunset') {
    const start = customHex || '#FF5E7E';
    const end = customHex ? mixWithWarmPartner(customHex) : '#FF9966';
    const ink = contrastInkForBg(start);
    return {
      style,
      resolvedFontKey,
      fontFamily: fontMeta.cssFamily,
      fontWeight: fontMeta.weight,
      italic: Boolean(fontMeta.italic),
      uppercase: Boolean(fontMeta.uppercase),
      bgType: 'gradient',
      bgStart: start,
      bgEnd: end,
      borderColor: 'rgba(255, 255, 255, 0.22)',
      textColor: ink,
      highlightColor: ink,
      strokeColor: null,
      glowColor: 'rgba(255, 94, 126, 0.35)',
    };
  }

  if (style === 'luxury-serif') {
    const gold = customHex || '#FDE68A';
    return {
      style,
      resolvedFontKey,
      fontFamily: fontMeta.cssFamily,
      fontWeight: fontMeta.weight,
      italic: resolvedFontKey === 'playfair' ? true : Boolean(fontMeta.italic),
      uppercase: Boolean(fontMeta.uppercase),
      bgType: 'glass',
      bgStart: 'rgba(12, 10, 8, 0.56)',
      bgEnd: 'rgba(12, 10, 8, 0.56)',
      borderColor: 'rgba(253, 230, 138, 0.28)',
      textColor: '#FFFDF7',
      highlightColor: gold,
      strokeColor: 'rgba(0, 0, 0, 0.72)',
      glowColor: 'rgba(253, 230, 138, 0.32)',
    };
  }

  if (style === 'cyan-glow') {
    const neon = customHex || '#38BDF8';
    return {
      style,
      resolvedFontKey,
      fontFamily: fontMeta.cssFamily,
      fontWeight: fontMeta.weight,
      italic: Boolean(fontMeta.italic),
      uppercase: resolvedFontKey === 'anton' ? true : Boolean(fontMeta.uppercase),
      bgType: 'none',
      bgStart: 'transparent',
      bgEnd: 'transparent',
      borderColor: null,
      textColor: '#FFFFFF',
      highlightColor: neon,
      strokeColor: 'rgba(5, 8, 16, 0.96)',
      glowColor: neon,
    };
  }

  if (style === 'clean-shadow') {
    const main = customHex || '#FFFFFF';
    return {
      style,
      resolvedFontKey,
      fontFamily: fontMeta.cssFamily,
      fontWeight: fontMeta.weight,
      italic: Boolean(fontMeta.italic),
      uppercase: Boolean(fontMeta.uppercase),
      bgType: 'none',
      bgStart: 'transparent',
      bgEnd: 'transparent',
      borderColor: null,
      textColor: main,
      highlightColor: main,
      strokeColor: 'rgba(0, 0, 0, 0.94)',
      glowColor: 'rgba(0, 0, 0, 0.9)',
    };
  }

  // bold-pill (Glass Pop with accent keyword highlight)
  const accent = customHex || '#C8FF2E';
  return {
    style,
    resolvedFontKey,
    fontFamily: fontMeta.cssFamily,
    fontWeight: fontMeta.weight,
    italic: Boolean(fontMeta.italic),
    uppercase: Boolean(fontMeta.uppercase),
    bgType: 'glass',
    bgStart: 'rgba(7, 7, 11, 0.80)',
    bgEnd: 'rgba(7, 7, 11, 0.80)',
    borderColor: 'rgba(255, 255, 255, 0.18)',
    textColor: '#FFFFFF',
    highlightColor: accent,
    strokeColor: null,
    glowColor: null,
  };
}

export function getAutoNextTrendingPreset(currentStyle: SubtitleStyle): SubtitleAppearance {
  const idx = SUBTITLE_PRESETS.findIndex((p) => p.key === currentStyle);
  const next = SUBTITLE_PRESETS[(idx + 1) % SUBTITLE_PRESETS.length];
  return {
    style: next.key,
    font: 'auto',
    accentColor: 'auto',
  };
}

/**
 * Returns the index of the currently spoken word inside a cue using character-length weighting
 * so longer words naturally hold the highlight longer than tiny filler words.
 */
export function getWeightedActiveWordIndex(words: string[], cueProgress: number): number {
  if (words.length <= 1) return words.length === 1 ? 0 : -1;
  const p = Math.max(0, Math.min(0.9999, cueProgress));
  const weights = words.map((w) => Math.max(2.5, w.length + 1.5));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const target = p * total;
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i];
    if (target < acc) return i;
  }
  return words.length - 1;
}

/**
 * Splits a caption string into base + punchy trailing emphasis words for two-tone Reels styling.
 */
export function splitCaptionHighlight(text: string): { lead: string; accent: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return { lead: text.trim(), accent: '' };
  const take = words.length >= 5 ? 2 : 1;
  return {
    lead: words.slice(0, words.length - take).join(' '),
    accent: words.slice(words.length - take).join(' '),
  };
}

export function splitCaptionForLiveWord(
  text: string,
  cueProgress?: number,
): { before: string; active: string; after: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { before: '', active: '', after: '' };
  if (cueProgress !== undefined && Number.isFinite(cueProgress) && words.length >= 2) {
    const idx = getWeightedActiveWordIndex(words, cueProgress);
    return {
      before: words.slice(0, idx).join(' '),
      active: words[idx] || '',
      after: words.slice(idx + 1).join(' '),
    };
  }
  const tail = splitCaptionHighlight(text);
  return {
    before: tail.lead,
    active: tail.accent,
    after: '',
  };
}

export function buildDomPreviewStyle(visuals: ResolvedSubtitleVisuals): CSSProperties {
  const background =
    visuals.bgType === 'gradient'
      ? `linear-gradient(135deg, ${visuals.bgStart}, ${visuals.bgEnd})`
      : visuals.bgType === 'solid' || visuals.bgType === 'glass'
        ? visuals.bgStart
        : 'transparent';

  const textShadow =
    visuals.bgType === 'none'
      ? visuals.glowColor && visuals.glowColor.startsWith('#')
        ? `0 2px 6px rgba(0,0,0,0.95), 0 0 12px ${visuals.glowColor}`
        : '0 2px 5px rgba(0,0,0,0.96), 0 0 2px rgba(0,0,0,0.98)'
      : visuals.glowColor
        ? `0 1px 3px rgba(0,0,0,0.5)`
        : undefined;

  return {
    fontFamily: visuals.fontFamily,
    fontWeight: visuals.fontWeight,
    fontStyle: visuals.italic ? 'italic' : 'normal',
    textTransform: visuals.uppercase ? 'uppercase' : 'none',
    letterSpacing: visuals.uppercase ? '0.03em' : undefined,
    background,
    color: visuals.textColor,
    border: visuals.borderColor ? `1px solid ${visuals.borderColor}` : 'none',
    textShadow,
  };
}
