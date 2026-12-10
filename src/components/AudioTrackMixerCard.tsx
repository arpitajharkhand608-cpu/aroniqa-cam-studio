import React, { useEffect, useRef, useState } from 'react';
import { Disc3, Loader2, Mic, Music, Sparkles, Square, Upload, Volume2, X } from 'lucide-react';
import type { AudioMixTrack, VoiceoverTrack } from '../types/studio';
import { formatDuration } from '../utils/hardwareTier';
import {
  createStudioBgmLoop,
  probeAudioDuration,
  type StudioBgmPreset,
} from '../utils/mediaImport';

interface AudioTrackMixerCardProps {
  showOriginalSlider?: boolean;
  originalVolume?: number;
  onChangeOriginalVolume?: (vol: number) => void;
  bgmTrack: AudioMixTrack | null;
  onChangeBgmTrack: (track: AudioMixTrack | null) => void;
  voiceoverTrack: AudioMixTrack | null;
  onChangeVoiceoverTrack: (track: AudioMixTrack | null) => void;
  studioAiVoiceover?: VoiceoverTrack | null;
  disabled?: boolean;
  onToast: (msg: string) => void;
}

export const AudioTrackMixerCard: React.FC<AudioTrackMixerCardProps> = ({
  showOriginalSlider = false,
  originalVolume = 1,
  onChangeOriginalVolume,
  bgmTrack,
  onChangeBgmTrack,
  voiceoverTrack,
  onChangeVoiceoverTrack,
  studioAiVoiceover,
  disabled = false,
  onToast,
}) => {
  const [openPicker, setOpenPicker] = useState<'none' | 'bgm' | 'vo'>('none');
  const [busyPreset, setBusyPreset] = useState<StudioBgmPreset | null>(null);
  const [isRecordingVo, setIsRecordingVo] = useState(false);
  const [voRecSec, setVoRecSec] = useState(0);

  const bgmFileInputRef = useRef<HTMLInputElement | null>(null);
  const voFileInputRef = useRef<HTMLInputElement | null>(null);
  const voRecorderRef = useRef<MediaRecorder | null>(null);
  const voStreamRef = useRef<MediaStream | null>(null);
  const voTimerRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      clearInterval(voTimerRef.current);
      try {
        if (voRecorderRef.current && voRecorderRef.current.state !== 'inactive') {
          voRecorderRef.current.stop();
        }
      } catch {
        // noop
      }
      voStreamRef.current?.getTracks().forEach((t) => t.stop());
      voStreamRef.current = null;
    };
  }, []);

  const handleBgmFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const durationSec = await probeAudioDuration(file);
    onChangeBgmTrack({
      id: `bgm-file-${Date.now()}`,
      name: file.name,
      blob: file,
      durationSec,
      volume: 0.25,
    });
    setOpenPicker('none');
    onToast(`BGM added: ${file.name}`);
  };

  const handleApplyBgmPreset = async (preset: StudioBgmPreset) => {
    if (disabled || busyPreset) return;
    setBusyPreset(preset);
    try {
      const track = await createStudioBgmLoop(preset);
      onChangeBgmTrack(track);
      setOpenPicker('none');
      onToast(`${track.name} added`);
    } catch {
      onToast('Could not generate studio beat.');
    } finally {
      setBusyPreset(null);
    }
  };

  const handleVoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const durationSec = await probeAudioDuration(file);
    onChangeVoiceoverTrack({
      id: `vo-file-${Date.now()}`,
      name: file.name,
      blob: file,
      durationSec,
      volume: 1,
    });
    setOpenPicker('none');
    onToast(`Voiceover added: ${file.name}`);
  };

  const handleUseStudioAiVo = () => {
    if (!studioAiVoiceover) return;
    onChangeVoiceoverTrack({
      id: `vo-ai-${studioAiVoiceover.generatedAt}`,
      name: `AI Voice (${studioAiVoiceover.voiceName})`,
      blob: studioAiVoiceover.blob,
      durationSec: studioAiVoiceover.durationSec,
      volume: 1,
    });
    setOpenPicker('none');
    onToast(`Attached AI Voiceover (${studioAiVoiceover.voiceName})`);
  };

  const stopMicVoiceover = () => {
    clearInterval(voTimerRef.current);
    try {
      if (voRecorderRef.current && voRecorderRef.current.state !== 'inactive') {
        voRecorderRef.current.stop();
      }
    } catch {
      // noop
    }
  };

  const startMicVoiceover = async () => {
    if (disabled || isRecordingVo) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToast('Mic voiceover recording is unsupported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      voStreamRef.current = stream;
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(stream);
      voRecorderRef.current = rec;

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      rec.onstop = async () => {
        clearInterval(voTimerRef.current);
        stream.getTracks().forEach((t) => t.stop());
        voStreamRef.current = null;
        voRecorderRef.current = null;
        setIsRecordingVo(false);
        setVoRecSec(0);

        const mime = rec.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mime });
        if (blob.size > 256) {
          const durationSec = await probeAudioDuration(blob);
          onChangeVoiceoverTrack({
            id: `vo-mic-${Date.now()}`,
            name: 'Mic Voiceover',
            blob,
            durationSec,
            volume: 1,
          });
          setOpenPicker('none');
          onToast('Extra Voiceover recorded & attached!');
        }
      };

      setVoRecSec(0);
      setIsRecordingVo(true);
      const startedAt = Date.now();
      voTimerRef.current = window.setInterval(() => {
        setVoRecSec(Math.floor((Date.now() - startedAt) / 1000));
      }, 250);

      rec.start(250);
    } catch {
      onToast('Allow microphone permission to record Extra Voiceover.');
      setIsRecordingVo(false);
    }
  };

  const hasAnyExtra = Boolean(bgmTrack || voiceoverTrack);

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3 space-y-2.5">
      <input
        ref={bgmFileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleBgmFileSelected}
        className="hidden"
      />
      <input
        ref={voFileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleVoFileSelected}
        className="hidden"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Music className="h-4 w-4 text-[#c8ff2e]" />
          <span className="text-xs font-semibold text-white">BGM &amp; Extra Voiceover</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={disabled || isRecordingVo}
            onClick={() => setOpenPicker((p) => (p === 'bgm' ? 'none' : 'bgm'))}
            className={`flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-bold transition-colors disabled:opacity-50 ${
              bgmTrack || openPicker === 'bgm'
                ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                : 'border-white/15 bg-black/40 text-white/85 hover:border-white/35'
            }`}
          >
            <Disc3 className="h-3 w-3" />
            <span>{bgmTrack ? 'BGM ✓' : '+ Add BGM'}</span>
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => setOpenPicker((p) => (p === 'vo' ? 'none' : 'vo'))}
            className={`flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-bold transition-colors disabled:opacity-50 ${
              voiceoverTrack || openPicker === 'vo' || isRecordingVo
                ? 'border-[#c8ff2e] bg-[#c8ff2e]/15 text-[#c8ff2e]'
                : 'border-white/15 bg-black/40 text-white/85 hover:border-white/35'
            }`}
          >
            <Mic className="h-3 w-3" />
            <span>{voiceoverTrack ? 'Voiceover ✓' : '+ Extra Voiceover'}</span>
          </button>
        </div>
      </div>

      {/* BGM Picker Drawer */}
      {openPicker === 'bgm' && (
        <div className="space-y-2 rounded-xl border border-white/10 bg-black/45 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-white/75">
              Choose Background Music (loops automatically)
            </span>
            <button
              type="button"
              onClick={() => setOpenPicker('none')}
              className="text-[10px] text-white/55 hover:text-white"
            >
              Close
            </button>
          </div>

          <button
            type="button"
            disabled={disabled}
            onClick={() => bgmFileInputRef.current?.click()}
            className="flex h-9 w-full items-center justify-center gap-1.5 rounded-lg bg-[#c8ff2e] px-3 text-xs font-bold text-black hover:bg-[#d5ff5c] disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Upload Song / MP3 from Phone</span>
          </button>

          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { key: 'chill', label: 'Lo-Fi Chill' },
                { key: 'upbeat', label: 'Upbeat Reel' },
                { key: 'cinematic', label: 'Cinema Pad' },
              ] as Array<{ key: StudioBgmPreset; label: string }>
            ).map((preset) => (
              <button
                key={preset.key}
                type="button"
                disabled={disabled || Boolean(busyPreset)}
                onClick={() => void handleApplyBgmPreset(preset.key)}
                className="flex h-8 items-center justify-center gap-1 rounded-lg border border-white/15 bg-white/[0.06] px-2 text-[10px] font-semibold text-white/85 hover:border-[#c8ff2e]/60 hover:text-[#c8ff2e] disabled:opacity-50"
              >
                {busyPreset === preset.key ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Sparkles className="h-3 w-3 text-[#c8ff2e]" />
                )}
                <span className="truncate">{preset.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Extra Voiceover Picker Drawer */}
      {openPicker === 'vo' && (
        <div className="space-y-2 rounded-xl border border-white/10 bg-black/45 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-white/75">
              Add Extra Voiceover / Dubbing
            </span>
            {!isRecordingVo && (
              <button
                type="button"
                onClick={() => setOpenPicker('none')}
                className="text-[10px] text-white/55 hover:text-white"
              >
                Close
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {isRecordingVo ? (
              <button
                type="button"
                onClick={stopMicVoiceover}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#ff2d55] px-3 text-xs font-bold text-white animate-pulse"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                <span>Stop Recording ({formatDuration(voRecSec)})</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => void startMicVoiceover()}
                className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#c8ff2e] px-3 text-xs font-bold text-black hover:bg-[#d5ff5c] disabled:opacity-50"
              >
                <Mic className="h-3.5 w-3.5" />
                <span>Record Mic Voice</span>
              </button>
            )}

            <button
              type="button"
              disabled={disabled || isRecordingVo}
              onClick={() => voFileInputRef.current?.click()}
              className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/15 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5 text-[#c8ff2e]" />
              <span>Upload Audio</span>
            </button>
          </div>

          {studioAiVoiceover && (
            <button
              type="button"
              disabled={disabled || isRecordingVo}
              onClick={handleUseStudioAiVo}
              className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[#c8ff2e]/45 bg-[#c8ff2e]/10 px-3 text-[11px] font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Use Studio AI Voiceover ({studioAiVoiceover.voiceName})</span>
            </button>
          )}
        </div>
      )}

      {/* Active Track Mixers */}
      {hasAnyExtra && (
        <div className="space-y-2 border-t border-white/10 pt-2">
          {showOriginalSlider && onChangeOriginalVolume && (
            <div className="flex items-center gap-2 text-[11px]">
              <Volume2 className="h-3.5 w-3.5 shrink-0 text-white/60" />
              <span className="w-24 shrink-0 text-white/75">Original Audio</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                disabled={disabled}
                value={Math.round(originalVolume * 100)}
                onChange={(e) => onChangeOriginalVolume(Number(e.target.value) / 100)}
                className="flex-1 accent-[#c8ff2e]"
              />
              <span className="w-8 text-right font-mono-num text-[10px] text-white/75">
                {Math.round(originalVolume * 100)}%
              </span>
            </div>
          )}

          {bgmTrack && (
            <div className="space-y-1 rounded-lg bg-black/35 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-semibold text-[#c8ff2e]">
                  BGM: {bgmTrack.name}
                  {bgmTrack.durationSec ? ` (${formatDuration(bgmTrack.durationSec)})` : ''}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChangeBgmTrack(null)}
                  aria-label="Remove BGM"
                  className="text-white/55 hover:text-[#ff8aa0]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <span className="w-16 shrink-0 text-white/60">BGM Vol</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={disabled}
                  value={Math.round(bgmTrack.volume * 100)}
                  onChange={(e) =>
                    onChangeBgmTrack({ ...bgmTrack, volume: Number(e.target.value) / 100 })
                  }
                  className="flex-1 accent-[#c8ff2e]"
                />
                <span className="w-8 text-right font-mono-num text-white/75">
                  {Math.round(bgmTrack.volume * 100)}%
                </span>
              </div>
            </div>
          )}

          {voiceoverTrack && (
            <div className="space-y-1 rounded-lg bg-black/35 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-semibold text-[#c8ff2e]">
                  Voiceover: {voiceoverTrack.name}
                  {voiceoverTrack.durationSec ? ` (${formatDuration(voiceoverTrack.durationSec)})` : ''}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onChangeVoiceoverTrack(null)}
                  aria-label="Remove extra voiceover"
                  className="text-white/55 hover:text-[#ff8aa0]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 text-[10px]">
                <span className="w-16 shrink-0 text-white/60">Voice Vol</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  disabled={disabled}
                  value={Math.round(voiceoverTrack.volume * 100)}
                  onChange={(e) =>
                    onChangeVoiceoverTrack({ ...voiceoverTrack, volume: Number(e.target.value) / 100 })
                  }
                  className="flex-1 accent-[#c8ff2e]"
                />
                <span className="w-8 text-right font-mono-num text-white/75">
                  {Math.round(voiceoverTrack.volume * 100)}%
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
