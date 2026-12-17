import type {
  AudioMixTrack,
  ImportedPhoto,
  RecordedClip,
  SubtitleAppearance,
  SubtitleCue,
  SubtitleStyle,
} from '../types/studio';
import { getSupportedRecordingMimes } from './hardwareTier';
import { repairMp4FirstChunkDuration } from './mp4Fix';
import { drawSubtitleOverlay, expandLongCuesForReels } from './subtitles';
import { normalizeSubtitleAppearance } from './subtitleThemes';

export interface CaptionExportOptions {
  clip: RecordedClip;
  cues: SubtitleCue[];
  style?: SubtitleStyle;
  appearance?: SubtitleAppearance;
  originalAudioVolume?: number; // 0..1, defaults to 1
  bgmTrack?: AudioMixTrack | null;
  voiceoverTrack?: AudioMixTrack | null;
  onProgress?: (pct: number, currentSec: number, totalSec: number) => void;
  signal?: AbortSignal;
}

function findActiveCue(
  cues: SubtitleCue[],
  sec: number,
): { text: string; progress: number } | null {
  for (let i = cues.length - 1; i >= 0; i--) {
    const c = cues[i];
    if (sec >= c.startSec && sec <= c.endSec) {
      const span = Math.max(0.15, c.endSec - c.startSec);
      const progress = Math.max(0, Math.min(1, (sec - c.startSec) / span));
      return { text: c.text, progress };
    }
  }
  return null;
}

function computeTargetDimensions(rawW: number, rawH: number): { width: number; height: number } {
  const safeW = Math.max(2, Math.round(rawW || 1080));
  const safeH = Math.max(2, Math.round(rawH || 1920));
  const isMobile = /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);
  const maxSide = isMobile ? 1920 : Math.max(safeW, safeH);
  const curMax = Math.max(safeW, safeH);
  if (curMax <= maxSide) {
    return {
      width: safeW % 2 === 0 ? safeW : safeW - 1,
      height: safeH % 2 === 0 ? safeH : safeH - 1,
    };
  }
  const scale = maxSide / curMax;
  const w = Math.max(2, Math.round(safeW * scale));
  const h = Math.max(2, Math.round(safeH * scale));
  return {
    width: w % 2 === 0 ? w : w - 1,
    height: h % 2 === 0 ? h : h - 1,
  };
}

async function decodeOptionalAudioTrack(
  audioCtx: AudioContext | null,
  track: AudioMixTrack | null | undefined,
): Promise<AudioBuffer | null> {
  if (!audioCtx || !track?.blob) return null;
  const ab = await track.blob.arrayBuffer();
  return audioCtx.decodeAudioData(ab);
}

/**
 * Renders an existing raw/imported RecordedClip onto an offscreen canvas with burned-in subtitles
 * and/or mixed BGM + extra voiceover audio tracks, preserving MP4 duration metadata.
 */
