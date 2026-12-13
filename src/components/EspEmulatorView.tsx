import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FileText,
  Layers,
  Maximize2,
  Minimize2,
  OctagonAlert,
  Pause,
  Play,
  RefreshCw,
  ScanFace,
  ShieldAlert,
  Smartphone,
  Upload,
  Volume2,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import {
  getDirectionLabel,
  getHazardLabel,
  translations,
} from '../i18n';
import type {
  AudioLanguage,
  CaneTelemetry,
  GuidanceDirection,
  HazardLevel,
  SystemSettings,
  UILanguage,
} from '../types';
import LiveGeminiVisionPanel from './LiveGeminiVisionPanel';

interface EspEmulatorViewProps {
  uiLang: UILanguage;
  settings: SystemSettings;
  latestTelemetry?: CaneTelemetry | null;
  fullScreen: boolean;
  onToggleFullScreen: () => void;
}

interface WirePacketResult {
  eventId: string;
  httpStatus: number;
  jpegBytes: number;
  wavBytes: number;
  latencyMs: number;
  visionMs: number | null;
  ttsMs: number | null;
  hazardLevel: HazardLevel;
  direction: GuidanceDirection;
  spokenText: string;
  audioObjectUrl: string | null;
  audioMode: 'wav' | 'device';
  ttsNotice: string | null;
  timestamp: string;
  language: AudioLanguage;
}

const OV2640_PRESETS = [
  { id: 'QVGA', label: 'Ultra-Fast (320×240)', w: 320, h: 240, q: 0.65 },
  { id: 'FAST', label: 'Fast (480×360)', w: 480, h: 360, q: 0.68 },
  { id: 'VGA', label: 'Balanced (640×480)', w: 640, h: 480, q: 0.72 },
] as const;

function normalizeEspBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

function base64ToJpegBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'image/jpeg' });
}

