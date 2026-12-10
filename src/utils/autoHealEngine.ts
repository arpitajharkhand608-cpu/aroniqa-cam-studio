import { pruneOrphanedChunks } from './storage';

export interface HealHooks {
  onRecoverPreview?: () => void | Promise<void>;
  onDownshiftPerformance?: (reason: 'lag' | 'memory') => void;
  onRestorePerformance?: () => void;
  onUnlockStuckState?: () => void;
  getActiveClipId?: () => string | null;
  isRecording?: () => boolean;
}

export interface AutoHealDiagnostics {
  downshiftLevel: 0 | 1 | 2;
  slowFrames: number;
  fastFrames: number;
  healCount: number;
  resourceConstrained: boolean;
}

export class AutoHealEngine {
  private installed = false;
  private hooks: HealHooks = {};
  private watchdogTimer = 0;
  private maintenanceTimer = 0;
  private watchdogTicks = 0;

  // Frame-time sliding window (zero allocation)
  private slowFrames = 0;
  private fastFrames = 0;
  private lastDownshiftAt = 0;
  private lastVisibleAt = 0;
  private downshiftLevel: 0 | 1 | 2 = 0;
  private resourceConstrained = false;

  // Cooldowns to prevent heal storms
  private lastHealAt = 0;
  private healCount = 0;

  private boundErrorHandler?: (e: ErrorEvent) => void;
  private boundRejectionHandler?: (e: PromiseRejectionEvent) => void;
  private boundVisibilityHandler?: () => void;
  private boundPageShowHandler?: (e: PageTransitionEvent) => void;
  private boundOnlineHandler?: () => void;

  public install() {
    if (this.installed || typeof window === 'undefined') return;
    this.installed = true;

    this.boundErrorHandler = (event: ErrorEvent) => {
      const msg = String(event.message || '');
      if (this.isTransientBrowserError(msg)) {
        event.preventDefault();
        this.triggerSoftHeal('window-error');
      }
    };

    this.boundRejectionHandler = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? `${reason.name}: ${reason.message}`
          : String(reason || '');
      if (this.isTransientBrowserError(msg)) {
        event.preventDefault();
        this.triggerSoftHeal('unhandled-rejection');
      }
    };

