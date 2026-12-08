import { pruneOrphanedChunks } from './storage';

export interface HealHooks {
  onRecoverPreview?: () => void | Promise<void>;
  onDownshiftPerformance?: (reason: 'lag' | 'memory') => void;
  onUnlockStuckState?: () => void;
  getActiveClipId?: () => string | null;
  isRecording?: () => boolean;
}

class AutoHealEngine {
  private installed = false;
  private hooks: HealHooks = {};
  private watchdogTimer = 0;
  private maintenanceTimer = 0;

  // Frame-time sliding window (zero allocation)
  private slowFrames = 0;
  private fastFrames = 0;
  private lastDownshiftAt = 0;
  private downshiftLevel: 0 | 1 | 2 = 0;

  // Cooldowns to prevent heal storms
  private lastHealAt = 0;
  private healCount = 0;

  public install() {
    if (this.installed || typeof window === 'undefined') return;
    this.installed = true;

    window.addEventListener('error', (event) => {
      const msg = String(event.message || '');
      if (this.isTransientBrowserError(msg)) {
        event.preventDefault();
        this.triggerSoftHeal('window-error');
      }
    });

    window.addEventListener('unhandledrejection', (event) => {
      const reason = event.reason;
      const msg =
        reason instanceof Error
          ? `${reason.name}: ${reason.message}`
          : String(reason || '');
      if (this.isTransientBrowserError(msg)) {
        event.preventDefault();
        this.triggerSoftHeal('unhandled-rejection');
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.triggerSoftHeal('tab-return');
      }
    });

    window.addEventListener('pageshow', (e) => {
      if (e.persisted) {
        this.triggerSoftHeal('bfcache-restore');
      }
    });

    window.addEventListener('online', () => {
      this.runMaintenance();
    });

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
   * Steps down heavy visual effects / FPS smoothly without interrupting takes.
   */
  public recordFrameDelta(dtMs: number, targetFps: number) {
    if (!Number.isFinite(dtMs) || dtMs <= 0 || dtMs > 1500) return;
    const expectedMs = 1000 / Math.max(24, targetFps);

    if (dtMs > expectedMs * 2.2) {
      this.slowFrames += 1;
      this.fastFrames = 0;
    } else {
      this.fastFrames += 1;
      if (this.fastFrames > 40 && this.slowFrames > 0) {
        this.slowFrames = Math.max(0, this.slowFrames - 1);
      }
    }

    // ~45 sustained severe slow frames (~2-3s of real lag) triggers adaptive mitigation
    const now = performance.now();
    if (this.slowFrames >= 45 && now - this.lastDownshiftAt > 10_000) {
      this.slowFrames = 0;
      this.lastDownshiftAt = now;
      if (this.downshiftLevel === 0) {
        this.downshiftLevel = 1;
        document.documentElement.classList.add('perf-lite');
      } else if (this.downshiftLevel === 1 && !this.hooks.isRecording?.()) {
        this.downshiftLevel = 2;
        this.hooks.onDownshiftPerformance?.('lag');
      }
    }
  }

  public getShouldUseLiteCanvas(): boolean {
    return this.downshiftLevel >= 1;
  }

  public runMaintenance() {
    const activeId = this.hooks.getActiveClipId?.() || null;
    pruneOrphanedChunks(activeId).catch(() => {});

    // Proactively lighten effects if device memory pressure is flagged
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then(({ usage, quota }) => {
          if (usage && quota && usage / quota > 0.9 && this.downshiftLevel < 1) {
            this.downshiftLevel = 1;
            document.documentElement.classList.add('perf-lite');
          }
        })
        .catch(() => {});
    }

    // Proactively reduce GPU shader heat when battery is low & unplugged (Android Chrome)
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; charging: boolean }>;
    };
    if (typeof navigator !== 'undefined' && typeof nav.getBattery === 'function') {
      nav
        .getBattery()
        .then((bat) => {
          if (bat && !bat.charging && bat.level <= 0.25 && this.downshiftLevel < 1) {
            this.downshiftLevel = 1;
            document.documentElement.classList.add('perf-lite');
          }
        })
        .catch(() => {});
    }
  }

  private startWatchdog() {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = window.setInterval(() => {
      if (document.hidden) return;
      this.hooks.onUnlockStuckState?.();
    }, 2000);
  }

  private triggerSoftHeal(_source: string) {
    const now = Date.now();
    if (now - this.lastHealAt < 1200) return;
    if (now - this.lastHealAt > 30_000) this.healCount = 0;
    this.lastHealAt = now;
    this.healCount += 1;

    if (this.healCount > 5) return; // circuit breaker prevents infinite loops

    this.hooks.onUnlockStuckState?.();
    void this.hooks.onRecoverPreview?.();
  }

  private isTransientBrowserError(msg: string): boolean {
    const lower = msg.toLowerCase();
    return (
      lower.includes('aborterror') ||
      lower.includes('notallowederror') ||
      lower.includes('the play() request was interrupted') ||
      lower.includes('interrupted by a call to pause') ||
      lower.includes('resizeobserver loop') ||
      lower.includes('wakelock') ||
      lower.includes('serviceworker')
    );
  }

  public dispose() {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.maintenanceTimer) clearTimeout(this.maintenanceTimer);
  }
}

export const autoHealEngine = new AutoHealEngine();
