import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CameraOff,
  CheckCircle2,
  Download,
  Layers,
  OctagonAlert,
  Pause,
  Play,
  Sparkles,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  formatTimestamp,
  getDirectionLabel,
  getHazardLabel,
  getModeLabel,
  translations,
} from '../i18n';
import type {
  AudioLanguage,
  SystemSettings,
  UILanguage,
  VisionEvent,
  VisionMode,
} from '../types';

interface VisionWorkspaceProps {
  uiLang: UILanguage;
  settings: SystemSettings;
  latestEvent: VisionEvent | null;
  onEventCreated: (event: VisionEvent) => void;
}

type InputSource = 'webcam' | 'upload' | 'preset';
type PresetKind = 'obstacle' | 'ocr' | 'scene';

function generateTestSceneDataUrl(kind: PresetKind): string {
  const canvas = document.createElement('canvas');
  canvas.width = 960;
  canvas.height = 540;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  if (kind === 'obstacle') {
    // Sidewalk & crosswalk scene with a barrier cone and approaching step
    const sky = ctx.createLinearGradient(0, 0, 0, 260);
    sky.addColorStop(0, '#1e3a5f');
    sky.addColorStop(1, '#64748b');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 960, 260);

    // Sidewalk pavement
    ctx.fillStyle = '#334155';
    ctx.fillRect(0, 260, 960, 280);

    // Crosswalk stripes
    ctx.fillStyle = '#e2e8f0';
    for (let i = 0; i < 5; i++) {
      ctx.fillRect(110 + i * 170, 380, 95, 28);
    }

    // Construction barrier / warning cone in center-right
    ctx.fillStyle = '#ea580c';
    ctx.beginPath();
    ctx.moveTo(560, 250);
    ctx.lineTo(625, 420);
    ctx.lineTo(495, 420);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(533, 315, 54, 22);
    ctx.fillRect(516, 360, 88, 22);

    // Barrier sign
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(465, 195, 190, 52);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 24px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('CAUTION / احذر أعمال', 560, 229);

    // Clear path indicator on left sidewalk
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 260, 260, 280);
  } else if (kind === 'ocr') {
    // Desk surface with Arabic/English sign + stylized 200 EGP banknote
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, 960, 540);

    // Street / Clinic Signboard
    ctx.fillStyle = '#0f172a';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.fillRect(60, 48, 840, 175);
    ctx.strokeRect(60, 48, 840, 175);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 42px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('مستشفى القصر العيني — المدخل الرئيسي', 480, 118);
    ctx.fillStyle = '#93c5fd';
    ctx.font = '600 28px sans-serif';
    ctx.fillText('PHARMACY & EMERGENCY — FLOOR 1', 480, 176);

    // Stylized 200 EGP Banknote
    ctx.fillStyle = '#d6c7a1';
    ctx.fillRect(210, 275, 540, 210);
    ctx.strokeStyle = '#786646';
    ctx.lineWidth = 5;
    ctx.strokeRect(222, 287, 516, 186);

    ctx.fillStyle = '#4a3d28';
    ctx.font = 'bold 54px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('200', 250, 355);
    ctx.textAlign = 'right';
    ctx.fillText('٢٠٠ جنيه', 710, 355);
    ctx.textAlign = 'center';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText('CENTRAL BANK OF EGYPT — البنك المركزي المصري', 480, 420);
    ctx.font = '600 22px sans-serif';
    ctx.fillText('TWO HUNDRED EGYPTIAN POUNDS', 480, 456);
  } else {
    // Indoor living room scene with clear color contrasts
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, 960, 340);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(0, 340, 960, 200);

    // Blue sofa on the left
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(70, 230, 340, 145);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(90, 290, 300, 85);

    // Bright window in center
    ctx.fillStyle = '#bae6fd';
    ctx.fillRect(460, 60, 210, 190);
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 8;
    ctx.strokeRect(460, 60, 210, 190);

    // Wooden desk + green plant on right
    ctx.fillStyle = '#78350f';
    ctx.fillRect(710, 265, 190, 130);
    ctx.fillStyle = '#15803d';
    ctx.beginPath();
    ctx.arc(805, 215, 52, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#b45309';
    ctx.fillRect(780, 240, 50, 35);
  }

  return canvas.toDataURL('image/jpeg', 0.9);
}

