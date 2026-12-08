export const MAX_VOICEOVER_MINUTES = 60;
export const MAX_TTS_CHARS = 70_000;
export const DEFAULT_TTS_CHUNK_CHARS = 1550;

export interface WavFormatInfo {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
}

const DEFAULT_WAV_FORMAT: WavFormatInfo = {
  sampleRate: 24000,
  numChannels: 1,
  bitsPerSample: 16,
};

/**
 * Splits a long transcript (up to 16+ minutes / 32k chars) into natural,
 * sentence-aligned segments so each Gemini TTS request stays fast and reliable.
 */
export function splitScriptIntoTtsChunks(
  rawText: string,
  maxChars = DEFAULT_TTS_CHUNK_CHARS,
): string[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const units: string[] = [];
  for (const para of paragraphs) {
    if (para.length <= maxChars) {
      units.push(para);
      continue;
    }
    // Split on English/Hindi sentence endings (. ! ? । ॥) or line breaks
    const sentences = para.split(/(?<=[.!?।॥\n])\s+/);
    for (const s of sentences) {
      const clean = s.trim();
      if (!clean) continue;
      if (clean.length <= maxChars) {
        units.push(clean);
      } else {
        // Fallback: split oversized sentences by clauses, then words
        const clauses = clean.split(/(?<=[,;:\u2014])\s+/);
        for (const c of clauses) {
          const part = c.trim();
          if (!part) continue;
          if (part.length <= maxChars) {
            units.push(part);
          } else {
            const words = part.split(/\s+/);
            let cur = '';
            for (const w of words) {
              if (!cur) {
                cur = w.slice(0, maxChars);
              } else if (cur.length + 1 + w.length <= maxChars) {
                cur += ` ${w}`;
              } else {
                units.push(cur);
                cur = w.slice(0, maxChars);
              }
            }
            if (cur) units.push(cur);
          }
        }
      }
    }
  }

  const chunks: string[] = [];
  let bucket = '';
  for (const unit of units) {
    if (!bucket) {
      bucket = unit;
    } else if (bucket.length + 2 + unit.length <= maxChars) {
      bucket += `\n\n${unit}`;
    } else {
      chunks.push(bucket);
      bucket = unit;
    }
  }
  if (bucket) chunks.push(bucket);

  return chunks;
}

/**
 * Extracts raw PCM bytes and audio format metadata from a RIFF/WAVE payload.
 * Walks RIFF subchunks cleanly so extra metadata chunks never corrupt audio.
 */
export function extractPcmFromWav(buffer: ArrayBuffer): {
  pcm: Uint8Array;
  format: WavFormatInfo;
} {
  if (buffer.byteLength < 44) {
    return { pcm: new Uint8Array(buffer), format: DEFAULT_WAV_FORMAT };
  }

  const view = new DataView(buffer);
  const riffTag =
    String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  const waveTag =
    String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));

  if (riffTag !== 'RIFF' || waveTag !== 'WAVE') {
    // Already raw L16 PCM fallback
    return { pcm: new Uint8Array(buffer), format: DEFAULT_WAV_FORMAT };
  }

  let format: WavFormatInfo = { ...DEFAULT_WAV_FORMAT };
  let offset = 12;

  while (offset + 8 <= buffer.byteLength) {
    const id = String.fromCharCode(
      view.getUint8(offset),
      view.getUint8(offset + 1),
      view.getUint8(offset + 2),
      view.getUint8(offset + 3),
    );
    const size = view.getUint32(offset + 4, true);
    const bodyStart = offset + 8;

    if (id === 'fmt ' && bodyStart + 16 <= buffer.byteLength) {
      format = {
        numChannels: view.getUint16(bodyStart + 2, true) || 1,
        sampleRate: view.getUint32(bodyStart + 4, true) || 24000,
        bitsPerSample: view.getUint16(bodyStart + 14, true) || 16,
      };
    } else if (id === 'data') {
      const safeSize = Math.min(size, buffer.byteLength - bodyStart);
      return {
        pcm: new Uint8Array(buffer, bodyStart, Math.max(0, safeSize)),
        format,
      };
    }

    // Subchunks are padded to even byte boundaries
    offset = bodyStart + size + (size % 2);
  }

  return {
    pcm: new Uint8Array(buffer, 44),
    format,
  };
}

/**
 * Builds a single continuous WAV Blob from multiple PCM chunks without
 * allocating a giant contiguous buffer in JS heap (safe for 1GB RAM Android).
 */
export function buildWavBlobFromPcmChunks(
  pcmChunks: Uint8Array[],
  format: WavFormatInfo = DEFAULT_WAV_FORMAT,
): { blob: Blob; durationSec: number } {
  const totalBytes = pcmChunks.reduce((acc, chunk) => acc + chunk.byteLength, 0);
  const blockAlign = format.numChannels * (format.bitsPerSample / 8);
  const byteRate = format.sampleRate * blockAlign;

  const header = new ArrayBuffer(44);
  const v = new DataView(header);

  // RIFF chunk descriptor
  v.setUint32(0, 0x52494646, false); // "RIFF"
  v.setUint32(4, 36 + totalBytes, true);
  v.setUint32(8, 0x57415645, false); // "WAVE"

  // fmt subchunk
  v.setUint32(12, 0x666d7420, false); // "fmt "
  v.setUint32(16, 16, true); // PCM header length
  v.setUint16(20, 1, true); // PCM format
  v.setUint16(22, format.numChannels, true);
  v.setUint32(24, format.sampleRate, true);
  v.setUint32(28, byteRate, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, format.bitsPerSample, true);

  // data subchunk
  v.setUint32(36, 0x64617461, false); // "data"
  v.setUint32(40, totalBytes, true);

  const blobParts: BlobPart[] = [new Uint8Array(header)];
  for (const chunk of pcmChunks) {
    // Copy into fresh slice-backed view only if needed for strict BlobPart compatibility
    blobParts.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) as unknown as BlobPart);
  }

  const blob = new Blob(blobParts, { type: 'audio/wav' });
  const durationSec = byteRate > 0 ? totalBytes / byteRate : 0;

  return { blob, durationSec };
}
