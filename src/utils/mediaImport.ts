import type { AspectKey, AudioMixTrack, ImportedPhoto, RecordedClip } from '../types/studio';

function inferAspectKey(width: number, height: number): AspectKey {
  if (!width || !height) return '9:16';
  const ratio = width / height;
  const candidates: Array<{ key: AspectKey; ratio: number }> = [
    { key: '9:16', ratio: 9 / 16 },
    { key: '4:5', ratio: 4 / 5 },
    { key: '1:1', ratio: 1 },
    { key: '16:9', ratio: 16 / 9 },
  ];
  let best = candidates[0];
  let bestDiff = Math.abs(ratio - best.ratio);
  for (let i = 1; i < candidates.length; i++) {
    const diff = Math.abs(ratio - candidates[i].ratio);
    if (diff < bestDiff) {
      best = candidates[i];
      bestDiff = diff;
    }
  }
  return best.key;
}

export function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  return /\.(mp4|mov|webm|m4v|mkv|3gp|avi)$/i.test(file.name);
}

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i.test(file.name);
}

export async function importExternalVideoFile(file: File): Promise<RecordedClip> {
  const url = URL.createObjectURL(file);
  const vid = document.createElement('video');
  vid.preload = 'metadata';
  vid.playsInline = true;
  vid.muted = true;
  vid.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Timed out reading video metadata.')), 15_000);
      vid.onloadedmetadata = () => {
        clearTimeout(timer);
        resolve();
      };
      vid.onerror = () => {
        clearTimeout(timer);
        reject(new Error('Could not open this video format in browser.'));
      };
    });

    const width = Math.max(2, vid.videoWidth || 1080);
    const height = Math.max(2, vid.videoHeight || 1920);
    const duration =
      Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 1;

    // Seek slightly forward to grab a crisp poster frame
    let thumb = '';
    try {
      const targetSeek = Math.min(Math.max(0.05, duration * 0.1), 0.6);
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 1500);
        vid.onseeked = () => {
          clearTimeout(timer);
          resolve();
        };
        vid.currentTime = targetSeek;
      });
      const tw = 360;
      const th = Math.max(2, Math.round((tw * height) / width));
      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.drawImage(vid, 0, 0, tw, th);
        thumb = c.toDataURL('image/jpeg', 0.72);
      }
    } catch {
      thumb = '';
    }

    const mime = file.type || (file.name.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4');
    const isMp4 = mime.includes('mp4') || mime.includes('quicktime') || /\.(mp4|mov|m4v)$/i.test(file.name);

    return {
      id: `import-vid-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name || `imported_${Date.now()}.mp4`,
      mime,
      size: file.size,
      date: Date.now(),
      duration,
      width,
      height,
      fps: 30,
      aspect: inferAspectKey(width, height),
      presetLabel: 'Imported Video',
      isMp4,
      thumb,
      blob: file,
    };
  } finally {
    try {
      vid.removeAttribute('src');
      vid.load();
    } catch {
      // noop
    }
    URL.revokeObjectURL(url);
  }
}

export async function importExternalImageFile(file: File): Promise<ImportedPhoto> {
  const previewUrl = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => {
        const isHeic =
          /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(file.name);
        reject(
          new Error(
            isHeic
              ? 'HEIC/HEIF photo is not supported directly in this browser — export as JPG/PNG from your phone gallery and try again.'
              : 'Could not load this image file.',
          ),
        );
      };
      img.src = previewUrl;
    });
    const width = Math.max(2, img.naturalWidth || 1080);
    const height = Math.max(2, img.naturalHeight || 1920);
    return {
      id: `import-img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name || `photo_${Date.now()}.jpg`,
      mime: file.type || 'image/jpeg',
      size: file.size,
      width,
      height,
      aspect: inferAspectKey(width, height),
      blob: file,
      previewUrl,
    };
  } catch (err) {
    URL.revokeObjectURL(previewUrl);
    throw err;
  }
}