export async function exportVideoWithCaptions(options: CaptionExportOptions): Promise<RecordedClip> {
  const {
    clip,
    cues,
    style,
    appearance,
    originalAudioVolume = 1,
    bgmTrack = null,
    voiceoverTrack = null,
    onProgress,
    signal,
  } = options;
  const resolvedAppearance = normalizeSubtitleAppearance(appearance || style);
  const hasAudioExtras = Boolean(bgmTrack || voiceoverTrack || originalAudioVolume < 0.99);

  if (!cues.length && !hasAudioExtras) {
    throw new Error('Generate captions, mute audio, or add BGM/Voiceover first before exporting.');
  }
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video export is unsupported in this browser.');
  }
  if (signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  // Create & resume AudioContext synchronously inside user click before awaiting metadata (Safari/Chrome requirement)
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = Ctx ? new Ctx() : null;
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }

  const vid = document.createElement('video');
  vid.playsInline = true;
  vid.preload = 'auto';
  vid.muted = false;
  vid.crossOrigin = 'anonymous';
  const sourceUrl = URL.createObjectURL(clip.blob);
  vid.src = sourceUrl;

  let canvasStream: MediaStream | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let audioSource: MediaElementAudioSourceNode | null = null;
  let bgmSrcNode: AudioBufferSourceNode | null = null;
  let voSrcNode: AudioBufferSourceNode | null = null;
  let recorder: MediaRecorder | null = null;
  let rafId = 0;
  let vfcId = 0;
  let stopped = false;

  const cleanup = () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    const vWithRvfc = vid as HTMLVideoElement & {
      cancelVideoFrameCallback?: (id: number) => void;
    };
    if (vfcId && vWithRvfc.cancelVideoFrameCallback) {
      try {
        vWithRvfc.cancelVideoFrameCallback(vfcId);
      } catch {
        // noop
      }
    }
    try {
      bgmSrcNode?.stop();
      bgmSrcNode?.disconnect();
    } catch {
      // noop
    }
    try {
      voSrcNode?.stop();
      voSrcNode?.disconnect();
    } catch {
      // noop
    }
    try {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
    } catch {
      // noop
    }
    canvasStream?.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // noop
      }
    });
    audioDest?.stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // noop
      }
    });
    try {
      audioSource?.disconnect();
    } catch {
      // noop
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
    }
    URL.revokeObjectURL(sourceUrl);
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(new DOMException('Export cancelled', 'AbortError'));
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      const onLoaded = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onError = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(new Error('Could not decode video for export.'));
      };

      if (vid.readyState >= 2) {
        onLoaded();
      } else {
        vid.addEventListener('loadeddata', onLoaded, { once: true });
        vid.addEventListener('error', onError, { once: true });
      }
    });

    if (document.fonts?.ready) {
      await Promise.race([
        document.fonts.ready.catch(() => {}),
        new Promise<void>((r) => setTimeout(r, 500)),
      ]);
    }

    const [bgmBuffer, voBuffer] = await Promise.all([
      decodeOptionalAudioTrack(audioCtx, bgmTrack),
      decodeOptionalAudioTrack(audioCtx, voiceoverTrack),
    ]);

    const totalSec =
      Number.isFinite(vid.duration) && vid.duration > 0.2 ? vid.duration : Math.max(0.5, clip.duration);

    const { width, height } = computeTargetDimensions(
      vid.videoWidth || clip.width,
      vid.videoHeight || clip.height,
    );

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      throw new Error('Could not initialize video caption canvas.');
    }

    const fps = Math.min(30, clip.fps || 30);
    canvasStream = canvas.captureStream(fps);
    const outStream = new MediaStream([...canvasStream.getVideoTracks()]);

    if (audioCtx) {
      try {
        audioDest = audioCtx.createMediaStreamDestination();

        audioSource = audioCtx.createMediaElementSource(vid);
        const origGain = audioCtx.createGain();
        origGain.gain.value = Math.max(0, Math.min(1, originalAudioVolume));
        audioSource.connect(origGain);
        origGain.connect(audioDest);

        if (bgmBuffer && bgmTrack) {
          bgmSrcNode = audioCtx.createBufferSource();
          bgmSrcNode.buffer = bgmBuffer;
          bgmSrcNode.loop = true;
          const bgmGain = audioCtx.createGain();
          bgmGain.gain.value = Math.max(0, Math.min(1, bgmTrack.volume));
          bgmSrcNode.connect(bgmGain);
          bgmGain.connect(audioDest);
        }

        if (voBuffer && voiceoverTrack) {
          voSrcNode = audioCtx.createBufferSource();
          voSrcNode.buffer = voBuffer;
          voSrcNode.loop = false;
          const voGain = audioCtx.createGain();
          voGain.gain.value = Math.max(0, Math.min(1, voiceoverTrack.volume));
          voSrcNode.connect(voGain);
          voGain.connect(audioDest);
        }

        for (const at of audioDest.stream.getAudioTracks()) {
          outStream.addTrack(at);
        }
      } catch {
        const capVid = vid as HTMLVideoElement & {
          captureStream?: () => MediaStream;
          mozCaptureStream?: () => MediaStream;
        };
        const fallbackStream = capVid.captureStream?.() || capVid.mozCaptureStream?.();
        if (fallbackStream) {
          for (const at of fallbackStream.getAudioTracks()) {
            outStream.addTrack(at);
          }
        }
      }
    }

    const targetVideoBps = Math.min(16_000_000, Math.max(3_500_000, clip.actualBitrateBps || 10_000_000));
    const mimes = getSupportedRecordingMimes();
    const chunks: Blob[] = [];

    for (const mimeType of [...mimes, '']) {
      try {
        recorder = mimeType
          ? new MediaRecorder(outStream, {
              mimeType,
              videoBitsPerSecond: targetVideoBps,
              audioBitsPerSecond: 128_000,
            })
          : new MediaRecorder(outStream, {
              videoBitsPerSecond: targetVideoBps,
              audioBitsPerSecond: 128_000,
            });
        break;
      } catch {
        recorder = null;
      }
    }
    if (!recorder) {
      recorder = new MediaRecorder(outStream);
    }

    const activeRecorder = recorder;
    activeRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    const playbackCues = expandLongCuesForReels(cues);
    const drawFrame = () => {
      if (stopped) return;
      ctx.drawImage(vid, 0, 0, width, height);
      if (playbackCues.length > 0) {
        const activeCue = findActiveCue(playbackCues, vid.currentTime || 0);
        if (activeCue) {
          drawSubtitleOverlay(
            ctx,
            width,
            height,
            activeCue.text,
            resolvedAppearance,
            activeCue.progress,
          );
        }
      }
    };

    let lastProgressReport = 0;
    const reportProgress = (force = false) => {
      if (!onProgress) return;
      const now = performance.now();
      if (!force && now - lastProgressReport < 140) return;
      lastProgressReport = now;
      const cur = Math.min(totalSec, vid.currentTime || 0);
      const pct = Math.min(99, Math.max(1, Math.round((cur / totalSec) * 100)));
      onProgress(pct, cur, totalSec);
    };

    drawFrame();

    const exportDone = new Promise<void>((resolve, reject) => {
      const handleAbort = () => {
        try {
          if (activeRecorder.state !== 'inactive') {
            activeRecorder.stop();
          }
        } catch {
          // noop
        }
        reject(new DOMException('Export cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', handleAbort, { once: true });

      activeRecorder.onstop = () => {
        signal?.removeEventListener('abort', handleAbort);
        resolve();
      };
      activeRecorder.onerror = () => {
        signal?.removeEventListener('abort', handleAbort);
        reject(new Error('Video encoding failed on this device.'));
      };

      const finishPlayback = () => {
        if (stopped) return;
        drawFrame();
        onProgress?.(100, totalSec, totalSec);
        try {
          bgmSrcNode?.stop();
        } catch {
          // noop
        }
        try {
          voSrcNode?.stop();
        } catch {
          // noop
        }
        try {
          if (activeRecorder.state !== 'inactive') {
            activeRecorder.stop();
          }
        } catch {
          resolve();
        }
      };

      vid.addEventListener('ended', finishPlayback, { once: true });

      const vWithRvfc = vid as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      };

      const pumpVideoFrame = () => {
        if (stopped) return;
        drawFrame();
        reportProgress(false);
        if (vid.ended) {
          finishPlayback();
          return;
        }
        if (vWithRvfc.requestVideoFrameCallback) {
          vfcId = vWithRvfc.requestVideoFrameCallback(pumpVideoFrame);
        } else {
          rafId = requestAnimationFrame(pumpVideoFrame);
        }
      };

      activeRecorder.start(5000);
      if (vWithRvfc.requestVideoFrameCallback) {
        vfcId = vWithRvfc.requestVideoFrameCallback(pumpVideoFrame);
      } else {
        rafId = requestAnimationFrame(pumpVideoFrame);
      }

      if (bgmSrcNode) {
        try {
          bgmSrcNode.start(0);
        } catch {
          // noop
        }
      }
      if (voSrcNode) {
        try {
          voSrcNode.start(0);
        } catch {
          // noop
        }
      }

      vid.play().catch((err) => {
        reject(err instanceof Error ? err : new Error('Could not start video playback for export.'));
      });
    });

    await exportDone;

    if (signal?.aborted) {
      throw new DOMException('Export cancelled', 'AbortError');
    }

    const outMime = activeRecorder.mimeType || chunks[0]?.type || 'video/mp4';
    const isMp4 = outMime.includes('mp4');

    if (chunks.length > 0 && isMp4) {
      chunks[0] = await repairMp4FirstChunkDuration(chunks[0], totalSec, outMime);
    }

    const outBlob = new Blob(chunks, { type: outMime });
    if (!outBlob.size) {
      throw new Error('Rendered video was empty — please retry.');
    }

    const ext = isMp4 ? 'mp4' : 'webm';
    const baseName = clip.name.replace(/\.(mp4|mov|webm|m4v|mkv)$/i, '');
    const suffix =
      cues.length > 0 && hasAudioExtras
        ? '_captions_mix'
        : cues.length > 0
          ? '_captions'
          : '_audio_mix';

    return {
      ...clip,
      id: `${clip.id}${suffix}-${Date.now()}`,
      name: `${baseName}${suffix}.${ext}`,
      mime: outMime,
      size: outBlob.size,
      date: Date.now(),
      duration: totalSec,
      width,
      height,
      fps,
      isMp4,
      actualBitrateBps: totalSec > 0 ? Math.round((outBlob.size * 8) / totalSec) : clip.actualBitrateBps,
      subtitles: playbackCues.length ? playbackCues : cues,
      blob: outBlob,
    };
  } finally {
    cleanup();
  }
}

