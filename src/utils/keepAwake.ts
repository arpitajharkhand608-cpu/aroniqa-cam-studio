/**
 * Keeps mobile screens awake reliably during video recording.
 * Primary: Screen Wake Lock API (with visibilitychange re-acquisition).
 * Fallback: Ultra-low-overhead 1fps DOM video playback when Wake Lock API
 * is unavailable or blocked (e.g. embedded preview iframes / older WebViews).
 */
class KeepAwakeController {
  private active = false;
  private sentinel: WakeLockSentinel | null = null;
  private fallbackVideo: HTMLVideoElement | null = null;
  private fallbackTimer = 0;
  private fallbackStream: MediaStream | null = null;

  private handleVisibility = () => {
    if (this.active && document.visibilityState === 'visible' && !this.sentinel) {
      void this.tryWakeLock();
    }
  };

  private async tryWakeLock(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.wakeLock?.request) {
      return false;
    }
    try {
      const s = await navigator.wakeLock.request('screen');
      if (!this.active) {
        s.release().catch(() => {});
        return true;
      }
      this.sentinel = s;
      s.addEventListener(
        'release',
        () => {
          if (this.sentinel === s) this.sentinel = null;
        },
        { once: true },
      );
      return true;
    } catch {
      return false;
    }
  }

  private startFallbackVideo() {
    if (this.fallbackVideo || typeof document === 'undefined') return;
    try {
      const c = document.createElement('canvas');
      c.width = 4;
      c.height = 4;
      if (!c.captureStream) return;

      const ctx = c.getContext('2d');
      let tick = 0;
      const paint = () => {
        if (!ctx) return;
        tick = (tick + 1) % 2;
        ctx.fillStyle = tick ? '#010101' : '#020202';
        ctx.fillRect(0, 0, 4, 4);
      };
      paint();
      this.fallbackTimer = window.setInterval(paint, 1000);

      const stream = c.captureStream(1);
      this.fallbackStream = stream;

      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
      v.loop = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('aria-hidden', 'true');
      v.className = 'pointer-events-none fixed bottom-0 right-0 h-[2px] w-[2px] opacity-[0.004]';
      v.srcObject = stream;
      document.body.appendChild(v);
      this.fallbackVideo = v;
      v.play().catch(() => {});
    } catch {
      // ignore if captureStream unsupported
    }
  }

  private stopFallbackVideo() {
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = 0;
    }
    if (this.fallbackStream) {
      this.fallbackStream.getTracks().forEach((t) => t.stop());
      this.fallbackStream = null;
    }
    if (this.fallbackVideo) {
      this.fallbackVideo.pause();
      this.fallbackVideo.srcObject = null;
      this.fallbackVideo.remove();
      this.fallbackVideo = null;
    }
  }

  public async acquire(): Promise<void> {
    this.active = true;
    document.removeEventListener('visibilitychange', this.handleVisibility);
    document.addEventListener('visibilitychange', this.handleVisibility);

    const locked = await this.tryWakeLock();
    if (this.active && !locked) {
      this.startFallbackVideo();
    }
  }

  public release(): void {
    this.active = false;
    document.removeEventListener('visibilitychange', this.handleVisibility);
    if (this.sentinel) {
      this.sentinel.release().catch(() => {});
      this.sentinel = null;
    }
    this.stopFallbackVideo();
  }
}

export const keepAwake = new KeepAwakeController();
