import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Check,
  Copy,
  Eye,
  FileText,
  Layers,
  Mic,
  MicOff,
  Radio,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Square,
  Volume2,
  VolumeX,
  Wifi,
  Zap,
} from 'lucide-react';
import type {
  AudioLanguage,
  CaneTelemetry,
  SystemSettings,
  UILanguage,
  VisionMode,
} from '../types';

type LiveCameraSource = 'firebase_sse' | 'esp_ws' | 'browser_cam';
type LiveSessionStatus = 'idle' | 'connecting' | 'live' | 'error';

interface TransportStatus {
  espWsConnected: boolean;
  espWsClientCount: number;
  espWsLastSeq: number;
  espWsLastBytes: number;
  firebaseSseConnected: boolean;
}

interface TurnEntry {
  id: string;
  text: string;
  latencyMs: number | null;
  time: string;
}

interface LiveGeminiVisionPanelProps {
  uiLang: UILanguage;
  settings: SystemSettings;
  latestTelemetry?: CaneTelemetry | null;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function float32ToPcm16Base64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export default function LiveGeminiVisionPanel({
  uiLang,
  settings,
  latestTelemetry,
}: LiveGeminiVisionPanelProps) {
  const isAr = uiLang === 'ar';

  const [cameraSource, setCameraSource] = useState<LiveCameraSource>('firebase_sse');
  const [visionMode, setVisionMode] = useState<VisionMode>(settings.defaultMode || 'unified');
  const [audioLang, setAudioLang] = useState<AudioLanguage>(settings.audioLanguage || 'ar');
  const [voiceName, setVoiceName] = useState<SystemSettings['ttsVoice']>(
    settings.ttsVoice || 'Zephyr'
  );
  const [proactive, setProactive] = useState<boolean>(true);
  const [muted, setMuted] = useState<boolean>(false);

  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [liveStatus, setLiveStatus] = useState<LiveSessionStatus>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transport, setTransport] = useState<TransportStatus>({
    espWsConnected: false,
    espWsClientCount: 0,
    espWsLastSeq: 0,
    espWsLastBytes: 0,
    firebaseSseConnected: false,
  });

  // Preview frame state (Firebase SSE or Direct ESP WS)
  const [remotePreviewUrl, setRemotePreviewUrl] = useState<string | null>(null);
  const [frameMeta, setFrameMeta] = useState<{
    seq: number;
    bytes: number;
    source: LiveCameraSource;
    fps: number;
  } | null>(null);

  // Browser cam state (when cameraSource === 'browser_cam')
  const [browserCamActive, setBrowserCamActive] = useState<boolean>(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');

  // Mic & Audio playback state
  const [micActive, setMicActive] = useState<boolean>(false);
  const [aiSpeaking, setAiSpeaking] = useState<boolean>(false);
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [userTranscript, setUserTranscript] = useState<string>('');
  const [lastLatencyMs, setLastLatencyMs] = useState<number | null>(null);
  const [history, setHistory] = useState<TurnEntry[]>([]);
  const [copiedWsUrl, setCopiedWsUrl] = useState<boolean>(false);

  // Refs to avoid stale closures in audio/WS/interval callbacks
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const cameraSourceRef = useRef<LiveCameraSource>(cameraSource);
  const liveStatusRef = useRef<LiveSessionStatus>(liveStatus);
  const mutedRef = useRef<boolean>(muted);
  const prevPreviewUrlRef = useRef<string | null>(null);
  const frameTimestampsRef = useRef<number[]>([]);

  // Audio playback refs (24kHz PCM gapless queue)
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  // Mic capture refs (16kHz PCM)
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micProcessorRef = useRef<ScriptProcessorNode | null>(null);

  // Browser camera refs (HVGA 480x320)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const browserStreamRef = useRef<MediaStream | null>(null);
  const browserFrameTimerRef = useRef<number | null>(null);
  const browserSeqRef = useRef<number>(0);

  useEffect(() => {
    cameraSourceRef.current = cameraSource;
  }, [cameraSource]);

  useEffect(() => {
    liveStatusRef.current = liveStatus;
  }, [liveStatus]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const flushAudioQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    activeSourcesRef.current.clear();
    if (outputAudioCtxRef.current) {
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    setAiSpeaking(false);
  }, []);

  const ensureOutputAudioContext = useCallback(async () => {
    if (!outputAudioCtxRef.current) {
      outputAudioCtxRef.current = new AudioContext({ sampleRate: 24000 });
    }
    if (outputAudioCtxRef.current.state === 'suspended') {
      await outputAudioCtxRef.current.resume();
    }
    return outputAudioCtxRef.current;
  }, []);

  const schedulePcm24kChunk = useCallback(
    (base64Pcm: string) => {
      if (mutedRef.current) return;
      const ctx = outputAudioCtxRef.current;
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      const rawBytes = base64ToUint8Array(base64Pcm);
      const sampleCount = Math.floor(rawBytes.byteLength / 2);
      if (sampleCount <= 0) return;

      const view = new DataView(
        rawBytes.buffer,
        rawBytes.byteOffset,
        sampleCount * 2
      );
      const float32 = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        float32[i] = view.getInt16(i * 2, true) / 32768;
      }

      const audioBuffer = ctx.createBuffer(1, sampleCount, 24000);
      audioBuffer.copyToChannel(float32, 0);

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.015, nextStartTimeRef.current);
      nextStartTimeRef.current = startAt + audioBuffer.duration;

      activeSourcesRef.current.add(source);
      setAiSpeaking(true);

      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (activeSourcesRef.current.size === 0) {
          setAiSpeaking(false);
        }
      };