export interface PhotoExportOptions {
  photo: ImportedPhoto;
  captionText: string;
  appearance: SubtitleAppearance;
  position: 'bottom' | 'center' | 'top';
  aspectMode?: 'original' | '9:16';
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  zoom = 1,
) {
  const iw = img.naturalWidth || targetW;
  const ih = img.naturalHeight || targetH;
  const baseScale = Math.max(targetW / iw, targetH / ih) * zoom;
  const drawW = iw * baseScale;
  const drawH = ih * baseScale;
  const dx = (targetW - drawW) / 2;
  const dy = (targetH - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
}

/**
 * Renders an uploaded photo + styled caption directly into a crisp downloadable PNG image.
 */
export async function exportPhotoWithCaptionAsPng(options: PhotoExportOptions): Promise<Blob> {
  const { photo, captionText, appearance, position, aspectMode = 'original' } = options;

  if (document.fonts?.ready) {
    await Promise.race([
      document.fonts.ready.catch(() => {}),
      new Promise<void>((r) => setTimeout(r, 500)),
    ]);
  }

  const url = URL.createObjectURL(photo.blob);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not decode photo for export.'));
      img.src = url;
    });

    const target =
      aspectMode === '9:16'
        ? { width: 1080, height: 1920 }
        : computeTargetDimensions(img.naturalWidth || photo.width, img.naturalHeight || photo.height);

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');

    drawCoverImage(ctx, img, target.width, target.height, 1);
    if (captionText.trim()) {
      drawSubtitleOverlay(
        ctx,
        target.width,
        target.height,
        captionText,
        normalizeSubtitleAppearance(appearance),
        undefined,
        position,
      );
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/png', 0.95),
    );
    if (!blob) throw new Error('PNG export failed.');
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface PhotoReelExportOptions extends PhotoExportOptions {
  durationSec: number;
  cues?: SubtitleCue[];
  bgmTrack?: AudioMixTrack | null;
  voiceoverTrack?: AudioMixTrack | null;
  onProgress?: (pct: number) => void;
  signal?: AbortSignal;
}

