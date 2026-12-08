import React, { useRef, useState } from 'react';
import { Download, Loader2, MicOff, Sparkles, Volume2, X } from 'lucide-react';
import type { TeleprompterDistanceMode, VoiceName, VoiceoverTrack } from '../types/studio';
import { formatBytes, formatDuration } from '../utils/hardwareTier';
import {
  buildWavBlobFromPcmChunks,
  extractPcmFromWav,
  MAX_TTS_CHARS,
  MAX_VOICEOVER_MINUTES,
  splitScriptIntoTtsChunks,
  type WavFormatInfo,
} from '../utils/wavStitcher';

interface ScriptVoiceoverModalProps {
  open: boolean;
  script: string;
  speed: number;
  autoStartOnRecord: boolean;
  lensLock: boolean;
  distanceMode: TeleprompterDistanceMode;
  voiceSync: boolean;
  voiceover: VoiceoverTrack | null;
  useVoiceoverInTake: boolean;
  muteMicDuringVoiceover: boolean;
  onClose: () => void;
  onSaveScript: (text: string) => void;
  onChangeSpeed: (speed: number) => void;
  onToggleAutoStart: (val: boolean) => void;
  onToggleLensLock: (val: boolean) => void;
  onChangeDistanceMode: (mode: TeleprompterDistanceMode) => void;
  onToggleVoiceSync: (val: boolean) => void;
  onVoiceoverGenerated: (track: VoiceoverTrack | null) => void;
  onToggleUseVoiceover: (val: boolean) => void;
  onToggleMuteMic: (val: boolean) => void;
  onToast: (msg: string) => void;
}

const SPEED_OPTIONS = [
  { label: 'Slow', speed: 18 },
  { label: 'Natural', speed: 28 },
  { label: 'Steady', speed: 36 },
  { label: 'Crisp', speed: 48 },
  { label: 'Fast', speed: 64 },
] as const;

const VOICES: Array<{ id: VoiceName; label: string; tone: string }> = [
  { id: 'Kore', label: 'Kore', tone: 'Warm & Clear' },
  { id: 'Puck', label: 'Puck', tone: 'Upbeat Creator' },
  { id: 'Charon', label: 'Charon', tone: 'Deep Authority' },
  { id: 'Fenrir', label: 'Fenrir', tone: 'Bold Punchy' },
  { id: 'Zephyr', label: 'Zephyr', tone: 'Smooth Narrative' },
];

const STYLES = [
  'Energetic social media Reel creator with natural pauses',
  'Calm, engaging storyteller speaking directly to camera',
  'Crisp, authoritative tech reviewer',
  'Conversational Hinglish creator with punchy hook delivery',
];

