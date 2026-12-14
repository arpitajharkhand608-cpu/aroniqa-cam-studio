import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type CompanionMode = 'remote' | 'phone-cam' | 'dual-pip' | 'dual-split';

interface PhoneStatusPayload {
  facing: 'user' | 'environment';
  sensorLabel: string;
  recording: boolean;
  recSeconds: number;
  torchSupported: boolean;
  torch: boolean;
  clipsSaved: number;
}

interface PairRoom {
  code: string;
  host: WebSocket | null;
  phone: WebSocket | null;
  hostHttpLastSeen: number;
  phoneHttpLastSeen: number;
  hostQueue: Array<Record<string, unknown>>;
  phoneQueue: Array<Record<string, unknown>>;
  mode: CompanionMode;
  phoneStatus: PhoneStatusPayload;
  updatedAt: number;
}

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_RE = /^[A-Z2-9]{6}$/;
const MAX_ROOMS = 200;
const ROOM_TTL_MS = 2 * 60 * 60 * 1000;

function generateRoomCode(existing: Map<string, PairRoom>): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += ROOM_CODE_CHARS[bytes[i] % ROOM_CODE_CHARS.length];
    }
    if (!existing.has(code)) return code;
  }
  return `${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

const ALLOWED_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);
const MAX_CHUNK_CHARS = 4500;

let cachedV1BetaAi: GoogleGenAI | null = null;
function getV1BetaClient(): GoogleGenAI {
  if (!cachedV1BetaAi) {
    cachedV1BetaAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedV1BetaAi;
}

async function generateTtsChunkWithRetry(
  text: string,
  voiceName: string,
  style: string,
  attempts = 3,
): Promise<string> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await getV1BetaClient().models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text,
                speechMetadata: {
                  style,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (base64Audio) return base64Audio;
      lastError = new Error('Voiceover model returned an empty audio payload.');
    } catch (err: unknown) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isHardQuota =
        msg.toLowerCase().includes('quota') ||
        msg.includes('limit: 0') ||
        msg.includes('BILLING');
      const isRetryable =
        !isHardQuota &&
        (msg.includes('429') ||
          msg.includes('503') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('fetch'));
      if (!isRetryable || i === attempts - 1) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
    }
  }
  throw lastError;
}

let cachedAi: GoogleGenAI | null = null;
function getAiClient(): GoogleGenAI {
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function extractReadableErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : fallback;
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: { message?: string }; message?: string };
      if (parsed?.error?.message) return parsed.error.message;
      if (parsed?.message) return parsed.message;
    } catch {
      // ignore non-JSON
    }
  }
  return raw;
}

function getCaptionPrompt(languageHint: string): string {
  const langRule =
    languageHint === 'hi-IN'
      ? 'Write ALL captions strictly in natural spoken Hindi using Devanagari script only (देवनागरी, e.g., "आज हम देखेंगे कैसे..."). Never output Roman Hindi or English sentences; naturally translate or transliterate English words into clean Devanagari Hindi.'
      : languageHint === 'en-IN'
        ? 'Write ALL captions strictly in natural conversational Hinglish or Indian English using clean Roman script only (never Devanagari script, e.g., "Aaj hum dekhenge kaise...").'
        : 'Write ALL captions strictly in clear, natural English. If the audio is in Hindi or Hinglish, accurately translate every spoken phrase into concise conversational English while preserving the exact voice timing.';

  return [
    'Generate tightly synced, fast-flowing Instagram Reels subtitle captions for this creator video audio.',
    langRule,
    'Break speech into short, punchy 3-5 word beats (1.0 to 2.5 seconds each) aligned precisely to when each phrase begins and ends.',
    'Keep timestamps strictly sequential, non-overlapping, and matching exact voice timing.',
    'Output ONLY timestamped subtitle lines in this exact format (one beat per line):',
    '[00:00.000 -> 00:01.600] First short phrase',
    '[00:01.600 -> 00:03.200] Next punchy beat',
    'Do not add commentary, headers, or non-speech descriptions.',
  ].join('\n');
}

async function generateCaptionsWithRetry(
  audioBase64: string,
  mimeType: string,
  languageHint: string,
  attempts = 2,
): Promise<string> {
  const targets: Array<{ client: () => GoogleGenAI; model: string; lowThinking?: boolean }> = [
    { client: getV1BetaClient, model: 'gemini-3.5-transcribe' },
    { client: getAiClient, model: 'gemini-3.5-flash-lite' },
    { client: getAiClient, model: 'gemini-4-hydrogen', lowThinking: true },
  ];

  let lastError: unknown;
  for (const target of targets) {
    for (let i = 0; i < attempts; i++) {
      try {
        const call = target.client().models.generateContent({
          model: target.model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: audioBase64,
                },
              },
              { text: getCaptionPrompt(languageHint) },
            ],
          },
          ...(target.lowThinking
            ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } }
            : {}),
        });
        const response = await Promise.race([
          call,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`${target.model} timed out`)), 15_000),
          ),
        ]);

        const text = response.text?.trim() || '';
        if (text) return text;
        lastError = new Error('Caption model returned an empty transcript.');
        break; // empty output on this model -> advance immediately to next fallback model
      } catch (err: unknown) {
        lastError = err;
        const msg = extractReadableErrorMessage(err, String(err));
        const isNotFoundOrUnsupported =
          msg.includes('404') ||
          msg.includes('NOT_FOUND') ||
          msg.toLowerCase().includes('not found') ||
          msg.toLowerCase().includes('not supported');
        if (isNotFoundOrUnsupported) {
          break;
        }
        const isHardQuota =
          msg.toLowerCase().includes('quota') ||
          msg.includes('limit: 0') ||
          msg.includes('BILLING');
        if (isHardQuota) {
          throw err;
        }
        const isRetryable =
          msg.includes('429') ||
          msg.includes('503') ||
          msg.includes('500') ||
          msg.includes('high demand') ||
          msg.includes('timed out') ||
          msg.includes('RESOURCE_EXHAUSTED') ||
          msg.includes('UNAVAILABLE') ||
          msg.includes('fetch');
        if (!isRetryable) {
          break;
        }
        if (i < attempts - 1) {
          await new Promise((r) => setTimeout(r, 800 * (i + 1)));
        }
      }
    }
  }
  throw lastError;
}

async function startServer() {
  const app = express();
  const defaultJsonParser = express.json({ limit: '1mb' });
  const captionsJsonParser = express.json({ limit: '15mb' });

  app.use((req, res, next) => {
    if (req.path === '/api/captions' || req.path === '/api/image-caption') {
      captionsJsonParser(req, res, next);
    } else {
      defaultJsonParser(req, res, next);
    }
  });

  app.post('/api/image-caption', async (req, res) => {
    res.setTimeout(60_000);

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to generate AI captions.',
      });
      return;
    }

    const imageBase64 = typeof req.body?.imageBase64 === 'string' ? req.body.imageBase64.trim() : '';
    const mimeType =
      typeof req.body?.mimeType === 'string' && req.body.mimeType.startsWith('image/')
        ? req.body.mimeType
        : 'image/jpeg';
    const languageHint =
      req.body?.languageHint === 'hi-IN' || req.body?.languageHint === 'en-US'
        ? req.body.languageHint
        : 'en-IN';

    if (!imageBase64) {
      res.status(400).json({ error: 'Image payload is required.' });
      return;
    }

    const langInstruction =
      languageHint === 'hi-IN'
        ? 'Write ONE punchy 4-8 word Instagram Reel / Photo hook caption strictly in natural Hindi using Devanagari script (देवनागरी). No hashtags, no quotes, no emojis unless 1 fits naturally.'
        : languageHint === 'en-IN'
          ? 'Write ONE punchy 4-8 word Instagram Reel / Photo hook caption strictly in natural Hinglish using clean Roman script (no Devanagari). No hashtags, no quotes.'
          : 'Write ONE punchy 4-8 word Instagram Reel / Photo hook caption strictly in crisp, engaging English. No hashtags, no quotes.';

    try {
      const imageTargets: Array<{ client: () => GoogleGenAI; model: string; lowThinking?: boolean }> = [
        { client: getAiClient, model: 'gemini-3.5-flash-lite' },
        { client: getAiClient, model: 'gemini-4-hydrogen', lowThinking: true },
      ];
      let caption = '';
      let lastImgErr: unknown = null;
      for (const target of imageTargets) {
        try {
          const call = target.client().models.generateContent({
            model: target.model,
            contents: {
              parts: [
                { inlineData: { mimeType, data: imageBase64 } },
                {
                  text: [
                    'Look at this creator photo and write a short, viral on-screen caption overlay.',
                    langInstruction,
                    'Output ONLY the caption text itself.',
                  ].join('\n'),
                },
              ],
            },
            ...(target.lowThinking
              ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } }
              : {}),
          });
          const response = await Promise.race([
            call,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`${target.model} timed out`)), 12_000),
            ),
          ]);
          const parsed = (response.text || '').trim().replace(/^["']|["']$/g, '');
          if (parsed) {
            caption = parsed;
            break;
          }
        } catch (err) {
          lastImgErr = err;
        }
      }
      if (!caption) {
        if (lastImgErr) throw lastImgErr;
        res.status(500).json({ error: 'Model returned an empty image caption.' });
        return;
      }
      res.json({ caption });
    } catch (err: unknown) {
      const message = extractReadableErrorMessage(err, 'AI image caption generation failed.');
      const isQuota =
        message.includes('429') ||
        message.includes('RESOURCE_EXHAUSTED') ||
        message.toLowerCase().includes('quota') ||
        message.toLowerCase().includes('rate limit');
      console.error('Image caption error:', err);
      res.status(isQuota ? 429 : 500).json({ error: message, quotaExceeded: isQuota });
    }
  });

  app.post('/api/captions', async (req, res) => {
    res.setTimeout(120_000);

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to generate AI captions.',
      });
      return;
    }

    const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
    const mimeType =
      typeof req.body?.mimeType === 'string' && req.body.mimeType.startsWith('audio/')
        ? req.body.mimeType
        : 'audio/wav';
    const languageHint =
      req.body?.languageHint === 'hi-IN' || req.body?.languageHint === 'en-US'
        ? req.body.languageHint
        : 'en-IN';

    if (!audioBase64) {
      res.status(400).json({ error: 'Audio payload is required to generate captions.' });
      return;
    }

    try {
      const transcript = await generateCaptionsWithRetry(audioBase64, mimeType, languageHint);
      res.json({ transcript });
    } catch (err: unknown) {
      const message = extractReadableErrorMessage(err, 'AI caption generation failed.');
      const isQuota =
        message.includes('429') ||
        message.includes('RESOURCE_EXHAUSTED') ||
        message.toLowerCase().includes('quota') ||
        message.toLowerCase().includes('rate limit');
      console.error('Captions error:', err);
      res.status(isQuota ? 429 : 500).json({ error: message, quotaExceeded: isQuota });
    }
  });

  app.post('/api/tts', async (req, res) => {
    res.setTimeout(120_000);

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets to generate AI voiceovers.',
      });
      return;
    }

    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const voiceName = ALLOWED_VOICES.has(req.body?.voiceName) ? req.body.voiceName : 'Kore';
    const style =
      typeof req.body?.style === 'string' && req.body.style.trim()
        ? req.body.style.trim().slice(0, 140)
        : 'Confident, engaging social media creator speaking clearly';
    const wantsBinary =
      req.body?.responseFormat === 'binary' || req.headers.accept?.includes('audio/wav');

    if (!rawText) {
      res.status(400).json({ error: 'Script text is required to generate voiceover audio.' });
      return;
    }

    const text = rawText.slice(0, MAX_CHUNK_CHARS);

    try {
      const base64Audio = await generateTtsChunkWithRetry(text, voiceName, style);

      if (wantsBinary) {
        const wavBuffer = Buffer.from(base64Audio, 'base64');
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Content-Length', String(wavBuffer.byteLength));
        res.send(wavBuffer);
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (err: unknown) {
      const message = extractReadableErrorMessage(err, 'Voiceover generation failed.');
      const isQuota =
        message.includes('429') ||
        message.includes('RESOURCE_EXHAUSTED') ||
        message.toLowerCase().includes('quota') ||
        message.toLowerCase().includes('rate limit');
      console.error('TTS error:', err);
      res.status(isQuota ? 429 : 500).json({ error: message, quotaExceeded: isQuota });
    }
  });

  const rooms = new Map<string, PairRoom>();
  const socketMeta = new WeakMap<WebSocket, { code: string; role: 'host' | 'phone'; alive: boolean }>();

  const sendJson = (ws: WebSocket | null | undefined, payload: unknown) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore closed socket race
    }
  };

  const HTTP_PEER_TTL_MS = 8000;
  const isHostOnline = (room: PairRoom) =>
    Boolean(room.host && room.host.readyState === WebSocket.OPEN) ||
    Date.now() - room.hostHttpLastSeen < HTTP_PEER_TTL_MS;
  const isPhoneOnline = (room: PairRoom) =>
    Boolean(room.phone && room.phone.readyState === WebSocket.OPEN) ||
    Date.now() - room.phoneHttpLastSeen < HTTP_PEER_TTL_MS;

  const buildRoomState = (room: PairRoom) => ({
    type: 'room:state',
    code: room.code,
    hostConnected: isHostOnline(room),
    phoneConnected: isPhoneOnline(room),
    mode: room.mode,
    phoneStatus: room.phoneStatus,
  });

  const enqueueForHttp = (queue: Array<Record<string, unknown>>, payload: Record<string, unknown>) => {
    if (payload.type === 'frame') {
      const idx = queue.findIndex((item) => item.type === 'frame');
      if (idx >= 0) queue.splice(idx, 1);
    }
    queue.push(payload);
    if (queue.length > 60) {
      queue.splice(0, queue.length - 60);
    }
  };

  const deliverToRole = (
    room: PairRoom,
    targetRole: 'host' | 'phone',
    payload: Record<string, unknown>,
  ) => {
    const ws = targetRole === 'host' ? room.host : room.phone;
    if (ws && ws.readyState === WebSocket.OPEN) {
      sendJson(ws, payload);
      return;
    }
    const lastSeen = targetRole === 'host' ? room.hostHttpLastSeen : room.phoneHttpLastSeen;
    if (Date.now() - lastSeen < HTTP_PEER_TTL_MS) {
      enqueueForHttp(targetRole === 'host' ? room.hostQueue : room.phoneQueue, payload);
    }
  };

  const broadcastRoomState = (room: PairRoom) => {
    room.updatedAt = Date.now();
    const state = buildRoomState(room);
    sendJson(room.host, state);
    sendJson(room.phone, state);
  };

  const pruneRooms = () => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      const hostOpen = isHostOnline(room);
      const phoneOpen = isPhoneOnline(room);
      if (!hostOpen && !phoneOpen && now - room.updatedAt > 10 * 60 * 1000) {
        rooms.delete(code);
      } else if (now - room.updatedAt > ROOM_TTL_MS) {
        rooms.delete(code);
      }
    }
  };

  const createOrReuseHostRoom = (requestedRaw: unknown, ws: WebSocket | null, viaHttp: boolean): PairRoom => {
    pruneRooms();
    const requested = typeof requestedRaw === 'string' ? requestedRaw.trim().toUpperCase() : '';
    let room: PairRoom | undefined = ROOM_CODE_RE.test(requested) ? rooms.get(requested) : undefined;

    if (!room) {
      if (rooms.size >= MAX_ROOMS) {
        const oldestKey = rooms.keys().next().value;
        if (oldestKey) rooms.delete(oldestKey);
      }
      const code = ROOM_CODE_RE.test(requested) ? requested : generateRoomCode(rooms);
      room = {
        code,
        host: ws,
        phone: null,
        hostHttpLastSeen: viaHttp ? Date.now() : 0,
        phoneHttpLastSeen: 0,
        hostQueue: [],
        phoneQueue: [],
        mode: 'dual-pip',
        phoneStatus: {
          facing: 'environment',
          sensorLabel: '',
          recording: false,
          recSeconds: 0,
          torchSupported: false,
          torch: false,
          clipsSaved: 0,
        },
        updatedAt: Date.now(),
      };
      rooms.set(code, room);
    } else if (ws) {
      if (room.host && room.host !== ws && room.host.readyState === WebSocket.OPEN) {
        room.host.close(1000, 'Replaced by newer host tab');
      }
      room.host = ws;
      room.hostHttpLastSeen = 0;
    } else if (viaHttp) {
      room.hostHttpLastSeen = Date.now();
    }
    return room;
  };

  const applyPhoneStatus = (room: PairRoom, rawStatus: unknown, allowKeepExisting: boolean) => {
    if (!rawStatus || typeof rawStatus !== 'object') return;
    const ps = rawStatus as Partial<PhoneStatusPayload>;
    room.phoneStatus = {
      facing: ps.facing === 'user' ? 'user' : 'environment',
      sensorLabel:
        typeof ps.sensorLabel === 'string'
          ? ps.sensorLabel.slice(0, 40)
          : allowKeepExisting
            ? room.phoneStatus.sensorLabel
            : '',
      recording: Boolean(ps.recording),
      recSeconds: typeof ps.recSeconds === 'number' ? Math.max(0, Math.floor(ps.recSeconds)) : 0,
      torchSupported: Boolean(ps.torchSupported),
      torch: Boolean(ps.torch),
      clipsSaved:
        typeof ps.clipsSaved === 'number'
          ? Math.max(0, Math.floor(ps.clipsSaved))
          : allowKeepExisting
            ? room.phoneStatus.clipsSaved
            : 0,
    };
  };

  const handleRoomPeerMessage = (
    room: PairRoom,
    senderRole: 'host' | 'phone',
    msg: Record<string, unknown>,
  ) => {
    const type = typeof msg.type === 'string' ? msg.type : '';
    if (type === 'cmd:mode' && senderRole === 'host') {
      const nextMode = msg.mode;
      if (
        nextMode === 'remote' ||
        nextMode === 'phone-cam' ||
        nextMode === 'dual-pip' ||
        nextMode === 'dual-split'
      ) {
        room.mode = nextMode;
        broadcastRoomState(room);
      }
      return;
    }

    if (type === 'phone:status' && senderRole === 'phone') {
      applyPhoneStatus(room, msg.phoneStatus, true);
      broadcastRoomState(room);
      return;
    }

    if (type === 'signal') {
      const targetRole = senderRole === 'host' ? 'phone' : 'host';
      deliverToRole(room, targetRole, {
        type: 'signal',
        from: senderRole,
        payload: msg.payload,
      });
      return;
    }

    if (
      type === 'frame' &&
      senderRole === 'phone' &&
      typeof msg.dataUrl === 'string' &&
      msg.dataUrl.startsWith('data:image/') &&
      msg.dataUrl.length <= 400_000
    ) {
      deliverToRole(room, 'host', {
        type: 'frame',
        dataUrl: msg.dataUrl,
        w: typeof msg.w === 'number' ? msg.w : 0,
        h: typeof msg.h === 'number' ? msg.h : 0,
      });
      return;
    }

    if (
      senderRole === 'host' &&
      (type === 'cmd:flip' || type === 'cmd:torch' || type === 'cmd:record-start' || type === 'cmd:record-stop')
    ) {
      deliverToRole(room, 'phone', msg);
    }
  };

  // HTTP REST fallback endpoints when proxy/carrier blocks WebSocket upgrades
  app.post('/api/pair/host', (req, res) => {
    const room = createOrReuseHostRoom(req.body?.code, null, true);
    broadcastRoomState(room);
    const events = room.hostQueue.splice(0, room.hostQueue.length);
    res.json({ state: buildRoomState(room), events });
  });

  app.post('/api/pair/join', (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const room = ROOM_CODE_RE.test(code) ? rooms.get(code) : undefined;
    if (!room) {
      res.status(404).json({
        error: 'Pairing code expired or not found. Refresh Laptop QR code and try again.',
      });
      return;
    }
    room.phoneHttpLastSeen = Date.now();
    applyPhoneStatus(room, req.body?.phoneStatus, false);
    broadcastRoomState(room);
    const events = room.phoneQueue.splice(0, room.phoneQueue.length);
    res.json({ state: buildRoomState(room), events });
  });

  app.post('/api/pair/poll', (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const role = req.body?.role === 'phone' ? 'phone' : 'host';
    const room = ROOM_CODE_RE.test(code) ? rooms.get(code) : undefined;
    if (!room) {
      res.status(404).json({
        error: 'Pairing code expired or not found.',
      });
      return;
    }
    if (role === 'host') room.hostHttpLastSeen = Date.now();
    else room.phoneHttpLastSeen = Date.now();
    room.updatedAt = Date.now();
    const queue = role === 'host' ? room.hostQueue : room.phoneQueue;
    const events = queue.splice(0, queue.length);
    res.json({ state: buildRoomState(room), events });
  });

  app.post('/api/pair/send', (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const role = req.body?.role === 'phone' ? 'phone' : 'host';
    const message = req.body?.message;
    const room = ROOM_CODE_RE.test(code) ? rooms.get(code) : undefined;
    if (!room || !message || typeof message !== 'object') {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    if (role === 'host') room.hostHttpLastSeen = Date.now();
    else room.phoneHttpLastSeen = Date.now();
    handleRoomPeerMessage(room, role, message as Record<string, unknown>);
    res.json({ ok: true });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws/pair',
    maxPayload: 512 * 1024,
  });

  const heartbeatTimer = setInterval(() => {
    pruneRooms();
    for (const client of wss.clients) {
      const meta = socketMeta.get(client);
      if (meta && !meta.alive) {
        client.terminate();
        continue;
      }
      if (meta) meta.alive = false;
      try {
        client.ping();
      } catch {
        // ignore
      }
    }
  }, 25_000);
  heartbeatTimer.unref?.();

  wss.on('connection', (ws) => {
    socketMeta.set(ws, { code: '', role: 'host', alive: true });

    ws.on('pong', () => {
      const meta = socketMeta.get(ws);
      if (meta) meta.alive = true;
    });

    ws.on('message', (raw) => {
      const meta = socketMeta.get(ws);
      if (meta) meta.alive = true;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'host:create') {
        const room = createOrReuseHostRoom(msg.code, ws, false);
        socketMeta.set(ws, { code: room.code, role: 'host', alive: true });
        broadcastRoomState(room);
        return;
      }

      if (type === 'phone:join') {
        const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
        const room = ROOM_CODE_RE.test(code) ? rooms.get(code) : undefined;
        if (!room) {
          sendJson(ws, {
            type: 'room:error',
            error: 'Pairing code expired or not found. Refresh Laptop QR code and try again.',
          });
          return;
        }
        if (room.phone && room.phone !== ws && room.phone.readyState === WebSocket.OPEN) {
          room.phone.close(1000, 'Replaced by newer phone camera');
        }
        room.phone = ws;
        room.phoneHttpLastSeen = 0;
        socketMeta.set(ws, { code: room.code, role: 'phone', alive: true });
        applyPhoneStatus(room, msg.phoneStatus, false);
        broadcastRoomState(room);
        return;
      }

      const activeMeta = socketMeta.get(ws);
      if (!activeMeta?.code) return;
      const room = rooms.get(activeMeta.code);
      if (!room) return;
      handleRoomPeerMessage(room, activeMeta.role, msg);
    });

    ws.on('close', () => {
      const meta = socketMeta.get(ws);
      if (!meta?.code) return;
      const room = rooms.get(meta.code);
      if (!room) return;
      if (meta.role === 'host' && room.host === ws) {
        room.host = null;
      } else if (meta.role === 'phone' && room.phone === ws) {
        room.phone = null;
        if (!isPhoneOnline(room)) {
          room.phoneStatus = {
            ...room.phoneStatus,
            recording: false,
            recSeconds: 0,
          };
        }
      }
      broadcastRoomState(room);
    });
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(`Aroniqa Cam Studio listening on http://0.0.0.0:${port}`);
  });
}

startServer();