export default function VisionWorkspace({
  uiLang,
  settings,
  latestEvent,
  onEventCreated,
}: VisionWorkspaceProps) {
  const t = translations[uiLang].vision;
  const [source, setSource] = useState<InputSource>('webcam');
  const [audioLang, setAudioLang] = useState<AudioLanguage>(settings.audioLanguage);
  const [autoPlay, setAutoPlay] = useState(true);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [uploadedPreview, setUploadedPreview] = useState<string | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<PresetKind>('obstacle');
  const [presetPreview, setPresetPreview] = useState<string>('');

  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeEvent, setActiveEvent] = useState<VisionEvent | null>(latestEvent);
  const [isPlaying, setIsPlaying] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setAudioLang(settings.audioLanguage);
  }, [settings.audioLanguage]);

  // Sync incoming real-time ESP32-S3 events directly into the workspace
  useEffect(() => {
    if (latestEvent && latestEvent.id !== activeEvent?.id) {
      setActiveEvent(latestEvent);
      if (autoPlay && latestEvent.audioUrl && latestEvent.source === 'esp32') {
        playWav(latestEvent.audioUrl);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestEvent?.id]);

  useEffect(() => {
    if (source === 'preset') {
      setPresetPreview(generateTestSceneDataUrl(selectedPreset));
    }
  }, [source, selectedPreset]);

  useEffect(() => {
    return () => {
      stopWebcam();
    };
  }, []);

  function stopWebcam() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }

  async function startWebcam() {
    setCameraError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? err.message
          : uiLang === 'ar'
            ? 'تعذر الوصول إلى الكاميرا. يمكنك استخدام رفع صورة أو مشهد اختباري.'
            : 'Unable to access camera. Switch to Upload Image or Test Scene.'
      );
    }
  }

  function playWav(url: string) {
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.onended = () => setIsPlaying(false);
      audioRef.current.onerror = () => setIsPlaying(false);
    }
    audioRef.current.src = url;
    audioRef.current
      .play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false));
  }

  function toggleAudioPlayback() {
    if (!activeEvent?.audioUrl) return;
    if (isPlaying && audioRef.current) {
      audioRef.current.pause();
      setIsPlaying(false);
    } else {
      playWav(activeEvent.audioUrl);
    }
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setUploadedPreview(reader.result);
        setErrorMsg(null);
      }
    };
    reader.readAsDataURL(file);
  }

  function captureFrameBase64(): { imageBase64: string; mimeType: string } | null {
    if (source === 'webcam') {
      if (!videoRef.current || !cameraActive) return null;
      const video = videoRef.current;
      const canvas = document.createElement('canvas');
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 360;
      const scale = Math.min(1, 480 / vw);
      canvas.width = Math.max(160, Math.round(vw * scale));
      canvas.height = Math.max(120, Math.round(vh * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      return { imageBase64: dataUrl, mimeType: 'image/jpeg' };
    }
    if (source === 'upload') {
      if (!uploadedPreview) return null;
      const match = uploadedPreview.match(/^data:(image\/\w+);base64,/);
      return {
        imageBase64: uploadedPreview,
        mimeType: match ? match[1] : 'image/jpeg',
      };
    }
    const presetData = presetPreview || generateTestSceneDataUrl(selectedPreset);
    return { imageBase64: presetData, mimeType: 'image/jpeg' };
  }

  async function handleAnalyze() {
    setErrorMsg(null);
    const frame = captureFrameBase64();
    if (!frame) {
      setErrorMsg(
        uiLang === 'ar'
          ? 'يرجى تشغيل الكاميرا أو اختيار صورة أولاً قبل التحليل.'
          : 'Please start the camera or select an image before analyzing.'
      );
      return;
    }

    setAnalyzing(true);
    try {
      const response = await fetch('/api/esp/analyze?format=json', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-SMA-Source': 'web-console',
        },
        body: JSON.stringify({
          imageBase64: frame.imageBase64,
          mimeType: frame.mimeType,
          mode: 'unified',
          language: audioLang,
          source: 'web',
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Analysis failed');
      }

      setActiveEvent(data as VisionEvent);
      onEventCreated(data as VisionEvent);

      if (autoPlay && data.audioUrl) {
        playWav(data.audioUrl);
      } else if (autoPlay && data.spokenText && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(data.spokenText);
        utter.lang = audioLang === 'ar' ? 'ar-EG' : 'en-US';
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setAnalyzing(false);
    }
  }

  function renderDirectionIcon(dir: string) {
    switch (dir) {
      case 'left':
        return <ArrowLeft className="w-5 h-5" />;
      case 'right':
        return <ArrowRight className="w-5 h-5" />;
      case 'stop':
        return <OctagonAlert className="w-5 h-5" />;
      case 'caution':
        return <AlertTriangle className="w-5 h-5" />;
      default:
        return <ArrowUp className="w-5 h-5" />;
    }
  }

  function hazardStyle(level: string) {
    if (level === 'danger') {
      return 'text-[#FCA5A5] border-[#DC2626]/50 bg-[#DC2626]/10';
    }
    if (level === 'caution') {
      return 'text-[#FCD34D] border-[#D97706]/50 bg-[#D97706]/10';
    }
    return 'text-[#24D1A9] border-[#24D1A9]/40 bg-[#24D1A9]/10';
  }

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#2B3740] pb-5">
        <div>
          <h1 className="text-2xl font-bold text-[#F1F5F9] tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1 max-w-3xl">{t.subtitle}</p>
        </div>

        {/* Unified 4-in-1 Active Mode Indicator */}
        <div className="flex items-center gap-2 text-xs text-[#CBD5E1] bg-[#1A2126] border border-[#2B3740] rounded-lg px-3.5 py-2.5 shrink-0">
          <Layers className="w-4 h-4 text-[#24D1A9] shrink-0" />
          <span className="font-bold text-[#F1F5F9]">
            {getModeLabel('unified', uiLang)}
          </span>
        </div>
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Left: Visual Input & Sensor Fusion (7 cols) */}
        <div className="xl:col-span-7 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 flex flex-col justify-between gap-5">
          {/* Source Selector & Audio Language */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
              {(
                [
                  { id: 'webcam', label: t.sourceWebcam },
                  { id: 'upload', label: t.sourceUpload },
                  { id: 'preset', label: t.sourcePreset },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (tab.id !== 'webcam') stopWebcam();
                    setSource(tab.id);
                    setErrorMsg(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    source === tab.id
                      ? 'bg-[#202930] text-[#F1F5F9]'
                      : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 text-xs">
              <span className="text-[#94A3B8]">{t.audioLang}</span>
              <div className="flex items-center gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
                <button
                  type="button"
                  onClick={() => setAudioLang('ar')}
                  className={`px-2.5 py-1 font-semibold rounded transition-colors cursor-pointer ${
                    audioLang === 'ar'
                      ? 'bg-[#24D1A9] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {t.arabicAudio}
                </button>
                <button
                  type="button"
                  onClick={() => setAudioLang('en')}
                  className={`px-2.5 py-1 font-semibold rounded transition-colors cursor-pointer ${
                    audioLang === 'en'
                      ? 'bg-[#24D1A9] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {t.englishAudio}
                </button>
              </div>
            </div>
          </div>

          {/* Camera / Image Viewport */}
          <div className="relative aspect-video w-full rounded-lg overflow-hidden bg-[#13191E] border border-[#2B3740] flex items-center justify-center">
            {source === 'webcam' && (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
                />
                {!cameraActive && (
                  <div className="text-center p-6 space-y-4">
                    <Camera className="w-10 h-10 text-[#2EA3F2] mx-auto" />
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-[#F1F5F9]">
                        {t.sourceWebcam}
                      </p>
                      {cameraError && (
                        <p className="text-xs text-[#FCA5A5] max-w-sm mx-auto">
                          {cameraError}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={startWebcam}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-[#2EA3F2] text-[#0B1218] hover:bg-[#53B5F6] transition-colors cursor-pointer"
                    >
                      {t.startCam}
                    </button>
                  </div>
                )}
                {cameraActive && (
                  <button
                    type="button"
                    onClick={stopWebcam}
                    className="absolute top-3 end-3 flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#13191E]/85 border border-[#2B3740] text-xs font-medium text-[#F1F5F9] hover:bg-[#202930] cursor-pointer"
                  >
                    <CameraOff className="w-3.5 h-3.5" />
                    <span>{t.stopCam}</span>
                  </button>
                )}
              </>
            )}

            {source === 'upload' && (
              <div className="w-full h-full flex flex-col items-center justify-center">
                {uploadedPreview ? (
                  <div className="relative w-full h-full">
                    <img
                      src={uploadedPreview}
                      alt="Uploaded camera frame"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain bg-[#13191E]"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="absolute bottom-3 end-3 px-3 py-1.5 rounded-md bg-[#13191E]/90 border border-[#2B3740] text-xs font-medium text-[#F1F5F9] hover:bg-[#202930] cursor-pointer"
                    >
                      {t.chooseImage}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex flex-col items-center justify-center gap-3 p-8 text-center text-[#94A3B8] hover:text-[#F1F5F9] transition-colors cursor-pointer"
                  >
                    <Upload className="w-9 h-9 text-[#2EA3F2]" />
                    <span className="text-sm font-medium">{t.uploadPrompt}</span>
                  </button>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
            )}

            {source === 'preset' && (
              <div className="relative w-full h-full">
                {presetPreview && (
                  <img
                    src={presetPreview}
                    alt="Simulated camera scene"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                )}
                <div className="absolute bottom-3 inset-x-3 flex flex-wrap gap-2 justify-center bg-[#13191E]/85 backdrop-blur-sm p-2 rounded-lg border border-[#2B3740]">
                  {(
                    [
                      { id: 'obstacle', label: t.presetObstacle },
                      { id: 'ocr', label: t.presetOcr },
                      { id: 'scene', label: t.presetScene },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSelectedPreset(p.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                        selectedPreset === p.id
                          ? 'bg-[#2EA3F2] text-[#0B1218]'
                          : 'text-[#CBD5E1] hover:bg-[#202930]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Primary Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#2B3740] pt-4">
            <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoPlay}
                onChange={(e) => setAutoPlay(e.target.checked)}
                className="accent-[#24D1A9] w-4 h-4 rounded"
              />
              <span>{t.autoPlay}</span>
            </label>

            <button
              type="button"
              onClick={handleAnalyze}
              disabled={analyzing}
              className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#24D1A9] text-[#0B1218] text-sm font-bold hover:bg-[#3CE0BA] disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              <span>{analyzing ? t.analyzing : t.captureAnalyze}</span>
            </button>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg border border-[#DC2626]/50 bg-[#DC2626]/10 text-xs text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}
        </div>

        {/* Right: Structured AI Guidance & WAV Player (5 cols) */}
        <div className="xl:col-span-5 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 flex flex-col gap-5">
          <div className="flex items-center justify-between gap-2 border-b border-[#2B3740] pb-3">
            <h2 className="text-base font-bold text-[#F1F5F9]">{t.outputTitle}</h2>
            {activeEvent && (
              <div className="flex items-center gap-2 text-xs text-[#94A3B8] font-mono-tabular">
                <span>
                  {activeEvent.source === 'esp32'
                    ? t.sourceTagEsp
                    : activeEvent.source === 'esp32_sim'
                      ? t.sourceTagSim
                      : t.sourceTagWeb}
                </span>
                <span aria-hidden="true">·</span>
                <span>{activeEvent.latencyMs} {t.ms}</span>
              </div>
            )}
          </div>

          {analyzing ? (
            <div className="space-y-4 animate-pulse py-4">
              <div className="h-14 rounded-lg bg-[#202930]" />
              <div className="h-24 rounded-lg bg-[#202930]" />
              <div className="h-12 rounded-lg bg-[#202930]" />
              <div className="h-28 rounded-lg bg-[#202930]" />
            </div>
          ) : !activeEvent ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-8 space-y-3 text-[#94A3B8]">
              <Volume2 className="w-10 h-10 text-[#2EA3F2]/70" />
              <p className="text-sm max-w-xs leading-relaxed">{t.emptyOutput}</p>
            </div>
          ) : (
            <div className="flex-1 flex flex-col gap-5">
              {/* Hazard & Direction Strip */}
              <div
                className={`flex items-center justify-between gap-3 px-4 py-3 rounded-lg border ${hazardStyle(activeEvent.hazardLevel)}`}
              >
                <div className="flex items-center gap-2.5">
                  {activeEvent.hazardLevel === 'safe' ? (
                    <CheckCircle2 className="w-5 h-5 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-5 h-5 shrink-0" />
                  )}
                  <div>
                    <div className="text-sm font-bold">
                      {getHazardLabel(activeEvent.hazardLevel, uiLang)}
                    </div>
                    <div className="text-xs opacity-85">
                      {getModeLabel(activeEvent.mode, uiLang)}
                      {activeEvent.caneDistanceCm !== null
                        ? ` · ${activeEvent.caneDistanceCm} ${t.cm}`
                        : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs font-bold whitespace-nowrap">
                  {renderDirectionIcon(activeEvent.direction)}
                  <span>{getDirectionLabel(activeEvent.direction, uiLang)}</span>
                </div>
              </div>

              {/* Spoken Guidance & WAV Player */}
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs text-[#94A3B8]">
                  <span>{t.spokenLabel}</span>
                  <span className="font-mono-tabular">
                    {formatTimestamp(activeEvent.createdAt, uiLang)}
                  </span>
                </div>
                <p className="text-base font-semibold text-[#F1F5F9] leading-relaxed bg-[#13191E] p-4 rounded-lg border border-[#2B3740]">
                  “{activeEvent.spokenText}”
                </p>

                {activeEvent.audioUrl ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={toggleAudioPlayback}
                        className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#2EA3F2] text-[#0B1218] text-xs font-bold hover:bg-[#53B5F6] transition-colors cursor-pointer"
                      >
                        {isPlaying ? (
                          <Pause className="w-3.5 h-3.5" />
                        ) : (
                          <Play className="w-3.5 h-3.5" />
                        )}
                        <span>{isPlaying ? t.pauseAudio : t.playAudio}</span>
                      </button>

                      <a
                        href={activeEvent.audioUrl}
                        download={`${activeEvent.id}.wav`}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white hover:border-[#394854] transition-colors"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{t.downloadWav}</span>
                      </a>
                    </div>
                    <span className="text-xs text-[#94A3B8] font-mono-tabular">
                      WAV · 24 kHz · 16-bit
                    </span>
                  </div>
                ) : (
                  activeEvent.details?.ttsWarning && (
                    <p className="text-xs text-[#FCD34D]">
                      {activeEvent.details.ttsWarning}
                    </p>
                  )
                )}
              </div>

              {/* OCR & Currency Section */}
              {(activeEvent.details?.ocrText || activeEvent.details?.currencyDetected) && (
                <div className="border-t border-[#2B3740] pt-4 space-y-2.5">
                  {activeEvent.details.currencyDetected && (
                    <div>
                      <div className="text-xs text-[#94A3B8]">{t.currencyFound}</div>
                      <div className="text-sm font-bold text-[#24D1A9] mt-0.5">
                        {activeEvent.details.currencyDetected}
                      </div>
                    </div>
                  )}
                  {activeEvent.details.ocrText && (
                    <div>
                      <div className="text-xs text-[#94A3B8]">{t.ocrExtracted}</div>
                      <div className="text-xs text-[#F1F5F9] bg-[#13191E] border border-[#2B3740] rounded-lg p-3 mt-1 whitespace-pre-wrap">
                        {activeEvent.details.ocrText}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Matched Familiar Profiles */}
              {activeEvent.details?.matchedProfiles &&
                activeEvent.details.matchedProfiles.length > 0 && (
                  <div className="border-t border-[#2B3740] pt-4 space-y-2">
                    <div className="text-xs font-semibold text-[#CBD5E1]">
                      {t.matchedFaces}
                    </div>
                    <div className="divide-y divide-[#2B3740] border border-[#2B3740] rounded-lg bg-[#13191E]">
                      {activeEvent.details.matchedProfiles.map((m, idx) => (
                        <div
                          key={`${m.name}-${idx}`}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="font-bold text-[#24D1A9]">{m.name}</span>
                          <span className="text-[#94A3B8]">{m.confidenceNote}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {/* Detected Objects Table */}
              <div className="border-t border-[#2B3740] pt-4 space-y-2">
                <div className="text-xs font-semibold text-[#CBD5E1]">
                  {t.detectedObjects}
                </div>
                {activeEvent.details?.detectedObjects &&
                activeEvent.details.detectedObjects.length > 0 ? (
                  <div className="divide-y divide-[#2B3740] border border-[#2B3740] rounded-lg bg-[#13191E]">
                    {activeEvent.details.detectedObjects.map((obj, i) => (
                      <div
                        key={`${obj.label}-${i}`}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="font-semibold text-[#F1F5F9]">{obj.label}</span>
                        <span className="text-[#94A3B8] font-mono-tabular">
                          {obj.position} · {obj.estimatedDistance}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-[#94A3B8]">{t.noObjects}</p>
                )}
              </div>

              {/* Caregiver Scene Summary */}
              {activeEvent.details?.sceneSummary && (
                <div className="border-t border-[#2B3740] pt-3">
                  <div className="text-xs text-[#94A3B8]">{t.sceneSummary}</div>
                  <p className="text-xs text-[#CBD5E1] mt-1 leading-relaxed">
                    {activeEvent.details.sceneSummary}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
