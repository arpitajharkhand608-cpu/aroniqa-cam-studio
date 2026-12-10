import React from 'react';
import { Check, Mic, MicOff, Sparkles, X } from 'lucide-react';
import type { AudioDeviceOption } from '../hooks/useCameraStudio';
import type { VoiceoverTrack } from '../types/studio';
import { formatDuration } from '../utils/hardwareTier';

interface MicSheetProps {
  open: boolean;
  mics: AudioDeviceOption[];
  selectedMicId: string;
  micMuted: boolean;
  audioLevel: number;
  recording?: boolean;
  voiceoverTrack: VoiceoverTrack | null;
  useVoiceoverInTake: boolean;
  onClose: () => void;
  onSelectMic: (id: string) => void;
  onToggleMute: (muted: boolean) => void;
  onToggleUseVoiceover: (val: boolean) => void;
}

export const MicSheet: React.FC<MicSheetProps> = ({
  open,
  mics,
  selectedMicId,
  micMuted,
  audioLevel,
  recording = false,
  voiceoverTrack,
  useVoiceoverInTake,
  onClose,
  onSelectMic,
  onToggleMute,
  onToggleUseVoiceover,
}) => {
  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/65 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-3xl border border-white/10 bg-[#131317] px-5 pt-3 pb-safe md:rounded-2xl md:p-6 max-h-[85vh] overflow-y-auto"
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 md:hidden" />

        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="font-display text-base font-bold text-white">Audio Studio</h2>
            <p className="text-xs text-white/55">
              {recording
                ? 'Recording active — mic selection locked for clean audio'
                : 'Auto-switches Bluetooth, USB & Wired mics cleanly'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close audio sheet"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Live VU Meter */}
        <div className="mb-4 rounded-xl border border-white/10 bg-black/35 p-3">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-medium text-white/80">Live Input Level</span>
            <button
              type="button"
              onClick={() => onToggleMute(!micMuted)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold ${
                micMuted ? 'bg-[#ff2d55]/20 text-[#ff8aa0]' : 'bg-white/10 text-white'
              }`}
            >
              {micMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5 text-[#c8ff2e]" />}
              {micMuted ? 'Muted' : 'Live'}
            </button>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              style={{ width: `${micMuted ? 0 : Math.round(audioLevel * 100)}%` }}
              className={`h-full rounded-full transition-[width] duration-75 ${
                audioLevel > 0.85 ? 'bg-[#ff2d55]' : 'bg-[#c8ff2e]'
              }`}
            />
          </div>
        </div>

        {voiceoverTrack && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#c8ff2e]/35 bg-[#c8ff2e]/10 px-3.5 py-2.5">
            <div className="flex items-center gap-2 text-xs text-white">
              <Sparkles className="h-4 w-4 text-[#c8ff2e]" />
              <span>
                AI Voiceover ({voiceoverTrack.voiceName}
                {voiceoverTrack.durationSec ? ` · ${formatDuration(voiceoverTrack.durationSec)}` : ''})
              </span>
            </div>
            <input
              type="checkbox"
              checked={useVoiceoverInTake}
              onChange={(e) => onToggleUseVoiceover(e.target.checked)}
              className="h-4 w-4 accent-[#c8ff2e]"
            />
          </div>
        )}

        <div className="divide-y divide-white/8">
          {mics.length === 0 ? (
            <p className="py-4 text-xs text-white/55">No microphones exposed by browser.</p>
          ) : (
            mics.map((m) => {
              const active = m.deviceId === selectedMicId;
              return (
                <button
                  key={m.deviceId}
                  type="button"
                  disabled={recording}
                  onClick={() => {
                    onSelectMic(m.deviceId);
                    onClose();
                  }}
                  className="flex min-h-[52px] w-full items-center justify-between gap-3 py-2.5 text-left hover:bg-white/[0.03] disabled:opacity-50"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Mic className={`h-4 w-4 shrink-0 ${active ? 'text-[#c8ff2e]' : 'text-white/50'}`} />
                    <div className="min-w-0">
                      <div className={`truncate text-xs font-semibold ${active ? 'text-[#c8ff2e]' : 'text-white'}`}>
                        {m.label}
                      </div>
                      <div className="text-[11px] text-white/50">{m.kindLabel}</div>
                    </div>
                  </div>
                  {active && <Check className="h-4 w-4 shrink-0 text-[#c8ff2e]" />}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
