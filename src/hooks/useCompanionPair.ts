import { useCallback, useEffect, useRef, useState } from 'react';

export type CompanionMode = 'remote' | 'phone-cam' | 'dual-pip' | 'dual-split';

export interface CompanionPhoneStatus {
  facing: 'user' | 'environment';
  sensorLabel: string;
  recording: boolean;
  recSeconds: number;
  torchSupported: boolean;
  torch: boolean;
  clipsSaved: number;
}

interface UseCompanionPairOptions {
  role: 'host' | 'phone';
  initialCode?: string;
  targetFps?: 30 | 60;
  getActiveVideoStream?: () => MediaStream | null;
  streamEpoch?: number;
  phoneStatus?: CompanionPhoneStatus;
  onRemoteFlip?: () => void;
  onRemoteTorch?: () => void;
  onRemoteRecordStart?: (countdownSec: 0 | 3 | 5) => void;
  onRemoteRecordStop?: () => void;
  onToast?: (msg: string) => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

function getWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/pair`;
}

export function useCompanionPair(options: UseCompanionPairOptions) {
  const {
    role,
    initialCode = '',
    targetFps = 30,
    getActiveVideoStream,
    streamEpoch = 0,
    phoneStatus,
    onRemoteFlip,
    onRemoteTorch,
    onRemoteRecordStart,
    onRemoteRecordStop,
    onToast,
  } = options;

  const [active, setActive] = useState(role === 'phone' && Boolean(initialCode));
  const [wsConnected, setWsConnected] = useState(false);
  const [roomCode, setRoomCode] = useState(initialCode.toUpperCase());
  const [hostConnected, setHostConnected] = useState(role === 'host');
  const [phoneConnected, setPhoneConnected] = useState(false);
  const [mode, setModeState] = useState<CompanionMode>('dual-pip');
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [rtcState, setRtcState] = useState<'idle' | 'connecting' | 'live' | 'reconnecting'>('idle');
  const [usingRelayFallback, setUsingRelayFallback] = useState(false);
  const [pairError, setPairError] = useState('');
  const [remotePhoneStatus, setRemotePhoneStatus] = useState<CompanionPhoneStatus>({
    facing: 'environment',
    sensorLabel: '',
    recording: false,
    recSeconds: 0,
    torchSupported: false,
    torch: false,
    clipsSaved: 0,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const httpFallbackActiveRef = useRef(false);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const senderRef = useRef<RTCRtpSender | null>(null);
  const iceQueueRef = useRef<RTCIceCandidateInit[]>([]);
  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;
  const activeRef = useRef(active);
  activeRef.current = active;
  const reconnectTimerRef = useRef<number>(0);

  // WebSocket / HTTP frame-relay fallback refs (used when WebRTC ICE is blocked by CGNAT/firewall)
  const webrtcTrackActiveRef = useRef(false);
  const relayStreamRef = useRef<MediaStream | null>(null);
  const relayHostCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const relayImgRef = useRef<HTMLImageElement | null>(null);
  const relayImgBusyRef = useRef(false);
  const relayPendingUrlRef = useRef('');
  const relayPhoneVideoRef = useRef<HTMLVideoElement | null>(null);
  const relayPhoneCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const callbacksRef = useRef({
    targetFps,
    getActiveVideoStream,
    onRemoteFlip,
    onRemoteTorch,
    onRemoteRecordStart,
    onRemoteRecordStop,
    onToast,
    phoneStatus,
  });
  callbacksRef.current = {
    targetFps,
    getActiveVideoStream,
    onRemoteFlip,
    onRemoteTorch,
    onRemoteRecordStart,
    onRemoteRecordStop,
    onToast,
    phoneStatus,
  };

  const stopRelayStream = useCallback(() => {
    webrtcTrackActiveRef.current = false;
    relayPendingUrlRef.current = '';
    relayImgBusyRef.current = false;
    if (relayStreamRef.current) {
      relayStreamRef.current.getTracks().forEach((t) => t.stop());
      relayStreamRef.current = null;
    }
    if (relayPhoneVideoRef.current) {
      relayPhoneVideoRef.current.srcObject = null;
    }
  }, []);

  const closePeer = useCallback(() => {
    iceQueueRef.current = [];
    senderRef.current = null;
    stopRelayStream();
    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // noop
      }
      pcRef.current = null;
    }
    setRemoteStream(null);
    setUsingRelayFallback(false);
    setRtcState('idle');
  }, [stopRelayStream]);

  const sendWs = useCallback(
    (payload: unknown) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify(payload));
        } catch {
          // ignore send error on closing socket
        }
        return;
      }
      if (httpFallbackActiveRef.current && roomCodeRef.current) {
        void fetch('/api/pair/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            code: roomCodeRef.current,
            role,
            message: payload,
          }),
        }).catch(() => {});
      }
    },
    [role],
  );

  const flushIceQueue = useCallback(async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription) return;
    const queued = iceQueueRef.current.splice(0, iceQueueRef.current.length);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(cand);
      } catch {
        // ignore stale ICE candidate
      }
    }
  }, []);

  const ensurePhoneOffer = useCallback(async () => {
    if (role !== 'phone') return;
    const stream = callbacksRef.current.getActiveVideoStream?.();
    const videoTrack = stream?.getVideoTracks()?.[0];
    if (!videoTrack || videoTrack.readyState !== 'live') return;

    if (pcRef.current && (pcRef.current.connectionState === 'connected' || pcRef.current.connectionState === 'connecting')) {
      if (senderRef.current && senderRef.current.track?.id !== videoTrack.id) {
        await senderRef.current.replaceTrack(videoTrack).catch(() => {});
      }
      return;
    }

    closePeer();
    setRtcState('connecting');

    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;

    if ('contentHint' in videoTrack) {
      videoTrack.contentHint = 'motion';
    }

    const sender = pc.addTrack(videoTrack, stream!);
    senderRef.current = sender;

    try {
      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      const caps = RTCRtpReceiver.getCapabilities?.('video');
      if (transceiver?.setCodecPreferences && caps?.codecs?.length) {
        const preferred = caps.codecs.filter((c) => /h264|vp9/i.test(c.mimeType));
        const rest = caps.codecs.filter((c) => !/h264|vp9/i.test(c.mimeType));
        if (preferred.length > 0) {
          transceiver.setCodecPreferences([...preferred, ...rest]);
        }
      }
    } catch {
      // Ignore codec preference errors on older WebViews
    }

    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const desiredFps = callbacksRef.current.targetFps >= 60 ? 60 : 30;
      params.encodings[0].maxBitrate = desiredFps >= 60 ? 24_000_000 : 18_000_000;
      params.encodings[0].scaleResolutionDownBy = 1.0;
      params.encodings[0].maxFramerate = desiredFps;
      params.degradationPreference = 'maintain-resolution';
      await sender.setParameters(params);
    } catch {
      // Some mobile WebViews ignore setParameters
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        sendWs({
          type: 'signal',
          payload: { kind: 'ice', candidate: e.candidate.toJSON() },
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setRtcState('live');
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        setRtcState('reconnecting');
      }
    };

    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: false,
        offerToReceiveVideo: false,
      });
      await pc.setLocalDescription(offer);
      sendWs({
        type: 'signal',
        payload: { kind: 'offer', sdp: offer },
      });
    } catch {
      setRtcState('reconnecting');
    }
  }, [closePeer, role, sendWs]);

  const handleHostOffer = useCallback(
    async (sdp: RTCSessionDescriptionInit) => {
      closePeer();
      setRtcState('connecting');

      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;

      pc.onicecandidate = (e) => {
        if (e.candidate) {
          sendWs({
            type: 'signal',
            payload: { kind: 'ice', candidate: e.candidate.toJSON() },
          });
        }
      };

      pc.ontrack = (e) => {
        const incoming = e.streams?.[0] || new MediaStream([e.track]);
        if (relayStreamRef.current) {
          relayStreamRef.current.getTracks().forEach((t) => t.stop());
          relayStreamRef.current = null;
        }
        webrtcTrackActiveRef.current = true;
        setUsingRelayFallback(false);
        setRemoteStream(incoming);
        setRtcState('live');
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          setRtcState('live');
        } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          webrtcTrackActiveRef.current = false;
          setRtcState('reconnecting');
        }
      };

      try {
        await pc.setRemoteDescription(sdp);
        await flushIceQueue(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        sendWs({
          type: 'signal',
          payload: { kind: 'answer', sdp: answer },
        });
      } catch {
        setRtcState('reconnecting');
      }
    },
    [closePeer, flushIceQueue, sendWs],
  );

  // Connect & maintain signaling WebSocket (with automatic HTTP polling fallback if WS is blocked)
  useEffect(() => {
    if (!active) {
      clearTimeout(reconnectTimerRef.current);
      httpFallbackActiveRef.current = false;
      closePeer();
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // noop
        }
        wsRef.current = null;
      }
      setWsConnected(false);
      setPhoneConnected(false);
      return;
    }

    let disposed = false;
    let pollTimer = 0;
    let wsProbeTimer = 0;
    let pollInFlight = false;
    let wsOpenedOnce = false;

    const renderHostRelayFrame = (dataUrl: string) => {
      if (disposed || webrtcTrackActiveRef.current) return;
      if (relayImgBusyRef.current) {
        relayPendingUrlRef.current = dataUrl;
        return;
      }
      relayImgBusyRef.current = true;
      const img = relayImgRef.current || new Image();
      relayImgRef.current = img;

      img.onload = () => {
        relayImgBusyRef.current = false;
        if (disposed || webrtcTrackActiveRef.current) return;
        const w = Math.max(16, img.naturalWidth || 360);
        const h = Math.max(16, img.naturalHeight || 640);
        const canvas = relayHostCanvasRef.current || document.createElement('canvas');
        relayHostCanvasRef.current = canvas;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
        }
        if (!relayStreamRef.current && typeof canvas.captureStream === 'function') {
          const captured = canvas.captureStream(24);
          relayStreamRef.current = captured;
          setUsingRelayFallback(true);
          setRemoteStream(captured);
          setRtcState('live');
        }
        if (relayPendingUrlRef.current) {
          const next = relayPendingUrlRef.current;
          relayPendingUrlRef.current = '';
          renderHostRelayFrame(next);
        }
      };

      img.onerror = () => {
        relayImgBusyRef.current = false;
        relayPendingUrlRef.current = '';
      };

      img.src = dataUrl;
    };

    const handleIncomingMessage = (msg: Record<string, unknown>) => {
      if (disposed) return;
      const type = typeof msg.type === 'string' ? msg.type : '';

      if (type === 'room:error') {
        const err = typeof msg.error === 'string' ? msg.error : 'Pairing failed';
        setPairError(err);
        callbacksRef.current.onToast?.(err);
        return;
      }

      if (type === 'room:state') {
        const nextCode = typeof msg.code === 'string' ? msg.code : roomCodeRef.current;
        if (nextCode) {
          roomCodeRef.current = nextCode;
          setRoomCode(nextCode);
        }
        const hConn = Boolean(msg.hostConnected);
        const pConn = Boolean(msg.phoneConnected);
        setHostConnected(hConn);
        setPhoneConnected(pConn);
        if (
          msg.mode === 'remote' ||
          msg.mode === 'phone-cam' ||
          msg.mode === 'dual-pip' ||
          msg.mode === 'dual-split'
        ) {
          setModeState(msg.mode);
        }
        if (msg.phoneStatus && typeof msg.phoneStatus === 'object') {
          setRemotePhoneStatus(msg.phoneStatus as CompanionPhoneStatus);
        }
        if (!pConn) {
          closePeer();
        } else if (role === 'phone' && hConn) {
          void ensurePhoneOffer();
        }
        return;
      }

      if (type === 'signal') {
        const payload = (msg.payload || {}) as {
          kind?: string;
          sdp?: RTCSessionDescriptionInit;
          candidate?: RTCIceCandidateInit;
        };
        if (payload.kind === 'offer' && payload.sdp && role === 'host') {
          void handleHostOffer(payload.sdp);
        } else if (payload.kind === 'answer' && payload.sdp && role === 'phone') {
          const pc = pcRef.current;
          if (pc && !pc.remoteDescription) {
            void pc
              .setRemoteDescription(payload.sdp)
              .then(() => flushIceQueue(pc))
              .catch(() => {});
          }
        } else if (payload.kind === 'ice' && payload.candidate) {
          const pc = pcRef.current;
          if (pc && pc.remoteDescription) {
            void pc.addIceCandidate(payload.candidate).catch(() => {});
          } else {
            iceQueueRef.current.push(payload.candidate);
          }
        }
        return;
      }

      if (
        type === 'frame' &&
        role === 'host' &&
        typeof msg.dataUrl === 'string' &&
        msg.dataUrl.startsWith('data:image/')
      ) {
        renderHostRelayFrame(msg.dataUrl);
        return;
      }

      if (role === 'phone') {
        if (type === 'cmd:flip') {
          callbacksRef.current.onRemoteFlip?.();
        } else if (type === 'cmd:torch') {
          callbacksRef.current.onRemoteTorch?.();
        } else if (type === 'cmd:record-start') {
          const cd = msg.countdownSec === 0 || msg.countdownSec === 5 ? msg.countdownSec : 3;
          callbacksRef.current.onRemoteRecordStart?.(cd);
        } else if (type === 'cmd:record-stop') {
          callbacksRef.current.onRemoteRecordStop?.();
        }
      }
    };

    const startHttpFallback = async () => {
      if (disposed || httpFallbackActiveRef.current) return;
      httpFallbackActiveRef.current = true;
      try {
        const endpoint = role === 'host' ? '/api/pair/host' : '/api/pair/join';
        const body =
          role === 'host'
            ? { code: roomCodeRef.current || undefined }
            : { code: roomCodeRef.current, phoneStatus: callbacksRef.current.phoneStatus };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = (await res.json()) as {
          state?: Record<string, unknown>;
          events?: Array<Record<string, unknown>>;
          error?: string;
        };
        if (disposed) return;
        if (!res.ok) {
          const err = data.error || 'Pairing room unavailable';
          setPairError(err);
          callbacksRef.current.onToast?.(err);
          return;
        }
        setWsConnected(true);
        if (data.state) handleIncomingMessage(data.state);
        for (const ev of data.events || []) handleIncomingMessage(ev);

        pollTimer = window.setInterval(async () => {
          if (disposed || pollInFlight || !roomCodeRef.current) return;
          pollInFlight = true;
          try {
            const pRes = await fetch('/api/pair/poll', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code: roomCodeRef.current, role }),
            });
            if (!pRes.ok || disposed) return;
            const pData = (await pRes.json()) as {
              state?: Record<string, unknown>;
              events?: Array<Record<string, unknown>>;
            };
            if (pData.state) handleIncomingMessage(pData.state);
            for (const ev of pData.events || []) handleIncomingMessage(ev);
          } catch {
            // ignore transient poll failure
          } finally {
            pollInFlight = false;
          }
        }, 200);
      } catch {
        // leave error state if offline
      }
    };

    const connect = () => {
      if (disposed) return;
      setPairError('');
      const ws = new WebSocket(getWsUrl());
      wsRef.current = ws;

      wsProbeTimer = window.setTimeout(() => {
        if (!disposed && !wsOpenedOnce && ws.readyState !== WebSocket.OPEN) {
          void startHttpFallback();
        }
      }, 2400);

      ws.onopen = () => {
        if (disposed) return;
        wsOpenedOnce = true;
        httpFallbackActiveRef.current = false;
        window.clearTimeout(wsProbeTimer);
        if (pollTimer) {
          window.clearInterval(pollTimer);
          pollTimer = 0;
        }
        setWsConnected(true);
        if (role === 'host') {
          ws.send(JSON.stringify({ type: 'host:create', code: roomCodeRef.current || undefined }));
        } else {
          ws.send(
            JSON.stringify({
              type: 'phone:join',
              code: roomCodeRef.current,
              phoneStatus: callbacksRef.current.phoneStatus,
            }),
          );
        }
      };

      ws.onmessage = (evt) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(String(evt.data)) as Record<string, unknown>;
          handleIncomingMessage(msg);
        } catch {
          // ignore malformed WS frame
        }
      };

      ws.onerror = () => {
        if (!disposed && !wsOpenedOnce) {
          void startHttpFallback();
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        window.clearTimeout(wsProbeTimer);
        if (!wsOpenedOnce) {
          void startHttpFallback();
          return;
        }
        setWsConnected(false);
        if (activeRef.current) {
          reconnectTimerRef.current = window.setTimeout(connect, 1800);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      httpFallbackActiveRef.current = false;
      clearTimeout(reconnectTimerRef.current);
      window.clearTimeout(wsProbeTimer);
      if (pollTimer) window.clearInterval(pollTimer);
      closePeer();
      if (wsRef.current) {
        try {
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // noop
        }
        wsRef.current = null;
      }
    };
  }, [active, closePeer, ensurePhoneOffer, flushIceQueue, handleHostOffer, role]);

  // Seamlessly hot-swap WebRTC video track when Phone starts camera or flips Front <-> Rear
  useEffect(() => {
    if (role !== 'phone' || !active || !hostConnected || !wsConnected) return;
    const stream = callbacksRef.current.getActiveVideoStream?.();
    const track = stream?.getVideoTracks()?.[0];
    if (!track || track.readyState !== 'live') return;

    if (pcRef.current && senderRef.current) {
      senderRef.current.replaceTrack(track).catch(() => {
        void ensurePhoneOffer();
      });
    } else {
      void ensurePhoneOffer();
    }
  }, [active, ensurePhoneOffer, hostConnected, role, streamEpoch, wsConnected]);

  // Apply FPS/bitrate upgrades dynamically when user toggles 30fps <-> 60fps
  useEffect(() => {
    if (role !== 'phone' || !senderRef.current) return;
    try {
      const params = senderRef.current.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      const desiredFps = targetFps >= 60 ? 60 : 30;
      params.encodings[0].maxBitrate = desiredFps >= 60 ? 24_000_000 : 18_000_000;
      params.encodings[0].maxFramerate = desiredFps;
      params.degradationPreference = 'maintain-resolution';
      void senderRef.current.setParameters(params).catch(() => {});
    } catch {
      // ignore on unsupported WebViews
    }
  }, [role, targetFps]);

  // Automatic WebSocket / HTTP JPEG frame relay fallback if WebRTC ICE cannot establish within 2.8s
  useEffect(() => {
    if (role !== 'phone' || !active || !hostConnected || !wsConnected) return;
    if (rtcState === 'live') return;

    let stopped = false;
    let sendTimer = 0;

    const startRelayLoop = () => {
      if (stopped) return;
      if (pcRef.current?.connectionState === 'connected') return;

      const intervalMs = httpFallbackActiveRef.current ? 110 : 55;
      sendTimer = window.setInterval(() => {
        if (stopped) return;
        if (pcRef.current?.connectionState === 'connected') {
          window.clearInterval(sendTimer);
          sendTimer = 0;
          return;
        }
        const ws = wsRef.current;
        const canSendWs = Boolean(ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount <= 512_000);
        const canSendHttp = httpFallbackActiveRef.current && Boolean(roomCodeRef.current);
        if (!canSendWs && !canSendHttp) return;

        const stream = callbacksRef.current.getActiveVideoStream?.();
        const track = stream?.getVideoTracks()?.[0];
        if (!stream || !track || track.readyState !== 'live') return;

        let video = relayPhoneVideoRef.current;
        if (!video) {
          video = document.createElement('video');
          video.muted = true;
          video.playsInline = true;
          relayPhoneVideoRef.current = video;
        }
        if (video.srcObject !== stream) {
          video.srcObject = stream;
          void video.play().catch(() => {});
        }
        if (video.videoWidth < 2 || video.videoHeight < 2 || video.readyState < 2) return;

        const maxDim = 720;
        const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
        const w = Math.max(2, Math.round(video.videoWidth * scale));
        const h = Math.max(2, Math.round(video.videoHeight * scale));

        const canvas = relayPhoneCanvasRef.current || document.createElement('canvas');
        relayPhoneCanvasRef.current = canvas;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, w, h);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        if (dataUrl.length <= 390_000) {
          sendWs({ type: 'frame', dataUrl, w, h });
        }
      }, intervalMs);
    };

    const delayMs = rtcState === 'reconnecting' ? 300 : 2800;
    const delayTimer = window.setTimeout(startRelayLoop, delayMs);

    return () => {
      stopped = true;
      window.clearTimeout(delayTimer);
      if (sendTimer) window.clearInterval(sendTimer);
      if (relayPhoneVideoRef.current) {
        relayPhoneVideoRef.current.srcObject = null;
      }
    };
  }, [active, hostConnected, role, rtcState, sendWs, streamEpoch, wsConnected]);

  // Sync Phone hardware status (facing, sensor, recording, timer, torch) to Laptop host
  useEffect(() => {
    if (role !== 'phone' || !active || !wsConnected || !phoneStatus) return;
    sendWs({ type: 'phone:status', phoneStatus });
  }, [
    active,
    phoneStatus?.clipsSaved,
    phoneStatus?.facing,
    phoneStatus?.recSeconds,
    phoneStatus?.recording,
    phoneStatus?.sensorLabel,
    phoneStatus?.torch,
    phoneStatus?.torchSupported,
    role,
    sendWs,
    wsConnected,
  ]);

  const startPairing = useCallback(() => {
    setPairError('');
    setActive(true);
  }, []);

  const stopPairing = useCallback(() => {
    setActive(false);
    setRoomCode('');
    roomCodeRef.current = '';
    setPhoneConnected(false);
    setRemoteStream(null);
  }, []);

  const joinRoom = useCallback(
    (code: string): boolean => {
      const normalized = code.trim().toUpperCase();
      if (!/^[A-Z2-9]{6}$/.test(normalized)) {
        callbacksRef.current.onToast?.('Enter valid 6-letter code shown on Laptop');
        return false;
      }
      setPairError('');
      roomCodeRef.current = normalized;
      setRoomCode(normalized);
      setActive(true);
      return true;
    },
    [],
  );

  const setCompanionMode = useCallback(
    (nextMode: CompanionMode) => {
      setModeState(nextMode);
      sendWs({ type: 'cmd:mode', mode: nextMode });
    },
    [sendWs],
  );

  const sendRemoteFlip = useCallback(() => {
    sendWs({ type: 'cmd:flip' });
  }, [sendWs]);

  const sendRemoteTorch = useCallback(() => {
    sendWs({ type: 'cmd:torch' });
  }, [sendWs]);

  const sendRemoteRecordStart = useCallback(
    (countdownSec: 0 | 3 | 5) => {
      sendWs({ type: 'cmd:record-start', countdownSec });
    },
    [sendWs],
  );

  const sendRemoteRecordStop = useCallback(() => {
    sendWs({ type: 'cmd:record-stop' });
  }, [sendWs]);

  return {
    active,
    wsConnected,
    roomCode,
    hostConnected,
    phoneConnected,
    mode,
    remoteStream,
    rtcState,
    usingRelayFallback,
    pairError,
    remotePhoneStatus,
    startPairing,
    stopPairing,
    joinRoom,
    setCompanionMode,
    sendRemoteFlip,
    sendRemoteTorch,
    sendRemoteRecordStart,
    sendRemoteRecordStop,
  };
}
