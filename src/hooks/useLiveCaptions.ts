import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SubtitleCue, SubtitleSettings } from '../types/studio';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

interface SpeechRecognitionInstanceLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstanceLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function splitScriptToCaptionChunks(script: string): string[] {
  const clean = script
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  for (const para of clean) {
    const words = para.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += 6) {
      const part = words.slice(i, i + 6).join(' ').trim();
      if (part) chunks.push(part);
    }
  }
  return chunks;
}

interface UseLiveCaptionsOptions {
  settings: SubtitleSettings;
  cameraReady: boolean;
  recording: boolean;
  script: string;
  scriptSpeed: number;
  externalTextRef?: { current: string };
  onToast: (msg: string) => void;
}

export function useLiveCaptions(options: UseLiveCaptionsOptions) {
  const { settings, cameraReady, recording, script, scriptSpeed, externalTextRef, onToast } = options;

  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);
  const [liveText, setLiveText] = useState('');
  const liveTextRef = useRef('');

  const recStartPerfRef = useRef(0);
  const cuesRef = useRef<SubtitleCue[]>([]);
  const activeCueStartRef = useRef<number | null>(null);
  const clearTimerRef = useRef<number>(0);
  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const hardStoppedSpeechRef = useRef(false);
  const scriptChunks = useMemo(() => splitScriptToCaptionChunks(script), [script]);

  const setCaption = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      liveTextRef.current = trimmed;
      if (externalTextRef) {
        externalTextRef.current = trimmed;
      }
      if (!settings.burnIn || !trimmed) {
        setLiveText(trimmed);
      }
    },
    [externalTextRef, settings.burnIn],
  );

  // Track recording start timestamp & reset cues on new take
  useEffect(() => {
    if (recording) {
      recStartPerfRef.current = performance.now();
      cuesRef.current = [];
      activeCueStartRef.current = null;
    }
  }, [recording]);

  // Mode A: Teleprompter Script Sync (0% mic conflict, works offline)
  useEffect(() => {
    if (!settings.enabled || !cameraReady || settings.source !== 'teleprompter') {
      return;
    }

    if (!scriptChunks.length) {
      setCaption('');
      return;
    }

    if (!recording) {
      setCaption(scriptChunks[0]);
      return;
    }

    // Calibrate chunk pacing smoothly with teleprompter WPM speed (~5.6 chars/word)
    const charsPerSec = Math.max(5, scriptSpeed * 0.45);
    const schedule: Array<{ start: number; end: number; text: string }> = [];
    let cursor = 0;
    for (const chunk of scriptChunks) {
      const dur = Math.max(1.6, Math.min(5.5, chunk.length / charsPerSec));
      schedule.push({ start: cursor, end: cursor + dur, text: chunk });
      cursor += dur;
    }

    cuesRef.current = schedule.map((s, idx) => ({
      id: idx + 1,
      startSec: s.start,
      endSec: s.end,
      text: s.text,
    }));

    setCaption(schedule[0].text);
    const id = window.setInterval(() => {
      const elapsed = (performance.now() - recStartPerfRef.current) / 1000;
      const active =
        schedule.find((s) => elapsed >= s.start && elapsed < s.end) ||
        schedule[schedule.length - 1];
      if (active && liveTextRef.current !== active.text) {
        setCaption(active.text);
      }
    }, 180);

    return () => clearInterval(id);
  }, [cameraReady, recording, scriptChunks, scriptSpeed, setCaption, settings.enabled, settings.source]);

  // Mode B: Live Browser Speech-to-Text
  useEffect(() => {
    if (!settings.enabled || !cameraReady || settings.source !== 'speech') {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onend = null;
          recognitionRef.current.stop();
        } catch {
          // noop
        }
        recognitionRef.current = null;
      }
      if (!settings.enabled) {
        setCaption('');
      }
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      onToast('Live Speech Captions unsupported on this browser — use Script Sync or Post-Record AI .srt');
      return;
    }

    let cancelled = false;
    hardStoppedSpeechRef.current = false;

    const scheduleIdleClear = () => {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = window.setTimeout(() => {
        if (!cancelled) {
          setCaption('');
          activeCueStartRef.current = null;
        }
      }, 4200);
    };

    const startRecognizer = () => {
      if (cancelled || hardStoppedSpeechRef.current) return;
      try {
        const rec = new Ctor();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = settings.language;

        rec.onresult = (ev) => {
          if (cancelled) return;
          let latestText = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            const phrase = res?.[0]?.transcript?.trim() || '';
            if (!phrase) continue;

            const nowElapsed = recStartPerfRef.current
              ? Math.max(0, (performance.now() - recStartPerfRef.current) / 1000)
              : 0;

            if (recording && activeCueStartRef.current === null) {
              activeCueStartRef.current = Math.max(0, nowElapsed - 0.3);
            }

            if (res.isFinal) {
              if (recording) {
                const startSec = activeCueStartRef.current ?? Math.max(0, nowElapsed - 1.5);
                const endSec = Math.max(startSec + 0.5, nowElapsed);
                cuesRef.current.push({
                  id: cuesRef.current.length + 1,
                  startSec,
                  endSec,
                  text: phrase,
                });
                activeCueStartRef.current = null;
              }
              latestText = phrase;
            } else {
              latestText = phrase;
            }
          }

          if (latestText) {
            setCaption(latestText);
            scheduleIdleClear();
          }
        };

        rec.onerror = (ev) => {
          const err = ev?.error || '';
          if (
            err === 'not-allowed' ||
            err === 'service-not-allowed' ||
            err === 'audio-capture'
          ) {
            hardStoppedSpeechRef.current = true;
            onToast('Mic busy for live speech — use Script Sync or Generate AI .srt after recording');
          }
        };

        rec.onend = () => {
          if (!cancelled && !hardStoppedSpeechRef.current) {
            window.setTimeout(startRecognizer, 260);
          }
        };

        rec.start();
        recognitionRef.current = rec;
      } catch {
        hardStoppedSpeechRef.current = true;
      }
    };

    startRecognizer();

    return () => {
      cancelled = true;
      clearTimeout(clearTimerRef.current);
      if (recognitionRef.current) {
        try {
          recognitionRef.current.onend = null;
          recognitionRef.current.stop();
        } catch {
          // noop
        }
        recognitionRef.current = null;
      }
    };
  }, [cameraReady, onToast, recording, setCaption, settings.enabled, settings.language, settings.source]);

  const consumeRecordedCues = useCallback(
    (durationSec: number): SubtitleCue[] => {
      if (!settings.enabled) return [];
      const current = cuesRef.current
        .filter((c) => c.startSec < Math.max(1, durationSec + 0.5))
        .map((c, idx) => ({
          ...c,
          id: idx + 1,
          endSec: Math.min(Math.max(c.startSec + 0.4, c.endSec), Math.max(1, durationSec)),
        }));
      cuesRef.current = [];
      return current;
    },
    [settings.enabled],
  );

  return {
    liveText,
    liveTextRef,
    speechSupported,
    consumeRecordedCues,
  };
}
