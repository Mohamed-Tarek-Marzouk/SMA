import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const AUDIO_DIR = path.resolve(DATA_DIR, 'audio');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(AUDIO_DIR)) {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
}

const DB_PATH = path.resolve(DATA_DIR, 'sma_vision.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS vision_events (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    mode TEXT NOT NULL,
    language TEXT NOT NULL,
    hazard_level TEXT NOT NULL,
    direction TEXT NOT NULL,
    spoken_text TEXT NOT NULL,
    details_json TEXT NOT NULL,
    cane_distance_cm REAL,
    latency_ms INTEGER NOT NULL,
    audio_filename TEXT,
    image_data_url TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cane_telemetry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    front_distance_cm REAL NOT NULL,
    ground_distance_cm REAL NOT NULL,
    water_detected INTEGER NOT NULL DEFAULT 0,
    battery_pct INTEGER NOT NULL DEFAULT 100,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    rssi INTEGER NOT NULL DEFAULT -62,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sos_alerts (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'active',
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    triggered_by TEXT NOT NULL DEFAULT 'cane_button',
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );

  CREATE TABLE IF NOT EXISTS familiar_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'person',
    relation_note TEXT NOT NULL DEFAULT '',
    image_base64 TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Backward-compatible column upgrades for multi-VL53L0X ToF + ESP-NOW link telemetry
const telemetryCols = db
  .prepare('PRAGMA table_info(cane_telemetry)')
  .all() as Array<{ name: string }>;
const telemetryColNames = new Set(telemetryCols.map((c) => c.name));
if (!telemetryColNames.has('side_distance_cm')) {
  db.exec('ALTER TABLE cane_telemetry ADD COLUMN side_distance_cm REAL NOT NULL DEFAULT 165');
}
if (!telemetryColNames.has('esp_now_connected')) {
  db.exec('ALTER TABLE cane_telemetry ADD COLUMN esp_now_connected INTEGER NOT NULL DEFAULT 1');
}

const DEFAULT_SETTINGS: Record<string, string> = {
  defaultMode: 'unified',
  audioLanguage: 'ar',
  ttsVoice: 'Kore',
  hazardThresholdCm: '120',
  deviceToken: '',
  firebaseEnabled: 'true',
  firebaseHost: 'sma-60af5-default-rtdb.europe-west1.firebasedatabase.app',
  firebasePath: '/smart_cane/location',
  firebaseAuth: '',
  firebasePollSec: '3',
};

const insertSettingStmt = db.prepare(
  'INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)'
);
for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
  insertSettingStmt.run(key, value);
}

// Seed one initial baseline GPS telemetry point (Cairo) only if completely empty
const telemetryCount = db
  .prepare('SELECT COUNT(*) as count FROM cane_telemetry')
  .get() as { count: number };

