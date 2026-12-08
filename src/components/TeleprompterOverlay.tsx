import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  GripHorizontal,
  Maximize2,
  Mic,
  Minus,
  Move,
  Pause,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { TeleprompterSettings } from '../types/studio';

interface TeleprompterOverlayProps {
  settings: TeleprompterSettings;
  recording: boolean;
  audioLevel: number;
  liveAudioRmsRef?: { current: number };
  micMuted: boolean;
  bypassVoiceGate?: boolean;
  modalsOpen?: boolean;
  stageRef: React.RefObject<HTMLDivElement | null>;
  onChange: (patch: Partial<TeleprompterSettings>) => void;
  onOpenEditor: () => void;
}

const SPEED_PRESETS = [
  { label: 'Slow', speed: 18 },
  { label: 'Natural', speed: 28 },
  { label: 'Steady', speed: 36 },
  { label: 'Crisp', speed: 48 },
  { label: 'Fast', speed: 64 },
] as const;

function getSpeedFeelLabel(speed: number): string {
  const approxWpm = Math.round(speed * 4.8);
  if (speed <= 22) return `Slow · ${approxWpm} wpm`;
  if (speed <= 32) return `Natural · ${approxWpm} wpm`;
  if (speed <= 42) return `Steady · ${approxWpm} wpm`;
  if (speed <= 56) return `Crisp · ${approxWpm} wpm`;
  return `Fast · ${approxWpm} wpm`;
}

const ScriptParagraphList = React.memo(({ paragraphs }: { paragraphs: string[] }) => (
  <>
    {paragraphs.map((para, idx) => (
      <p key={idx} className="mb-2 last:mb-0">
        {para}
      </p>
    ))}
  </>
));

