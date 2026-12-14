import React from 'react';
import { Film, Upload, X } from 'lucide-react';
import type { RecordedClip } from '../types/studio';
import { formatBytes, formatDuration } from '../utils/hardwareTier';

interface GalleryModalProps {
  open: boolean;
  clips: RecordedClip[];
  onClose: () => void;
  onSelectClip: (clip: RecordedClip) => void;
  onImportMedia?: () => void;
}

export const GalleryModal: React.FC<GalleryModalProps> = ({
  open,
  clips,
  onClose,
  onSelectClip,
  onImportMedia,
}) => {
  if (!open) return null;

  const totalBytes = clips.reduce((acc, c) => acc + c.size, 0);

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#070709] pt-safe pb-safe">
      <header className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-bold text-white">Local Reels Gallery</h2>
          <p className="truncate font-mono-num text-xs text-white/55">
            {clips.length} clip{clips.length === 1 ? '' : 's'} · {formatBytes(totalBytes)} · stored on device
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onImportMedia && (
            <button
              type="button"
              onClick={onImportMedia}
              className="flex h-10 items-center gap-1.5 rounded-xl bg-[#c8ff2e] px-2.5 text-xs font-bold text-black hover:bg-[#d5ff5c] sm:px-3"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span className="sm:hidden">Upload</span>
              <span className="hidden sm:inline">Upload Video / Photo</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close gallery"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4">
        {clips.length === 0 ? (
          <div className="flex h-full min-h-[300px] flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-white/12 bg-[#131317]">
              <Film className="h-6 w-6 text-white/45" />
            </div>
            <p className="font-display text-sm font-semibold text-white">No recordings yet</p>
            <p className="mt-1 max-w-xs text-xs text-white/55">
              Record a take or upload any video or photo from your phone gallery to add captions, BGM &amp; voiceover.
            </p>
            {onImportMedia && (
              <button
                type="button"
                onClick={onImportMedia}
                className="mt-4 flex h-10 items-center gap-2 rounded-full bg-[#c8ff2e] px-4 text-xs font-bold text-black hover:bg-[#d5ff5c]"
              >
                <Upload className="h-4 w-4" />
                <span>Upload from Phone Gallery</span>
              </button>
            )}
          </div>
        ) : (
          <div className="mx-auto grid max-w-6xl grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {clips.map((clip) => (
              <button
                key={clip.id}
                type="button"
                onClick={() => onSelectClip(clip)}
                className="group relative aspect-[9/13] overflow-hidden rounded-2xl border border-white/10 bg-[#131317] text-left focus-visible:outline-2 focus-visible:outline-[#c8ff2e]"
              >
                {clip.thumb ? (
                  <img
                    src={clip.thumb}
                    alt={clip.name}
                    loading="lazy"
                    className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-white/25">
                    <Film className="h-8 w-8" />
                  </div>
                )}

                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-black/35" />

                <div className="absolute top-2.5 right-2.5 left-2.5 flex items-center justify-between font-mono-num text-[11px] font-bold">
                  <span className="text-[#c8ff2e]">
                    {clip.aspect} · {clip.isMp4 ? 'MP4' : 'WEBM'}
                  </span>
                  <span className="text-white">{formatDuration(clip.duration)}</span>
                </div>

                <div className="absolute right-2.5 bottom-2.5 left-2.5">
                  <div className="font-mono-num text-xs font-bold text-white">{formatBytes(clip.size)}</div>
                  <div className="mt-0.5 text-[11px] text-white/60">
                    {new Date(clip.date).toLocaleDateString()} ·{' '}
                    {new Date(clip.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
