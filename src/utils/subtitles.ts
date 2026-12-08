import type { SubtitleCue, SubtitleStyle } from '../types/studio';

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n: number): string {
  return String(Math.floor(n)).padStart(3, '0');
}

export function formatSrtTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  if (ms >= 1000) {
    return formatSrtTimestamp(Math.floor(safe) + 1);
  }
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(ms)}`;
}

export function cuesToSrt(cues: SubtitleCue[]): string {
  return cues
    .map((cue, idx) => {
      const start = formatSrtTimestamp(cue.startSec);
      const end = formatSrtTimestamp(Math.max(cue.startSec + 0.35, cue.endSec));
      return `${idx + 1}\n${start} --> ${end}\n${cue.text.trim()}`;
    })
    .join('\n\n');
}

export function parseTimecodeToSec(raw: string): number | null {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((p) => !Number.isFinite(p) || p < 0)) return null;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 1) {
    return parts[0];
  }
  return null;
}

export function parseTimestampedTranscriptToCues(
  rawText: string,
  maxDurationSec = 30,
  offsetSec = 0,
): SubtitleCue[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const cues: SubtitleCue[] = [];
  const bracketedRe =
    /^\[?\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*(?:-|–|->|-->)\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*\]?\s*[:\-]?\s*(.+)$/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(bracketedRe);
    if (match) {
      const s = parseTimecodeToSec(match[1]);
      const e = parseTimecodeToSec(match[2]);
      const text = match[3].trim();
      if (s !== null && e !== null && text) {
        const clampedStart = Math.max(0, s) + offsetSec;
        const clampedEnd = Math.max(clampedStart + 0.4, e + offsetSec);
        cues.push({
          id: cues.length + 1,
          startSec: clampedStart,
          endSec: clampedEnd,
          text,
        });
      }
      continue;
    }

    // Standard SRT timestamp line followed by text line
    const srtMatch = line.match(
      /^(\d{2}:\d{2}:\d{2}[.,]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[.,]\d{3})$/,
    );
    if (srtMatch) {
      const s = parseTimecodeToSec(srtMatch[1]);
      const e = parseTimecodeToSec(srtMatch[2]);
      const textLines: string[] = [];
      while (i + 1 < lines.length && !/^\d+$/.test(lines[i + 1]) && !lines[i + 1].includes('-->')) {
        i += 1;
        textLines.push(lines[i]);
      }
      const joined = textLines.join(' ').trim();
      if (s !== null && e !== null && joined) {
        const clampedStart = Math.max(0, s) + offsetSec;
        const clampedEnd = Math.max(clampedStart + 0.4, e + offsetSec);
        cues.push({
          id: cues.length + 1,
          startSec: clampedStart,
          endSec: clampedEnd,
          text: joined,
        });
      }
    }
  }

  if (cues.length > 0) {
    return cues;
  }

  // Fallback if transcript returned plain prose without timestamps
  const cleaned = rawText
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const sentences = cleaned
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const s of sentences) {
    const words = s.split(' ');
    for (let i = 0; i < words.length; i += 8) {
      const part = words.slice(i, i + 8).join(' ').trim();
      if (part) chunks.push(part);
    }
  }
  if (!chunks.length) return [];

  const span = Math.max(2, maxDurationSec);
  const sliceSec = span / chunks.length;
  return chunks.map((text, idx) => ({
    id: idx + 1,
    startSec: offsetSec + idx * sliceSec,
    endSec: offsetSec + (idx + 1) * sliceSec,
    text,
  }));
}

function encodeMono16Wav(samples: Float32Array, sampleRate: number): Blob {
  const bytesPerSample = 2;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(pos, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    pos += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(new Error('Could not encode audio payload'));
    reader.readAsDataURL(blob);
  });
}

export interface ExtractedWavChunk {
  audioBase64: string;
  offsetSec: number;
  durationSec: number;
}

function getMaxBrowserDecodeBytes(): number {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);
  if (!isMobile || (typeof mem === 'number' && mem >= 6)) {
    return 750 * 1024 * 1024;
  }
  if (typeof mem === 'number' && mem >= 4) {
    return 450 * 1024 * 1024;
  }
  return 200 * 1024 * 1024;
}

/**
 * Decodes audio track from a recorded MP4/WebM/audio clip, resamples to 16kHz mono PCM WAV,
 * and splits into compact <= 2.5-minute chunks so even long recordings fit server limits.
 */
export async function extractCompactWavChunks(
  mediaBlob: Blob,
  chunkDurationSec = 150,
): Promise<{ chunks: ExtractedWavChunk[]; totalDurationSec: number }> {
  const maxDecodeBytes = getMaxBrowserDecodeBytes();
  if (mediaBlob.size > maxDecodeBytes) {
    const limitMb = Math.round(maxDecodeBytes / (1024 * 1024));
    throw new Error(
      `Clip is ${Math.round(mediaBlob.size / (1024 * 1024))} MB (device decode limit ${limitMb} MB) — enable Live Captions (CC) while shooting extra-long takes for instant .srt subtitles.`,
    );
  }

  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    throw new Error('Audio decoding is not supported in this browser.');
  }

  const decodeCtx = new Ctx();
  try {
    let rawBuf: ArrayBuffer | null = await mediaBlob.arrayBuffer();
    const decoded = await decodeCtx.decodeAudioData(rawBuf);
    rawBuf = null;
    const totalDurationSec = decoded.duration;
    if (!decoded.numberOfChannels || totalDurationSec < 0.2) {
      throw new Error('No spoken audio track detected in this video.');
    }

    const targetRate = 16000;
    const targetLen = Math.max(1, Math.ceil(totalDurationSec * targetRate));
    const offline = new OfflineAudioContext(1, targetLen, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const mono = rendered.getChannelData(0);

    // Quick peak check so silent video doesn't waste an AI call
    let peak = 0;
    for (let i = 0; i < mono.length; i += 64) {
      const v = Math.abs(mono[i]);
      if (v > peak) peak = v;
    }
    if (peak < 0.001) {
      throw new Error('This recording is silent — unmute mic or speak closer before generating captions.');
    }

    const samplesPerChunk = targetRate * chunkDurationSec;
    const chunks: ExtractedWavChunk[] = [];
    for (let start = 0; start < mono.length; start += samplesPerChunk) {
      const end = Math.min(mono.length, start + samplesPerChunk);
      const slice = mono.subarray(start, end);
      const wavBlob = encodeMono16Wav(slice, targetRate);
      const audioBase64 = await blobToBase64(wavBlob);
      chunks.push({
        audioBase64,
        offsetSec: start / targetRate,
        durationSec: (end - start) / targetRate,
      });
    }

    return { chunks, totalDurationSec };
  } finally {
    decodeCtx.close().catch(() => {});
  }
}

function wrapCaptionLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];

  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) {
        // Append remaining words or trim cleanly from front if too long
        break;
      }
    }
  }
  if (current) lines.push(current);

  if (lines.length > maxLines) {
    return lines.slice(lines.length - maxLines);
  }
  return lines;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Draws crisp, upright Reels-friendly captions cleanly above Instagram's bottom caption safe-zone.
 * Called AFTER ctx.restore() so selfie mirroring never flips subtitle text backwards.
 */
export function drawSubtitleOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  rawText: string,
  style: SubtitleStyle,
) {
  const clean = rawText.trim();
  if (!clean) return;

  // Show the trailing ~90 characters so long speech stays punchy & readable
  const display = clean.length > 92 ? `…${clean.slice(clean.length - 90).trimStart()}` : clean;

  const baseDim = Math.min(width, height);
  const fontSize = Math.max(22, Math.round(baseDim * 0.044));
  const lineHeight = Math.round(fontSize * 1.28);
  const maxBoxWidth = Math.round(width * 0.84);

  ctx.save();
  ctx.font = `800 ${fontSize}px "Plus Jakarta Sans", "Inter", system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const lines = wrapCaptionLines(ctx, display, maxBoxWidth - fontSize * 1.1, 2);
  if (!lines.length) {
    ctx.restore();
    return;
  }

  let widest = 0;
  for (const line of lines) {
    const w = ctx.measureText(line).width;
    if (w > widest) widest = w;
  }

  const padX = Math.round(fontSize * 0.65);
  const padY = Math.round(fontSize * 0.36);
  const boxW = Math.min(maxBoxWidth, Math.ceil(widest + padX * 2));
  const boxH = lines.length * lineHeight + padY * 2;

  // Position safely above Instagram Reels bottom caption HUD (~73% height on 9:16, ~82% on landscape)
  const isPortrait = height > width;
  const centerY = Math.round(height * (isPortrait ? 0.72 : 0.82));
  const boxX = Math.round((width - boxW) / 2);
  const boxY = Math.round(centerY - boxH / 2);

  if (style === 'bold-pill') {
    ctx.fillStyle = 'rgba(7, 7, 11, 0.78)';
    drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, Math.round(fontSize * 0.45));
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = Math.max(1.5, Math.round(fontSize * 0.05));
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
  } else if (style === 'lime-pop') {
    ctx.fillStyle = '#c8ff2e';
    drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, Math.round(fontSize * 0.42));
    ctx.fill();
    ctx.fillStyle = '#070709';
  } else {
    // clean-shadow: crisp outline + deep shadow, zero pill background
    ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
    ctx.shadowBlur = Math.round(fontSize * 0.28);
    ctx.shadowOffsetY = Math.round(fontSize * 0.08);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
    ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.18));
    ctx.lineJoin = 'round';
    ctx.fillStyle = '#ffffff';
  }

  for (let i = 0; i < lines.length; i++) {
    const y = boxY + padY + lineHeight * (i + 0.5);
    if (style === 'clean-shadow') {
      ctx.strokeText(lines[i], width / 2, y);
    }
    ctx.fillText(lines[i], width / 2, y);
  }

  ctx.restore();
}