export const TeleprompterOverlay: React.FC<TeleprompterOverlayProps> = ({
  settings,
  recording,
  audioLevel,
  liveAudioRmsRef,
  micMuted,
  bypassVoiceGate = false,
  modalsOpen = false,
  stageRef,
  onChange,
  onOpenEditor,
}) => {
  const [showSliders, setShowSliders] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [voiceActiveUi, setVoiceActiveUi] = useState(true);
  const [holdPausedUi, setHoldPausedUi] = useState(false);

  const paragraphs = useMemo(
    () =>
      settings.script
        .replace(/\r\n/g, '\n')
        .split(/\n+/)
        .map((line) => line.trim())
        .filter(Boolean),
    [settings.script],
  );

  const boxRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);

  const offsetRef = useRef(0);
  const lastTimeRef = useRef(0);
  const rafRef = useRef(0);
  const speedRef = useRef(settings.speed);
  const fontSizeRef = useRef(settings.fontSize);
  const voiceSyncRef = useRef(settings.voiceSync);
  const voiceThresholdRef = useRef(settings.voiceThreshold);
  const recordingRef = useRef(recording);
  const audioLevelRef = useRef(audioLevel);
  const micMutedRef = useRef(micMuted);
  const bypassVoiceGateRef = useRef(bypassVoiceGate);
  const lastVoiceTsRef = useRef(0);
  const hasSpokenInTakeRef = useRef(false);
  const holdPausedRef = useRef(false);
  const voiceActivePrevRef = useRef(true);
  const onChangeRef = useRef(onChange);
  const prevRecordingRef = useRef(recording);

  const isTripodMode = settings.lensLock && settings.distanceMode === 'tripod';
  const effectiveFontSize = isTripodMode ? Math.max(settings.fontSize, 26) : settings.fontSize;
  const effectiveBgOpacity = isTripodMode ? Math.max(settings.bgOpacity, 0.84) : settings.bgOpacity;
  const effectiveFontSizeRef = useRef(effectiveFontSize);
  effectiveFontSizeRef.current = effectiveFontSize;

  const dragRef = useRef<{ active: boolean; sx: number; sy: number; bl: number; bt: number }>({
    active: false,
    sx: 0,
    sy: 0,
    bl: 0,
    bt: 0,
  });

  const scrubRef = useRef<{
    active: boolean;
    sy: number;
    startOffset: number;
    moved: boolean;
    downAt: number;
    holdTimer: number;
  }>({
    active: false,
    sy: 0,
    startOffset: 0,
    moved: false,
    downAt: 0,
    holdTimer: 0,
  });

  speedRef.current = settings.speed;
  fontSizeRef.current = settings.fontSize;
  voiceSyncRef.current = settings.voiceSync;
  voiceThresholdRef.current = settings.voiceThreshold;
  recordingRef.current = recording;
  audioLevelRef.current = audioLevel;
  micMutedRef.current = micMuted;
  bypassVoiceGateRef.current = bypassVoiceGate;
  onChangeRef.current = onChange;

  const getMaxScroll = () => {
    const vp = viewportRef.current;
    const tx = textRef.current;
    if (!vp || !tx) return 0;
    return Math.max(0, tx.scrollHeight - vp.clientHeight * 0.55);
  };

  const applyTransform = (val: number) => {
    offsetRef.current = val;
    if (textRef.current) {
      textRef.current.style.transform = `translate3d(0, ${-val}px, 0)`;
    }
    if (progressBarRef.current) {
      const max = getMaxScroll();
      const ratio = max > 0 ? Math.min(1, Math.max(0, val / max)) : 0;
      progressBarRef.current.style.transform = `scaleX(${ratio})`;
    }
  };

  // Update live voice activity timestamp whenever audioLevel crosses user's noise gate
  useEffect(() => {
    if (audioLevel >= settings.voiceThreshold && !micMuted) {
      lastVoiceTsRef.current = performance.now();
      hasSpokenInTakeRef.current = true;
    }
  }, [audioLevel, micMuted, settings.voiceThreshold]);

  // Collapse sliders cleanly when recording starts, hold on line 1 until first word, & rewind if finished
  useEffect(() => {
    if (recording && !prevRecordingRef.current) {
      setShowSliders(false);
      hasSpokenInTakeRef.current = false;
      lastVoiceTsRef.current = 0;
      const waitAtStart = Boolean(voiceSyncRef.current && !micMutedRef.current && !bypassVoiceGateRef.current);
      setVoiceActiveUi(!waitAtStart);
      voiceActivePrevRef.current = !waitAtStart;
      const max = getMaxScroll();
      if (max > 0 && offsetRef.current >= max - 12) {
        lastTimeRef.current = 0;
        applyTransform(0);
      }
    } else if (!recording && prevRecordingRef.current) {
      setVoiceActiveUi(true);
      voiceActivePrevRef.current = true;
    }
    prevRecordingRef.current = recording;
  }, [recording]);

  // Reset scroll offset when script text changes
  useEffect(() => {
    lastTimeRef.current = 0;
    applyTransform(0);
  }, [settings.script]);

  // Laptop/Desktop Keyboard Shortcuts (Space: Play/Pause, Arrows: Speed, R: Restart, L: Lens Lock)
  useEffect(() => {
    if (!settings.enabled || modalsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        onChangeRef.current({ playing: !settings.playing });
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        onChangeRef.current({ speed: Math.min(160, speedRef.current + 4) });
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        onChangeRef.current({ speed: Math.max(8, speedRef.current - 4) });
      } else if (e.code === 'KeyR') {
        lastTimeRef.current = 0;
        applyTransform(0);
      } else if (e.code === 'KeyL') {
        onChangeRef.current({ lensLock: !settings.lensLock });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalsOpen, settings.enabled, settings.lensLock, settings.playing]);

  useEffect(() => {
    if (!settings.enabled) return;

    const tick = (t: number) => {
      rafRef.current = requestAnimationFrame(tick);
      if (!settings.playing || document.hidden || holdPausedRef.current) {
        lastTimeRef.current = 0;
        return;
      }
      if (!lastTimeRef.current) {
        lastTimeRef.current = t;
        return;
      }
      const dt = Math.min(0.25, (t - lastTimeRef.current) / 1000);
      lastTimeRef.current = t;

      // Sample continuous ~45ms RMS ref directly (prevents mid-sentence stops during steady speech volume)
      const instantRms = liveAudioRmsRef ? liveAudioRmsRef.current : audioLevelRef.current;
      if (!micMutedRef.current && !bypassVoiceGateRef.current && instantRms >= voiceThresholdRef.current) {
        lastVoiceTsRef.current = t;
        hasSpokenInTakeRef.current = true;
      }

      // Smart Voice-Gated Scroll during recording: holds at 0s until first spoken word,
      // bridges brief natural syllable dips (<=220ms), and stops crisply on pauses (~500ms).
      let voiceGain = 1;
      const shouldGateByVoice =
        recordingRef.current &&
        voiceSyncRef.current &&
        !micMutedRef.current &&
        !bypassVoiceGateRef.current;

      if (shouldGateByVoice) {
        if (!hasSpokenInTakeRef.current || lastVoiceTsRef.current <= 0) {
          voiceGain = 0;
        } else {
          const silentMs = t - lastVoiceTsRef.current;
          if (silentMs <= 220) {
            voiceGain = 1;
          } else if (silentMs < 500) {
            voiceGain = 1 - (silentMs - 220) / 280;
          } else {
            voiceGain = 0;
          }
        }
      }

      const isMovingByVoice = voiceGain > 0.05;
      if (isMovingByVoice !== voiceActivePrevRef.current) {
        voiceActivePrevRef.current = isMovingByVoice;
        setVoiceActiveUi(isMovingByVoice);
      }

      if (voiceGain <= 0) return;

      // True WPM calibration: at 18pt (~4.4 words/line), 134 WPM ("Natural" speed=28) = ~12.3 px/s,
      // scaled proportionally in Tripod mode so reading pace matches natural speech without running ahead.
      const basePxPerSec = speedRef.current * 0.44;
      const fontNormalizedSpeed = basePxPerSec * (effectiveFontSizeRef.current / 18);
      const next = offsetRef.current + fontNormalizedSpeed * voiceGain * dt;

      const max = getMaxScroll();
      if (next >= max) {
        applyTransform(max);
        onChangeRef.current({ playing: false });
      } else {
        applyTransform(next);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [liveAudioRmsRef, settings.enabled, settings.playing]);

  useEffect(() => {
    return () => clearTimeout(scrubRef.current.holdTimer);
  }, []);

  const handleRestart = () => {
    lastTimeRef.current = 0;
    applyTransform(0);
  };

  const stepSpeed = (delta: number) => {
    const next = Math.min(160, Math.max(8, settings.speed + delta));
    onChange({ speed: next });
  };

  const cyclePromptMode = () => {
    if (settings.lensLock && settings.distanceMode === 'close') {
      setPos(null);
      onChange({ lensLock: true, distanceMode: 'tripod' });
    } else if (settings.lensLock && settings.distanceMode === 'tripod') {
      onChange({ lensLock: false });
    } else {
      setPos(null);
      onChange({ lensLock: true, distanceMode: 'close' });
    }
  };

  // Drag handle for Free-Box positioning when Lens Lock is off
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (settings.lensLock || (e.target as HTMLElement).closest('button')) return;
    const stage = stageRef.current;
    const box = boxRef.current;
    if (!stage || !box) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const stageBox = stage.getBoundingClientRect();
    const elBox = box.getBoundingClientRect();
    dragRef.current = {
      active: true,
      sx: e.clientX,
      sy: e.clientY,
      bl: elBox.left - stageBox.left,
      bt: elBox.top - stageBox.top,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    const stage = stageRef.current;
    const box = boxRef.current;
    if (!stage || !box) return;
    const stageBox = stage.getBoundingClientRect();
    const maxL = Math.max(0, stageBox.width - box.offsetWidth);
    const maxT = Math.max(0, stageBox.height - box.offsetHeight);
    const left = Math.min(Math.max(0, dragRef.current.bl + e.clientX - dragRef.current.sx), maxL);
    const top = Math.min(Math.max(0, dragRef.current.bt + e.clientY - dragRef.current.sy), maxT);
    setPos({ left, top });
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  // Vertical touch/pointer scrub + Hold-to-Pause + Quick Tap to Play/Pause
  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    clearTimeout(scrubRef.current.holdTimer);
    holdPausedRef.current = false;
    setHoldPausedUi(false);

    const holdTimer = window.setTimeout(() => {
      if (scrubRef.current.active && !scrubRef.current.moved) {
        holdPausedRef.current = true;
        setHoldPausedUi(true);
      }
    }, 160);

    scrubRef.current = {
      active: true,
      sy: e.clientY,
      startOffset: offsetRef.current,
      moved: false,
      downAt: performance.now(),
      holdTimer,
    };
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!scrubRef.current.active) return;
    const dy = scrubRef.current.sy - e.clientY;
    if (Math.abs(dy) >= 6) {
      scrubRef.current.moved = true;
      clearTimeout(scrubRef.current.holdTimer);
      holdPausedRef.current = false;
      setHoldPausedUi(false);
    }
    if (scrubRef.current.moved) {
      const max = getMaxScroll();
      const next = Math.min(max, Math.max(0, scrubRef.current.startOffset + dy));
      lastTimeRef.current = 0;
      applyTransform(next);
    }
  };

  const handleViewportPointerUp = () => {
    clearTimeout(scrubRef.current.holdTimer);
    const wasHold = holdPausedRef.current;
    const wasQuickTap =
      scrubRef.current.active &&
      !scrubRef.current.moved &&
      !wasHold &&
      performance.now() - scrubRef.current.downAt < 220;

    holdPausedRef.current = false;
    setHoldPausedUi(false);
    scrubRef.current.active = false;

    if (wasQuickTap) {
      onChange({ playing: !settings.playing });
    }
  };

  const handleViewportWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const max = getMaxScroll();
    const next = Math.min(max, Math.max(0, offsetRef.current + e.deltaY * 0.6));
    lastTimeRef.current = 0;
    applyTransform(next);
  };

  if (!settings.enabled) return null;

  const isLocked = settings.lensLock;
  const activeReadingDim = recording && settings.playing && !showSliders;

  return (
    <div
      ref={boxRef}
      style={
        isLocked
          ? isTripodMode
            ? {
                left: '50%',
                top: '6px',
                transform: 'translateX(-50%)',
                width: 'min(94%, 390px)',
                maxWidth: 'calc(100% - 10px)',
                backgroundColor: `rgba(5, 5, 8, ${effectiveBgOpacity})`,
              }
            : {
                left: '50%',
                top: '6px',
                transform: 'translateX(-50%)',
                width: 'min(80%, 262px)',
                maxWidth: 'calc(100% - 12px)',
                backgroundColor: `rgba(7, 7, 11, ${effectiveBgOpacity})`,
              }
          : {
              left: pos ? `${pos.left}px` : '50%',
              top: pos ? `${pos.top}px` : '8%',
              transform: pos ? 'none' : 'translateX(-50%)',
              width: 'min(90%, 326px)',
              maxWidth: 'calc(100% - 12px)',
              backgroundColor: `rgba(7, 7, 11, ${effectiveBgOpacity})`,
            }
      }
      className={`studio-blur group absolute z-20 flex flex-col overflow-hidden rounded-2xl border backdrop-blur-md touch-none transition-[width,border-color,box-shadow] duration-200 ${
        isLocked
          ? 'border-[#c8ff2e]/40 shadow-[0_12px_36px_rgba(0,0,0,0.72)]'
          : 'border-white/15 shadow-2xl'
      }`}
    >
      {/* Top Lens Alignment Indicator & Drag Header */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`flex items-center gap-0.5 border-b border-white/10 bg-white/[0.04] px-2 py-1 transition-opacity ${
          isLocked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
        } ${activeReadingDim ? 'opacity-65 group-hover:opacity-100' : 'opacity-100'}`}
      >
        <button
          type="button"
          onClick={cyclePromptMode}
          title={
            isTripodMode
              ? 'Tripod Mode (Bold for 3–6ft distance) — tap to switch to Free Drag'
              : isLocked
                ? 'Close Mode (Laptop / Arm’s length) — tap to switch to Tripod Distance Mode'
                : 'Free Drag — tap to lock near Camera Lens'
          }
          aria-label="Switch Teleprompter Mode"
          className={`flex h-7 items-center gap-1 rounded-lg px-1.5 text-[10px] font-bold transition-colors whitespace-nowrap ${
            isTripodMode
              ? 'bg-[#c8ff2e] text-black'
              : isLocked
                ? 'bg-[#c8ff2e]/18 text-[#c8ff2e]'
                : 'bg-white/10 text-white/75 hover:text-white'
          }`}
        >
          {isTripodMode ? (
            <Maximize2 className="h-3 w-3" />
          ) : isLocked ? (
            <Crosshair className="h-3 w-3" />
          ) : (
            <Move className="h-3 w-3" />
          )}
          <span>{isTripodMode ? 'Tripod' : isLocked ? 'Close' : 'Free'}</span>
        </button>

        {!isLocked && <GripHorizontal className="ml-0.5 h-3.5 w-3.5 shrink-0 text-white/40" />}

        {recording && settings.playing && (
          <span
            className={`ml-1 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold ${
              holdPausedUi
                ? 'bg-amber-400/20 text-amber-300'
                : settings.voiceSync && !voiceActiveUi && !bypassVoiceGate && !micMuted
                  ? 'bg-white/10 text-white/65'
                  : 'bg-[#c8ff2e]/18 text-[#c8ff2e]'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                holdPausedUi
                  ? 'bg-amber-400'
                  : settings.voiceSync && !voiceActiveUi && !bypassVoiceGate && !micMuted
                    ? 'bg-white/45'
                    : 'bg-[#c8ff2e] animate-pulse'
              }`}
            />
            {holdPausedUi
              ? 'Hold'
              : settings.voiceSync && !voiceActiveUi && !bypassVoiceGate && !micMuted
                ? 'Wait'
                : 'Live'}
          </span>
        )}

        <div className="flex-1" />

        <button
          type="button"
          onClick={handleRestart}
          title="Restart script from top (R)"
          aria-label="Restart script"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white/75 hover:bg-white/10 active:scale-95"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setShowSliders((v) => !v)}
          title="Tune speed, voice sync & size"
          aria-label="Adjust font and speed"
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
            showSliders ? 'bg-[#c8ff2e] text-black' : 'text-white/75 hover:bg-white/10'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onOpenEditor}
          className="h-7 shrink-0 rounded-lg border border-white/15 bg-black/45 px-2 text-[11px] font-semibold text-white hover:bg-white/15 whitespace-nowrap"
        >
          Edit
        </button>
        <button
          type="button"
          onClick={() => onChange({ enabled: false, playing: false })}
          title="Hide teleprompter"
          aria-label="Hide teleprompter"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white/70 hover:bg-white/10"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Narrow Eye-Line Focused Script Window */}
      <div
        ref={viewportRef}
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
        onPointerCancel={handleViewportPointerUp}
        onWheel={handleViewportWheel}
        title="Tap: Play/Pause · Hold: Pause while speaking · Drag: Scrub"
        className={`relative cursor-pointer overflow-hidden px-3 py-1.5 select-none ${
          isTripodMode
            ? 'h-[112px] sm:h-[128px]'
            : isLocked
              ? 'h-[76px] sm:h-[88px]'
              : 'h-28 max-h-[24vh] sm:h-32'
        }`}
        style={{
          maskImage: 'linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to bottom, #000 0%, #000 72%, transparent 100%)',
        }}
      >
        {/* Top Camera-Adjacent Reading Band */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute right-1.5 left-1.5 top-1 rounded-lg border-l-2 border-[#c8ff2e]/90 bg-white/[0.07] ${
            isTripodMode ? 'h-9' : 'h-7'
          }`}
        />
        <div
          ref={textRef}
          style={{
            fontSize: `${effectiveFontSize}px`,
            lineHeight: isTripodMode ? 1.24 : 1.28,
          }}
          className={`relative pb-24 text-white will-change-transform ${
            isTripodMode
              ? 'text-center font-semibold tracking-[0.01em]'
              : isLocked
                ? 'text-center font-medium'
                : 'text-left font-medium'
          }`}
        >
          <ScriptParagraphList paragraphs={paragraphs} />
        </div>

        {/* Hairline Scroll Progress Line */}
        <div className="pointer-events-none absolute right-2 bottom-0 left-2 h-[2px] overflow-hidden rounded-full bg-white/10">
          <div
            ref={progressBarRef}
            style={{ transform: 'scaleX(0)' }}
            className="h-full w-full origin-left bg-[#c8ff2e]/80 transition-transform duration-75"
          />
        </div>
      </div>

      {/* Compact Control Dock */}
      <div
        className={`flex flex-col border-t border-white/10 px-2 py-1.5 transition-opacity ${
          activeReadingDim ? 'opacity-65 group-hover:opacity-100' : 'opacity-100'
        }`}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onChange({ playing: !settings.playing })}
            aria-label={settings.playing ? 'Pause scroll' : 'Play scroll'}
            title="Play / Pause (Space)"
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition-colors ${
              settings.playing ? 'bg-[#c8ff2e] text-black' : 'bg-white/10 text-white hover:bg-white/20'
            }`}
          >
            {settings.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => onChange({ voiceSync: !settings.voiceSync })}
            title="Voice-Gated Scroll: moves while speaking, auto-pauses when silent"
            aria-label="Toggle Voice Sync"
            className={`flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-[10px] font-bold transition-colors ${
              settings.voiceSync
                ? 'border-[#c8ff2e]/60 bg-[#c8ff2e]/15 text-[#c8ff2e]'
                : 'border-white/12 bg-black/35 text-white/60 hover:text-white'
            }`}
          >
            <Mic className="h-3 w-3" />
            <span>Sync</span>
          </button>

          <button
            type="button"
            onClick={() => stepSpeed(-4)}
            aria-label="Slower scroll speed"
            title="Slower (Down Arrow)"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/12 bg-black/35 text-white/85 hover:bg-white/15 active:scale-95"
          >
            <Minus className="h-3 w-3" />
          </button>

          <button
            type="button"
            onClick={() => setShowSliders((v) => !v)}
            className="flex h-7 min-w-0 flex-1 items-center justify-center rounded-lg bg-white/[0.06] px-1.5 text-[10px] font-medium text-white/85 hover:bg-white/10"
          >
            <span className="truncate font-mono-num">{getSpeedFeelLabel(settings.speed)}</span>
          </button>

          <button
            type="button"
            onClick={() => stepSpeed(4)}
            aria-label="Faster scroll speed"
            title="Faster (Up Arrow)"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/12 bg-black/35 text-white/85 hover:bg-white/15 active:scale-95"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>

        {/* Fine Pace Presets, Distance Mode, Sliders & Noise Gate */}
        {showSliders && (
          <div className="mt-2 flex flex-col gap-2 border-t border-white/10 pt-2">
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-black/40 p-0.5">
              <button
                type="button"
                onClick={() => {
                  setPos(null);
                  onChange({ lensLock: true, distanceMode: 'close' });
                }}
                className={`h-7 rounded-md text-[10px] font-semibold transition-colors ${
                  isLocked && !isTripodMode ? 'bg-[#c8ff2e] text-black' : 'text-white/70 hover:text-white'
                }`}
              >
                Close (Desk)
              </button>
              <button
                type="button"
                onClick={() => {
                  setPos(null);
                  onChange({ lensLock: true, distanceMode: 'tripod' });
                }}
                className={`h-7 rounded-md text-[10px] font-semibold transition-colors ${
                  isTripodMode ? 'bg-[#c8ff2e] text-black' : 'text-white/70 hover:text-white'
                }`}
              >
                Tripod (3–6ft)
              </button>
              <button
                type="button"
                onClick={() => onChange({ lensLock: false })}
                className={`h-7 rounded-md text-[10px] font-semibold transition-colors ${
                  !isLocked ? 'bg-white text-black' : 'text-white/70 hover:text-white'
                }`}
              >
                Free Drag
              </button>
            </div>

            <div className="grid grid-cols-5 gap-1">
              {SPEED_PRESETS.map((preset) => {
                const active = Math.abs(settings.speed - preset.speed) <= 3;
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onChange({ speed: preset.speed })}
                    className={`h-7 rounded-lg text-[10px] font-semibold transition-colors ${
                      active
                        ? 'bg-[#c8ff2e] text-black'
                        : 'border border-white/10 bg-black/35 text-white/75 hover:border-white/25'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="flex flex-col gap-1 text-[10px] text-white/75">
                <span className="flex justify-between font-mono-num">
                  <span>Pace</span>
                  <span>{Math.round(settings.speed * 4.8)}w</span>
                </span>
                <input
                  type="range"
                  min={8}
                  max={160}
                  value={settings.speed}
                  onChange={(e) => onChange({ speed: Number(e.target.value) })}
                  className="h-1.5 w-full accent-[#c8ff2e]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[10px] text-white/75">
                <span className="flex justify-between font-mono-num">
                  <span>Size</span>
                  <span>{effectiveFontSize}pt</span>
                </span>
                <input
                  type="range"
                  min={isTripodMode ? 26 : 14}
                  max={36}
                  value={effectiveFontSize}
                  onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
                  className="h-1.5 w-full accent-[#c8ff2e]"
                />
              </label>
              <label className="flex flex-col gap-1 text-[10px] text-white/75">
                <span className="flex justify-between font-mono-num">
                  <span>Glass</span>
                  <span>{Math.round(effectiveBgOpacity * 100)}%</span>
                </span>
                <input
                  type="range"
                  min={20}
                  max={92}
                  value={Math.round(settings.bgOpacity * 100)}
                  onChange={(e) => onChange({ bgOpacity: Number(e.target.value) / 100 })}
                  className="h-1.5 w-full accent-[#c8ff2e]"
                />
              </label>
            </div>

            {settings.voiceSync && (
              <label className="flex flex-col gap-1 rounded-lg border border-white/10 bg-black/35 px-2 py-1.5 text-[10px] text-white/75">
                <span className="flex items-center justify-between font-mono-num">
                  <span>Mic Noise Gate (Fan filter)</span>
                  <span
                    className={
                      audioLevel >= settings.voiceThreshold && !micMuted
                        ? 'font-bold text-[#c8ff2e]'
                        : 'text-white/55'
                    }
                  >
                    {audioLevel >= settings.voiceThreshold && !micMuted ? 'Voice Active · ' : ''}
                    {Math.round(settings.voiceThreshold * 100)}%
                  </span>
                </span>
                <input
                  type="range"
                  min={2}
                  max={16}
                  step={1}
                  value={Math.round(settings.voiceThreshold * 100)}
                  onChange={(e) => onChange({ voiceThreshold: Number(e.target.value) / 100 })}
                  className="h-1.5 w-full accent-[#c8ff2e]"
                />
              </label>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => onChange({ autoStartOnRecord: !settings.autoStartOnRecord })}
                className="flex h-7 items-center justify-between rounded-lg border border-white/10 bg-black/35 px-2 text-[10px]"
              >
                <span className="text-white/75">Auto-Start</span>
                <span className={settings.autoStartOnRecord ? 'font-semibold text-[#c8ff2e]' : 'text-white/45'}>
                  {settings.autoStartOnRecord ? 'On' : 'Off'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onChange({ voiceSync: !settings.voiceSync })}
                className="flex h-7 items-center justify-between rounded-lg border border-white/10 bg-black/35 px-2 text-[10px]"
              >
                <span className="text-white/75">Voice Sync</span>
                <span className={settings.voiceSync ? 'font-semibold text-[#c8ff2e]' : 'text-white/45'}>
                  {settings.voiceSync ? 'On' : 'Off'}
                </span>
              </button>
            </div>

            <p className="text-[10px] leading-tight text-white/45">
              {isTripodMode
                ? 'Tripod Mode: High-contrast large bold text for 3–6ft distance + Voice Sync.'
                : 'Close Mode: Narrow eye-line strip near lens · Hold text to pause · Space/Arrows on laptop.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