      source.start(startAt);
    },
    []
  );

  const stopMic = useCallback(() => {
    if (micProcessorRef.current) {
      try {
        micProcessorRef.current.disconnect();
      } catch {
        // ignore
      }
      micProcessorRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((tr) => tr.stop());
      micStreamRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      void inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }
    setMicActive(false);
  }, []);

  const startMic = useCallback(async () => {
    setErrorMsg(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);

      processor.onaudioprocess = (ev) => {
        if (liveStatusRef.current !== 'live') return;
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const pcmB64 = float32ToPcm16Base64(ev.inputBuffer.getChannelData(0));
        ws.send(JSON.stringify({ type: 'audio', data: pcmB64 }));
      };

      source.connect(processor);
      // Connect through zero-gain node to keep processor active without mic feedback
      const silentGain = inputCtx.createGain();
      silentGain.gain.value = 0;
      processor.connect(silentGain);
      silentGain.connect(inputCtx.destination);

      micStreamRef.current = stream;
      inputAudioCtxRef.current = inputCtx;
      micProcessorRef.current = processor;
      setMicActive(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذر فتح الميكروفون. اسمح للمتصفح بالوصول للصوت.'
            : 'Could not access microphone.'
      );
    }
  }, [isAr]);

  const stopBrowserCam = useCallback(() => {
    if (browserFrameTimerRef.current !== null) {
      window.clearInterval(browserFrameTimerRef.current);
      browserFrameTimerRef.current = null;
    }
    if (browserStreamRef.current) {
      browserStreamRef.current.getTracks().forEach((tr) => tr.stop());
      browserStreamRef.current = null;
    }
    setBrowserCamActive(false);
  }, []);

  const startBrowserCam = useCallback(
    async (targetFacing: 'environment' | 'user' = facingMode) => {
      setErrorMsg(null);
      stopBrowserCam();
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: targetFacing },
              width: { ideal: 480 },
              height: { ideal: 320 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }
        browserStreamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setBrowserCamActive(true);

        // Stream crisp HVGA 480x320 frames at 1 FPS to Gemini Live
        const canvas = document.createElement('canvas');
        browserFrameTimerRef.current = window.setInterval(() => {
          const video = videoRef.current;
          const ws = wsRef.current;
          if (
            !video ||
            video.readyState < 2 ||
            !ws ||
            ws.readyState !== WebSocket.OPEN ||
            cameraSourceRef.current !== 'browser_cam'
          ) {
            return;
          }
          const vw = video.videoWidth || 480;
          const vh = video.videoHeight || 320;
          const scale = Math.min(1, 480 / vw);
          canvas.width = Math.max(240, Math.round(vw * scale));
          canvas.height = Math.max(180, Math.round(vh * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
          const b64 = dataUrl.replace(/^data:image\/\w+;base64,/, '');
          const estBytes = Math.round((b64.length * 3) / 4);
          browserSeqRef.current += 1;

          setFrameMeta({
            seq: browserSeqRef.current,
            bytes: estBytes,
            source: 'browser_cam',
            fps: 1.0,
          });

          if (liveStatusRef.current === 'live') {
            ws.send(
              JSON.stringify({
                type: 'video',
                data: b64,
                bytes: estBytes,
                seq: browserSeqRef.current,
              })
            );
          }
        }, 1000);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : isAr
              ? 'تعذر فتح كاميرا الجهاز.'
              : 'Could not access device camera.'
        );
      }
    },
    [facingMode, isAr, stopBrowserCam]
  );

  // Persistent WebSocket to /ws/live-vision (handles instant zero-polling camera preview + Gemini Live)
  useEffect(() => {
    let disposed = false;

    const connectWs = () => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/live-vision`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) {
          ws.close();
          return;
        }
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'set_source',
            source: cameraSourceRef.current,
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          const type = String(msg.type || '');

          if (type === 'transport_status') {
            setTransport({
              espWsConnected: Boolean(msg.espWsConnected),
              espWsClientCount: Number(msg.espWsClientCount) || 0,
              espWsLastSeq: Number(msg.espWsLastSeq) || 0,
              espWsLastBytes: Number(msg.espWsLastBytes) || 0,
              firebaseSseConnected: Boolean(msg.firebaseSseConnected),
            });
            return;
          }

          if (type === 'camera_frame' && typeof msg.imageBase64 === 'string') {
            const bytesArr = base64ToUint8Array(msg.imageBase64);
            const blob = new Blob([bytesArr], { type: 'image/jpeg' });
            const nextUrl = URL.createObjectURL(blob);
            if (prevPreviewUrlRef.current) {
              URL.revokeObjectURL(prevPreviewUrlRef.current);
            }
            prevPreviewUrlRef.current = nextUrl;
            setRemotePreviewUrl(nextUrl);

            const now = Date.now();
            frameTimestampsRef.current = [
              ...frameTimestampsRef.current.filter((t) => now - t <= 4000),
              now,
            ];
            const fps =
              frameTimestampsRef.current.length >= 2
                ? Number(
                    (
                      ((frameTimestampsRef.current.length - 1) * 1000) /
                      Math.max(
                        1,
                        frameTimestampsRef.current[frameTimestampsRef.current.length - 1] -
                          frameTimestampsRef.current[0]
                      )
                    ).toFixed(1)
                  )
                : 1.0;

            setFrameMeta({
              seq: Number(msg.seq) || 0,
              bytes: Number(msg.bytes) || blob.size,
              source: (msg.source as LiveCameraSource) || cameraSourceRef.current,
              fps,
            });
            return;
          }

          if (type === 'live_status') {
            const st = String(msg.status || 'idle') as LiveSessionStatus;
            setLiveStatus(st);
            if (st === 'idle' || st === 'error') {
              flushAudioQueue();
            }
            return;
          }

          if (type === 'audio' && typeof msg.data === 'string') {
            if (typeof msg.latencyMs === 'number' && msg.latencyMs > 0) {
              setLastLatencyMs(msg.latencyMs);
            }
            schedulePcm24kChunk(msg.data);
            return;
          }

          if (type === 'output_transcript') {
            const full =
              typeof msg.fullText === 'string'
                ? msg.fullText
                : typeof msg.text === 'string'
                  ? msg.text
                  : '';
            if (full) setLiveTranscript(full);
            return;
          }

          if (type === 'input_transcript' && typeof msg.text === 'string') {
            setUserTranscript(msg.text);
            return;
          }

          if (type === 'interrupted') {
            flushAudioQueue();
            return;
          }

          if (type === 'turn_complete') {
            const finalText = typeof msg.text === 'string' ? msg.text.trim() : '';
            const lat = typeof msg.latencyMs === 'number' ? msg.latencyMs : null;
            if (lat !== null) setLastLatencyMs(lat);
            if (finalText) {
              setLiveTranscript(finalText);
              setHistory((prev) =>
                [
                  {
                    id: `turn_${Date.now()}`,
                    text: finalText,
                    latencyMs: lat,
                    time: new Date().toLocaleTimeString(
                      uiLang === 'ar' ? 'ar-EG' : 'en-GB'
                    ),
                  },
                  ...prev,
                ].slice(0, 5)
              );
            }
            return;
          }

          if (type === 'error' && typeof msg.message === 'string') {
            setErrorMsg(msg.message);
          }
        } catch {
          // ignore malformed WS message
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        setLiveStatus('idle');
        flushAudioQueue();
        if (!disposed) {
          reconnectTimerRef.current = window.setTimeout(connectWs, 1500);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connectWs();

    return () => {
      disposed = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      stopMic();
      stopBrowserCam();
      flushAudioQueue();
      if (outputAudioCtxRef.current) {
        void outputAudioCtxRef.current.close().catch(() => {});
        outputAudioCtxRef.current = null;
      }
      if (prevPreviewUrlRef.current) {
        URL.revokeObjectURL(prevPreviewUrlRef.current);
      }
    };
  }, [flushAudioQueue, schedulePcm24kChunk, stopBrowserCam, stopMic, uiLang]);

  // Push Smart Cane ToF context into live Gemini session when close obstacles occur
  useEffect(() => {
    if (!latestTelemetry || liveStatus !== 'live') return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: 'cane_context',
        frontCm: latestTelemetry.frontDistanceCm,
        groundCm: latestTelemetry.groundDistanceCm,
        waterDetected: latestTelemetry.waterDetected,
      })
    );
  }, [latestTelemetry, liveStatus]);

  const handleSelectSource = (next: LiveCameraSource) => {
    if (next === cameraSource) return;
    setErrorMsg(null);
    if (cameraSource === 'browser_cam') {
      stopBrowserCam();
    }
    setCameraSource(next);
    setFrameMeta(null);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'set_source', source: next }));
    }
    if (next === 'browser_cam') {
      void startBrowserCam();
    }
  };

  const handleStartLive = async () => {
    setErrorMsg(null);
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorMsg(
        isAr
          ? 'جاري إعادة الاتصال بالسيرفر، حاول بعد لحظة.'
          : 'Reconnecting to server WebSocket, please try again.'
      );
      return;
    }

    await ensureOutputAudioContext();

    if (cameraSource === 'browser_cam' && !browserCamActive) {
      await startBrowserCam();
    }

    ws.send(
      JSON.stringify({
        type: 'start_live',
        source: cameraSource,
        mode: visionMode,
        language: audioLang,
        voiceName,
        proactive,
      })
    );
  };

  const handleStopLive = () => {
    stopMic();
    flushAudioQueue();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'stop_live' }));
    }
    setLiveStatus('idle');
  };

  const handleChangeMode = (nextMode: VisionMode) => {
    setVisionMode(nextMode);
    if (liveStatus === 'live' && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'update_mode',
          mode: nextMode,
          language: audioLang,
        })
      );
    }
  };

  const handleChangeLang = (nextLang: AudioLanguage) => {
    setAudioLang(nextLang);
    if (liveStatus === 'live' && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'update_mode',
          mode: visionMode,
          language: nextLang,
        })
      );
    }
  };

  const sendQuickPrompt = (text: string) => {
    if (liveStatus !== 'live' || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      return;
    }
    flushAudioQueue();
    setUserTranscript(text);
    wsRef.current.send(JSON.stringify({ type: 'prompt', text }));
  };

  const espWsEndpointUrl =
    typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/esp-cam`
      : 'ws://192.168.100.X:3000/ws/esp-cam';

  const quickPrompts =
    audioLang === 'ar'
      ? [
          { label: 'إيه اللي قدامي؟', text: 'اوصف بسرعة إيه اللي قدامي دلوقتي في جملة واحدة.' },
          { label: 'الطريق آمن؟', text: 'هل الطريق قدامي آمن للمشي ولا فيه عوائق؟' },
          { label: 'اقرأ نص / عملة', text: 'اقرأ أي نص أو لافتة أو عملة ورقية واضحة في الصورة.' },
          { label: 'في أشخاص؟', text: 'هل في أشخاص قدامي وفين مكانهم؟' },
        ]
      : [
          { label: "What's ahead?", text: 'Briefly tell me what is directly ahead in one sentence.' },
          { label: 'Path safe?', text: 'Is the path ahead clear and safe to walk?' },
          { label: 'Read text / cash', text: 'Read any visible text, signs, or banknotes.' },
          { label: 'People nearby?', text: 'Are there any people ahead and where?' },
        ];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
      {/* Left: Live Viewfinder + Dual Transport Switcher (7 cols) */}
      <div className="xl:col-span-7 bg-[#1A2126] border border-[#2B3740] rounded-xl p-4 sm:p-5 flex flex-col gap-4">
        {/* Source Switcher: Firebase SSE (0ms wait) | Direct ESP32 WS | Device Cam */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
            <button
              type="button"
              onClick={() => handleSelectSource('firebase_sse')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                cameraSource === 'firebase_sse'
                  ? 'bg-[#24D1A9] text-[#0B1218]'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              <span>{isAr ? 'Firebase اللحظي (SSE)' : 'Firebase Instant SSE'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectSource('esp_ws')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                cameraSource === 'esp_ws'
                  ? 'bg-[#2EA3F2] text-[#0B1218]'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Wifi className="w-3.5 h-3.5" />
              <span>{isAr ? 'WebSocket مباشر (ESP32)' : 'Direct ESP32 WS'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectSource('browser_cam')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                cameraSource === 'browser_cam'
                  ? 'bg-[#F1F5F9] text-[#0B1218]'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>{isAr ? 'كاميرا الجهاز' : 'Device Cam'}</span>
            </button>
          </div>

          {cameraSource === 'browser_cam' && (
            <button
              type="button"
              onClick={() => {
                const next = facingMode === 'environment' ? 'user' : 'environment';
                setFacingMode(next);
                if (browserCamActive) void startBrowserCam(next);
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isAr ? 'تبديل العدسة' : 'Flip Lens'}</span>
            </button>
          )}
        </div>

        {/* Clean Unboxed Transport Metadata Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8] border-b border-[#2B3740] pb-3">
          <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
            <span
              className={`w-2 h-2 rounded-full ${
                liveStatus === 'live'
                  ? 'bg-[#24D1A9]'
                  : wsConnected
                    ? 'bg-[#2EA3F2]'
                    : 'bg-[#D97706]'
              }`}
            />
            <span className="text-[#F1F5F9] font-sans font-semibold">
              {liveStatus === 'live'
                ? isAr
                  ? 'جلسة Gemini Live نشطة'
                  : 'Gemini Live Active'
                : liveStatus === 'connecting'
                  ? isAr
                    ? 'جاري فتح جلسة البث الحي...'
                    : 'Opening Live session...'
                  : isAr
                    ? 'جاهز للبث الحي الفوري'
                    : 'Ready for Instant Live'}
            </span>
            <span aria-hidden="true">·</span>
            <span>HVGA 480×320</span>
            {frameMeta && (
              <>
                <span aria-hidden="true">·</span>
                <span>#{frameMeta.seq}</span>
                <span aria-hidden="true">·</span>
                <span>{(frameMeta.bytes / 1024).toFixed(1)} KB</span>
                <span aria-hidden="true">·</span>
                <span>{frameMeta.fps} FPS</span>
              </>
            )}
          </div>

          {lastLatencyMs !== null && (
            <div className="font-mono-tabular text-[#24D1A9] font-semibold">
              {isAr ? 'زمن أول صوت:' : 'First Audio:'}{' '}
              {(lastLatencyMs / 1000).toFixed(2)}s ({lastLatencyMs} ms)
            </div>
          )}
        </div>

        {/* Direct WebSocket Endpoint Helper when esp_ws is selected */}
        {cameraSource === 'esp_ws' && (
          <div className="p-3 rounded-lg bg-[#13191E] border border-[#2B3740] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <div className="text-[#CBD5E1] font-semibold">
                {transport.espWsConnected
                  ? isAr
                    ? `ESP32 متصل مباشرة عبر WebSocket (${transport.espWsClientCount})`
                    : `ESP32 Connected Directly via WebSocket (${transport.espWsClientCount})`
                  : isAr
                    ? 'بانتظار اتصال ESP32-S3 على نقطة WebSocket الثنائية (للتشغيل المحلي أو VPS):'
                    : 'Waiting for ESP32-S3 binary WebSocket stream (Local PC / VPS):'}
              </div>
              <div
                dir="ltr"
                className="font-mono-tabular text-[#2EA3F2] text-[11px] truncate mt-0.5"
              >
                {espWsEndpointUrl}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(espWsEndpointUrl);
                setCopiedWsUrl(true);
                setTimeout(() => setCopiedWsUrl(false), 1800);
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-[#2B3740] bg-[#1A2126] text-[#CBD5E1] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedWsUrl ? (
                <Check className="w-3.5 h-3.5 text-[#24D1A9]" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[#2EA3F2]" />
              )}
              <span>{copiedWsUrl ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ الرابط' : 'Copy URL'}</span>
            </button>
          </div>
        )}

        {/* Viewfinder */}
        <div className="relative aspect-[4/3] sm:aspect-video w-full rounded-lg overflow-hidden bg-[#13191E] border border-[#2B3740] flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${
              cameraSource === 'browser_cam' && browserCamActive ? 'block' : 'hidden'
            }`}
          />

          {cameraSource !== 'browser_cam' && remotePreviewUrl && (
            <img
              src={remotePreviewUrl}
              alt="ESP32-S3 Live HVGA Stream"
              className="w-full h-full object-cover"
            />
          )}

          {cameraSource === 'browser_cam' && !browserCamActive && (
            <div className="text-center p-6 space-y-3 max-w-sm">
              <Camera className="w-10 h-10 text-[#24D1A9] mx-auto" />
              <p className="text-sm font-bold text-[#F1F5F9]">
                {isAr ? 'كاميرا الجهاز بدقة HVGA 480×320' : 'Device Camera (HVGA 480×320)'}
              </p>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {isAr
                  ? 'اضغط لتشغيل الكاميرا وإرسال إطار كل ثانية مباشرة إلى Gemini Live بصوت عربي فوري.'
                  : 'Start camera to stream 1 FPS HVGA frames directly to Gemini Live.'}
              </p>
              <button
                type="button"
                onClick={() => void startBrowserCam()}
                className="px-4 py-2 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold hover:bg-[#3CE0BA] cursor-pointer"
              >
                {isAr ? 'تشغيل الكاميرا' : 'Start Camera'}
              </button>
            </div>
          )}

          {cameraSource !== 'browser_cam' && !remotePreviewUrl && (
            <div className="text-center p-6 space-y-2.5 max-w-md">
              <Radio className="w-10 h-10 text-[#24D1A9] mx-auto" />
              <p className="text-sm font-bold text-[#F1F5F9]">
                {cameraSource === 'firebase_sse'
                  ? isAr
                    ? 'الاستماع اللحظي لـ Firebase (بدون Polling) جاهز'
                    : 'Instant Firebase SSE Listener Ready'
                  : isAr
                    ? 'قناة WebSocket الثنائية للـ ESP32 جاهزة'
                    : 'Direct ESP32 Binary WebSocket Ready'}
              </p>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {cameraSource === 'firebase_sse'
                  ? isAr
                    ? 'بمجرد رفع أول إطار HVGA من نظارة ESP32-S3 إلى /smart_glasses/frame، سيظهر هنا في نفس اللحظة بدون أي تأخير استعلام.'
                    : 'Frames uploaded by ESP32-S3 to /smart_glasses/frame appear here instantaneously via server SSE push.'
                  : isAr
                    ? 'شغّل كود ESP32 في وضع TRANSPORT_MODE 2 (WebSocket مباشر) على نفس الشبكة أو VPS لتدفق الصور بأقل من 20 مللي ثانية.'
                    : 'Flash ESP32 with TRANSPORT_MODE 2 (Direct WebSocket) on LAN or VPS for sub-20ms frame delivery.'}
              </p>
            </div>
          )}

          {/* Browser Cam Stop Overlay */}
          {cameraSource === 'browser_cam' && browserCamActive && (
            <button
              type="button"
              onClick={stopBrowserCam}
              className="absolute top-3 end-3 flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#13191E]/85 border border-[#2B3740] text-xs font-semibold text-[#F1F5F9] hover:bg-[#202930] cursor-pointer"
            >
              <CameraOff className="w-3.5 h-3.5" />
              <span>{isAr ? 'إيقاف الكاميرا' : 'Stop Cam'}</span>
            </button>
          )}

          {/* Measured Contrast Scrim for Live Spoken Transcript */}
          {(liveTranscript || aiSpeaking) && (
            <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent p-4 pt-10">
              <div className="flex items-center gap-2 text-[11px] font-semibold text-[#24D1A9] mb-1">
                <Volume2 className="w-3.5 h-3.5" />
                <span>
                  {aiSpeaking
                    ? isAr
                      ? 'جاري النطق المباشر (24kHz PCM)...'
                      : 'Speaking Live (24kHz PCM)...'
                    : isAr
                      ? 'آخر توجيه صوتي فوري'
                      : 'Latest Instant Guidance'}
                </span>
              </div>
              <p className="text-sm sm:text-base font-bold text-white leading-snug">
                {liveTranscript ? `“${liveTranscript}”` : '...'}
              </p>
            </div>
          )}
        </div>

        {/* Primary Live Session Control Bar */}
        <div className="flex flex-wrap items-center gap-2.5">
          {liveStatus === 'live' ? (
            <button
              type="button"
              onClick={handleStopLive}
              className="flex-1 min-h-[48px] flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#DC2626] text-white text-sm font-bold hover:bg-[#EF4444] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Square className="w-4 h-4 fill-current" />
              <span>{isAr ? 'إيقاف البث الحي الفوري' : 'Stop Live Session'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleStartLive()}
              disabled={!wsConnected || liveStatus === 'connecting'}
              className="flex-1 min-h-[48px] flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#24D1A9] text-[#0B1218] text-sm font-bold hover:bg-[#3CE0BA] disabled:opacity-45 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Zap className="w-4 h-4" />
              <span>
                {liveStatus === 'connecting'
                  ? isAr
                    ? 'جاري فتح اتصال Gemini Live...'
                    : 'Connecting to Gemini Live...'
                  : isAr
                    ? 'بدء البث الحي الفوري (صوت عربي 1–2 ثانية)'
                    : 'Start Instant Gemini Live (1–2s Audio)'}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={liveStatus !== 'live'}
            onClick={() => (micActive ? stopMic() : void startMic())}
            className={`min-h-[48px] flex items-center justify-center gap-2 px-4 py-3 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
              micActive
                ? 'border-[#24D1A9] bg-[#24D1A9]/15 text-[#24D1A9]'
                : 'border-[#2B3740] bg-[#13191E] text-[#CBD5E1] hover:text-white'
            }`}
          >
            {micActive ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
            <span>
              {micActive
                ? isAr
                  ? 'الميكروفون مفتوح'
                  : 'Mic Live'
                : isAr
                  ? 'تحدث بصوتك'
                  : 'Talk Mic'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              if (next) flushAudioQueue();
            }}
            className="min-h-[48px] flex items-center justify-center px-3.5 py-3 rounded-lg border border-[#2B3740] bg-[#13191E] text-[#CBD5E1] hover:text-white cursor-pointer"
            title={muted ? (isAr ? 'إلغاء الكتم' : 'Unmute') : isAr ? 'كتم الصوت' : 'Mute'}
          >
            {muted ? (
              <VolumeX className="w-4 h-4 text-[#FCA5A5]" />
            ) : (
              <Volume2 className="w-4 h-4 text-[#2EA3F2]" />
            )}
          </button>
        </div>

        {/* One-Tap Quick Arabic Questions (Instant Barge-in Trigger) */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-[#94A3B8]">
            {isAr
              ? 'أسئلة سريعة فورية (تقاطع الصوت الحالي وترد في ثانية):'
              : 'Instant Quick Prompts (barge-in immediately):'}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {quickPrompts.map((qp) => (
              <button
                key={qp.label}
                type="button"
                disabled={liveStatus !== 'live'}
                onClick={() => sendQuickPrompt(qp.text)}
                className="px-3 py-2 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:border-[#2EA3F2] hover:text-white disabled:opacity-40 transition-colors truncate cursor-pointer"
              >
                {qp.label}
              </button>
            ))}
          </div>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg border border-[#DC2626]/50 bg-[#DC2626]/10 text-xs text-[#FCA5A5]">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Right: Live Session Controls & Real-Time Arabic Transcript Log (5 cols) */}
      <div className="xl:col-span-5 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 flex flex-col justify-between gap-5">
        <div className="space-y-5">
          {/* Live Mode Switcher (uses sendContextUpdate without reconnecting!) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-[#F1F5F9]">
                {isAr ? 'وضع التوجيه البصري الحي' : 'Live Vision Guidance Mode'}
              </span>
              <span className="text-[#94A3B8]">
                {isAr ? 'تبديل فوري بدون قطع البث' : 'Instant mid-session switch'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  {
                    id: 'unified',
                    label: isAr ? 'الشامل (4 في 1)' : 'Unified (4-in-1)',
                    icon: <Layers className="w-3.5 h-3.5" />,
                  },
                  {
                    id: 'obstacle',
                    label: isAr ? 'العوائق والمسار' : 'Obstacles & Path',
                    icon: <ShieldAlert className="w-3.5 h-3.5" />,
                  },
                  {
                    id: 'ocr_currency',
                    label: isAr ? 'النصوص والعملات' : 'OCR & Currency',
                    icon: <FileText className="w-3.5 h-3.5" />,
                  },
                  {
                    id: 'scene',
                    label: isAr ? 'وصف المشهد' : 'Scene & Colors',
                    icon: <Eye className="w-3.5 h-3.5" />,
                  },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleChangeMode(m.id)}
                  className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                    visionMode === m.id
                      ? 'border-[#2EA3F2] bg-[#2EA3F2]/15 text-[#F1F5F9]'
                      : 'border-[#2B3740] bg-[#13191E] text-[#94A3B8] hover:text-white'
                  }`}
                >
                  <span className={visionMode === m.id ? 'text-[#2EA3F2]' : 'text-[#64748B]'}>
                    {m.icon}
                  </span>
                  <span className="truncate">{m.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Language, Voice & Proactive Watch Settings */}
          <div className="space-y-3 border-t border-[#2B3740] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
                <button
                  type="button"
                  onClick={() => handleChangeLang('ar')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    audioLang === 'ar'
                      ? 'bg-[#2EA3F2] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  العربية
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeLang('en')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    audioLang === 'en'
                      ? 'bg-[#2EA3F2] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  English
                </button>
              </div>

              <select
                value={voiceName}
                disabled={liveStatus === 'live'}
                onChange={(e) =>
                  setVoiceName(e.target.value as SystemSettings['ttsVoice'])
                }
                className="px-2.5 py-1.5 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs font-mono-tabular text-[#CBD5E1] disabled:opacity-50"
                aria-label="Live Voice"
              >
                {(['Zephyr', 'Kore', 'Puck', 'Charon', 'Fenrir'] as const).map((v) => (
                  <option key={v} value={v}>
                    Voice: {v}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#CBD5E1] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={proactive}
                disabled={liveStatus === 'live'}
                onChange={(e) => setProactive(e.target.checked)}
                className="accent-[#24D1A9] w-4 h-4 rounded mt-0.5 disabled:opacity-50"
              />
              <span className="leading-relaxed">
                <span className="font-semibold text-[#F1F5F9] block">
                  {isAr
                    ? 'المراقبة الاستباقية التلقائية (Proactive Video)'
                    : 'Proactive Hazard Watch (Auto-Speak on Change)'}
                </span>
                <span className="text-[#94A3B8]">
                  {isAr
                    ? 'يراقب المشهد بهدوء ويتحدث تلقائياً فور ظهور عائق أو شخص أو نص جديد.'
                    : 'Watches quietly and speaks automatically whenever a new obstacle or object appears.'}
                </span>
              </span>
            </label>
          </div>
        </div>

        {/* Live Transcript Feed & Measured Latency */}
        <div className="border-t border-[#2B3740] pt-4 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-[#F1F5F9]">
              {isAr ? 'التفريغ الصوتي اللحظي (Gemini Live)' : 'Live Spoken Transcript'}
            </span>
            <span className="font-mono-tabular text-[#94A3B8]">
              24kHz PCM · 1 FPS
            </span>
          </div>

          {userTranscript && (
            <div className="px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs text-[#94A3B8]">
              <span className="text-[#2EA3F2] font-semibold">
                {isAr ? 'أنت:' : 'You:'}{' '}
              </span>
              <span>{userTranscript}</span>
            </div>
          )}

          {history.length === 0 && !liveTranscript ? (
            <div className="p-4 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs text-[#94A3B8] leading-relaxed">
              {isAr
                ? 'اضغط "بدء البث الحي الفوري" لفتح اتصال مباشر مستمر مع Gemini Live. سيصل صوت التوجيه العربي خلال ثانية إلى ثانيتين فور تغير المشهد أو الضغط على أي سؤال سريع.'
                : 'Click Start Instant Gemini Live to open a persistent real-time video + audio session with 1–2s spoken responses.'}
            </div>
          ) : (
            <div className="space-y-2 max-h-[240px] overflow-y-auto pe-1">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="p-3 rounded-lg bg-[#13191E] border border-[#2B3740] space-y-1"
                >
                  <div className="text-xs sm:text-sm font-semibold text-[#F1F5F9] leading-relaxed">
                    “{item.text}”
                  </div>
                  <div className="flex items-center gap-2 text-[11px] font-mono-tabular text-[#94A3B8]">
                    <span>{item.time}</span>
                    {item.latencyMs !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#24D1A9]">
                          {(item.latencyMs / 1000).toFixed(2)}s ({item.latencyMs} ms)
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