export default function EspEmulatorView({
  uiLang,
  settings,
  latestTelemetry,
  fullScreen,
  onToggleFullScreen,
}: EspEmulatorViewProps) {
  const t = translations[uiLang].emulator;
  const tv = translations[uiLang].vision;
  const tm = translations[uiLang].modes;

  const [engineMode, setEngineMode] = useState<'gemini_live' | 'snapshot'>('gemini_live');
  const [sourceMode, setSourceMode] = useState<'webcam' | 'esp_ip'>('webcam');
  const [espLinkType, setEspLinkType] = useState<'firebase' | 'ip'>('firebase');
  const [espIpInput, setEspIpInput] = useState<string>(() => {
    try {
      return localStorage.getItem('sma_esp_cam_ip') || '192.168.100.39';
    } catch {
      return '192.168.100.39';
    }
  });
  const [espConnected, setEspConnected] = useState<boolean>(false);
  const [espConnecting, setEspConnecting] = useState<boolean>(false);
  const [espPreviewUrl, setEspPreviewUrl] = useState<string | null>(null);
  const [espMixedContentHint, setEspMixedContentHint] = useState<boolean>(false);
  const [espFrameMeta, setEspFrameMeta] = useState<{
    seq: number;
    bytes: number;
    ageSec: number | null;
  } | null>(null);
  const [espWaitingFirstFrame, setEspWaitingFirstFrame] = useState<boolean>(false);
  const [autoAnalyzeOnEspFrame, setAutoAnalyzeOnEspFrame] = useState<boolean>(false);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [resolutionId, setResolutionId] =
    useState<(typeof OV2640_PRESETS)[number]['id']>('FAST');
  const [audioLang, setAudioLang] = useState<AudioLanguage>(settings.audioLanguage);
  const [voiceEngine, setVoiceEngine] = useState<'wav' | 'instant'>('instant');
  const [autoIntervalSec, setAutoIntervalSec] = useState<number>(0); // 0 = manual
  const [autoPlay, setAutoPlay] = useState<boolean>(true);

  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [transmitting, setTransmitting] = useState<boolean>(false);
  const [countdown, setCountdown] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastPacket, setLastPacket] = useState<WirePacketResult | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const busyRef = useRef<boolean>(false);
  const prevAudioUrlRef = useRef<string | null>(null);
  const prevEspPreviewUrlRef = useRef<string | null>(null);
  const espLatestBlobRef = useRef<Blob | null>(null);
  const espAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastAnalyzedSeqRef = useRef<number>(0);
  const lastSeenSeqRef = useRef<number>(-1);

  const feedActive = sourceMode === 'webcam' ? cameraActive : espConnected;

  useEffect(() => {
    setAudioLang(settings.audioLanguage);
  }, [settings.audioLanguage]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setAutoIntervalSec(0);
    setCountdown(0);
  }, []);

  const startCamera = useCallback(
    async (targetFacing: 'environment' | 'user' = facingMode) => {
      setCameraError(null);
      setErrorMsg(null);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((tr) => tr.stop());
        streamRef.current = null;
      }
      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: targetFacing },
              width: { ideal: 640 },
              height: { ideal: 480 },
            },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraActive(true);
      } catch (err) {
        setCameraActive(false);
        setCameraError(
          err instanceof Error
            ? err.message
            : uiLang === 'ar'
              ? 'تعذر فتح الكاميرا. تأكد من منح إذن الكاميرا للمتصفح.'
              : 'Unable to access camera. Please allow browser camera permission.'
        );
      }
    },
    [facingMode, uiLang]
  );

  const stopEspStream = useCallback(() => {
    if (espAbortRef.current) {
      espAbortRef.current.abort();
      espAbortRef.current = null;
    }
    setEspConnected(false);
    setEspConnecting(false);
    setEspWaitingFirstFrame(false);
    setAutoIntervalSec(0);
    setCountdown(0);
  }, []);

  const fetchFirebaseEspFrame = useCallback(async (): Promise<Blob | null> => {
    const res = await fetch('/api/esp/firebase-frame', {
      method: 'GET',
      cache: 'no-store',
    });
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(
        data?.errorMessage ||
          (uiLang === 'ar'
            ? 'تعذر قراءة إطار الكاميرا من Firebase RTDB.'
            : 'Could not read camera frame from Firebase RTDB.')
      );
    }
    if (data.empty || !data.imageBase64) {
      setEspWaitingFirstFrame(true);
      return null;
    }

    const incomingSeq = Number(data.seq) || 0;
    if (incomingSeq > 0 && incomingSeq === lastSeenSeqRef.current && espLatestBlobRef.current) {
      return espLatestBlobRef.current;
    }

    const blob = base64ToJpegBlob(data.imageBase64);
    lastSeenSeqRef.current = incomingSeq;
    espLatestBlobRef.current = blob;
    const nextUrl = URL.createObjectURL(blob);
    if (prevEspPreviewUrlRef.current) {
      URL.revokeObjectURL(prevEspPreviewUrlRef.current);
    }
    prevEspPreviewUrlRef.current = nextUrl;
    setEspPreviewUrl(nextUrl);
    setEspWaitingFirstFrame(false);
    setEspFrameMeta({
      seq: incomingSeq,
      bytes: Number(data.bytes) || blob.size,
      ageSec: typeof data.ageSec === 'number' ? data.ageSec : null,
    });
    return blob;
  }, [uiLang]);

  const fetchSingleEspFrame = useCallback(async (baseUrl: string): Promise<Blob> => {
    const controller = new AbortController();
    espAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseUrl}/capture?t=${Date.now()}`, {
        method: 'GET',
        mode: 'cors',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`ESP32 HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (!blob || blob.size < 100) {
        throw new Error(
          uiLang === 'ar'
            ? 'الصورة القادمة من ESP32 فارغة. تأكد من تشغيل الكاميرا.'
            : 'Empty image frame from ESP32 camera.'
        );
      }
      espLatestBlobRef.current = blob;
      const nextUrl = URL.createObjectURL(blob);
      if (prevEspPreviewUrlRef.current) {
        URL.revokeObjectURL(prevEspPreviewUrlRef.current);
      }
      prevEspPreviewUrlRef.current = nextUrl;
      setEspPreviewUrl(nextUrl);
      return blob;
    } finally {
      window.clearTimeout(timeoutId);
    }
  }, [uiLang]);

  const connectEspCamera = useCallback(async () => {
    setCameraError(null);
    setErrorMsg(null);
    setEspMixedContentHint(false);
    setEspConnecting(true);

    if (espLinkType === 'firebase') {
      try {
        await fetchFirebaseEspFrame();
        setEspConnected(true);
      } catch (err) {
        setEspConnected(false);
        setCameraError(
          err instanceof Error
            ? err.message
            : uiLang === 'ar'
              ? 'تعذر الاتصال بـ Firebase RTDB.'
              : 'Could not connect to Firebase RTDB.'
        );
      } finally {
        setEspConnecting(false);
      }
      return;
    }

    const baseUrl = normalizeEspBaseUrl(espIpInput);
    if (!baseUrl) {
      setEspConnecting(false);
      setCameraError(
        uiLang === 'ar'
          ? 'أدخل عنوان IP صحيح للوحة ESP32 مثل 192.168.100.39'
          : 'Enter a valid ESP32 IP address, e.g. 192.168.100.39'
      );
      return;
    }
    try {
      localStorage.setItem('sma_esp_cam_ip', espIpInput.trim());
    } catch {
      // ignore storage errors
    }

    try {
      await fetchSingleEspFrame(baseUrl);
      setEspConnected(true);
    } catch (err) {
      setEspConnected(false);
      const isHttpsPage =
        typeof window !== 'undefined' && window.location.protocol === 'https:';
      const isHttpTarget = baseUrl.startsWith('http://');
      if (isHttpsPage && isHttpTarget) {
        setEspMixedContentHint(true);
      }
      setCameraError(
        uiLang === 'ar'
          ? `تعذر الاتصال بكاميرا ESP32 على ${baseUrl}. استخدم وضع Firebase HTTPS للعمل المباشر بدون قيود المتصفح.`
          : `Could not reach ESP32 camera at ${baseUrl}. Switch to Firebase HTTPS mode to bypass browser mixed-content blocks.`
      );
      if (err instanceof Error && err.message.startsWith('ESP32 HTTP')) {
        setCameraError(err.message);
      }
    } finally {
      setEspConnecting(false);
    }
  }, [espLinkType, espIpInput, fetchFirebaseEspFrame, fetchSingleEspFrame, uiLang]);

  // Continuous live preview polling when connected to real ESP32-S3-CAM (Firebase HTTPS or Local IP)
  useEffect(() => {
    if (sourceMode !== 'esp_ip' || !espConnected) return;

    let cancelled = false;
    let timerId: number | null = null;
    const pollDelayMs = espLinkType === 'firebase' ? 450 : 300;

    const pollNext = async () => {
      if (cancelled) return;
      if (!busyRef.current) {
        try {
          if (espLinkType === 'firebase') {
            await fetchFirebaseEspFrame();
          } else {
            const baseUrl = normalizeEspBaseUrl(espIpInput);
            if (baseUrl) await fetchSingleEspFrame(baseUrl);
          }
        } catch {
          // Keep last good preview frame during brief Wi-Fi hiccups
        }
      }
      if (!cancelled) {
        timerId = window.setTimeout(pollNext, pollDelayMs);
      }
    };

    timerId = window.setTimeout(pollNext, pollDelayMs);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [sourceMode, espConnected, espLinkType, espIpInput, fetchFirebaseEspFrame, fetchSingleEspFrame]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((tr) => tr.stop());
      }
      if (espAbortRef.current) {
        espAbortRef.current.abort();
      }
      if (prevAudioUrlRef.current) {
        URL.revokeObjectURL(prevAudioUrlRef.current);
      }
      if (prevEspPreviewUrlRef.current) {
        URL.revokeObjectURL(prevEspPreviewUrlRef.current);
      }
    };
  }, []);

  async function handleFlipCamera() {
    if (sourceMode === 'esp_ip') {
      const baseUrl = normalizeEspBaseUrl(espIpInput);
      if (!baseUrl) return;
      try {
        await fetch(`${baseUrl}/flip`, { mode: 'cors', cache: 'no-store' });
        if (espConnected) {
          await fetchSingleEspFrame(baseUrl);
        }
      } catch {
        // ignore flip error
      }
      return;
    }
    const nextFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextFacing);
    if (cameraActive) {
      await startCamera(nextFacing);
    }
  }

  function handleSwitchSource(next: 'webcam' | 'esp_ip') {
    if (next === sourceMode) return;
    setCameraError(null);
    setErrorMsg(null);
    setEspMixedContentHint(false);
    if (next === 'esp_ip') {
      stopCamera();
    } else {
      stopEspStream();
    }
    setSourceMode(next);
  }

  function playWavUrl(url: string): Promise<void> {
    return new Promise((resolve) => {
      if (!audioRef.current) {
        audioRef.current = new Audio();
      }
      const audio = audioRef.current;
      audio.onended = () => {
        setIsPlaying(false);
        resolve();
      };
      audio.onerror = () => {
        setIsPlaying(false);
        resolve();
      };
      audio.src = url;
      audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => {
          setIsPlaying(false);
          resolve();
        });
    });
  }

  function speakViaDevice(text: string, lang: AudioLanguage): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
        resolve();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = lang === 'ar' ? 'ar-EG' : 'en-US';
        utter.rate = 1.05;
        utter.onstart = () => setIsPlaying(true);
        utter.onend = () => {
          setIsPlaying(false);
          resolve();
        };
        utter.onerror = () => {
          setIsPlaying(false);
          resolve();
        };
        window.speechSynthesis.speak(utter);
      } catch {
        setIsPlaying(false);
        resolve();
      }
    });
  }

  function toggleAudioPlay() {
    if (!lastPacket) return;
    if (lastPacket.audioObjectUrl) {
      if (isPlaying && audioRef.current) {
        audioRef.current.pause();
        setIsPlaying(false);
      } else {
        void playWavUrl(lastPacket.audioObjectUrl);
      }
    } else if (lastPacket.spokenText) {
      if (isPlaying && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        setIsPlaying(false);
      } else {
        void speakViaDevice(lastPacket.spokenText, lastPacket.language);
      }
    }
  }

  // Shared low-latency ESP32-S3 CAM Wire Pipeline: JPEG Blob (or direct server Firebase pull) -> /api/esp/analyze
  const sendJpegToAnalyzer = useCallback(
    async (jpegBlob: Blob | null, options?: { fromFirebase?: boolean }) => {
      const fromFirebase = Boolean(options?.fromFirebase);
      const query = new URLSearchParams({
        format: 'wav',
        sim: sourceMode === 'esp_ip' ? 'esp32-hw' : 'esp32',
        mode: 'unified',
        lang: audioLang,
        ...(fromFirebase ? { from_firebase: '1' } : {}),
        ...(voiceEngine === 'instant' ? { tts: '0' } : {}),
      });

      const started = performance.now();
      const response = await fetch(`/api/esp/analyze?${query.toString()}`, {
        method: 'POST',
        headers: {
          ...(fromFirebase
            ? { 'Content-Type': 'application/json' }
            : { 'Content-Type': jpegBlob?.type || 'image/jpeg' }),
          'X-SMA-Source': 'web-console',
        },
        body: fromFirebase ? '{}' : jpegBlob,
      });

      if (!response.ok) {
        let errDetail = `HTTP ${response.status}`;
        try {
          const errJson = await response.json();
          if (errJson?.error) errDetail = errJson.error;
        } catch {
          // keep status
        }
        throw new Error(errDetail);
      }

      const contentType = response.headers.get('content-type') || '';
      const serverLatency =
        Number(response.headers.get('x-sma-latency-ms')) ||
        Math.round(performance.now() - started);
      const visionMsRaw = response.headers.get('x-sma-vision-ms');
      const ttsMsRaw = response.headers.get('x-sma-tts-ms');
      const jpegBytesHeader = Number(response.headers.get('x-sma-jpeg-bytes')) || 0;
      const reportedJpegBytes = jpegBytesHeader || jpegBlob?.size || espLatestBlobRef.current?.size || 0;

      let packet: WirePacketResult;

      if (contentType.includes('audio/wav')) {
        const wavArrayBuffer = await response.arrayBuffer();
        const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });
        const audioObjectUrl = URL.createObjectURL(wavBlob);

        if (prevAudioUrlRef.current) {
          URL.revokeObjectURL(prevAudioUrlRef.current);
        }
        prevAudioUrlRef.current = audioObjectUrl;

        const rawTextHeader = response.headers.get('x-sma-text') || '';
        const decodedText = rawTextHeader ? decodeURIComponent(rawTextHeader) : '';
        const hazardHeader = (response.headers.get('x-sma-hazard') || 'safe') as HazardLevel;
        const dirHeader = (response.headers.get('x-sma-direction') || 'clear') as GuidanceDirection;
        const eventId = response.headers.get('x-sma-event-id') || `sim_${Date.now()}`;

        packet = {
          eventId,
          httpStatus: response.status,
          jpegBytes: reportedJpegBytes,
          wavBytes: wavBlob.size,
          latencyMs: serverLatency,
          visionMs: visionMsRaw ? Number(visionMsRaw) : null,
          ttsMs: ttsMsRaw ? Number(ttsMsRaw) : null,
          hazardLevel: hazardHeader,
          direction: dirHeader,
          spokenText: decodedText,
          audioObjectUrl,
          audioMode: 'wav',
          ttsNotice: null,
          timestamp: new Date().toLocaleTimeString(uiLang === 'ar' ? 'ar-EG' : 'en-GB'),
          language: audioLang,
        };

        setLastPacket(packet);
        if (autoPlay) {
          await playWavUrl(audioObjectUrl);
        }
      } else {
        const json = await response.json();
        const fallbackReason = response.headers.get('x-sma-audio-fallback');
        packet = {
          eventId: json.id || `sim_${Date.now()}`,
          httpStatus: response.status,
          jpegBytes: reportedJpegBytes,
          wavBytes: 0,
          latencyMs: json.latencyMs ?? serverLatency,
          visionMs: json.visionMs ?? (visionMsRaw ? Number(visionMsRaw) : null),
          ttsMs: 0,
          hazardLevel: (json.hazardLevel || 'safe') as HazardLevel,
          direction: (json.direction || 'clear') as GuidanceDirection,
          spokenText: json.spokenText || '',
          audioObjectUrl: null,
          audioMode: 'device',
          ttsNotice:
            fallbackReason === 'quota-fallback'
              ? uiLang === 'ar'
                ? 'تم الوصول للحد اليومي المجاني لخدمة Gemini WAV TTS — تم التبديل تلقائياً لصوت الجهاز الفوري. لزيادة الحصة اختر مفتاحاً مدفوعاً من Settings > Secrets.'
                : 'Gemini TTS Free Tier daily quota reached — switched automatically to instant device speech. Select a billing-enabled key in Settings > Secrets for higher quota.'
              : null,
          timestamp: new Date().toLocaleTimeString(uiLang === 'ar' ? 'ar-EG' : 'en-GB'),
          language: audioLang,
        };

        setLastPacket(packet);
        if (autoPlay && packet.spokenText) {
          await speakViaDevice(packet.spokenText, audioLang);
        }
      }
    },
    [sourceMode, audioLang, voiceEngine, autoPlay, uiLang]
  );

  // Capture from either Webcam OR Real ESP32-S3-CAM IP and send to AI analyzer
  const captureAndTransmitEspFrame = useCallback(async () => {
    if (busyRef.current) return;

    if (sourceMode === 'webcam') {
      if (!videoRef.current || !cameraActive || videoRef.current.readyState < 2) {
        setErrorMsg(t.startCamFirst);
        return;
      }
    } else if (!espConnected && !espLatestBlobRef.current) {
      setErrorMsg(
        uiLang === 'ar'
          ? 'اتصل بكاميرا ESP32 أولاً أو ارفع لقطة JPEG للاختبار.'
          : 'Connect your ESP32 camera first or upload a JPEG snapshot.'
      );
      return;
    }

    busyRef.current = true;
    setTransmitting(true);
    setErrorMsg(null);

    try {
      let jpegBlob: Blob;

      if (sourceMode === 'esp_ip') {
        if (espLinkType === 'firebase') {
          // Zero browser upload hop: server pulls latest HD frame straight from Firebase!
          await sendJpegToAnalyzer(null, { fromFirebase: true });
          void fetchFirebaseEspFrame().catch(() => {});
          return;
        } else {
          const baseUrl = normalizeEspBaseUrl(espIpInput);
          if (baseUrl && espConnected) {
            try {
              jpegBlob = await fetchSingleEspFrame(baseUrl);
            } catch {
              if (espLatestBlobRef.current) {
                jpegBlob = espLatestBlobRef.current;
              } else {
                throw new Error(
                  uiLang === 'ar'
                    ? 'تعذر سحب إطار جديد من كاميرا ESP32.'
                    : 'Failed to fetch fresh frame from ESP32.'
                );
              }
            }
          } else if (espLatestBlobRef.current) {
            jpegBlob = espLatestBlobRef.current;
          } else {
            throw new Error('No ESP32 frame available');
          }
        }
      } else {
        const preset =
          OV2640_PRESETS.find((p) => p.id === resolutionId) || OV2640_PRESETS[1];
        const video = videoRef.current!;
        const canvas = document.createElement('canvas');

        const vw = video.videoWidth || preset.w;
        const vh = video.videoHeight || preset.h;
        const scale = Math.min(1, preset.w / vw);
        canvas.width = Math.max(160, Math.round(vw * scale));
        canvas.height = Math.max(120, Math.round(vh * scale));

        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas context unavailable');
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        jpegBlob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('JPEG encode failed'))),
            'image/jpeg',
            preset.q
          );
        });
      }

      await sendJpegToAnalyzer(jpegBlob);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Transmission failed');
    } finally {
      setTransmitting(false);
      busyRef.current = false;
    }
  }, [
    sourceMode,
    espLinkType,
    cameraActive,
    espConnected,
    espIpInput,
    fetchFirebaseEspFrame,
    fetchSingleEspFrame,
    resolutionId,
    sendJpegToAnalyzer,
    t.startCamFirst,
    uiLang,
  ]);

  async function handleManualSnapshotUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busyRef.current) return;

    // Preview the uploaded ESP32 photo inside the viewfinder too
    espLatestBlobRef.current = file;
    const nextUrl = URL.createObjectURL(file);
    if (prevEspPreviewUrlRef.current) {
      URL.revokeObjectURL(prevEspPreviewUrlRef.current);
    }
    prevEspPreviewUrlRef.current = nextUrl;
    setEspPreviewUrl(nextUrl);
    if (sourceMode !== 'esp_ip') {
      stopCamera();
      setSourceMode('esp_ip');
    }

    busyRef.current = true;
    setTransmitting(true);
    setErrorMsg(null);
    setCameraError(null);
    try {
      await sendJpegToAnalyzer(file);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Upload analysis failed');
    } finally {
      setTransmitting(false);
      busyRef.current = false;
    }
  }

  // Continuous Auto-Scan Timer
  useEffect(() => {
    if (!feedActive || autoIntervalSec <= 0) {
      setCountdown(0);
      return;
    }

    setCountdown(autoIntervalSec);
    const tick = setInterval(() => {
      if (busyRef.current) return;
      setCountdown((prev) => {
        if (prev <= 1) {
          void captureAndTransmitEspFrame();
          return autoIntervalSec;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(tick);
  }, [feedActive, autoIntervalSec, captureAndTransmitEspFrame]);

  // Auto-analyze whenever a brand-new frame seq arrives from physical ESP32-S3 via Firebase
  useEffect(() => {
    if (
      sourceMode !== 'esp_ip' ||
      espLinkType !== 'firebase' ||
      !espConnected ||
      !autoAnalyzeOnEspFrame ||
      !espFrameMeta ||
      espFrameMeta.seq <= 0
    ) {
      return;
    }
    if (lastAnalyzedSeqRef.current === 0) {
      lastAnalyzedSeqRef.current = espFrameMeta.seq;
      return;
    }
    if (espFrameMeta.seq !== lastAnalyzedSeqRef.current && !busyRef.current) {
      lastAnalyzedSeqRef.current = espFrameMeta.seq;
      busyRef.current = true;
      setTransmitting(true);
      setErrorMsg(null);
      void sendJpegToAnalyzer(null, { fromFirebase: true })
        .catch((err) => {
          setErrorMsg(err instanceof Error ? err.message : 'Auto-analysis failed');
        })
        .finally(() => {
          setTransmitting(false);
          busyRef.current = false;
        });
    }
  }, [
    sourceMode,
    espLinkType,
    espConnected,
    autoAnalyzeOnEspFrame,
    espFrameMeta,
    sendJpegToAnalyzer,
  ]);

  function copyPhoneUrl() {
    const url = `${window.location.origin}/?emulator=1`;
    navigator.clipboard?.writeText(url);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  }

  function hazardBannerClass(level: HazardLevel) {
    if (level === 'danger') {
      return 'bg-[#DC2626]/90 text-white border-[#F87171]';
    }
    if (level === 'caution') {
      return 'bg-[#D97706]/90 text-[#0B1218] border-[#FCD34D]';
    }
    return 'bg-[#13191E]/90 text-[#24D1A9] border-[#24D1A9]/60';
  }

  function renderDirectionIcon(dir: GuidanceDirection) {
    switch (dir) {
      case 'left':
        return <ArrowLeft className="w-4 h-4" />;
      case 'right':
        return <ArrowRight className="w-4 h-4" />;
      case 'stop':
        return <OctagonAlert className="w-4 h-4" />;
      case 'caution':
        return <AlertTriangle className="w-4 h-4" />;
      default:
        return <ArrowUp className="w-4 h-4" />;
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#2B3740] pb-4">
        <div>
          <h1 className="text-2xl font-bold text-[#F1F5F9] tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1 max-w-3xl">{t.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
            <button
              type="button"
              onClick={() => setEngineMode('gemini_live')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                engineMode === 'gemini_live'
                  ? 'bg-[#24D1A9] text-[#0B1218]'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {uiLang === 'ar'
                ? 'البث الحي الفوري (1–2 ثانية)'
                : 'Instant Gemini Live (1–2s)'}
            </button>
            <button
              type="button"
              onClick={() => setEngineMode('snapshot')}
              className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                engineMode === 'snapshot'
                  ? 'bg-[#2EA3F2] text-[#0B1218]'
                  : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              {uiLang === 'ar' ? 'لقطة فردية (REST / WAV)' : 'Single-Shot (REST / WAV)'}
            </button>
          </div>

          <button
            type="button"
            onClick={copyPhoneUrl}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#2B3740] bg-[#1A2126] text-xs font-semibold text-[#CBD5E1] hover:text-white hover:border-[#394854] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedLink ? (
              <Check className="w-3.5 h-3.5 text-[#24D1A9]" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[#2EA3F2]" />
            )}
            <span>{copiedLink ? t.linkCopied : t.copyPhoneLink}</span>
          </button>

          <button
            type="button"
            onClick={onToggleFullScreen}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#2EA3F2] text-[#0B1218] text-xs font-bold hover:bg-[#53B5F6] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {fullScreen ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
            <span>{fullScreen ? t.exitGlassesMode : t.enterGlassesMode}</span>
          </button>
        </div>
      </div>

      {engineMode === 'gemini_live' ? (
        <LiveGeminiVisionPanel
          uiLang={uiLang}
          settings={settings}
          latestTelemetry={latestTelemetry}
        />
      ) : (
      /* Main Split: Single-Shot AI Glasses Camera Feed + Unified Engine & Wire Inspector */
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Camera Feed acting as OV2640 ESP32-S3 CAM (7 cols) */}
        <div className="xl:col-span-7 bg-[#1A2126] border border-[#2B3740] rounded-xl p-4 sm:p-5 flex flex-col gap-4">
          {/* Source Switcher: Phone/Webcam Simulator vs Real ESP32-S3-CAM IP */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
              <button
                type="button"
                onClick={() => handleSwitchSource('webcam')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  sourceMode === 'webcam'
                    ? 'bg-[#24D1A9] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>{uiLang === 'ar' ? 'كاميرا الجهاز' : 'Device Cam'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchSource('esp_ip')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  sourceMode === 'esp_ip'
                    ? 'bg-[#2EA3F2] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Wifi className="w-3.5 h-3.5" />
                <span>
                  {uiLang === 'ar' ? 'ESP32-S3 الحقيقية' : 'Real ESP32-S3'}
                </span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              {sourceMode === 'webcam' && (
                <select
                  value={resolutionId}
                  onChange={(e) =>
                    setResolutionId(
                      e.target.value as (typeof OV2640_PRESETS)[number]['id']
                    )
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs font-mono-tabular text-[#CBD5E1] focus:outline-none focus:border-[#2EA3F2]"
                  aria-label="OV3660 Resolution"
                >
                  {OV2640_PRESETS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              )}

              {(sourceMode === 'webcam' || espLinkType === 'ip') && (
                <button
                  type="button"
                  onClick={handleFlipCamera}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white cursor-pointer"
                  title={
                    sourceMode === 'esp_ip'
                      ? uiLang === 'ar'
                        ? 'قلب صورة ESP32 رأسياً'
                        : 'Flip ESP32 image vertically'
                      : t.flipCamera
                  }
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">
                    {sourceMode === 'esp_ip'
                      ? uiLang === 'ar'
                        ? 'قلب الصورة'
                        : 'Flip Image'
                      : t.flipCamera}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Real ESP32-S3-CAM Connection Bar: Firebase HTTPS Bridge (Recommended) or Local IP */}
          {sourceMode === 'esp_ip' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      stopEspStream();
                      setEspLinkType('firebase');
                      setCameraError(null);
                      setEspMixedContentHint(false);
                    }}
                    className={`px-2.5 py-1 rounded font-semibold transition-colors cursor-pointer ${
                      espLinkType === 'firebase'
                        ? 'bg-[#24D1A9] text-[#0B1218]'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {uiLang === 'ar'
                      ? 'بث Firebase HTTPS (موصى به)'
                      : 'Firebase HTTPS Relay (Recommended)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopEspStream();
                      setEspLinkType('ip');
                      setCameraError(null);
                      setEspMixedContentHint(false);
                    }}
                    className={`px-2.5 py-1 rounded font-semibold transition-colors cursor-pointer ${
                      espLinkType === 'ip'
                        ? 'bg-[#2EA3F2] text-[#0B1218]'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {uiLang === 'ar' ? 'IP محلي (VPS/HTTP)' : 'Local IP (HTTP)'}
                  </button>
                </div>

                {espLinkType === 'firebase' && (
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs text-[#CBD5E1] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={autoAnalyzeOnEspFrame}
                        onChange={(e) => {
                          const next = e.target.checked;
                          setAutoAnalyzeOnEspFrame(next);
                          if (next && espFrameMeta?.seq) {
                            lastAnalyzedSeqRef.current = espFrameMeta.seq;
                          }
                        }}
                        className="accent-[#24D1A9] w-3.5 h-3.5 rounded"
                      />
                      <span>
                        {uiLang === 'ar'
                          ? 'تحليل تلقائي عند وصول لقطة جديدة'
                          : 'Auto-analyze new frames'}
                      </span>
                    </label>

                    {espConnected ? (
                      <button
                        type="button"
                        onClick={stopEspStream}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[#DC2626]/60 bg-[#DC2626]/15 text-xs font-bold text-[#FCA5A5] hover:bg-[#DC2626]/25 cursor-pointer"
                      >
                        <WifiOff className="w-3.5 h-3.5" />
                        <span>{uiLang === 'ar' ? 'إيقاف الاستقبال' : 'Stop Relay'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={connectEspCamera}
                        disabled={espConnecting}
                        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold hover:bg-[#3CE0BA] disabled:opacity-50 cursor-pointer"
                      >
                        <Wifi className="w-3.5 h-3.5" />
                        <span>
                          {espConnecting
                            ? uiLang === 'ar'
                              ? 'جاري الاتصال...'
                              : 'Connecting...'
                            : uiLang === 'ar'
                              ? 'بدء استقبال بث ESP32'
                              : 'Start ESP32 Relay'}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              {espLinkType === 'ip' && (
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    dir="ltr"
                    value={espIpInput}
                    onChange={(e) => setEspIpInput(e.target.value)}
                    placeholder="192.168.100.39"
                    className="flex-1 px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm font-mono-tabular text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#2EA3F2]"
                  />
                  {espConnected ? (
                    <button
                      type="button"
                      onClick={stopEspStream}
                      className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-[#DC2626]/60 bg-[#DC2626]/15 text-xs font-bold text-[#FCA5A5] hover:bg-[#DC2626]/25 cursor-pointer whitespace-nowrap"
                    >
                      <WifiOff className="w-3.5 h-3.5" />
                      <span>{uiLang === 'ar' ? 'قطع الاتصال' : 'Disconnect'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={connectEspCamera}
                      disabled={espConnecting}
                      className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#2EA3F2] text-[#0B1218] text-xs font-bold hover:bg-[#53B5F6] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Wifi className="w-3.5 h-3.5" />
                      <span>
                        {espConnecting
                          ? uiLang === 'ar'
                            ? 'جاري الاتصال...'
                            : 'Connecting...'
                          : uiLang === 'ar'
                            ? 'اتصال بكاميرا ESP32'
                            : 'Connect ESP32 Cam'}
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Live Video / Real ESP32 Viewfinder with Scrim Guidance Overlay */}
          <div className="relative aspect-[4/3] sm:aspect-video w-full rounded-lg overflow-hidden bg-[#13191E] border border-[#2B3740] flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${sourceMode === 'webcam' && cameraActive ? 'block' : 'hidden'}`}
            />

            {sourceMode === 'esp_ip' && espPreviewUrl && (
              <img
                src={espPreviewUrl}
                alt="ESP32-S3-CAM Live Frame"
                className="w-full h-full object-cover"
              />
            )}

            {sourceMode === 'webcam' && !cameraActive && (
              <div className="text-center p-6 space-y-4 max-w-sm">
                <Camera className="w-11 h-11 text-[#24D1A9] mx-auto" />
                <div className="space-y-1.5">
                  <p className="text-base font-bold text-[#F1F5F9]">
                    {t.readyTitle}
                  </p>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    {t.readyDesc}
                  </p>
                  {cameraError && (
                    <p className="text-xs text-[#FCA5A5] pt-1">{cameraError}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => startCamera()}
                  className="px-5 py-2.5 rounded-lg bg-[#24D1A9] text-[#0B1218] text-sm font-bold hover:bg-[#3CE0BA] transition-colors cursor-pointer"
                >
                  {t.startGlassesCam}
                </button>
              </div>
            )}

            {sourceMode === 'esp_ip' && !espPreviewUrl && (
              <div className="text-center p-6 space-y-3 max-w-md">
                <Wifi className="w-11 h-11 text-[#24D1A9] mx-auto" />
                <div className="space-y-1.5">
                  <p className="text-base font-bold text-[#F1F5F9]">
                    {espLinkType === 'firebase'
                      ? espWaitingFirstFrame
                        ? uiLang === 'ar'
                          ? 'متصل بـ Firebase — بانتظار أول صورة من ESP32-S3...'
                          : 'Connected to Firebase — waiting for first ESP32-S3 frame...'
                        : uiLang === 'ar'
                          ? 'بث كاميرا ESP32-S3 عبر Firebase HTTPS'
                          : 'ESP32-S3 Live Camera via Firebase HTTPS'
                      : uiLang === 'ar'
                        ? 'ربط كاميرا ESP32-S3 عبر IP محلي'
                        : 'Connect Physical ESP32-S3 via Local IP'}
                  </p>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    {espLinkType === 'firebase'
                      ? uiLang === 'ar'
                        ? 'يعمل مباشرة داخل المتصفح عبر HTTPS بدون أي قيود CORS أو HTTP! اضغط "بدء استقبال بث ESP32" وستظهر الصورة الحية من الكاميرا هنا للتحليل الفوري بالموديل.'
                        : 'Works directly over HTTPS with zero browser mixed-content blocks. Click Start ESP32 Relay to stream frames from /smart_glasses/frame.'
                      : uiLang === 'ar'
                        ? 'أدخل عنوان IP الظاهر في Serial Monitor للنظارة واضغط "اتصال بكاميرا ESP32".'
                        : 'Enter the IP printed in Serial Monitor and click Connect.'}
                  </p>
                  {cameraError && (
                    <p className="text-xs text-[#FCA5A5] pt-1">{cameraError}</p>
                  )}
                  {espMixedContentHint && (
                    <div className="mt-2 p-2.5 rounded-lg bg-[#D97706]/15 border border-[#D97706]/40 text-[11px] text-[#FCD34D] text-start leading-relaxed">
                      {uiLang === 'ar'
                        ? 'المتصفح يمنع HTTP المحلي داخل صفحة HTTPS — اختر تبويب "بث Firebase HTTPS (موصى به)" بالأعلى ليشتغل فوراً بدون أي إعدادات.'
                        : 'Browser blocks local HTTP inside HTTPS — switch to "Firebase HTTPS Relay (Recommended)" above for instant connection.'}
                    </div>
                  )}
                </div>
                {espLinkType === 'firebase' && !espConnected && (
                  <button
                    type="button"
                    onClick={connectEspCamera}
                    disabled={espConnecting}
                    className="px-5 py-2.5 rounded-lg bg-[#24D1A9] text-[#0B1218] text-sm font-bold hover:bg-[#3CE0BA] disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {espConnecting
                      ? uiLang === 'ar'
                        ? 'جاري الاتصال...'
                        : 'Connecting...'
                      : uiLang === 'ar'
                        ? 'بدء استقبال بث ESP32 الآن'
                        : 'Start ESP32 Relay Now'}
                  </button>
                )}
              </div>
            )}

            {(feedActive || (sourceMode === 'esp_ip' && espPreviewUrl)) && (
              <>
                <div className="absolute top-3 inset-x-3 flex items-center justify-between gap-2 pointer-events-none">
                  <div className="px-2.5 py-1 rounded-md bg-[#13191E]/85 border border-[#2B3740] text-xs font-mono-tabular text-[#F1F5F9]">
                    {transmitting
                      ? t.sendingFrame
                      : autoIntervalSec > 0
                        ? `${t.nextScanIn} ${countdown}s`
                        : sourceMode === 'esp_ip'
                          ? espConnected
                            ? espLinkType === 'firebase' && espFrameMeta
                              ? `ESP32-S3 Firebase · #${espFrameMeta.seq} · ${(espFrameMeta.bytes / 1024).toFixed(1)} KB`
                              : uiLang === 'ar'
                                ? 'ESP32-S3 مباشر'
                                : 'ESP32-S3 Live'
                            : uiLang === 'ar'
                              ? 'لقطة جاهزة للتحليل'
                              : 'Snapshot Ready'
                          : t.manualReady}
                  </div>

                  {feedActive && (
                    <button
                      type="button"
                      onClick={sourceMode === 'webcam' ? stopCamera : stopEspStream}
                      className="pointer-events-auto flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#13191E]/85 border border-[#2B3740] text-xs font-semibold text-[#F1F5F9] hover:bg-[#202930] cursor-pointer"
                    >
                      <CameraOff className="w-3.5 h-3.5" />
                      <span>{tv.stopCam}</span>
                    </button>
                  )}
                </div>

                {lastPacket && (
                  <div className="absolute bottom-0 inset-x-0 bg-gradient-to-t from-black/90 via-black/65 to-transparent p-4 pt-10">
                    <div
                      className={`inline-flex items-center gap-2 px-3 py-1 rounded-md border text-xs font-bold mb-2 ${hazardBannerClass(lastPacket.hazardLevel)}`}
                    >
                      {lastPacket.hazardLevel === 'safe' ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5" />
                      )}
                      <span>{getHazardLabel(lastPacket.hazardLevel, uiLang)}</span>
                      <span aria-hidden="true">·</span>
                      {renderDirectionIcon(lastPacket.direction)}
                      <span>{getDirectionLabel(lastPacket.direction, uiLang)}</span>
                    </div>
                    <p className="text-sm sm:text-base font-bold text-white leading-snug">
                      “{lastPacket.spokenText}”
                    </p>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Primary Glasses Action Bar */}
          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={captureAndTransmitEspFrame}
              disabled={
                (!feedActive && !(sourceMode === 'esp_ip' && espPreviewUrl)) ||
                transmitting
              }
              className="flex-1 min-h-[48px] flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#24D1A9] text-[#0B1218] text-sm font-bold hover:bg-[#3CE0BA] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Zap className="w-4 h-4" />
              <span>{transmitting ? t.sendingFrame : t.captureNow}</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleManualSnapshotUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={transmitting}
              className="min-h-[48px] flex items-center justify-center gap-2 px-4 py-3 rounded-lg border border-[#2B3740] bg-[#13191E] text-[#CBD5E1] text-xs font-bold hover:text-white hover:border-[#2EA3F2] disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Upload className="w-4 h-4 text-[#2EA3F2]" />
              <span>
                {uiLang === 'ar' ? 'رفع لقطة JPEG' : 'Upload JPEG'}
              </span>
            </button>

            {lastPacket && (
              <button
                type="button"
                onClick={toggleAudioPlay}
                className="min-h-[48px] flex items-center justify-center gap-2 px-5 py-3 rounded-lg border border-[#2B3740] bg-[#13191E] text-[#F1F5F9] text-sm font-bold hover:border-[#2EA3F2] transition-colors cursor-pointer"
              >
                {isPlaying ? (
                  <Pause className="w-4 h-4 text-[#2EA3F2]" />
                ) : (
                  <Play className="w-4 h-4 text-[#2EA3F2]" />
                )}
                <span>{isPlaying ? tv.pauseAudio : tv.playAudio}</span>
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg border border-[#DC2626]/50 bg-[#DC2626]/10 text-xs text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Right: Unified 4-in-1 Vision Status, Fast Auto-Scan & Wire Inspector (5 cols) */}
        <div className="xl:col-span-5 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 flex flex-col justify-between gap-5">
          <div className="space-y-5">
            {/* Unified 4-in-1 Smart Vision Summary */}
            <div className="p-4 rounded-lg bg-[#13191E] border border-[#2B3740] space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold text-[#F1F5F9]">
                <Layers className="w-4 h-4 text-[#24D1A9]" />
                <span>{t.visionModeLabel}</span>
              </div>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {t.unifiedDesc}
              </p>
              <div className="grid grid-cols-2 gap-2 pt-1 text-xs text-[#CBD5E1]">
                <div className="flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#2EA3F2] shrink-0" />
                  <span className="truncate">{tm.obstacle}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[#24D1A9] shrink-0" />
                  <span className="truncate">{tm.ocr_currency}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Eye className="w-3.5 h-3.5 text-[#2EA3F2] shrink-0" />
                  <span className="truncate">{tm.scene}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <ScanFace className="w-3.5 h-3.5 text-[#24D1A9] shrink-0" />
                  <span className="truncate">{tm.familiar_faces}</span>
                </div>
              </div>
            </div>

            {/* Snappy Auto-Capture Loop Interval */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#CBD5E1]">
                  {t.autoScanLabel}
                </span>
                <span className="text-[#94A3B8] font-mono-tabular">
                  {autoIntervalSec === 0 ? t.manual : `${autoIntervalSec}s`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
                {[
                  { sec: 0, label: t.manual },
                  { sec: 3, label: '3s' },
                  { sec: 5, label: '5s' },
                  { sec: 8, label: '8s' },
                ].map((opt) => (
                  <button
                    key={opt.sec}
                    type="button"
                    disabled={!feedActive && opt.sec > 0}
                    onClick={() => setAutoIntervalSec(opt.sec)}
                    className={`py-2 text-xs font-semibold rounded-md transition-colors disabled:opacity-40 cursor-pointer ${
                      autoIntervalSec === opt.sec
                        ? 'bg-[#24D1A9] text-[#0B1218]'
                        : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Voice Engine Selector (Server WAV vs Instant Device Voice) */}
            <div className="space-y-2 border-t border-[#2B3740] pt-4">
              <div className="text-xs font-semibold text-[#CBD5E1]">
                {uiLang === 'ar' ? 'محرك النطق الصوتي' : 'Voice Synthesis Engine'}
              </div>
              <div className="grid grid-cols-2 gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
                <button
                  type="button"
                  onClick={() => setVoiceEngine('wav')}
                  className={`py-2 px-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    voiceEngine === 'wav'
                      ? 'bg-[#2EA3F2] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {uiLang === 'ar' ? 'خادم WAV (ESP32)' : 'Server WAV (ESP32)'}
                </button>
                <button
                  type="button"
                  onClick={() => setVoiceEngine('instant')}
                  className={`py-2 px-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    voiceEngine === 'instant'
                      ? 'bg-[#24D1A9] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {uiLang === 'ar' ? 'نطق فوري (أسرع 2×)' : 'Instant Voice (2× Faster)'}
                </button>
              </div>
            </div>

            {/* Spoken Language + Auto-Play */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
                <button
                  type="button"
                  onClick={() => setAudioLang('ar')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    audioLang === 'ar'
                      ? 'bg-[#2EA3F2] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {tv.arabicAudio}
                </button>
                <button
                  type="button"
                  onClick={() => setAudioLang('en')}
                  className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors cursor-pointer ${
                    audioLang === 'en'
                      ? 'bg-[#2EA3F2] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {tv.englishAudio}
                </button>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoPlay}
                  onChange={(e) => setAutoPlay(e.target.checked)}
                  className="accent-[#24D1A9] w-4 h-4 rounded"
                />
                <span>{tv.autoPlay}</span>
              </label>
            </div>
          </div>

          {/* Live ESP32-S3 Wire Packet Inspector */}
          <div className="border-t border-[#2B3740] pt-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#F1F5F9]">
                {t.wireInspector}
              </span>
              {lastPacket?.audioObjectUrl && (
                <a
                  href={lastPacket.audioObjectUrl}
                  download={`${lastPacket.eventId}.wav`}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white"
                >
                  <Download className="w-3 h-3" />
                  <span>{tv.downloadWav}</span>
                </a>
              )}
            </div>

            {!lastPacket ? (
              <div className="p-4 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs text-[#94A3B8] flex items-center gap-2.5">
                <Volume2 className="w-4 h-4 text-[#2EA3F2] shrink-0" />
                <span>{t.wireEmpty}</span>
              </div>
            ) : (
              <div className="p-4 rounded-lg bg-[#13191E] border border-[#2B3740] space-y-3 text-xs">
                <div className="grid grid-cols-3 gap-2 font-mono-tabular">
                  <div>
                    <div className="text-[#64748B]">JPEG Out</div>
                    <div className="text-[#F1F5F9] font-semibold">
                      {(lastPacket.jpegBytes / 1024).toFixed(1)} KB
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">
                      {lastPacket.audioMode === 'wav' ? 'WAV In' : 'Audio'}
                    </div>
                    <div className="text-[#24D1A9] font-semibold">
                      {lastPacket.audioMode === 'wav'
                        ? `${(lastPacket.wavBytes / 1024).toFixed(1)} KB`
                        : uiLang === 'ar'
                          ? 'نطق فوري'
                          : 'Device TTS'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#64748B]">Total</div>
                    <div className="text-[#2EA3F2] font-semibold">
                      {lastPacket.latencyMs} ms
                    </div>
                  </div>
                </div>
                {lastPacket.visionMs !== null && lastPacket.ttsMs !== null && (
                  <div className="text-[11px] font-mono-tabular text-[#94A3B8]">
                    Vision: {lastPacket.visionMs} ms · TTS: {lastPacket.ttsMs} ms
                  </div>
                )}
                <div className="border-t border-[#2B3740] pt-2.5 text-sm font-semibold text-[#F1F5F9] leading-relaxed">
                  “{lastPacket.spokenText}”
                </div>
                {lastPacket.ttsNotice && (
                  <div className="p-2.5 rounded border border-[#D97706]/50 bg-[#D97706]/10 text-[11px] text-[#FCD34D] leading-relaxed">
                    {lastPacket.ttsNotice}
                  </div>
                )}
                <div
                  dir="ltr"
                  className="text-[11px] font-mono-tabular text-[#64748B] truncate"
                >
                  POST /api/esp/analyze?mode=unified → HTTP {lastPacket.httpStatus} ·{' '}
                  {lastPacket.timestamp}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