    this.boundVisibilityHandler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        this.lastVisibleAt = typeof performance !== 'undefined' ? performance.now() : 0;
        this.slowFrames = 0;
        this.triggerSoftHeal('tab-return');
      }
    };

    this.boundPageShowHandler = (e: PageTransitionEvent) => {
      if (e.persisted) {
        this.lastVisibleAt = typeof performance !== 'undefined' ? performance.now() : 0;
        this.triggerSoftHeal('bfcache-restore');
      }
    };

    this.boundOnlineHandler = () => {
      this.runMaintenance();
    };

    window.addEventListener('error', this.boundErrorHandler);
    window.addEventListener('unhandledrejection', this.boundRejectionHandler);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.boundVisibilityHandler);
    }
    window.addEventListener('pageshow', this.boundPageShowHandler);
    window.addEventListener('online', this.boundOnlineHandler);

    // Run startup storage & orphan cleanup silently after initial paint
    this.maintenanceTimer = window.setTimeout(() => {
      this.runMaintenance();
    }, 3500);
  }

  public registerHooks(hooks: HealHooks) {
    this.hooks = hooks;
    this.startWatchdog();
  }

  public unregisterHooks() {
    this.hooks = {};
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = 0;
    }
  }

  /**
   * Called inside camera rAF loop to detect CPU/GPU lag automatically.
   * Steps down heavy visual effects / FPS smoothly without interrupting takes,
   * and restores Lite mode once frames stay consistently fast.
   */
  public recordFrameDelta(dtMs: number, targetFps: number) {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 1200) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Skip first 1.5s after tab return so OS wake-up delta isn't misread as GPU lag
    if (this.lastVisibleAt > 0 && now - this.lastVisibleAt < 1500) return;

    const expectedMs = 1000 / Math.max(24, targetFps);

    if (dtMs > expectedMs * 2.2) {
      this.slowFrames += 1;
      this.fastFrames = 0;
    } else {
      this.fastFrames += 1;
      if (this.fastFrames > 40 && this.slowFrames > 0) {
        this.slowFrames = Math.max(0, this.slowFrames - 1);
      }
      // Recover Lite canvas after ~10s of steady lag-free frames if device resources are healthy
      if (
        this.downshiftLevel === 1 &&
        this.slowFrames === 0 &&
        this.fastFrames >= 300 &&
        !this.resourceConstrained &&
        (this.lastDownshiftAt === 0 || now - this.lastDownshiftAt > 15_000)
      ) {
        this.downshiftLevel = 0;
        this.fastFrames = 0;
        if (typeof document !== 'undefined') {
          document.documentElement.classList.remove('perf-lite');
        }
        this.hooks.onRestorePerformance?.();
      }
    }

    // ~45 sustained severe slow frames (~2-3s of real lag) triggers adaptive mitigation
    if (this.slowFrames >= 45 && (this.lastDownshiftAt === 0 || now - this.lastDownshiftAt > 10_000)) {
      this.slowFrames = 0;
      this.fastFrames = 0;
      this.lastDownshiftAt = now;
      if (this.downshiftLevel === 0) {
        this.downshiftLevel = 1;
        if (typeof document !== 'undefined') {
          document.documentElement.classList.add('perf-lite');
        }
      } else if (this.downshiftLevel === 1 && !this.hooks.isRecording?.()) {
        this.downshiftLevel = 2;
        this.hooks.onDownshiftPerformance?.('lag');
      }
    }
  }

  public getShouldUseLiteCanvas(): boolean {
    return this.downshiftLevel >= 1;
  }

  public getDiagnostics(): AutoHealDiagnostics {
    return {
      downshiftLevel: this.downshiftLevel,
      slowFrames: this.slowFrames,
      fastFrames: this.fastFrames,
      healCount: this.healCount,
      resourceConstrained: this.resourceConstrained,
    };
  }

  public runMaintenance() {
    const activeId = this.hooks.getActiveClipId?.() || null;
    pruneOrphanedChunks(activeId).catch(() => {});

    let storageTight = false;
    let batteryLow = false;

    // Proactively lighten effects if device storage/memory pressure is flagged
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then(({ usage, quota }) => {
          if (usage && quota && usage / quota > 0.9) {
            storageTight = true;
            this.resourceConstrained = true;
            if (this.downshiftLevel < 1) {
              this.downshiftLevel = 1;
              if (typeof document !== 'undefined') {
                document.documentElement.classList.add('perf-lite');
              }
            }
          } else if (!batteryLow) {
            this.resourceConstrained = false;
          }
        })
        .catch(() => {});
    }

    // Proactively reduce GPU shader heat when battery is low & unplugged (Android Chrome)
    const nav = typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          getBattery?: () => Promise<{ level: number; charging: boolean }>;
        })
      : undefined;
    if (nav && typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((bat) => {
          if (bat && !bat.charging && bat.level <= 0.25) {
            batteryLow = true;
            this.resourceConstrained = true;
            if (this.downshiftLevel < 1) {
              this.downshiftLevel = 1;
              if (typeof document !== 'undefined') {
                document.documentElement.classList.add('perf-lite');
              }
            }
          } else if (!storageTight) {
            this.resourceConstrained = false;
          }
        })
        .catch(() => {});
    }
  }

  private startWatchdog() {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTicks = 0;
    this.watchdogTimer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      this.hooks.onUnlockStuckState?.();
      this.watchdogTicks += 1;
      // Every 60s (30 ticks × 2s) when idle, run silent orphan-chunk & thermal checks
      if (this.watchdogTicks % 30 === 0 && !this.hooks.isRecording?.()) {
        this.runMaintenance();
      }
    }, 2000);
  }

  private triggerSoftHeal(_source: string) {
    const now = Date.now();
    if (now - this.lastHealAt < 1200) return;
    if (now - this.lastHealAt > 30_000) {
      this.healCount = 0;
    }
    if (this.healCount >= 5) return; // circuit breaker cools off cleanly after 30s

    this.lastHealAt = now;
    this.healCount += 1;

    this.hooks.onUnlockStuckState?.();
    void this.hooks.onRecoverPreview?.();
  }

  private isTransientBrowserError(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
      lower.includes('aborterror') ||
      lower.includes('the play() request was interrupted') ||
      lower.includes('interrupted by a call to pause') ||
      lower.includes('resizeobserver loop') ||
      lower.includes('wakelock') ||
      lower.includes('serviceworker') ||
      lower.includes('loading css chunk')
    );
  }

  public dispose() {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = 0;
    }
    if (this.maintenanceTimer) {
      clearTimeout(this.maintenanceTimer);
      this.maintenanceTimer = 0;
    }
    if (typeof window !== 'undefined') {
      if (this.boundErrorHandler) window.removeEventListener('error', this.boundErrorHandler);
      if (this.boundRejectionHandler) window.removeEventListener('unhandledrejection', this.boundRejectionHandler);
      if (this.boundPageShowHandler) window.removeEventListener('pageshow', this.boundPageShowHandler);
      if (this.boundOnlineHandler) window.removeEventListener('online', this.boundOnlineHandler);
    }
    if (typeof document !== 'undefined' && this.boundVisibilityHandler) {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    }
    this.installed = false;
  }
}

export const autoHealEngine = new AutoHealEngine();
