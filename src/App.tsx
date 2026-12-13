import React, { useEffect, useState } from 'react';
import {
  AlertOctagon,
  Cpu,
  Eye,
  History,
  Languages,
  Menu,
  Radar,
  ScanFace,
  Smartphone,
  X,
} from 'lucide-react';
import { translations } from './i18n';
import ActivityLogsView from './components/ActivityLogsView';
import CaneSafetyView from './components/CaneSafetyView';
import EspEmulatorView from './components/EspEmulatorView';
import FamiliarFacesView from './components/FamiliarFacesView';
import HardwareIntegrationView from './components/HardwareIntegrationView';
import VisionWorkspace from './components/VisionWorkspace';
import type {
  ActiveView,
  CaneTelemetry,
  DashboardState,
  FamiliarProfile,
  FirebaseGpsReading,
  FirebaseTrailPoint,
  SosAlert,
  SystemSettings,
  UILanguage,
  VisionEvent,
} from './types';

const DEFAULT_SETTINGS: SystemSettings = {
  defaultMode: 'unified',
  audioLanguage: 'ar',
  ttsVoice: 'Kore',
  hazardThresholdCm: 120,
  deviceTokenConfigured: false,
  deviceTokenSource: 'none',
  deviceTokenValue: '',
  firebaseEnabled: false,
  firebaseHost: '',
  firebasePath: '/smart_cane/location',
  firebaseAuthConfigured: false,
  firebaseAuthSource: 'none',
  firebasePollSec: 3,
};

