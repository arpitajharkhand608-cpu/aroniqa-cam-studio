import React from 'react';
import {
  Camera,
  Check,
  Layers,
  RefreshCw,
  Smartphone,
  SplitSquareVertical,
  Unplug,
  Usb,
  X,
} from 'lucide-react';
import type { VideoDeviceOption } from '../hooks/useCameraStudio';

interface CableConnectModalProps {
  open: boolean;
  cameras: VideoDeviceOption[];
  selectedCameraId: string;
  usbCompanionDeviceId: string;
  usbCompanionMode: 'none' | 'dual-pip' | 'dual-split';
  isBusy: boolean;
  onClose: () => void;
  onScanUsb: () => void;
  onUseAsMainCam: (deviceId: string) => void;
  onUseUsbDualCam: (deviceId: string, label: string, mode: 'dual-pip' | 'dual-split') => void;
  onDisconnectUsbDualCam: () => void;
  onOpenWirelessQr: () => void;
}

export const CableConnectModal: React.FC<CableConnectModalProps> = ({
  open,
  cameras,
  selectedCameraId,
  usbCompanionDeviceId,
  usbCompanionMode,
  isBusy,
  onClose,
  onScanUsb,
  onUseAsMainCam,
  onUseUsbDualCam,
  onDisconnectUsbDualCam,
  onOpenWirelessQr,
}) => {
  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 md:items-center md:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-t-3xl border border-white/10 bg-[#131317] px-5 pt-4 pb-6 md:rounded-2xl md:p-6"
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 text-[#c8ff2e]">
              <Usb className="h-4 w-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-white">
                USB Cable Camera Connect
              </h2>
              <p className="text-xs text-white/55">
                Use phone over USB cable as Main Cam or Laptop + Phone Dual-Cam
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close USB cable connect"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/12 text-white/80 hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Detected USB & Built-in Cameras */}
        <div className="mb-4 rounded-2xl border border-white/10 bg-black/35 p-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white/80">
              Detected Cameras ({cameras.length})
            </span>
            <button
              type="button"
              disabled={isBusy}
              onClick={onScanUsb}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 text-[11px] font-semibold text-white hover:bg-white/15 disabled:opacity-45"
            >
              <RefreshCw className="h-3 w-3 text-[#c8ff2e]" />
              Scan USB
            </button>
          </div>

          {cameras.length === 0 ? (
            <p className="py-3 text-center text-xs text-white/55">
              Tap <span className="font-semibold text-white">Scan USB</span> after plugging your cable to detect phone/USB cameras.
            </p>
          ) : (
            <div className="space-y-2">
              {cameras.map((cam) => {
                const isMain = cam.deviceId === selectedCameraId;
                const isUsbDual = cam.deviceId === usbCompanionDeviceId && usbCompanionMode !== 'none';
                return (
                  <div
                    key={cam.deviceId}
                    className={`rounded-xl border p-3 ${
                      isMain || isUsbDual
                        ? 'border-[#c8ff2e]/60 bg-[#c8ff2e]/8'
                        : 'border-white/10 bg-black/30'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Camera className="h-3.5 w-3.5 shrink-0 text-[#c8ff2e]" />
                          <span className="truncate text-xs font-bold text-white">{cam.label}</span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-white/50">
                          {cam.kindLabel}
                          {isMain ? ' · Active Main Cam' : isUsbDual ? ` · Active ${usbCompanionMode}` : ''}
                        </div>
                      </div>
                      {(isMain || isUsbDual) && <Check className="h-4 w-4 shrink-0 text-[#c8ff2e]" />}
                    </div>

                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={isBusy || isMain}
                        onClick={() => onUseAsMainCam(cam.deviceId)}
                        className="h-8 rounded-lg bg-white px-2.5 text-[11px] font-bold text-black hover:bg-white/90 disabled:opacity-40"
                      >
                        {isMain ? 'Main Cam Active' : 'Use as Main Cam'}
                      </button>

                      {!isMain && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onUseUsbDualCam(cam.deviceId, cam.label, 'dual-pip')}
                            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors disabled:opacity-45 ${
                              isUsbDual && usbCompanionMode === 'dual-pip'
                                ? 'border-[#c8ff2e] bg-[#c8ff2e]/20 text-[#c8ff2e]'
                                : 'border-white/15 bg-black/40 text-white/85 hover:border-white/35'
                            }`}
                          >
                            <Layers className="h-3 w-3" />
                            Dual PiP
                          </button>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onUseUsbDualCam(cam.deviceId, cam.label, 'dual-split')}
                            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors disabled:opacity-45 ${
                              isUsbDual && usbCompanionMode === 'dual-split'
                                ? 'border-[#c8ff2e] bg-[#c8ff2e]/20 text-[#c8ff2e]'
                                : 'border-white/15 bg-black/40 text-white/85 hover:border-white/35'
                            }`}
                          >
                            <SplitSquareVertical className="h-3 w-3" />
                            Dual Split
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {usbCompanionMode !== 'none' && (
            <button
              type="button"
              disabled={isBusy}
              onClick={onDisconnectUsbDualCam}
              className="mt-3 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-[#ff2d55]/40 bg-[#ff2d55]/10 text-xs font-semibold text-[#ff8aa0] hover:bg-[#ff2d55]/20"
            >
              <Unplug className="h-3.5 w-3.5" />
              Stop USB Dual-Cam
            </button>
          )}
        </div>

        {/* Clear Android USB Popup Instructions */}
        <div className="space-y-2 rounded-2xl border border-white/10 bg-black/25 p-3.5 text-[11px] leading-relaxed text-white/70">
          <div className="font-semibold text-white">Android Phone ko USB Cable se kaise connect karein?</div>
          <p>
            <span className="font-semibold text-[#c8ff2e]">Option 1 (Direct USB Webcam):</span> Phone ke USB popup me <span className="font-semibold text-white">Webcam</span> select karein (Android 14+), ya phone + laptop me <span className="font-semibold text-white">Iriun / Camo</span> USB mode chalakar upar <span className="font-semibold text-white">Scan USB</span> dabayein.
          </p>
          <p>
            <span className="font-semibold text-[#c8ff2e]">Option 2 (Sabhi Android Phones — USB Tethering):</span> Phone USB popup me <span className="font-semibold text-white">USB Tethering</span> ON karein (File Transfer / PTP video camera nahi chalata), phir QR se wire ke upar instant auto-connect karein.
          </p>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenWirelessQr();
            }}
            className="mt-1 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-[#c8ff2e]/40 bg-[#c8ff2e]/10 text-xs font-bold text-[#c8ff2e] hover:bg-[#c8ff2e]/20"
          >
            <Smartphone className="h-3.5 w-3.5" />
            USB Tethering ON hai? QR se Auto-Connect Karein
          </button>
        </div>
      </div>
    </div>
  );
};