if (telemetryCount.count === 0) {
  db.prepare(
    `INSERT INTO cane_telemetry
      (front_distance_cm, ground_distance_cm, water_detected, battery_pct, lat, lng, rssi, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(185, 92, 0, 88, 30.0272, 31.2089, -58, new Date().toISOString());
}

export interface SystemSettings {
  defaultMode: 'unified' | 'obstacle' | 'ocr_currency' | 'scene' | 'familiar_faces';
  audioLanguage: 'ar' | 'en';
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

export interface EffectiveFirebaseConfig {
  enabled: boolean;
  host: string;
  path: string;
  auth: string;
  pollSec: number;
}

export function getEffectiveFirebaseConfig(): EffectiveFirebaseConfig {
  const rows = db
    .prepare('SELECT key, value FROM system_settings WHERE key LIKE ?')
    .all('firebase%') as Array<{ key: string; value: string }>;
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    map[row.key] = row.value;
  }

  const envHost = (process.env.FIREBASE_RTDB_HOST || '').trim();
  const envPath = (process.env.FIREBASE_RTDB_PATH || '').trim();
  const envAuth = (process.env.FIREBASE_RTDB_AUTH || '').trim();

  const host = (envHost || map.firebaseHost || '').trim();
  const pathStr = (envPath || map.firebasePath || '/smart_cane/location').trim() || '/smart_cane/location';
  const auth = envAuth || (map.firebaseAuth || '').trim();
  const enabled = envHost ? map.firebaseEnabled !== 'false' : map.firebaseEnabled === 'true';
  const pollSec = Math.max(2, Math.min(30, Math.round(Number(map.firebasePollSec) || 3)));

  return {
    enabled: Boolean(enabled && host.length > 0),
    host,
    path: pathStr,
    auth,
    pollSec,
  };
}

export function getSettings(): SystemSettings {
  const rows = db
    .prepare('SELECT key, value FROM system_settings')
    .all() as Array<{ key: string; value: string }>;
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    map[row.key] = row.value;
  }

  const envToken = (process.env.ESP_DEVICE_TOKEN || '').trim();
  const dbToken = (map.deviceToken || '').trim();
  const effectiveToken = envToken || dbToken;

  const envFbHost = (process.env.FIREBASE_RTDB_HOST || '').trim();
  const envFbPath = (process.env.FIREBASE_RTDB_PATH || '').trim();
  const envFbAuth = (process.env.FIREBASE_RTDB_AUTH || '').trim();
  const dbFbAuth = (map.firebaseAuth || '').trim();

  const validModes = ['unified', 'obstacle', 'ocr_currency', 'scene', 'familiar_faces'];
  const validLangs = ['ar', 'en'];
  const validVoices = ['Kore', 'Zephyr', 'Charon', 'Puck', 'Fenrir'];

  return {
    defaultMode: (validModes.includes(map.defaultMode)
      ? map.defaultMode
      : 'unified') as SystemSettings['defaultMode'],
    audioLanguage: (validLangs.includes(map.audioLanguage)
      ? map.audioLanguage
      : 'ar') as SystemSettings['audioLanguage'],
    ttsVoice: (validVoices.includes(map.ttsVoice)
      ? map.ttsVoice
      : 'Kore') as SystemSettings['ttsVoice'],
    hazardThresholdCm: Math.max(
      30,
      Math.min(400, Number(map.hazardThresholdCm) || 120)
    ),
    deviceTokenConfigured: effectiveToken.length > 0,
    deviceTokenSource: envToken ? 'env' : dbToken ? 'settings' : 'none',
    deviceTokenValue: envToken ? '' : dbToken,
    firebaseEnabled: map.firebaseEnabled === 'true' || Boolean(envFbHost && map.firebaseEnabled !== 'false'),
    firebaseHost: envFbHost || (map.firebaseHost || '').trim(),
    firebasePath: envFbPath || (map.firebasePath || '/smart_cane/location').trim() || '/smart_cane/location',
    firebaseAuthConfigured: Boolean(envFbAuth || dbFbAuth),
    firebaseAuthSource: envFbAuth ? 'env' : dbFbAuth ? 'settings' : 'none',
    firebasePollSec: Math.max(2, Math.min(30, Math.round(Number(map.firebasePollSec) || 3))),
  };
}

export function getEffectiveDeviceToken(): string {
  const envToken = (process.env.ESP_DEVICE_TOKEN || '').trim();
  if (envToken) return envToken;
  const row = db
    .prepare('SELECT value FROM system_settings WHERE key = ?')
    .get('deviceToken') as { value: string } | undefined;
  return (row?.value || '').trim();
}

export function updateSettings(partial: Partial<{
  defaultMode: string;
  audioLanguage: string;
  ttsVoice: string;
  hazardThresholdCm: number;
  deviceToken: string;
  firebaseEnabled: boolean;
  firebaseHost: string;
  firebasePath: string;
  firebaseAuth: string;
  clearFirebaseAuth: boolean;
  firebasePollSec: number;
}>): SystemSettings {
  const upsert = db.prepare(
    'INSERT INTO system_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );

  if (
    partial.defaultMode &&
    ['unified', 'obstacle', 'ocr_currency', 'scene', 'familiar_faces'].includes(
      partial.defaultMode
    )
  ) {
    upsert.run('defaultMode', partial.defaultMode);
  }
  if (partial.audioLanguage && ['ar', 'en'].includes(partial.audioLanguage)) {
    upsert.run('audioLanguage', partial.audioLanguage);
  }
  if (
    partial.ttsVoice &&
    ['Kore', 'Zephyr', 'Charon', 'Puck', 'Fenrir'].includes(partial.ttsVoice)
  ) {
    upsert.run('ttsVoice', partial.ttsVoice);
  }
  if (typeof partial.hazardThresholdCm === 'number' && !Number.isNaN(partial.hazardThresholdCm)) {
    const clamped = Math.max(30, Math.min(400, Math.round(partial.hazardThresholdCm)));
    upsert.run('hazardThresholdCm', String(clamped));
  }
  if (typeof partial.deviceToken === 'string') {
    upsert.run('deviceToken', partial.deviceToken.trim().slice(0, 128));
  }
  if (typeof partial.firebaseEnabled === 'boolean') {
    upsert.run('firebaseEnabled', partial.firebaseEnabled ? 'true' : 'false');
  }
  if (typeof partial.firebaseHost === 'string') {
    upsert.run('firebaseHost', partial.firebaseHost.trim().slice(0, 160));
  }
  if (typeof partial.firebasePath === 'string') {
    const cleanPath = partial.firebasePath.trim().slice(0, 180) || '/smart_cane/location';
    upsert.run('firebasePath', cleanPath);
  }
  if (partial.clearFirebaseAuth === true) {
    upsert.run('firebaseAuth', '');
  } else if (typeof partial.firebaseAuth === 'string' && partial.firebaseAuth.trim().length > 0) {
    upsert.run('firebaseAuth', partial.firebaseAuth.trim().slice(0, 256));
  }
  if (typeof partial.firebasePollSec === 'number' && !Number.isNaN(partial.firebasePollSec)) {
    const clamped = Math.max(2, Math.min(30, Math.round(partial.firebasePollSec)));
    upsert.run('firebasePollSec', String(clamped));
  }

  return getSettings();
}

export function resolveSafeAudioPath(filename: string): string | null {
  if (!/^[a-zA-Z0-9_-]+\.wav$/.test(filename)) {
    return null;
  }
  const resolved = path.resolve(AUDIO_DIR, filename);
  if (!resolved.startsWith(AUDIO_DIR + path.sep)) {
    return null;
  }
  return resolved;
}