export default function App() {
  const initialEmulatorParam =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('emulator') === '1';

  const [uiLang, setUiLang] = useState<UILanguage>('ar');
  const [activeView, setActiveView] = useState<ActiveView>(
    initialEmulatorParam ? 'emulator' : 'emulator'
  );
  const [wearableFullScreen, setWearableFullScreen] = useState<boolean>(
    initialEmulatorParam
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [sseConnected, setSseConnected] = useState(false);
  const [loading, setLoading] = useState(true);

  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);
  const [latestTelemetry, setLatestTelemetry] = useState<CaneTelemetry | null>(null);
  const [telemetryHistory, setTelemetryHistory] = useState<CaneTelemetry[]>([]);
  const [visionEvents, setVisionEvents] = useState<VisionEvent[]>([]);
  const [sosAlerts, setSosAlerts] = useState<SosAlert[]>([]);
  const [familiarProfiles, setFamiliarProfiles] = useState<FamiliarProfile[]>([]);
  const [firebaseGps, setFirebaseGps] = useState<FirebaseGpsReading | null>(null);
  const [firebaseTrail, setFirebaseTrail] = useState<FirebaseTrailPoint[]>([]);

  // Synchronize HTML direction and lang attribute
  useEffect(() => {
    document.documentElement.dir = uiLang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  // Hydrate initial state + subscribe to real-time SSE hardware stream
  useEffect(() => {
    let active = true;

    async function hydrate() {
      try {
        const res = await fetch('/api/state');
        if (res.ok) {
          const data = (await res.json()) as DashboardState;
          if (!active) return;
          setSettings(data.settings);
          setLatestTelemetry(data.latestTelemetry);
          setTelemetryHistory(data.telemetryHistory);
          setVisionEvents(data.visionEvents);
          setSosAlerts(data.sosAlerts);
          setFamiliarProfiles(data.familiarProfiles);
          setFirebaseGps(data.firebaseGps ?? null);
          setFirebaseTrail(data.firebaseTrail ?? []);
        }
      } catch {
        // handled cleanly by SSE reconnect
      } finally {
        if (active) setLoading(false);
      }
    }

    hydrate();

    const eventSource = new EventSource('/api/events/stream');
    eventSource.addEventListener('connected', () => setSseConnected(true));
    eventSource.onopen = () => setSseConnected(true);
    eventSource.onerror = () => setSseConnected(false);

    eventSource.addEventListener('vision_event', (e: MessageEvent) => {
      try {
        const incoming = JSON.parse(e.data) as VisionEvent;
        setVisionEvents((prev) => {
          if (prev.some((x) => x.id === incoming.id)) return prev;
          return [incoming, ...prev].slice(0, 60);
        });
      } catch {
        // ignore malformed event
      }
    });

    eventSource.addEventListener('telemetry', (e: MessageEvent) => {
      try {
        const incoming = JSON.parse(e.data) as CaneTelemetry;
        setLatestTelemetry(incoming);
        setTelemetryHistory((prev) => [...prev, incoming].slice(-40));
      } catch {
        // ignore
      }
    });

    eventSource.addEventListener('sos_alert', (e: MessageEvent) => {
      try {
        const incoming = JSON.parse(e.data) as SosAlert;
        setSosAlerts((prev) => {
          if (prev.some((x) => x.id === incoming.id)) return prev;
          return [incoming, ...prev];
        });
      } catch {
        // ignore
      }
    });

    eventSource.addEventListener('sos_update', (e: MessageEvent) => {
      try {
        const updated = JSON.parse(e.data) as SosAlert;
        setSosAlerts((prev) =>
          prev.map((a) => (a.id === updated.id ? updated : a))
        );
      } catch {
        // ignore
      }
    });

    eventSource.addEventListener('settings_update', (e: MessageEvent) => {
      try {
        setSettings(JSON.parse(e.data) as SystemSettings);
      } catch {
        // ignore
      }
    });

    eventSource.addEventListener('firebase_gps', (e: MessageEvent) => {
      try {
        const msg = JSON.parse(e.data) as {
          reading: FirebaseGpsReading;
          trail?: FirebaseTrailPoint[];
        };
        if (msg.reading) setFirebaseGps(msg.reading);
        if (Array.isArray(msg.trail)) setFirebaseTrail(msg.trail);
      } catch {
        // ignore
      }
    });

    eventSource.addEventListener('faces_update', (e: MessageEvent) => {
      try {
        const msg = JSON.parse(e.data) as {
          action: 'added' | 'deleted';
          profile?: FamiliarProfile;
          id?: string;
        };
        if (msg.action === 'added' && msg.profile) {
          setFamiliarProfiles((prev) =>
            prev.some((p) => p.id === msg.profile!.id)
              ? prev
              : [msg.profile!, ...prev]
          );
        } else if (msg.action === 'deleted' && msg.id) {
          setFamiliarProfiles((prev) => prev.filter((p) => p.id !== msg.id));
        }
      } catch {
        // ignore
      }
    });

    return () => {
      active = false;
      eventSource.close();
    };
  }, []);

  const t = translations[uiLang];
  const activeSosCount = sosAlerts.filter((a) => a.status === 'active').length;

  const navItems: Array<{
    id: ActiveView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      id: 'emulator',
      label: t.nav.emulator,
      icon: <Smartphone className="w-4 h-4" />,
    },
    { id: 'vision', label: t.nav.vision, icon: <Eye className="w-4 h-4" /> },
    {
      id: 'cane',
      label: t.nav.cane,
      icon: <Radar className="w-4 h-4" />,
      badge: activeSosCount > 0 ? activeSosCount : undefined,
    },
    { id: 'faces', label: t.nav.faces, icon: <ScanFace className="w-4 h-4" /> },
    { id: 'logs', label: t.nav.logs, icon: <History className="w-4 h-4" /> },
    { id: 'hardware', label: t.nav.hardware, icon: <Cpu className="w-4 h-4" /> },
  ];

  async function triggerQuickSos() {
    const res = await fetch('/api/esp/sos', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SMA-Source': 'web-console',
      },
      body: JSON.stringify({
        lat:
          firebaseGps?.valid && firebaseGps.lat !== null
            ? firebaseGps.lat
            : (latestTelemetry?.lat ?? 30.0272),
        lng:
          firebaseGps?.valid && firebaseGps.lon !== null
            ? firebaseGps.lon
            : (latestTelemetry?.lng ?? 31.2089),
        note:
          uiLang === 'ar'
            ? 'تنبيه طوارئ تجريبي من لوحة التحكم'
            : 'Test SOS alert triggered from console',
        triggeredBy: 'web_test',
      }),
    });
    if (res.ok) {
      const alert = (await res.json()) as SosAlert;
      setSosAlerts((prev) =>
        prev.some((a) => a.id === alert.id) ? prev : [alert, ...prev]
      );
      setActiveView('cane');
    }
  }

  const currentNavLabel =
    navItems.find((n) => n.id === activeView)?.label || t.nav.vision;

  return (
    <div className="min-h-screen bg-[#13191E] text-[#F1F5F9] flex">
      {/* Desktop Sidebar */}
      {!wearableFullScreen && (
      <aside className="hidden lg:flex lg:flex-col w-[264px] shrink-0 bg-[#1A2126] border-e border-[#2B3740] sticky top-0 h-screen">
        {/* Official SMA-Vision Brand Header */}
        <div className="p-5 border-b border-[#2B3740] flex items-center gap-3">
          <img
            src="/assets/aistudio/image_6d498a31.png"
            alt="SMA-Vision Logo"
            referrerPolicy="no-referrer"
            className="w-12 h-12 rounded-lg object-cover bg-[#1A2126] shrink-0"
          />
          <div className="min-w-0">
            <div className="text-base font-bold tracking-tight whitespace-nowrap">
              <span className="text-white">SMA-</span>
              <span className="text-[#24D1A9]">Vision</span>
            </div>
            <div className="text-[11px] text-[#94A3B8] truncate mt-0.5">
              {t.brandSub}
            </div>
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#202930] text-[#F1F5F9] font-semibold'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#202930]/50'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <span className={active ? 'text-[#2EA3F2]' : 'text-[#64748B]'}>
                    {item.icon}
                  </span>
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="font-mono-tabular text-xs font-bold text-[#F87171]">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Real SSE Stream Connection Status (strictly tied to live EventSource) */}
        <div className="p-4 border-t border-[#2B3740] text-xs flex items-center justify-between text-[#94A3B8]">
          <div className="flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full ${
                sseConnected ? 'bg-[#24D1A9]' : 'bg-[#D97706]'
              }`}
            />
            <span>
              {sseConnected ? t.topbar.liveConnected : t.topbar.reconnecting}
            </span>
          </div>
          <span className="font-mono-tabular text-[#64748B]">SSE</span>
        </div>
      </aside>
      )}

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-[#1A2126] border-e border-[#2B3740] flex flex-col h-full">
            <div className="p-4 border-b border-[#2B3740] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <img
                  src="/assets/aistudio/image_6d498a31.png"
                  alt="SMA-Vision Logo"
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-lg object-cover"
                />
                <span className="text-base font-bold">
                  <span className="text-white">SMA-</span>
                  <span className="text-[#24D1A9]">Vision</span>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-[#94A3B8] hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveView(item.id);
                    setMobileMenuOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium cursor-pointer ${
                    activeView === item.id
                      ? 'bg-[#202930] text-[#F1F5F9] font-semibold'
                      : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  <span
                    className={
                      activeView === item.id ? 'text-[#2EA3F2]' : 'text-[#64748B]'
                    }
                  >
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb — Right Language & Single Primary Action */}
        <header className="h-14 shrink-0 bg-[#1A2126] border-b border-[#2B3740] px-4 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded-md text-[#CBD5E1] hover:bg-[#202930] cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="font-bold text-[#F1F5F9] whitespace-nowrap">
                SMA-Vision
              </span>
              <span className="text-[#475569]" aria-hidden="true">
                /
              </span>
              <span className="text-[#94A3B8] truncate">{currentNavLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setUiLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#2B3740] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:text-white hover:border-[#394854] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5 text-[#2EA3F2]" />
              <span>{t.topbar.switchLang}</span>
            </button>

            {activeSosCount > 0 ? (
              <button
                type="button"
                onClick={() => setActiveView('cane')}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-bold hover:bg-[#EF4444] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <AlertOctagon className="w-3.5 h-3.5" />
                <span>
                  {activeSosCount} {t.topbar.activeSosCount}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={triggerQuickSos}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[#DC2626]/60 bg-[#DC2626]/10 text-[#FCA5A5] text-xs font-bold hover:bg-[#DC2626]/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <AlertOctagon className="w-3.5 h-3.5" />
                <span>{t.topbar.quickSos}</span>
              </button>
            )}
          </div>
        </header>

        {/* Active Workspace Viewport */}
        <main className="flex-1 p-4 lg:p-8 max-w-[1440px] w-full mx-auto">
          {loading ? (
            <div className="space-y-6 animate-pulse">
              <div className="h-12 w-72 rounded-lg bg-[#1A2126]" />
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                <div className="lg:col-span-7 h-[460px] rounded-xl bg-[#1A2126]" />
                <div className="lg:col-span-5 h-[460px] rounded-xl bg-[#1A2126]" />
              </div>
            </div>
          ) : (
            <>
              {activeView === 'emulator' && (
                <EspEmulatorView
                  uiLang={uiLang}
                  settings={settings}
                  latestTelemetry={latestTelemetry}
                  fullScreen={wearableFullScreen}
                  onToggleFullScreen={() => setWearableFullScreen((v) => !v)}
                />
              )}

              {activeView === 'vision' && (
                <VisionWorkspace
                  uiLang={uiLang}
                  settings={settings}
                  latestEvent={visionEvents[0] || null}
                  onEventCreated={(ev) =>
                    setVisionEvents((prev) =>
                      prev.some((x) => x.id === ev.id)
                        ? prev
                        : [ev, ...prev].slice(0, 60)
                    )
                  }
                />
              )}

              {activeView === 'cane' && (
                <CaneSafetyView
                  uiLang={uiLang}
                  latestTelemetry={latestTelemetry}
                  telemetryHistory={telemetryHistory}
                  sosAlerts={sosAlerts}
                  settings={settings}
                  firebaseGps={firebaseGps}
                  firebaseTrail={firebaseTrail}
                  onSettingsUpdated={setSettings}
                  onFirebaseGpsSynced={(reading, trail) => {
                    setFirebaseGps(reading);
                    setFirebaseTrail(trail);
                  }}
                  onTelemetrySent={(rec) => {
                    setLatestTelemetry(rec);
                    setTelemetryHistory((prev) => [...prev, rec].slice(-40));
                  }}
                  onSosTriggered={(alert) =>
                    setSosAlerts((prev) =>
                      prev.some((a) => a.id === alert.id)
                        ? prev
                        : [alert, ...prev]
                    )
                  }
                  onSosUpdated={(updated) =>
                    setSosAlerts((prev) =>
                      prev.map((a) => (a.id === updated.id ? updated : a))
                    )
                  }
                />
              )}

              {activeView === 'faces' && (
                <FamiliarFacesView
                  uiLang={uiLang}
                  profiles={familiarProfiles}
                  onProfileAdded={(prof) =>
                    setFamiliarProfiles((prev) =>
                      prev.some((p) => p.id === prof.id) ? prev : [prof, ...prev]
                    )
                  }
                  onProfileDeleted={(id) =>
                    setFamiliarProfiles((prev) => prev.filter((p) => p.id !== id))
                  }
                />
              )}

              {activeView === 'logs' && (
                <ActivityLogsView
                  uiLang={uiLang}
                  events={visionEvents}
                  onDeleteEvent={(id) =>
                    setVisionEvents((prev) => prev.filter((e) => e.id !== id))
                  }
                  onNavigate={setActiveView}
                />
              )}

              {activeView === 'hardware' && (
                <HardwareIntegrationView
                  uiLang={uiLang}
                  settings={settings}
                  onSettingsUpdated={setSettings}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
