import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertOctagon,
  BatteryCharging,
  Check,
  Compass,
  Copy,
  Crosshair,
  Database,
  Gauge,
  Mountain,
  Radio,
  Radar,
  RefreshCw,
  Satellite,
  Save,
  Send,
  Settings2,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import { formatTimestamp, translations } from '../i18n';
import type {
  CaneTelemetry,
  FirebaseGpsReading,
  FirebaseTrailPoint,
  SosAlert,
  SystemSettings,
  UILanguage,
} from '../types';

interface CaneSafetyViewProps {
  uiLang: UILanguage;
  latestTelemetry: CaneTelemetry | null;
  telemetryHistory: CaneTelemetry[];
  sosAlerts: SosAlert[];
  settings: SystemSettings;
  firebaseGps: FirebaseGpsReading | null;
  firebaseTrail: FirebaseTrailPoint[];
  onSettingsUpdated: (settings: SystemSettings) => void;
  onFirebaseGpsSynced: (
    reading: FirebaseGpsReading,
    trail: FirebaseTrailPoint[]
  ) => void;
  onTelemetrySent: (record: CaneTelemetry) => void;
  onSosTriggered: (alert: SosAlert) => void;
  onSosUpdated: (alert: SosAlert) => void;
}

export default function CaneSafetyView({
  uiLang,
  latestTelemetry,
  telemetryHistory,
  sosAlerts,
  settings,
  firebaseGps,
  firebaseTrail,
  onSettingsUpdated,
  onFirebaseGpsSynced,
  onTelemetrySent,
  onSosTriggered,
  onSosUpdated,
}: CaneSafetyViewProps) {
  const t = translations[uiLang].cane;
  const tv = translations[uiLang].vision;

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const labelsLayerRef = useRef<L.TileLayer | null>(null);
  const markerRef = useRef<L.CircleMarker | null>(null);
  const pulseCircleRef = useRef<L.Circle | null>(null);
  const polylineRef = useRef<L.Polyline | null>(null);
  const [mapStyle, setMapStyle] = useState<'streets' | 'satellite'>('streets');

  const [simFrontCm, setSimFrontCm] = useState(
    Math.min(200, latestTelemetry?.frontDistanceCm ?? 140)
  );
  const [simGroundCm, setSimGroundCm] = useState(
    Math.min(200, latestTelemetry?.groundDistanceCm ?? 92)
  );
  const [simSideCm, setSimSideCm] = useState(
    Math.min(200, latestTelemetry?.sideDistanceCm ?? 155)
  );
  const [simEspNow, setSimEspNow] = useState(
    latestTelemetry?.espNowConnected ?? true
  );
  const [sending, setSending] = useState(false);
  const [copiedCoords, setCopiedCoords] = useState(false);

  // Firebase RTDB GPS configuration state
  const [showFbConfig, setShowFbConfig] = useState(
    !settings.firebaseEnabled || !settings.firebaseHost
  );
  const [fbEnabled, setFbEnabled] = useState(settings.firebaseEnabled);
  const [fbHost, setFbHost] = useState(settings.firebaseHost);
  const [fbPath, setFbPath] = useState(settings.firebasePath || '/smart_cane/location');
  const [fbAuth, setFbAuth] = useState('');
  const [clearFbAuth, setClearFbAuth] = useState(false);
  const [fbPollSec, setFbPollSec] = useState(settings.firebasePollSec || 3);
  const [fbSaving, setFbSaving] = useState(false);
  const [fbSavedNotice, setFbSavedNotice] = useState(false);
  const [fbTesting, setFbTesting] = useState(false);
  const [fbSyncing, setFbSyncing] = useState(false);
  const [fbFeedback, setFbFeedback] = useState<{
    type: 'ok' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    setFbEnabled(settings.firebaseEnabled);
    setFbHost(settings.firebaseHost);
    setFbPath(settings.firebasePath || '/smart_cane/location');
    setFbPollSec(settings.firebasePollSec || 3);
  }, [
    settings.firebaseEnabled,
    settings.firebaseHost,
    settings.firebasePath,
    settings.firebasePollSec,
  ]);

  const activeSos = sosAlerts.filter((a) => a.status === 'active');
  const hasLiveFirebaseFix = Boolean(
    firebaseGps &&
      firebaseGps.valid &&
      firebaseGps.lat !== null &&
      firebaseGps.lon !== null
  );
  const currentLat = hasLiveFirebaseFix
    ? firebaseGps!.lat!
    : (latestTelemetry?.lat ?? 30.0272);
  const currentLng = hasLiveFirebaseFix
    ? firebaseGps!.lon!
    : (latestTelemetry?.lng ?? 31.2089);

  // Initialize Leaflet Map once with real OpenStreetMap tiles (no API key watermark)
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = L.map(mapContainerRef.current, {
      center: [currentLat, currentLng],
      zoom: 16,
      zoomControl: true,
    });

    const streetsLayer = L.tileLayer(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19,
      }
    ).addTo(map);
    baseLayerRef.current = streetsLayer;

    const pulse = L.circle([currentLat, currentLng], {
      radius: 30,
      color: '#2563EB',
      weight: 1.5,
      fillColor: '#2563EB',
      fillOpacity: 0.16,
    }).addTo(map);

    const marker = L.circleMarker([currentLat, currentLng], {
      radius: 9,
      color: '#FFFFFF',
      weight: 3,
      fillColor: '#10B981',
      fillOpacity: 1,
    }).addTo(map);

    const trail = L.polyline([], {
      color: '#2563EB',
      weight: 3.5,
      opacity: 0.85,
    }).addTo(map);

    mapRef.current = map;
    markerRef.current = marker;
    pulseCircleRef.current = pulse;
    polylineRef.current = trail;

    // Ensure tiles fill container cleanly after initial paint
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 150);

    return () => {
      clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      labelsLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch between real Streets (OpenStreetMap) and real Satellite + Labels (Esri)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }
    if (labelsLayerRef.current) {
      map.removeLayer(labelsLayerRef.current);
      labelsLayerRef.current = null;
    }

    if (mapStyle === 'satellite') {
      baseLayerRef.current = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: 'Tiles &copy; Esri &mdash; Earthstar Geographics',
          maxZoom: 19,
        }
      ).addTo(map);
      labelsLayerRef.current = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          opacity: 0.9,
        }
      ).addTo(map);
    } else {
      baseLayerRef.current = L.tileLayer(
        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        {
          attribution: '&copy; OpenStreetMap contributors',
          maxZoom: 19,
        }
      ).addTo(map);
    }

    markerRef.current?.bringToFront();
  }, [mapStyle]);

  // Update map marker and trail whenever telemetry updates
  useEffect(() => {
    if (!mapRef.current || !markerRef.current || !pulseCircleRef.current || !polylineRef.current) {
      return;
    }
    const latLng: [number, number] = [currentLat, currentLng];
    markerRef.current.setLatLng(latLng);
    markerRef.current.setStyle({
      fillColor: activeSos.length > 0 ? '#DC2626' : '#24D1A9',
    });
    pulseCircleRef.current.setLatLng(latLng);
    pulseCircleRef.current.setStyle({
      color: activeSos.length > 0 ? '#DC2626' : '#2EA3F2',
      fillColor: activeSos.length > 0 ? '#DC2626' : '#2EA3F2',
    });

    const points: Array<[number, number]> =
      firebaseTrail.length > 0
        ? firebaseTrail.map((pt) => [pt.lat, pt.lon])
        : telemetryHistory.map((item) => [item.lat, item.lng]);
    polylineRef.current.setLatLngs(points);
  }, [currentLat, currentLng, telemetryHistory, firebaseTrail, activeSos.length]);

  // Auto-pan map once when transitioning into a live Firebase GPS fix
  const prevHadFixRef = useRef(false);
  useEffect(() => {
    if (hasLiveFirebaseFix && !prevHadFixRef.current && mapRef.current) {
      mapRef.current.setView([currentLat, currentLng], 17, { animate: true });
    }
    prevHadFixRef.current = hasLiveFirebaseFix;
  }, [hasLiveFirebaseFix, currentLat, currentLng]);

  function centerMapOnUser() {
    mapRef.current?.setView([currentLat, currentLng], 17, { animate: true });
  }

  function copyCoordinates() {
    navigator.clipboard?.writeText(`${currentLat.toFixed(6)}, ${currentLng.toFixed(6)}`);
    setCopiedCoords(true);
    setTimeout(() => setCopiedCoords(false), 1800);
  }

  async function handleSimulateTelemetry() {
    setSending(true);
    try {
      // Slightly move GPS coordinates (~15 meters) to demonstrate live trail tracking
      const nextLat = currentLat + (Math.random() - 0.45) * 0.00035;
      const nextLng = currentLng + (Math.random() - 0.45) * 0.00035;
      const res = await fetch('/api/esp/telemetry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-SMA-Source': 'web-console',
        },
        body: JSON.stringify({
          frontDistanceCm: simFrontCm,
          groundDistanceCm: simGroundCm,
          sideDistanceCm: simSideCm,
          espNowConnected: simEspNow,
          waterDetected: false,
          batteryPct: Math.max(15, (latestTelemetry?.batteryPct ?? 88) - 1),
          lat: Number(nextLat.toFixed(6)),
          lng: Number(nextLng.toFixed(6)),
          rssi: -54 - Math.floor(Math.random() * 14),
        }),
      });
      if (res.ok) {
        const record = await res.json();
        onTelemetrySent(record);
      }
    } finally {
      setSending(false);
    }
  }

  async function handleTriggerSos() {
    const res = await fetch('/api/esp/sos', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SMA-Source': 'web-console',
      },
      body: JSON.stringify({
        lat: currentLat,
        lng: currentLng,
        note:
          uiLang === 'ar'
            ? 'طلب مساعدة عاجل من زر العصا الذكية'
            : 'Urgent assistance requested from Smart Cane button',
        triggeredBy: 'cane_button',
      }),
    });
    if (res.ok) {
      const alert = await res.json();
      onSosTriggered(alert);
    }
  }

  async function handleUpdateSos(id: string, status: 'acknowledged' | 'resolved') {
    const res = await fetch(`/api/sos/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      const updated = await res.json();
      onSosUpdated(updated);
    }
  }

  async function handleSaveFirebaseConfig(e: React.FormEvent) {
    e.preventDefault();
    setFbSaving(true);
    setFbFeedback(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firebaseEnabled: fbEnabled,
          firebaseHost: fbHost.trim(),
          firebasePath: fbPath.trim() || '/smart_cane/location',
          firebasePollSec: fbPollSec,
          ...(clearFbAuth
            ? { clearFirebaseAuth: true }
            : fbAuth.trim()
              ? { firebaseAuth: fbAuth.trim() }
              : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFbFeedback({
          type: 'error',
          message: data.error || 'Failed to save Firebase RTDB settings.',
        });
        return;
      }
      onSettingsUpdated(data);
      setFbAuth('');
      setClearFbAuth(false);
      setFbSavedNotice(true);
      setTimeout(() => setFbSavedNotice(false), 2200);

      // Immediately pull latest GPS status after saving
      const syncRes = await fetch('/api/firebase-rtdb/sync', { method: 'POST' });
      if (syncRes.ok) {
        const synced = await syncRes.json();
        if (synced.reading) {
          onFirebaseGpsSynced(synced.reading, synced.trail || []);
        }
      }
    } catch (err) {
      setFbFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Network error',
      });
    } finally {
      setFbSaving(false);
    }
  }

  async function handleTestFirebaseConnection() {
    setFbTesting(true);
    setFbFeedback(null);
    try {
      const res = await fetch('/api/firebase-rtdb/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firebaseHost: fbHost.trim(),
          firebasePath: fbPath.trim() || '/smart_cane/location',
          firebaseAuth: fbAuth.trim(),
          clearFirebaseAuth: clearFbAuth,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        const r = data.reading as FirebaseGpsReading;
        onFirebaseGpsSynced(r, firebaseTrail);
        const summary =
          r.rawStatus === 'fix'
            ? `${t.statusFix} (${r.lat?.toFixed(5)}, ${r.lon?.toFixed(5)} · ${r.sats} sats · ${data.latencyMs}ms)`
            : r.rawStatus === 'online_no_fix'
              ? `${t.statusOnlineNoFix} (${data.latencyMs}ms)`
              : r.rawStatus === 'empty'
                ? `${t.statusEmpty} (${data.normalizedHost}${data.normalizedPath}.json · ${data.latencyMs}ms)`
                : `${t.statusOffline} (${data.latencyMs}ms)`;
        setFbFeedback({ type: 'ok', message: summary });
      } else {
        setFbFeedback({
          type: 'error',
          message:
            data.reading?.errorMessage ||
            data.error ||
            'Could not connect to Firebase RTDB.',
        });
      }
    } catch (err) {
      setFbFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Test failed',
      });
    } finally {
      setFbTesting(false);
    }
  }

  async function handleSyncFirebaseNow() {
    setFbSyncing(true);
    try {
      const res = await fetch('/api/firebase-rtdb/sync', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (data.reading) {
          onFirebaseGpsSynced(data.reading, data.trail || []);
        }
      }
    } finally {
      setFbSyncing(false);
    }
  }

  const fbStatus = firebaseGps?.rawStatus ?? 'disabled';
  const fbStatusLabel =
    fbStatus === 'fix'
      ? t.statusFix
      : fbStatus === 'online_no_fix'
        ? t.statusOnlineNoFix
        : fbStatus === 'offline'
          ? t.statusOffline
          : fbStatus === 'empty'
            ? t.statusEmpty
            : fbStatus === 'error'
              ? t.statusError
              : t.statusDisabled;

  const fbStatusColor =
    fbStatus === 'fix'
      ? 'text-[#24D1A9]'
      : fbStatus === 'online_no_fix'
        ? 'text-[#FCD34D]'
        : fbStatus === 'error'
          ? 'text-[#F87171]'
          : 'text-[#94A3B8]';

  const fbDotColor =
    fbStatus === 'fix'
      ? 'bg-[#24D1A9]'
      : fbStatus === 'online_no_fix'
        ? 'bg-[#F59E0B]'
        : fbStatus === 'error'
          ? 'bg-[#DC2626]'
          : 'bg-[#64748B]';

  const frontCm = Math.min(200, latestTelemetry?.frontDistanceCm ?? 0);
  const groundCm = Math.min(200, latestTelemetry?.groundDistanceCm ?? 0);
  const sideCm = Math.min(200, latestTelemetry?.sideDistanceCm ?? 165);
  const espNowOnline = latestTelemetry?.espNowConnected ?? true;
  const frontDanger = frontCm <= 50;
  const frontCaution = frontCm > 50 && frontCm <= settings.hazardThresholdCm;
  const sideDanger = sideCm <= 45;
  const sideCaution = sideCm > 45 && sideCm <= 90;
  const frontPct = Math.min(100, Math.round((frontCm / 200) * 100));
  const groundPct = Math.min(100, Math.round((groundCm / 200) * 100));
  const sidePct = Math.min(100, Math.round((sideCm / 200) * 100));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#2B3740] pb-5">
        <div>
          <h1 className="text-2xl font-bold text-[#F1F5F9] tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1">{t.subtitle}</p>
        </div>
        {latestTelemetry && (
          <div className="text-xs text-[#94A3B8] font-mono-tabular">
            {t.lastUpdated}: {formatTimestamp(latestTelemetry.createdAt, uiLang)}
          </div>
        )}
      </div>

      {/* Active SOS Emergency Alert Banner */}
      {activeSos.length > 0 && (
        <div className="rounded-xl border border-[#DC2626] bg-[#DC2626]/12 p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertOctagon className="w-6 h-6 text-[#F87171] shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-bold text-[#FCA5A5]">
                {t.sosBannerTitle}
              </div>
              <div className="text-xs text-[#E2E8F0] mt-1 font-mono-tabular">
                {activeSos[0].note} · {activeSos[0].lat.toFixed(5)}, {activeSos[0].lng.toFixed(5)}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleUpdateSos(activeSos[0].id, 'acknowledged')}
              className="px-3.5 py-2 rounded-lg bg-[#D97706] text-[#0B1218] text-xs font-bold hover:bg-[#F59E0B] transition-colors cursor-pointer"
            >
              {t.acknowledge}
            </button>
            <button
              type="button"
              onClick={() => handleUpdateSos(activeSos[0].id, 'resolved')}
              className="px-3.5 py-2 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold hover:bg-[#3CE0BA] transition-colors cursor-pointer"
            >
              {t.resolve}
            </button>
          </div>
        </div>
      )}

      {/* 4-Column Full-Width KPI Strip (3x VL53L0X ToF + ESP-NOW Link) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-[#1A2126] border border-[#2B3740] rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-[#2B3740] rtl:sm:divide-x-reverse">
        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>{t.frontSensor}</span>
            <Radar className="w-4 h-4 text-[#2EA3F2]" />
          </div>
          <div
            className={`text-2xl font-bold font-mono-tabular ${
              frontDanger
                ? 'text-[#F87171]'
                : frontCaution
                  ? 'text-[#FCD34D]'
                  : 'text-[#F1F5F9]'
            }`}
          >
            {frontCm} <span className="text-sm font-normal text-[#94A3B8]">{tv.cm}</span>
          </div>
          <div className="text-xs text-[#94A3B8] font-mono-tabular">
            {t.thresholdLine}: {settings.hazardThresholdCm} {tv.cm}
          </div>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>{t.groundSensor}</span>
            <Radio className="w-4 h-4 text-[#24D1A9]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#F1F5F9]">
            {groundCm} <span className="text-sm font-normal text-[#94A3B8]">{tv.cm}</span>
          </div>
          <div className="text-xs text-[#94A3B8] font-mono-tabular">ToF Laser · XSHUT GPIO 26</div>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>{t.sideSensor}</span>
            <Compass
              className={`w-4 h-4 ${
                sideDanger ? 'text-[#F87171]' : sideCaution ? 'text-[#FCD34D]' : 'text-[#24D1A9]'
              }`}
            />
          </div>
          <div
            className={`text-2xl font-bold font-mono-tabular ${
              sideDanger
                ? 'text-[#F87171]'
                : sideCaution
                  ? 'text-[#FCD34D]'
                  : 'text-[#F1F5F9]'
            }`}
          >
            {sideCm} <span className="text-sm font-normal text-[#94A3B8]">{tv.cm}</span>
          </div>
          <div className="text-xs text-[#94A3B8] font-mono-tabular">ToF Laser · XSHUT GPIO 27</div>
        </div>

        <div className="p-4 space-y-1">
          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>{t.espNowLink}</span>
            <BatteryCharging className="w-4 h-4 text-[#2EA3F2]" />
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono-tabular text-[#F1F5F9]">
              {latestTelemetry?.batteryPct ?? 0}%
            </span>
            <span
              className={`text-xs font-semibold ${
                espNowOnline ? 'text-[#24D1A9]' : 'text-[#FCD34D]'
              }`}
            >
              · {espNowOnline ? t.espNowOnline : t.espNowOffline}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-[#94A3B8] font-mono-tabular">
            <Wifi className="w-3.5 h-3.5" />
            <span>{latestTelemetry?.rssi ?? -60} dBm · Core 1 &lt;5ms</span>
          </div>
        </div>
      </div>

      {/* Firebase Realtime Database Live GPS Panel */}
      <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#2B3740] flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <Database className="w-4 h-4 text-[#2EA3F2] shrink-0" />
              <h2 className="text-base font-bold text-[#F1F5F9]">
                {t.firebaseTitle}
              </h2>
              <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${fbStatusColor}`}>
                <span className={`w-2 h-2 rounded-full ${fbDotColor}`} />
                <span>{fbStatusLabel}</span>
              </span>
            </div>
            <p className="text-xs text-[#94A3B8]">
              {settings.firebaseHost ? (
                <span className="font-mono-tabular" dir="ltr">
                  {settings.firebaseHost}
                  {settings.firebasePath}.json
                </span>
              ) : (
                t.firebaseSubtitle
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {settings.firebaseEnabled && settings.firebaseHost && (
              <button
                type="button"
                onClick={handleSyncFirebaseNow}
                disabled={fbSyncing}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#24D1A9] ${fbSyncing ? 'animate-spin' : ''}`}
                />
                <span>{t.firebaseSyncNow}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowFbConfig((v) => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                showFbConfig
                  ? 'border-[#2EA3F2] bg-[#2EA3F2]/15 text-[#F1F5F9]'
                  : 'border-[#2B3740] bg-[#13191E] text-[#CBD5E1] hover:text-white'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5 text-[#2EA3F2]" />
              <span>{t.firebaseConfigBtn}</span>
            </button>
          </div>
        </div>

        {/* Live GPS Telemetry Readout (Matches exact ESP32 Firebase JSON schema) */}
        {firebaseGps && firebaseGps.rawStatus !== 'disabled' && (
          <div className="p-5 space-y-4">
            {firebaseGps.rawStatus === 'online_no_fix' && (
              <div className="rounded-lg border border-[#D97706]/50 bg-[#D97706]/10 px-4 py-2.5 text-xs text-[#FCD34D] flex items-center justify-between gap-3 flex-wrap">
                <span>{t.noFixNotice}</span>
                {firebaseGps.serverAgeSec !== null && (
                  <span className="font-mono-tabular text-[#FDE68A]">
                    ts: {firebaseGps.serverAgeSec}s ago
                  </span>
                )}
              </div>
            )}

            {firebaseGps.rawStatus === 'error' && firebaseGps.errorMessage && (
              <div className="rounded-lg border border-[#DC2626]/50 bg-[#DC2626]/10 px-4 py-2.5 text-xs text-[#FCA5A5]">
                {firebaseGps.errorMessage}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="rounded-lg bg-[#13191E] border border-[#2B3740] p-3">
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>{t.satellites}</span>
                  <Satellite className="w-3.5 h-3.5 text-[#2EA3F2]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[#F1F5F9] mt-1">
                  {firebaseGps.sats}
                </div>
                <div className="text-[11px] text-[#64748B] font-mono-tabular">
                  {t.hdop}: {firebaseGps.hdop !== null ? firebaseGps.hdop : '—'}
                </div>
              </div>

              <div className="rounded-lg bg-[#13191E] border border-[#2B3740] p-3">
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>{t.speed}</span>
                  <Gauge className="w-3.5 h-3.5 text-[#24D1A9]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[#F1F5F9] mt-1">
                  {firebaseGps.speedKmh}{' '}
                  <span className="text-xs font-normal text-[#94A3B8]">km/h</span>
                </div>
                <div className="text-[11px] text-[#64748B] font-mono-tabular">
                  {t.course}: {firebaseGps.course}°
                </div>
              </div>

              <div className="rounded-lg bg-[#13191E] border border-[#2B3740] p-3">
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>{t.altitude}</span>
                  <Mountain className="w-3.5 h-3.5 text-[#2EA3F2]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[#F1F5F9] mt-1">
                  {firebaseGps.alt !== null ? `${firebaseGps.alt} m` : '—'}
                </div>
                <div className="text-[11px] text-[#64748B] font-mono-tabular">
                  valid: {String(firebaseGps.valid)}
                </div>
              </div>

              <div className="rounded-lg bg-[#13191E] border border-[#2B3740] p-3">
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>{t.fixAge}</span>
                  <Compass className="w-3.5 h-3.5 text-[#24D1A9]" />
                </div>
                <div className="text-lg font-bold font-mono-tabular text-[#F1F5F9] mt-1">
                  {firebaseGps.ageSec !== null ? `${firebaseGps.ageSec}s` : '—'}
                </div>
                <div className="text-[11px] text-[#64748B] font-mono-tabular">
                  {firebaseGps.online ? 'ONLINE' : 'OFFLINE'}
                </div>
              </div>

              <div className="rounded-lg bg-[#13191E] border border-[#2B3740] p-3">
                <div className="text-[11px] text-[#94A3B8]">{t.gpsTime}</div>
                <div
                  dir="ltr"
                  className="text-xs font-bold font-mono-tabular text-[#F1F5F9] mt-1.5 truncate"
                >
                  {firebaseGps.gpsTime || '—'}
                </div>
                <div className="text-[11px] text-[#64748B] font-mono-tabular mt-1">
                  {firebaseGps.lat !== null && firebaseGps.lon !== null
                    ? `${firebaseGps.lat.toFixed(4)}, ${firebaseGps.lon.toFixed(4)}`
                    : 'lat/lon: null'}
                </div>
              </div>

              <div className="rounded-lg bg-[#13191E] border border-[#2B3740] p-3">
                <div className="text-[11px] text-[#94A3B8]">{t.serverTs}</div>
                <div className="text-sm font-bold font-mono-tabular text-[#24D1A9] mt-1">
                  {firebaseGps.serverAgeSec !== null
                    ? `${firebaseGps.serverAgeSec}s`
                    : '—'}
                </div>
                <div className="text-[11px] text-[#64748B] font-mono-tabular truncate">
                  {firebaseGps.ts
                    ? formatTimestamp(new Date(firebaseGps.ts).toISOString(), uiLang)
                    : '—'}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Inline Firebase RTDB Configuration Form */}
        {showFbConfig && (
          <form
            onSubmit={handleSaveFirebaseConfig}
            className="p-5 bg-[#13191E]/60 border-t border-[#2B3740] space-y-4"
          >
            <label className="flex items-center gap-2.5 text-sm font-semibold text-[#F1F5F9] cursor-pointer">
              <input
                type="checkbox"
                checked={fbEnabled}
                onChange={(e) => setFbEnabled(e.target.checked)}
                className="accent-[#24D1A9] w-4 h-4 rounded"
              />
              <span>{t.firebaseEnable}</span>
            </label>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-1.5 lg:col-span-2">
                <label className="text-xs font-semibold text-[#CBD5E1] block">
                  {t.firebaseHostLabel}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={fbHost}
                  onChange={(e) => setFbHost(e.target.value)}
                  placeholder="my-project-default-rtdb"
                  className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] placeholder-[#64748B] font-mono-tabular focus:outline-none focus:border-[#2EA3F2]"
                />
                <p className="text-[11px] text-[#64748B]">{t.firebaseHostHint}</p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[#CBD5E1] block">
                  {t.firebasePathLabel}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={fbPath}
                  onChange={(e) => setFbPath(e.target.value)}
                  placeholder="/smart_cane/location"
                  className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] placeholder-[#64748B] font-mono-tabular focus:outline-none focus:border-[#2EA3F2]"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[#CBD5E1] block">
                  {t.firebasePollLabel}
                </label>
                <select
                  value={fbPollSec}
                  onChange={(e) => setFbPollSec(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] font-mono-tabular focus:outline-none focus:border-[#2EA3F2]"
                >
                  <option value={2}>2s</option>
                  <option value={3}>3s</option>
                  <option value={5}>5s</option>
                  <option value={10}>10s</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-[#CBD5E1]">
                  {t.firebaseAuthLabel}
                </label>
                {settings.firebaseAuthConfigured && !clearFbAuth && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-[#24D1A9]">{t.firebaseAuthSaved}</span>
                    {settings.firebaseAuthSource !== 'env' && (
                      <button
                        type="button"
                        onClick={() => {
                          setClearFbAuth(true);
                          setFbAuth('');
                        }}
                        className="text-[#FCA5A5] hover:underline cursor-pointer"
                      >
                        {t.firebaseAuthClear}
                      </button>
                    )}
                  </div>
                )}
              </div>
              <input
                type="password"
                dir="ltr"
                value={fbAuth}
                onChange={(e) => {
                  setFbAuth(e.target.value);
                  setClearFbAuth(false);
                }}
                placeholder={
                  settings.firebaseAuthConfigured && !clearFbAuth
                    ? '•••••••••••• (leave blank to keep existing)'
                    : '"" (Test mode)'
                }
                className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] placeholder-[#64748B] font-mono-tabular focus:outline-none focus:border-[#2EA3F2]"
              />
              <p className="text-[11px] text-[#64748B]">{t.firebaseAuthHint}</p>
            </div>

            {fbFeedback && (
              <div
                className={`rounded-lg px-3.5 py-2.5 text-xs border ${
                  fbFeedback.type === 'ok'
                    ? 'border-[#24D1A9]/40 bg-[#24D1A9]/10 text-[#24D1A9]'
                    : 'border-[#DC2626]/50 bg-[#DC2626]/10 text-[#FCA5A5]'
                }`}
              >
                {fbFeedback.message}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleTestFirebaseConnection}
                disabled={fbTesting || !fbHost.trim()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#2EA3F2] bg-[#2EA3F2]/10 text-[#7DD3FC] text-xs font-bold hover:bg-[#2EA3F2]/20 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${fbTesting ? 'animate-spin' : ''}`} />
                <span>{t.firebaseTestBtn}</span>
              </button>
              <button
                type="submit"
                disabled={fbSaving}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold hover:bg-[#3CE0BA] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {fbSavedNotice ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{fbSavedNotice ? t.firebaseSaved : t.firebaseSaveBtn}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Main 2-Column Split: Live Map + Cane Radar & Simulator */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* GPS Map (7 cols) */}
        <div className="lg:col-span-7 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-[#F1F5F9]">{t.mapTitle}</h2>
                <span className="text-[11px] font-semibold text-[#24D1A9]">
                  · {hasLiveFirebaseFix ? t.sourceFirebase : t.sourceLocal}
                </span>
              </div>
              <p className="text-xs text-[#94A3B8] font-mono-tabular mt-0.5">
                {currentLat.toFixed(6)}, {currentLng.toFixed(6)}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg bg-[#13191E] border border-[#2B3740] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMapStyle('streets')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                    mapStyle === 'streets'
                      ? 'bg-[#2EA3F2] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {uiLang === 'ar' ? 'شوارع' : 'Streets'}
                </button>
                <button
                  type="button"
                  onClick={() => setMapStyle('satellite')}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                    mapStyle === 'satellite'
                      ? 'bg-[#24D1A9] text-[#0B1218]'
                      : 'text-[#94A3B8] hover:text-white'
                  }`}
                >
                  {uiLang === 'ar' ? 'قمر صناعي' : 'Satellite'}
                </button>
              </div>
              <button
                type="button"
                onClick={centerMapOnUser}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>{t.centerMap}</span>
              </button>
              <button
                type="button"
                onClick={copyCoordinates}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                {copiedCoords ? (
                  <Check className="w-3.5 h-3.5 text-[#24D1A9]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedCoords ? t.copied : t.openExternal}</span>
              </button>
            </div>
          </div>

          <div
            ref={mapContainerRef}
            className="w-full h-[360px] lg:flex-1 rounded-lg overflow-hidden border border-[#2B3740] z-0"
          />
        </div>

        {/* Cane Proximity Gauges + Hardware Simulator (5 cols) */}
        <div className="lg:col-span-5 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <h2 className="text-base font-bold text-[#F1F5F9]">{t.simulatorTitle}</h2>

            {/* VL53L0X ToF Laser Gauge Bars (0-200cm range) */}
            <div className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#CBD5E1]">{t.frontSensor}</span>
                  <span className="font-mono-tabular font-semibold text-[#F1F5F9]">
                    {frontCm} {tv.cm}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[#13191E] overflow-hidden border border-[#2B3740]">
                  <div
                    className={`h-full transition-all duration-200 ${
                      frontDanger
                        ? 'bg-[#DC2626]'
                        : frontCaution
                          ? 'bg-[#D97706]'
                          : 'bg-[#24D1A9]'
                    }`}
                    style={{ width: `${frontPct}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#CBD5E1]">{t.groundSensor}</span>
                  <span className="font-mono-tabular font-semibold text-[#F1F5F9]">
                    {groundCm} {tv.cm}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[#13191E] overflow-hidden border border-[#2B3740]">
                  <div
                    className="h-full bg-[#2EA3F2] transition-all duration-200"
                    style={{ width: `${groundPct}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-[#CBD5E1]">{t.sideSensor}</span>
                  <span className="font-mono-tabular font-semibold text-[#F1F5F9]">
                    {sideCm} {tv.cm}
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[#13191E] overflow-hidden border border-[#2B3740]">
                  <div
                    className={`h-full transition-all duration-200 ${
                      sideDanger
                        ? 'bg-[#DC2626]'
                        : sideCaution
                          ? 'bg-[#D97706]'
                          : 'bg-[#24D1A9]'
                    }`}
                    style={{ width: `${sidePct}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Simulator Inputs */}
            <div className="border-t border-[#2B3740] pt-4 space-y-3.5">
              <div className="space-y-1">
                <div className="flex justify-between text-xs text-[#94A3B8]">
                  <span>{t.frontSensor}</span>
                  <span className="font-mono-tabular text-[#F1F5F9]">{simFrontCm} {tv.cm}</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={200}
                  value={simFrontCm}
                  onChange={(e) => setSimFrontCm(Number(e.target.value))}
                  className="w-full accent-[#2EA3F2] cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs text-[#94A3B8]">
                  <span>{t.groundSensor}</span>
                  <span className="font-mono-tabular text-[#F1F5F9]">{simGroundCm} {tv.cm}</span>
                </div>
                <input
                  type="range"
                  min={20}
                  max={200}
                  value={simGroundCm}
                  onChange={(e) => setSimGroundCm(Number(e.target.value))}
                  className="w-full accent-[#24D1A9] cursor-pointer"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs text-[#94A3B8]">
                  <span>{t.sideSensor}</span>
                  <span className="font-mono-tabular text-[#F1F5F9]">{simSideCm} {tv.cm}</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={200}
                  value={simSideCm}
                  onChange={(e) => setSimSideCm(Number(e.target.value))}
                  className="w-full accent-[#2EA3F2] cursor-pointer"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={simEspNow}
                  onChange={(e) => setSimEspNow(e.target.checked)}
                  className="accent-[#24D1A9] w-4 h-4 rounded"
                />
                <span>{t.espNowOnline}</span>
              </label>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 border-t border-[#2B3740] pt-4">
            <button
              type="button"
              onClick={handleSimulateTelemetry}
              disabled={sending}
              className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#2EA3F2] text-[#0B1218] text-xs font-bold hover:bg-[#53B5F6] transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{t.sendTelemetry}</span>
            </button>
            <button
              type="button"
              onClick={handleTriggerSos}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-[#DC2626] bg-[#DC2626]/15 text-[#FCA5A5] text-xs font-bold hover:bg-[#DC2626]/25 transition-colors cursor-pointer"
            >
              <AlertOctagon className="w-3.5 h-3.5" />
              <span>{t.triggerSos}</span>
            </button>
          </div>
        </div>
      </div>

      {/* SOS History Table */}
      <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#2B3740] flex items-center justify-between">
          <h2 className="text-base font-bold text-[#F1F5F9]">{t.sosHistory}</h2>
          <span className="text-xs text-[#94A3B8] font-mono-tabular">
            {sosAlerts.length}
          </span>
        </div>

        {sosAlerts.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#94A3B8] flex flex-col items-center gap-2">
            <ShieldCheck className="w-8 h-8 text-[#24D1A9]/70" />
            <span>{t.noSos}</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="bg-[#13191E] text-[#94A3B8] border-b border-[#2B3740]">
                <tr>
                  <th className="py-3 px-4 font-semibold text-start">ID</th>
                  <th className="py-3 px-4 font-semibold text-start">Status</th>
                  <th className="py-3 px-4 font-semibold text-start">GPS</th>
                  <th className="py-3 px-4 font-semibold text-start">Note</th>
                  <th className="py-3 px-4 font-semibold text-start">Time</th>
                  <th className="py-3 px-4 font-semibold text-end">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2B3740]">
                {sosAlerts.map((alert) => (
                  <tr key={alert.id} className="hover:bg-[#202930]/60 transition-colors">
                    <td className="py-3 px-4 font-mono-tabular text-[#CBD5E1]">
                      {alert.id.slice(0, 12)}
                    </td>
                    <td className="py-3 px-4 font-semibold">
                      <span
                        className={
                          alert.status === 'active'
                            ? 'text-[#F87171]'
                            : alert.status === 'acknowledged'
                              ? 'text-[#FCD34D]'
                              : 'text-[#24D1A9]'
                        }
                      >
                        {alert.status === 'active'
                          ? t.statusActive
                          : alert.status === 'acknowledged'
                            ? t.statusAck
                            : t.statusResolved}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-[#CBD5E1]">
                      {alert.lat.toFixed(5)}, {alert.lng.toFixed(5)}
                    </td>
                    <td className="py-3 px-4 text-[#F1F5F9] max-w-xs truncate">
                      {alert.note || '—'}
                    </td>
                    <td className="py-3 px-4 font-mono-tabular text-[#94A3B8] whitespace-nowrap">
                      {formatTimestamp(alert.createdAt, uiLang)}
                    </td>
                    <td className="py-3 px-4 text-end whitespace-nowrap">
                      {alert.status !== 'resolved' ? (
                        <button
                          type="button"
                          onClick={() => handleUpdateSos(alert.id, 'resolved')}
                          className="text-[#24D1A9] hover:underline font-semibold cursor-pointer"
                        >
                          {t.resolve}
                        </button>
                      ) : (
                        <span className="text-[#64748B]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