export const ScriptVoiceoverModal: React.FC<ScriptVoiceoverModalProps> = ({
  open,
  script,
  speed,
  autoStartOnRecord,
  lensLock,
  distanceMode,
  voiceSync,
  voiceover,
  useVoiceoverInTake,
  muteMicDuringVoiceover,
  onClose,
  onSaveScript,
  onChangeSpeed,
  onToggleAutoStart,
  onToggleLensLock,
  onChangeDistanceMode,
  onToggleVoiceSync,
  onVoiceoverGenerated,
  onToggleUseVoiceover,
  onToggleMuteMic,
  onToast,
}) => {
  const [draft, setDraft] = useState(script);
  const [voiceName, setVoiceName] = useState<VoiceName>(voiceover?.voiceName || 'Kore');
  const [style, setStyle] = useState<string>(voiceover?.style || STYLES[0]);
  const [generating, setGenerating] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const wasOpenRef = useRef(false);

  React.useEffect(() => {
    if (open && !wasOpenRef.current) {
      setDraft(script);
      setErrorMsg('');
      setStatusMsg('');
    } else if (!open && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    wasOpenRef.current = open;
  }, [open, script]);

  if (!open) return null;

  const words = (draft.trim().match(/\S+/g) || []).length;
  const readSec = Math.round((words / 150) * 60);
  const readMins = Math.floor(readSec / 60);
  const readRemSec = readSec % 60;
  const readLabel =
    words === 0 ? '0s' : readSec < 60 ? `${readSec}s` : `${readMins}m ${readRemSec}s`;

  const handleSave = () => {
    onSaveScript(draft.slice(0, 150_000));
    onToast(
      autoStartOnRecord
        ? 'Script saved — auto-scrolls when recording starts'
        : 'Script saved to teleprompter',
    );
    onClose();
  };

  const handleCancelGeneration = () => {
    abortRef.current?.abort();
    abortRef.current = null;
  };

  const handleGenerateVoiceover = async (resumePartial = false) => {
    const clean = draft.trim();
    if (!clean) {
      setErrorMsg('Type or paste your script first.');
      return;
    }
    if (clean.length > MAX_TTS_CHARS) {
      setErrorMsg(
        `AI Voiceover supports up to ~${MAX_VOICEOVER_MINUTES} minutes (${MAX_TTS_CHARS.toLocaleString()} characters). Your script is ${clean.length.toLocaleString()} characters — trim it slightly for voiceover, or tap Save Script for teleprompter only.`,
      );
      return;
    }

    const chunks = splitScriptIntoTtsChunks(clean);
    if (!chunks.length) {
      setErrorMsg('Type or paste your script first.');
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setGenerating(true);
    setProgress({ current: 0, total: chunks.length });
    setErrorMsg('');
    setStatusMsg('');

    const canResumeExisting =
      resumePartial &&
      Boolean(voiceover?.isPartial) &&
      Boolean(voiceover?.chunkCount) &&
      (voiceover?.chunkCount ?? 0) < chunks.length &&
      voiceover?.totalChunks === chunks.length;

    const activeVoice = canResumeExisting && voiceover ? voiceover.voiceName : voiceName;
    const activeStyle = canResumeExisting && voiceover ? voiceover.style : style;
    if (canResumeExisting && voiceover) {
      setVoiceName(voiceover.voiceName);
      setStyle(voiceover.style);
    }

    const pcmParts: Uint8Array[] = [];
    let format: WavFormatInfo | undefined;
    let startIndex = 0;

    try {
      if (canResumeExisting && voiceover && voiceover.chunkCount) {
        const existingBuf = await voiceover.blob.arrayBuffer();
        const existingExtracted = extractPcmFromWav(existingBuf);
        format = existingExtracted.format;
        if (existingExtracted.pcm.byteLength > 0) {
          pcmParts.push(existingExtracted.pcm);
        }
        startIndex = voiceover.chunkCount;
      }

      let completedCount = startIndex;
      let interruptedReason: 'cancelled' | 'quota' | 'error' | null = null;
      let interruptedDetail = '';

      for (let i = startIndex; i < chunks.length; i++) {
        if (controller.signal.aborted) {
          interruptedReason = 'cancelled';
          break;
        }
        setProgress({ current: i + 1, total: chunks.length });

        try {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'audio/wav',
            },
            signal: controller.signal,
            body: JSON.stringify({
              text: chunks[i],
              voiceName: activeVoice,
              style: activeStyle,
              responseFormat: 'binary',
            }),
          });

          if (!res.ok) {
            let errText = 'Could not generate voiceover audio.';
            let quotaHit = res.status === 429;
            try {
              const payload = (await res.json()) as { error?: string; quotaExceeded?: boolean };
              if (payload.error) errText = payload.error;
              if (payload.quotaExceeded) quotaHit = true;
            } catch {
              // fallback generic
            }
            if (
              !quotaHit &&
              (errText.includes('429') ||
                errText.includes('RESOURCE_EXHAUSTED') ||
                errText.toLowerCase().includes('quota'))
            ) {
              quotaHit = true;
            }
            interruptedReason = quotaHit ? 'quota' : 'error';
            interruptedDetail = errText;
            break;
          }

          const wavBuf = await res.arrayBuffer();
          const extracted = extractPcmFromWav(wavBuf);
          if (!format) format = extracted.format;
          if (extracted.pcm.byteLength > 0) {
            pcmParts.push(extracted.pcm);
          }
          completedCount = i + 1;
        } catch (stepErr: unknown) {
          if ((stepErr as { name?: string })?.name === 'AbortError' || controller.signal.aborted) {
            interruptedReason = 'cancelled';
          } else {
            interruptedReason = 'error';
            interruptedDetail = stepErr instanceof Error ? stepErr.message : 'Network interruption.';
          }
          break;
        }
      }

      // If at least 1 chunk succeeded (even if API quota hit or user cancelled partway),
      // stitch and save everything generated so far instead of throwing away progress!
      if (pcmParts.length > 0 && completedCount > 0) {
        if (voiceover?.audioUrl) {
          URL.revokeObjectURL(voiceover.audioUrl);
        }

        const { blob, durationSec } = buildWavBlobFromPcmChunks(pcmParts, format);
        pcmParts.length = 0;
        const audioUrl = URL.createObjectURL(blob);
        const isPartial = completedCount < chunks.length;

        onVoiceoverGenerated({
          audioUrl,
          blob,
          voiceName: activeVoice,
          style: activeStyle,
          generatedAt: Date.now(),
          durationSec,
          chunkCount: completedCount,
          totalChunks: chunks.length,
          isPartial,
        });
        onToggleUseVoiceover(true);
        onSaveScript(draft.slice(0, 150_000));

        if (!isPartial) {
          onToast(
            chunks.length > 1
              ? `Studio voiceover ready (${formatDuration(durationSec)})`
              : 'Studio AI voiceover ready',
          );
        } else {
          const msg =
            interruptedReason === 'quota'
              ? `API limit hit at part ${completedCount + 1}/${chunks.length} — saved parts 1–${completedCount} (${formatDuration(durationSec)})!`
              : interruptedReason === 'cancelled'
                ? `Paused — saved parts 1–${completedCount} of ${chunks.length} (${formatDuration(durationSec)}).`
                : `Stopped at part ${completedCount + 1}/${chunks.length} — saved parts 1–${completedCount} (${formatDuration(durationSec)})!`;
          setStatusMsg(msg);
          onToast(`Saved generated audio up to part ${completedCount}/${chunks.length}`);
        }
        return;
      }

      // Nothing generated at all (failed on very first chunk)
      if (interruptedReason === 'cancelled') {
        setErrorMsg('Voiceover generation cancelled.');
      } else if (interruptedReason === 'quota') {
        setErrorMsg('API limit reached right now — wait a moment or check your API key quota.');
      } else {
        setErrorMsg(interruptedDetail || 'Voiceover generation failed.');
      }
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setErrorMsg('Voiceover generation cancelled.');
      } else {
        const msg = err instanceof Error ? err.message : 'Voiceover generation failed.';
        setErrorMsg(msg);
      }
    } finally {
      pcmParts.length = 0;
      abortRef.current = null;
      setGenerating(false);
      setProgress(null);
    }
  };

  const handleDownloadWav = () => {
    if (!voiceover) return;
    const a = document.createElement('a');
    a.href = voiceover.audioUrl;
    a.download = `AroniqaCam_Voiceover_${voiceover.voiceName}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const pct = progress && progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#070709] pt-safe pb-safe">
      {/* Header */}
      <header className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap">
            Script & Voiceover
          </h2>
          <span className="block truncate font-mono-num text-xs text-white/55">
            {words} words · ~{readLabel}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleSave}
            className="h-10 rounded-xl bg-white px-4 text-xs font-bold text-black hover:bg-white/90 whitespace-nowrap"
          >
            Save Script
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close editor"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 overflow-y-auto p-4 lg:grid lg:grid-cols-[1.25fr_1fr] lg:items-stretch">
        {/* Script Textarea + Teleprompter Pace */}
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between">
            <label htmlFor="scriptTextarea" className="text-xs font-semibold text-white/75">
              Teleprompter & Voiceover Script
            </label>
            {draft.length > 0 && (
              <button
                type="button"
                onClick={() => setDraft('')}
                className="text-xs font-medium text-white/50 hover:text-white"
              >
                Clear
              </button>
            )}
          </div>
          <textarea
            id="scriptTextarea"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write or paste up to 60 minutes (1 hour) of script here (Hindi, Hinglish, or English supported)..."
            className="min-h-[200px] flex-1 resize-none rounded-2xl border border-white/12 bg-[#131317] p-4 text-[15px] leading-relaxed text-white placeholder:text-white/35 focus:border-[#c8ff2e]/60 focus:outline-none"
          />

          {/* Teleprompter Pace & Auto-Start Bar */}
          <div className="flex flex-col gap-2.5 rounded-2xl border border-white/10 bg-[#131317] p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-white/85">Teleprompter Pace</span>
              <span className="font-mono-num text-[#c8ff2e]">~{Math.round(speed * 4.8)} WPM</span>
            </div>

            <div className="grid grid-cols-5 gap-1.5">
              {SPEED_OPTIONS.map((opt) => {
                const active = Math.abs(speed - opt.speed) <= 3;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => onChangeSpeed(opt.speed)}
                    className={`h-8 rounded-xl text-[11px] font-semibold transition-colors ${
                      active
                        ? 'bg-[#c8ff2e] text-black'
                        : 'border border-white/10 bg-black/30 text-white/75 hover:border-white/25'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <input
              type="range"
              min={8}
              max={160}
              value={speed}
              onChange={(e) => onChangeSpeed(Number(e.target.value))}
              aria-label="Teleprompter scroll speed"
              className="h-1.5 w-full accent-[#c8ff2e]"
            />

            <div className="flex items-center justify-between gap-2 pt-0.5 text-xs">
              <span className="text-white/80">Shooting Distance</span>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-black/40 p-0.5">
                <button
                  type="button"
                  onClick={() => onChangeDistanceMode('close')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    lensLock && distanceMode === 'close'
                      ? 'bg-[#c8ff2e] text-black'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  Close / Laptop
                </button>
                <button
                  type="button"
                  onClick={() => onChangeDistanceMode('tripod')}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    lensLock && distanceMode === 'tripod'
                      ? 'bg-[#c8ff2e] text-black'
                      : 'text-white/70 hover:text-white'
                  }`}
                >
                  Tripod (3–6ft)
                </button>
              </div>
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5 text-xs text-white/80">
              <span>Auto-scroll transcript when recording starts</span>
              <input
                type="checkbox"
                checked={autoStartOnRecord}
                onChange={(e) => onToggleAutoStart(e.target.checked)}
                className="h-4 w-4 accent-[#c8ff2e]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-white/80">
              <span>Top Lens-Lock (keeps eyes on camera lens)</span>
              <input
                type="checkbox"
                checked={lensLock}
                onChange={(e) => onToggleLensLock(e.target.checked)}
                className="h-4 w-4 accent-[#c8ff2e]"
              />
            </label>

            <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-white/80">
              <span>Voice-Sync Scroll (auto-pauses when silent)</span>
              <input
                type="checkbox"
                checked={voiceSync}
                onChange={(e) => onToggleVoiceSync(e.target.checked)}
                className="h-4 w-4 accent-[#c8ff2e]"
              />
            </label>
          </div>
        </div>

        {/* AI Voiceover Studio Panel */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-white/10 bg-[#131317] p-4">
          <div className="flex flex-col gap-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[#c8ff2e]" />
                <h3 className="font-display text-sm font-bold text-white">Generate Audio from Transcript</h3>
              </div>
              <span className="shrink-0 whitespace-nowrap rounded-lg border border-white/10 bg-black/30 px-2.5 py-0.5 font-mono-num text-[10px] text-[#c8ff2e]">
                Max 60 min
              </span>
            </div>
            <p className="text-xs leading-relaxed text-white/60">
              Supports short hooks up to 1-hour (60 min) scripts. Automatically splits long scripts into studio parts and stitches one seamless WAV track.
            </p>

            {/* Voice Picker */}
            <div>
              <span className="mb-1.5 block text-xs font-medium text-white/70">Voice Persona</span>
              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-2">
                {VOICES.map((v) => {
                  const active = voiceName === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      disabled={generating}
                      onClick={() => setVoiceName(v.id)}
                      className={`flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors disabled:opacity-60 ${
                        active
                          ? 'border-[#c8ff2e] bg-[#c8ff2e]/12 text-white'
                          : 'border-white/10 bg-black/25 text-white/70 hover:border-white/25'
                      }`}
                    >
                      <span className="text-xs font-semibold">{v.label}</span>
                      <span className="text-[11px] text-white/50">{v.tone}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Style Picker */}
            <div>
              <label htmlFor="voiceStyleSelect" className="mb-1.5 block text-xs font-medium text-white/70">
                Delivery Style
              </label>
              <select
                id="voiceStyleSelect"
                disabled={generating}
                value={style}
                onChange={(e) => setStyle(e.target.value)}
                className="h-11 w-full truncate rounded-xl border border-white/12 bg-black/40 pl-3 pr-8 text-xs text-white focus:border-[#c8ff2e] focus:outline-none disabled:opacity-60"
              >
                {STYLES.map((s) => (
                  <option key={s} value={s} className="bg-[#131317] text-white">
                    {s}
                  </option>
                ))}
              </select>
            </div>

            {generating && progress && (
              <div className="flex flex-col gap-1.5 rounded-xl border border-[#c8ff2e]/30 bg-black/40 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-white">
                    {progress.total > 1
                      ? `Generating part ${progress.current} of ${progress.total}`
                      : 'Generating studio voiceover'}
                  </span>
                  <span className="font-mono-num text-[#c8ff2e]">{pct}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    style={{ width: `${pct}%` }}
                    className="h-full rounded-full bg-[#c8ff2e] transition-[width] duration-200"
                  />
                </div>
              </div>
            )}

            {statusMsg && (
              <p className="rounded-xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 px-3 py-2 text-xs text-[#e2ff8f]">
                {statusMsg}
              </p>
            )}

            {errorMsg && (
              <p className="rounded-xl border border-[#ff2d55]/40 bg-[#ff2d55]/10 px-3 py-2 text-xs text-[#ff8aa0]">
                {errorMsg}
              </p>
            )}

            {/* Generated Track Preview */}
            {voiceover && !generating && (
              <div className="flex flex-col gap-2.5 rounded-xl border border-white/10 bg-black/35 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-semibold text-[#c8ff2e]">
                    <Volume2 className="h-4 w-4 shrink-0" />
                    <span>
                      {voiceover.voiceName}
                      {voiceover.durationSec ? ` · ${formatDuration(voiceover.durationSec)}` : ''}
                      {` · ${formatBytes(voiceover.blob.size)}`}
                      {voiceover.isPartial && voiceover.chunkCount && voiceover.totalChunks
                        ? ` (Parts 1–${voiceover.chunkCount}/${voiceover.totalChunks})`
                        : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={handleDownloadWav}
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-white/80 hover:text-white"
                  >
                    <Download className="h-3.5 w-3.5" />
                    WAV
                  </button>
                </div>
                <audio controls src={voiceover.audioUrl} className="h-9 w-full" />

                <label className="flex cursor-pointer items-center justify-between gap-2 pt-1 text-xs text-white/85">
                  <span>Use AI voiceover while recording</span>
                  <input
                    type="checkbox"
                    checked={useVoiceoverInTake}
                    onChange={(e) => onToggleUseVoiceover(e.target.checked)}
                    className="h-4 w-4 accent-[#c8ff2e]"
                  />
                </label>

                {useVoiceoverInTake && (
                  <label className="flex cursor-pointer items-center justify-between gap-2 text-xs text-white/65">
                    <span className="flex items-center gap-1.5">
                      <MicOff className="h-3.5 w-3.5" />
                      Mute live mic (prevents echo)
                    </span>
                    <input
                      type="checkbox"
                      checked={muteMicDuringVoiceover}
                      onChange={(e) => onToggleMuteMic(e.target.checked)}
                      className="h-4 w-4 accent-[#c8ff2e]"
                    />
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {voiceover?.isPartial &&
              voiceover.chunkCount &&
              voiceover.totalChunks &&
              voiceover.chunkCount < voiceover.totalChunks &&
              !generating && (
                <button
                  type="button"
                  onClick={() => void handleGenerateVoiceover(true)}
                  className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-xs font-bold text-black transition-transform hover:bg-white/90 active:scale-[0.98] whitespace-nowrap"
                >
                  <Sparkles className="h-4 w-4" />
                  {(() => {
                    const left = voiceover.totalChunks - voiceover.chunkCount;
                    return `Resume (${left} ${left === 1 ? 'part' : 'parts'} left)`;
                  })()}
                </button>
              )}
            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerateVoiceover(false)}
              className={`flex h-12 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-bold transition-transform active:scale-[0.98] disabled:opacity-60 ${
                voiceover?.isPartial && !generating
                  ? 'border border-white/15 bg-white/10 text-white hover:bg-white/15'
                  : 'bg-[#c8ff2e] text-black hover:bg-[#d5ff5c]'
              }`}
            >
              {generating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Generating...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  {voiceover ? 'Regenerate All' : 'Generate AI Voiceover'}
                </>
              )}
            </button>
            {generating && (
              <button
                type="button"
                onClick={handleCancelGeneration}
                className="h-12 rounded-xl border border-white/20 px-4 text-xs font-semibold text-white hover:bg-white/10"
              >
                Save & Pause
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