/**
 * Converts a captioned photo into a smooth Ken-Burns Reels MP4/WebM video with optional BGM & Voiceover.
 */
export async function exportPhotoAsReelVideo(options: PhotoReelExportOptions): Promise<RecordedClip> {
  const {
    photo,
    captionText,
    cues = [],
    appearance,
    position,
    aspectMode = '9:16',
    durationSec,
    bgmTrack = null,
    voiceoverTrack = null,
    onProgress,
    signal,
  } = options;

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Video export is unsupported in this browser.');
  }
  if (signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = Ctx ? new Ctx() : null;
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }

  const url = URL.createObjectURL(photo.blob);
  const img = new Image();
  let canvasStream: MediaStream | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  let bgmSrcNode: AudioBufferSourceNode | null = null;
  let voSrcNode: AudioBufferSourceNode | null = null;
  let recorder: MediaRecorder | null = null;
  let rafId = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not decode photo for video export.'));
      img.src = url;
    });

    if (document.fonts?.ready) {
      await Promise.race([
        document.fonts.ready.catch(() => {}),
        new Promise<void>((r) => setTimeout(r, 500)),
      ]);
    }

    const [bgmBuffer, voBuffer] = await Promise.all([
      decodeOptionalAudioTrack(audioCtx, bgmTrack),
      decodeOptionalAudioTrack(audioCtx, voiceoverTrack),
    ]);

    const target =
      aspectMode === '9:16'
        ? { width: 1080, height: 1920 }
        : computeTargetDimensions(img.naturalWidth || photo.width, img.naturalHeight || photo.height);

    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not initialize video canvas.');

    const fps = 30;
    canvasStream = canvas.captureStream(fps);
    const outStream = new MediaStream([...canvasStream.getVideoTracks()]);

    if (audioCtx && (bgmBuffer || voBuffer)) {
      audioDest = audioCtx.createMediaStreamDestination();
      if (bgmBuffer && bgmTrack) {
        bgmSrcNode = audioCtx.createBufferSource();
        bgmSrcNode.buffer = bgmBuffer;
        bgmSrcNode.loop = true;
        const g = audioCtx.createGain();
        g.gain.value = Math.max(0, Math.min(1, bgmTrack.volume));
        bgmSrcNode.connect(g);
        g.connect(audioDest);
      }
      if (voBuffer && voiceoverTrack) {
        voSrcNode = audioCtx.createBufferSource();
        voSrcNode.buffer = voBuffer;
        voSrcNode.loop = false;
        const g = audioCtx.createGain();
        g.gain.value = Math.max(0, Math.min(1, voiceoverTrack.volume));
        voSrcNode.connect(g);
        g.connect(audioDest);
      }
      for (const t of audioDest.stream.getAudioTracks()) {
        outStream.addTrack(t);
      }
    }

    const mimes = getSupportedRecordingMimes();
    const chunks: Blob[] = [];
    for (const mimeType of [...mimes, '']) {
      try {
        recorder = mimeType
          ? new MediaRecorder(outStream, {
              mimeType,
              videoBitsPerSecond: 10_000_000,
              audioBitsPerSecond: 128_000,
            })
          : new MediaRecorder(outStream, { videoBitsPerSecond: 10_000_000, audioBitsPerSecond: 128_000 });
        break;
      } catch {
        recorder = null;
      }
    }
    if (!recorder) recorder = new MediaRecorder(outStream);

    const activeRecorder = recorder;
    activeRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const resolvedAppearance = normalizeSubtitleAppearance(appearance);
    const photoReelCues =
      cues.length > 0
        ? expandLongCuesForReels(cues)
        : captionText.trim()
          ? expandLongCuesForReels([{ id: 1, startSec: 0, endSec: durationSec, text: captionText }])
          : [];
    const totalMs = Math.max(1500, durationSec * 1000);
    const startPerf = performance.now();

    const drawAtProgress = (p: number) => {
      const zoom = 1 + 0.06 * p;
      drawCoverImage(ctx, img, target.width, target.height, zoom);
      if (photoReelCues.length > 0) {
        const curSec = p * durationSec;
        const activeCue = findActiveCue(photoReelCues, curSec);
        if (activeCue) {
          drawSubtitleOverlay(
            ctx,
            target.width,
            target.height,
            activeCue.text,
            resolvedAppearance,
            activeCue.progress,
            position,
          );
        }
      }
    };

    drawAtProgress(0);
    let thumb = '';
    try {
      const tw = 360;
      const th = Math.max(2, Math.round((tw * target.height) / target.width));
      const tc = document.createElement('canvas');
      tc.width = tw;
      tc.height = th;
      const tctx = tc.getContext('2d');
      if (tctx) {
        tctx.drawImage(canvas, 0, 0, tw, th);
        thumb = tc.toDataURL('image/jpeg', 0.72);
      }
    } catch {
      thumb = '';
    }

    await new Promise<void>((resolve, reject) => {
      const handleAbort = () => {
        if (rafId) cancelAnimationFrame(rafId);
        try {
          if (activeRecorder.state !== 'inactive') activeRecorder.stop();
        } catch {
          // noop
        }
        reject(new DOMException('Export cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', handleAbort, { once: true });

      activeRecorder.onstop = () => {
        signal?.removeEventListener('abort', handleAbort);
        resolve();
      };
      activeRecorder.onerror = () => {
        signal?.removeEventListener('abort', handleAbort);
        reject(new Error('Photo reel encoding failed.'));
      };

      activeRecorder.start(2000);
      try {
        bgmSrcNode?.start(0);
        voSrcNode?.start(0);
      } catch {
        // noop
      }

      const tick = () => {
        const elapsed = performance.now() - startPerf;
        const p = Math.min(1, elapsed / totalMs);
        drawAtProgress(p);
        onProgress?.(Math.min(99, Math.max(1, Math.round(p * 100))));
        if (elapsed >= totalMs) {
          onProgress?.(100);
          try {
            bgmSrcNode?.stop();
            voSrcNode?.stop();
          } catch {
            // noop
          }
          try {
            if (activeRecorder.state !== 'inactive') activeRecorder.stop();
          } catch {
            resolve();
          }
          return;
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    });

    const outMime = activeRecorder.mimeType || chunks[0]?.type || 'video/mp4';
    const isMp4 = outMime.includes('mp4');
    if (chunks.length > 0 && isMp4) {
      chunks[0] = await repairMp4FirstChunkDuration(chunks[0], durationSec, outMime);
    }
    const outBlob = new Blob(chunks, { type: outMime });
    if (!outBlob.size) throw new Error('Rendered reel video was empty.');

    const ext = isMp4 ? 'mp4' : 'webm';
    const baseName = photo.name.replace(/\.(jpe?g|png|webp|gif|bmp|heic|heif)$/i, '');

    return {
      id: `photo-reel-${Date.now()}`,
      name: `${baseName}_reel.${ext}`,
      mime: outMime,
      size: outBlob.size,
      date: Date.now(),
      duration: durationSec,
      width: target.width,
      height: target.height,
      fps,
      aspect: aspectMode === '9:16' ? '9:16' : photo.aspect,
      presetLabel: 'Photo Reel',
      isMp4,
      thumb,
      subtitles: cues.length > 0 ? cues : undefined,
      blob: outBlob,
    };
  } finally {
    if (rafId) cancelAnimationFrame(rafId);
    try {
      bgmSrcNode?.stop();
      voSrcNode?.stop();
    } catch {
      // noop
    }
    canvasStream?.getTracks().forEach((t) => t.stop());
    audioDest?.stream.getTracks().forEach((t) => t.stop());
    audioCtx?.close().catch(() => {});
    URL.revokeObjectURL(url);
  }
}
