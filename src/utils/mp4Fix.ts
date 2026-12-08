/**
 * Patches broken/zeroed MP4 `moov` duration metadata (`mvhd`, `mehd`, `tkhd`, `mdhd`)
 * on chunked Chrome MediaRecorder `video/mp4` outputs using ONLY the first chunk (~1-10 MB),
 * keeping RAM usage minimal while ensuring Instagram & native Android players read full duration.
 */

function readUint32(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

function readAscii(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function readUint64AsNumber(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 0x100000000 + lo;
}

function writeUint64FromNumber(view: DataView, offset: number, val: number): void {
  const safe = Math.max(0, Math.round(val));
  const hi = Math.floor(safe / 0x100000000);
  const lo = safe >>> 0;
  view.setUint32(offset, hi, false);
  view.setUint32(offset + 4, lo, false);
}

function getBoxBounds(
  view: DataView,
  offset: number,
  end: number,
): { size: number; headerSize: number; type: string; boxEnd: number } | null {
  if (offset + 8 > end) return null;
  let size = readUint32(view, offset);
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const type = readAscii(bytes, offset + 4);
  let headerSize = 8;

  if (size === 1) {
    if (offset + 16 > end) return null;
    size = readUint64AsNumber(view, offset + 8);
    headerSize = 16;
  } else if (size === 0) {
    size = end - offset;
  }

  if (size < headerSize || offset + size > end) return null;
  return { size, headerSize, type, boxEnd: offset + size };
}

function shouldPatchDuration(existingTicks: number, timescale: number, targetSec: number): boolean {
  if (!Number.isFinite(targetSec) || targetSec <= 0.5 || timescale <= 0) return false;
  if (existingTicks <= 0 || existingTicks === 0xffffffff) return true;
  const existingSec = existingTicks / timescale;
  return existingSec < targetSec * 0.75;
}

function patchTrak(view: DataView, start: number, end: number, targetSec: number, movieTimescale: number): boolean {
  let changed = false;
  let pos = start;
  while (pos + 8 <= end) {
    const box = getBoxBounds(view, pos, end);
    if (!box) break;

    if (box.type === 'tkhd') {
      const p = pos + box.headerSize;
      if (p + 4 <= box.boxEnd && movieTimescale > 0) {
        const version = view.getUint8(p);
        if (version === 0 && p + 24 <= box.boxEnd) {
          const cur = readUint32(view, p + 20);
          if (shouldPatchDuration(cur, movieTimescale, targetSec)) {
            view.setUint32(p + 20, Math.min(0xffffffff, Math.round(targetSec * movieTimescale)), false);
            changed = true;
          }
        } else if (version === 1 && p + 36 <= box.boxEnd) {
          const cur = readUint64AsNumber(view, p + 28);
          if (shouldPatchDuration(cur, movieTimescale, targetSec)) {
            writeUint64FromNumber(view, p + 28, targetSec * movieTimescale);
            changed = true;
          }
        }
      }
    } else if (box.type === 'mdia') {
      let mPos = pos + box.headerSize;
      while (mPos + 8 <= box.boxEnd) {
        const mBox = getBoxBounds(view, mPos, box.boxEnd);
        if (!mBox) break;
        if (mBox.type === 'mdhd') {
          const p = mPos + mBox.headerSize;
          if (p + 4 <= mBox.boxEnd) {
            const version = view.getUint8(p);
            if (version === 0 && p + 20 <= mBox.boxEnd) {
              const timescale = readUint32(view, p + 12);
              const cur = readUint32(view, p + 16);
              if (shouldPatchDuration(cur, timescale, targetSec)) {
                view.setUint32(p + 16, Math.min(0xffffffff, Math.round(targetSec * timescale)), false);
                changed = true;
              }
            } else if (version === 1 && p + 32 <= mBox.boxEnd) {
              const timescale = readUint32(view, p + 20);
              const cur = readUint64AsNumber(view, p + 24);
              if (shouldPatchDuration(cur, timescale, targetSec)) {
                writeUint64FromNumber(view, p + 24, targetSec * timescale);
                changed = true;
              }
            }
          }
        }
        mPos = mBox.boxEnd;
      }
    }

    pos = box.boxEnd;
  }
  return changed;
}

function patchMvex(view: DataView, start: number, end: number, targetSec: number, movieTimescale: number): boolean {
  if (movieTimescale <= 0) return false;
  let changed = false;
  let pos = start;
  while (pos + 8 <= end) {
    const box = getBoxBounds(view, pos, end);
    if (!box) break;
    if (box.type === 'mehd') {
      const p = pos + box.headerSize;
      if (p + 4 <= box.boxEnd) {
        const version = view.getUint8(p);
        if (version === 0 && p + 8 <= box.boxEnd) {
          const cur = readUint32(view, p + 4);
          if (shouldPatchDuration(cur, movieTimescale, targetSec)) {
            view.setUint32(p + 4, Math.min(0xffffffff, Math.round(targetSec * movieTimescale)), false);
            changed = true;
          }
        } else if (version === 1 && p + 12 <= box.boxEnd) {
          const cur = readUint64AsNumber(view, p + 4);
          if (shouldPatchDuration(cur, movieTimescale, targetSec)) {
            writeUint64FromNumber(view, p + 4, targetSec * movieTimescale);
            changed = true;
          }
        }
      }
    }
    pos = box.boxEnd;
  }
  return changed;
}

export async function repairMp4FirstChunkDuration(
  firstChunk: Blob,
  durationSec: number,
  mimeType: string,
): Promise<Blob> {
  if (!mimeType.includes('mp4') || !Number.isFinite(durationSec) || durationSec <= 0.5) {
    return firstChunk;
  }
  if (firstChunk.size > 64 * 1024 * 1024 || firstChunk.size < 32) {
    return firstChunk;
  }

  try {
    const buf = await firstChunk.arrayBuffer();
    const view = new DataView(buf);
    const totalLen = buf.byteLength;

    let pos = 0;
    let patched = false;

    while (pos + 8 <= totalLen) {
      const box = getBoxBounds(view, pos, totalLen);
      if (!box) break;

      if (box.type === 'moov') {
        let movieTimescale = 1000;
        let childPos = pos + box.headerSize;

        while (childPos + 8 <= box.boxEnd) {
          const cBox = getBoxBounds(view, childPos, box.boxEnd);
          if (!cBox) break;
          if (cBox.type === 'mvhd') {
            const p = childPos + cBox.headerSize;
            if (p + 4 <= cBox.boxEnd) {
              const version = view.getUint8(p);
              if (version === 0 && p + 20 <= cBox.boxEnd) {
                movieTimescale = readUint32(view, p + 12) || 1000;
                const cur = readUint32(view, p + 16);
                if (shouldPatchDuration(cur, movieTimescale, durationSec)) {
                  view.setUint32(p + 16, Math.min(0xffffffff, Math.round(durationSec * movieTimescale)), false);
                  patched = true;
                }
              } else if (version === 1 && p + 32 <= cBox.boxEnd) {
                movieTimescale = readUint32(view, p + 20) || 1000;
                const cur = readUint64AsNumber(view, p + 24);
                if (shouldPatchDuration(cur, movieTimescale, durationSec)) {
                  writeUint64FromNumber(view, p + 24, durationSec * movieTimescale);
                  patched = true;
                }
              }
            }
          }
          childPos = cBox.boxEnd;
        }

        childPos = pos + box.headerSize;
        while (childPos + 8 <= box.boxEnd) {
          const cBox = getBoxBounds(view, childPos, box.boxEnd);
          if (!cBox) break;
          if (cBox.type === 'trak') {
            if (patchTrak(view, childPos + cBox.headerSize, cBox.boxEnd, durationSec, movieTimescale)) {
              patched = true;
            }
          } else if (cBox.type === 'mvex') {
            if (patchMvex(view, childPos + cBox.headerSize, cBox.boxEnd, durationSec, movieTimescale)) {
              patched = true;
            }
          }
          childPos = cBox.boxEnd;
        }
        break;
      }

      if (box.type === 'moof' || box.type === 'mdat') {
        break;
      }
      pos = box.boxEnd;
    }

    return patched ? new Blob([buf], { type: firstChunk.type || mimeType }) : firstChunk;
  } catch {
    return firstChunk;
  }
}
