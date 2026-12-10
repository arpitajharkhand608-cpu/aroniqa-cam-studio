import type { RecordedClip, SubtitleAppearance, SubtitleCue, SubtitleStyle } from '../types/studio';
import { getSupportedRecordingMimes } from './hardwareTier';
import { repairMp4FirstChunkDuration } from './mp4Fix';
import { drawSubtitleOverlay } from './subtitles';
import { normalizeSubtitleAppearance } from './subtitleThemes';

export interface CaptionExportOptions {
  clip: RecordedClip;
  cues: SubtitleCue[];
  style?: SubtitleStyle;
  appearance?: SubtitleAppearance;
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

/**
 * Renders an existing raw RecordedClip onto an offscreen canvas with burned-in subtitles,
 * preserving the original audio track and MP4 container duration metadata.
 */
export async function exportVideoWithCaptions(options: CaptionExportOptions): Promise<RecordedClip> {
  const { clip, cues, style, appearance, onProgress, signal } = options;
  const resolvedAppearance = normalizeSubtitleAppearance(appearance || style);
  if (!cues.length) {
    throw new Error('Generate or record captions first before exporting with captions.');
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
        reject(new Error('Could not decode recorded video for caption export.'));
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
        audioSource = audioCtx.createMediaElementSource(vid);
        audioDest = audioCtx.createMediaStreamDestination();
        audioSource.connect(audioDest);
        for (const at of audioDest.stream.getAudioTracks()) {
          outStream.addTrack(at);
        }
      } catch {
        // Fallback if WebAudio media element capture is blocked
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

    const drawFrame = () => {
      if (stopped) return;
      ctx.drawImage(vid, 0, 0, width, height);
      const activeCue = findActiveCue(cues, vid.currentTime || 0);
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

    // Paint initial frame cleanly before starting playback/recorder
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
        reject(new Error('Captioned video encoding failed on this device.'));
      };

      const finishPlayback = () => {
        if (stopped) return;
        drawFrame();
        onProgress?.(100, totalSec, totalSec);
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

      vid.play().catch((err) => {
        reject(err instanceof Error ? err : new Error('Could not start video playback for caption export.'));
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
      throw new Error('Rendered captioned video was empty — please retry.');
    }

    const ext = isMp4 ? 'mp4' : 'webm';
    const baseName = clip.name.replace(/\.(mp4|webm)$/i, '');
    return {
      ...clip,
      id: `${clip.id}-captioned-${resolvedAppearance.style}-${resolvedAppearance.font}-${resolvedAppearance.accentColor}`,
      name: `${baseName}_captions.${ext}`,
      mime: outMime,
      size: outBlob.size,
      duration: totalSec,
      width,
      height,
      fps,
      isMp4,
      actualBitrateBps: totalSec > 0 ? Math.round((outBlob.size * 8) / totalSec) : clip.actualBitrateBps,
      subtitles: cues,
      blob: outBlob,
    };
  } finally {
    cleanup();
  }
}