export async function compressImageToJpegBase64(
  blob: Blob,
): Promise<{ base64: string; mimeType: string }> {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not decode image for AI captioning.'));
      img.src = url;
    });
    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(16, Math.round((img.naturalWidth || 720) * scale));
    const h = Math.max(16, Math.round((img.naturalHeight || 1280) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.split(',')[1] || '';
    return { base64, mimeType: 'image/jpeg' };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function probeAudioDuration(blob: Blob): Promise<number | undefined> {
  const url = URL.createObjectURL(blob);
  const audio = document.createElement('audio');
  audio.preload = 'metadata';
  audio.src = url;
  try {
    const dur = await new Promise<number | undefined>((resolve) => {
      const t = window.setTimeout(() => resolve(undefined), 4000);
      audio.onloadedmetadata = () => {
        clearTimeout(t);
        resolve(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : undefined);
      };
      audio.onerror = () => {
        clearTimeout(t);
        resolve(undefined);
      };
    });
    return dur;
  } finally {
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function encodeStereoWav(left: Float32Array, right: Float32Array, sampleRate: number): Blob {
  const len = Math.min(left.length, right.length);
  const bytesPerSample = 2;
  const numChannels = 2;
  const dataBytes = len * numChannels * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < len; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(pos, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    pos += 2;
    view.setInt16(pos, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    pos += 2;
  }

  return new Blob([buf], { type: 'audio/wav' });
}

export type StudioBgmPreset = 'chill' | 'upbeat' | 'cinematic' | 'aesthetic' | 'hype' | 'acoustic';

/**
 * Generates a clean, loopable royalty-free background music bed on-device (works 100% offline).
 */
export async function createStudioBgmLoop(preset: StudioBgmPreset): Promise<AudioMixTrack> {
  const sampleRate = 44100;
  const durationSec = preset === 'upbeat' || preset === 'hype' ? 4 : 6;
  const length = sampleRate * durationSec;
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  const chords =
    preset === 'chill'
      ? [
          [220.0, 261.63, 329.63, 392.0], // Am7
          [174.61, 220.0, 261.63, 329.63], // Fmaj7
          [196.0, 246.94, 293.66, 392.0], // G6
        ]
      : preset === 'upbeat'
        ? [
            [261.63, 329.63, 392.0], // C
            [196.0, 246.94, 293.66], // G
            [220.0, 261.63, 329.63], // Am
            [174.61, 220.0, 261.63], // F
          ]
        : preset === 'aesthetic'
          ? [
              [246.94, 293.66, 369.99, 440.0], // Bm7
              [220.0, 277.18, 329.63, 440.0], // A
              [185.0, 220.0, 277.18, 369.99], // F#m
            ]
          : preset === 'hype'
            ? [
                [130.81, 155.56, 196.0], // C power
                [174.61, 207.65, 261.63], // F power
                [220.0, 261.63, 329.63], // Am power
                [196.0, 233.08, 293.66], // G power
              ]
            : preset === 'acoustic'
              ? [
                  [196.0, 246.94, 293.66, 392.0], // G
                  [164.81, 220.0, 246.94, 329.63], // Em
                  [130.81, 164.81, 196.0, 261.63], // C
                  [146.83, 185.0, 220.0, 293.66], // D
                ]
              : [
                  [146.83, 220.0, 293.66, 349.23], // Dm
                  [130.81, 196.0, 261.63, 329.63], // C
                  [116.54, 174.61, 233.08, 293.66], // Bb
                ];

  const chordLen = durationSec / chords.length;
  const beatInterval = preset === 'upbeat' || preset === 'hype' ? 0.35 : 0.75;

  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const chordIdx = Math.min(chords.length - 1, Math.floor(t / chordLen));
    const localT = t - chordIdx * chordLen;
    const env =
      Math.min(1, localT / 0.12) * Math.min(1, Math.max(0, (chordLen - localT) / 0.18));

    let pad = 0;
    const notes = chords[chordIdx];
    for (let n = 0; n < notes.length; n++) {
      const f = notes[n];
      pad += Math.sin(2 * Math.PI * f * t + n * 0.4) * 0.16;
      if (preset === 'cinematic' || preset === 'aesthetic') {
        pad += Math.sin(2 * Math.PI * (f * 0.5) * t) * 0.08;
      }
    }

    let groove = 0;
    if (preset !== 'cinematic') {
      const beatPhase = t % beatInterval;
      const kickEnv = Math.exp(-beatPhase * (preset === 'hype' ? 24 : preset === 'upbeat' ? 18 : 12));
      const kickFreq = preset === 'hype' ? 65 : 52;
      groove += Math.sin(2 * Math.PI * kickFreq * beatPhase) * kickEnv * (preset === 'hype' ? 0.35 : 0.22);
    }

    const loopFade = Math.min(1, t / 0.05) * Math.min(1, (durationSec - t) / 0.05);
    const val = (pad * (0.6 + 0.4 * env) + groove) * 0.55 * loopFade;
    const widthSpread = Math.sin(2 * Math.PI * 0.25 * t) * 0.04;
    left[i] = val * (1 + widthSpread);
    right[i] = val * (1 - widthSpread);
  }

  const label =
    preset === 'chill'
      ? 'Lo-Fi Chill BGM'
      : preset === 'upbeat'
        ? 'Upbeat Reel BGM'
        : preset === 'aesthetic'
          ? 'Aesthetic Vlog BGM'
          : preset === 'hype'
            ? 'Hype Electronic BGM'
            : preset === 'acoustic'
              ? 'Acoustic Guitar BGM'
              : 'Cinema Pad BGM';

  return {
    id: `bgm-${preset}-${Date.now()}`,
    name: label,
    blob: encodeStereoWav(left, right, sampleRate),
    durationSec,
    volume: 0.25,
  };
}
