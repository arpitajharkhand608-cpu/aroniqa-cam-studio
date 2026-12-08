import React from 'react';
import { Smartphone, X } from 'lucide-react';

interface InstallSheetProps {
  open: boolean;
  isIOS: boolean;
  onClose: () => void;
}

export const InstallSheet: React.FC<InstallSheetProps> = ({ open, isIOS, onClose }) => {
  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-3xl border border-white/10 bg-[#131317] px-5 pt-3 pb-safe md:rounded-2xl md:p-6"
      >
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-white/20 md:hidden" />
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Smartphone className="h-5 w-5 text-[#c8ff2e]" />
            <h2 className="font-display text-base font-bold text-white">Install Aroniqa Cam</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install guide"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="text-sm leading-relaxed text-white/75">
          {isIOS
            ? 'In Safari, tap the Share button at the bottom of your screen, then choose "Add to Home Screen" to launch Aroniqa Cam full-screen.'
            : 'In Chrome or Edge, open the browser menu (⋮) and tap "Install app" or "Add to Home screen" for standalone camera performance.'}
        </p>

        <button
          type="button"
          onClick={onClose}
          className="mt-5 h-11 w-full rounded-xl bg-white text-sm font-bold text-black hover:bg-white/90"
        >
          Got it
        </button>
      </div>
    </div>
  );
};
