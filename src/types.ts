export type UILanguage = 'ar' | 'en';
export type VisionMode =
  | 'unified'
  | 'obstacle'
  | 'ocr_currency'
  | 'scene'
  | 'familiar_faces';
export type AudioLanguage = 'ar' | 'en';
export type HazardLevel = 'safe' | 'caution' | 'danger';
export type GuidanceDirection = 'clear' | 'left' | 'right' | 'stop' | 'caution';

export type ActiveView =
  | 'emulator'
  | 'vision'
  | 'cane'
  | 'faces'
  | 'logs'
  | 'hardware';

export interface DetectedObject {
  label: string;
  position: string;
  estimatedDistance: string;
}

export interface MatchedProfile {
  name: string;
  category: string;
  confidenceNote: string;
}

export interface VisionEvent {
  id: string;
  source: 'esp32' | 'web' | string;
  mode: VisionMode;
  language: AudioLanguage;
  hazardLevel: HazardLevel;
  direction: GuidanceDirection;
  spokenText: string;
  details: {
    detectedObjects?: DetectedObject[];
    ocrText?: string;
    currencyDetected?: string;
    matchedProfiles?: MatchedProfile[];
    sceneSummary?: string;
    ttsWarning?: string | null;
  };
  caneDistanceCm: number | null;
  latencyMs: number;
  audioUrl: string | null;
  imageDataUrl: string | null;
  createdAt: string;
}

export interface CaneTelemetry {
  id: number;
  frontDistanceCm: number;
  groundDistanceCm: number;
  sideDistanceCm: number;
  espNowConnected: boolean;
  waterDetected: boolean;
  batteryPct: number;
  lat: number;
  lng: number;
  rssi: number;
  createdAt: string;
}

export interface SosAlert {
  id: string;
  status: 'active' | 'acknowledged' | 'resolved' | string;
  lat: number;
  lng: number;
  note: string;
  triggeredBy: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface FamiliarProfile {
  id: string;
  name: string;
  category: 'person' | 'object' | string;
  relationNote: string;
  imageDataUrl: string;
  createdAt: string;
}

export interface FirebaseGpsReading {
  lat: number | null;
  lon: number | null;
  valid: boolean;
  sats: number;
  hdop: number | null;
  speedKmh: number;
  course: number;
  alt: number | null;
  ageSec: number | null;
  gpsTime: string | null;
  ts: number | null;
  serverAgeSec: number | null;
  online: boolean;
  receivedAt: string;
  rawStatus: 'fix' | 'online_no_fix' | 'offline' | 'empty' | 'error' | 'disabled';
  errorMessage: string | null;
  host: string;
  path: string;
}

export interface FirebaseTrailPoint {
  lat: number;
  lon: number;
  ts: number;
}

export interface SystemSettings {
  defaultMode: VisionMode;
  audioLanguage: AudioLanguage;
  ttsVoice: 'Kore' | 'Zephyr' | 'Charon' | 'Puck' | 'Fenrir';
  hazardThresholdCm: number;
  deviceTokenConfigured: boolean;
  deviceTokenSource: 'env' | 'settings' | 'none';
  deviceTokenValue: string;
  firebaseEnabled: boolean;
  firebaseHost: string;
  firebasePath: string;
  firebaseAuthConfigured: boolean;
  firebaseAuthSource: 'env' | 'settings' | 'none';
  firebasePollSec: number;
}

export interface DashboardState {
  settings: SystemSettings;
  latestTelemetry: CaneTelemetry | null;
  telemetryHistory: CaneTelemetry[];
  visionEvents: VisionEvent[];
  sosAlerts: SosAlert[];
  familiarProfiles: FamiliarProfile[];
  firebaseGps: FirebaseGpsReading | null;
  firebaseTrail: FirebaseTrailPoint[];
}
