import { getEffectiveFirebaseConfig } from './db.ts';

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

export interface FirebaseRtdbTestResult {
  ok: boolean;
  httpStatus?: number;
  latencyMs: number;
  normalizedHost: string;
  normalizedPath: string;
  reading: FirebaseGpsReading;
}

const DEFAULT_PATH = '/smart_cane/location';
const ONLINE_WINDOW_SEC = 45;
const FETCH_TIMEOUT_MS = 3000;

// Strict Firebase RTDB hostname allowlist (blocks arbitrary hosts, private IPs, ports, userinfo)
const BARE_DB_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const FIREBASEIO_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.firebaseio\.com$/;
const REGIONAL_RTDB_HOST_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\.firebasedatabase\.app$/;

export function normalizeFirebaseHost(raw: string): string | null {
  const trimmed = (raw || '').trim().toLowerCase();
  if (!trimmed) return null;

  // Strip optional protocol & trailing path/slashes if user pasted a full URL
  const withoutProto = trimmed.replace(/^https?:\/\//, '');
  const hostOnly = withoutProto.split('/')[0].split('?')[0].split('#')[0].trim();

  if (!hostOnly || hostOnly.includes('@') || hostOnly.includes(':')) {
    return null;
  }

  if (FIREBASEIO_HOST_RE.test(hostOnly) || REGIONAL_RTDB_HOST_RE.test(hostOnly)) {
    return hostOnly;
  }

  // User provided short project RTDB name like "my-project-default-rtdb"
  if (BARE_DB_LABEL_RE.test(hostOnly)) {
    return `${hostOnly}.firebaseio.com`;
  }

  return null;
}

export function normalizeFirebasePath(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return DEFAULT_PATH;

  // Remove query/hash and optional .json suffix
  let cleaned = trimmed.split('?')[0].split('#')[0].replace(/\.json$/i, '');
  if (!cleaned.startsWith('/')) {
    cleaned = `/${cleaned}`;
  }
  cleaned = cleaned.replace(/\/+/g, '/').replace(/\/$/, '') || DEFAULT_PATH;

  // Reject path traversal or unsafe characters
  if (cleaned.includes('..') || !/^\/[a-zA-Z0-9_\-/]{1,180}$/.test(cleaned)) {
    return DEFAULT_PATH;
  }
  return cleaned;
}

function buildSafeRtdbUrl(host: string, pathStr: string, authToken: string): URL {
  const safeHost = normalizeFirebaseHost(host);
  if (!safeHost) {
    throw new Error(
      'Invalid Firebase RTDB host. Use e.g. my-project-default-rtdb or my-project-default-rtdb.firebaseio.com'
    );
  }
  const safePath = normalizeFirebasePath(pathStr);
  const url = new URL(`https://${safeHost}${safePath}.json`);

  // Double-check parsed protocol and hostname against allowlist
  if (
    url.protocol !== 'https:' ||
    (!FIREBASEIO_HOST_RE.test(url.hostname) && !REGIONAL_RTDB_HOST_RE.test(url.hostname))
  ) {
    throw new Error('Blocked non-Firebase RTDB host.');
  }

  if (authToken.trim()) {
    url.searchParams.set('auth', authToken.trim());
  }
  return url;
}

function parseFiniteNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export function parseFirebaseGpsPayload(
  raw: unknown,
  host: string,
  pathStr: string
): FirebaseGpsReading {
  const receivedAt = new Date().toISOString();

  if (raw === null || raw === undefined) {
    return {
      lat: null,
      lon: null,
      valid: false,
      sats: 0,
      hdop: null,
      speedKmh: 0,
      course: 0,
      alt: null,
      ageSec: null,
      gpsTime: null,
      ts: null,
      serverAgeSec: null,
      online: false,
      receivedAt,
      rawStatus: 'empty',
      errorMessage: null,
      host,
      path: pathStr,
    };
  }

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      lat: null,
      lon: null,
      valid: false,
      sats: 0,
      hdop: null,
      speedKmh: 0,
      course: 0,
      alt: null,
      ageSec: null,
      gpsTime: null,
      ts: null,
      serverAgeSec: null,
      online: false,
      receivedAt,
      rawStatus: 'error',
      errorMessage: 'Unexpected non-object payload at Firebase path.',
      host,
      path: pathStr,
    };
  }

  const obj = raw as Record<string, unknown>;
  const rawLat = parseFiniteNum(obj.lat);
  const rawLon = parseFiniteNum(obj.lon ?? obj.lng);
  const lat = rawLat !== null && rawLat >= -90 && rawLat <= 90 ? rawLat : null;
  const lon = rawLon !== null && rawLon >= -180 && rawLon <= 180 ? rawLon : null;

  const hasValidCoords = lat !== null && lon !== null;
  const valid = obj.valid === true && hasValidCoords;

  const sats = Math.max(0, Math.min(99, Math.round(parseFiniteNum(obj.sats) ?? 0)));
  const hdopVal = parseFiniteNum(obj.hdop);
  const hdop = hdopVal !== null && hdopVal >= 0 && hdopVal <= 100 ? Number(hdopVal.toFixed(2)) : null;

  const speedVal = parseFiniteNum(obj.speedKmh);
  const speedKmh =
    speedVal !== null && speedVal >= 0 && speedVal <= 500 ? Number(speedVal.toFixed(1)) : 0;

  const courseVal = parseFiniteNum(obj.course);
  const course =
    courseVal !== null && courseVal >= 0 && courseVal <= 360 ? Number(courseVal.toFixed(1)) : 0;

  const altVal = parseFiniteNum(obj.alt);
  const alt =
    altVal !== null && altVal >= -500 && altVal <= 15000 ? Number(altVal.toFixed(1)) : null;

  const ageVal = parseFiniteNum(obj.ageSec);
  const ageSec = ageVal !== null && ageVal >= 0 ? Math.round(ageVal) : null;

  const gpsTime =
    typeof obj.gpsTime === 'string' && obj.gpsTime.trim().length > 0
      ? obj.gpsTime.trim().slice(0, 40)
      : null;

  const tsVal = parseFiniteNum(obj.ts);
  // Support both milliseconds (Firebase .sv timestamp) and seconds if ever sent
  const ts =
    tsVal !== null && tsVal > 0
      ? tsVal < 1e12
        ? Math.round(tsVal * 1000)
        : Math.round(tsVal)
      : null;

  const serverAgeSec =
    ts !== null ? Math.max(0, Math.round((Date.now() - ts) / 1000)) : null;

  // Device is considered online if Firebase server timestamp is fresh within window,
  // OR if ts was omitted but a valid/online heartbeat payload exists with fresh ageSec
  const online =
    serverAgeSec !== null
      ? serverAgeSec <= ONLINE_WINDOW_SEC
      : ageSec !== null
        ? ageSec <= ONLINE_WINDOW_SEC
        : false;

  let rawStatus: FirebaseGpsReading['rawStatus'] = 'offline';
  if (online) {
    rawStatus = valid ? 'fix' : 'online_no_fix';
  } else if (ts === null && !hasValidCoords && obj.valid === undefined) {
    rawStatus = 'empty';
  } else {
    rawStatus = 'offline';
  }

  return {
    lat,
    lon,
    valid,
    sats,
    hdop,
    speedKmh,
    course,
    alt,
    ageSec,
    gpsTime,
    ts,
    serverAgeSec,
    online,
    receivedAt,
    rawStatus,
    errorMessage: null,
    host,
    path: pathStr,
  };
}

export async function fetchFirebaseRtdbReading(params: {
  host: string;
  path: string;
  auth: string;
}): Promise<FirebaseRtdbTestResult> {
  const startedAt = Date.now();
  const normalizedHost = normalizeFirebaseHost(params.host);
  const normalizedPath = normalizeFirebasePath(params.path);

  if (!normalizedHost) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      normalizedHost: params.host.trim(),
      normalizedPath,
      reading: {
        lat: null,
        lon: null,
        valid: false,
        sats: 0,
        hdop: null,
        speedKmh: 0,
        course: 0,
        alt: null,
        ageSec: null,
        gpsTime: null,
        ts: null,
        serverAgeSec: null,
        online: false,
        receivedAt: new Date().toISOString(),
        rawStatus: 'error',
        errorMessage:
          'Invalid FIREBASE_HOST. Use e.g. my-project-default-rtdb or my-project-default-rtdb.firebaseio.com',
        host: params.host.trim(),
        path: normalizedPath,
      },
    };
  }

  try {
    const url = buildSafeRtdbUrl(normalizedHost, normalizedPath, params.auth);
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    const latencyMs = Date.now() - startedAt;

    if (!response.ok) {
      let detail = `Firebase RTDB returned HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        detail =
          'Permission denied (HTTP ' +
          response.status +
          '). Check FIREBASE_AUTH token or RTDB rules.';
      } else if (response.status === 404) {
        detail = 'Firebase RTDB host not found (HTTP 404). Verify FIREBASE_HOST.';
      }
      return {
        ok: false,
        httpStatus: response.status,
        latencyMs,
        normalizedHost,
        normalizedPath,
        reading: {
          lat: null,
          lon: null,
          valid: false,
          sats: 0,
          hdop: null,
          speedKmh: 0,
          course: 0,
          alt: null,
          ageSec: null,
          gpsTime: null,
          ts: null,
          serverAgeSec: null,
          online: false,
          receivedAt: new Date().toISOString(),
          rawStatus: 'error',
          errorMessage: detail,
          host: normalizedHost,
          path: normalizedPath,
        },
      };
    }

    const json = await response.json();
    const reading = parseFirebaseGpsPayload(json, normalizedHost, normalizedPath);
    return {
      ok: true,
      httpStatus: response.status,
      latencyMs,
      normalizedHost,
      normalizedPath,
      reading,
    };
  } catch (err: unknown) {
    const latencyMs = Date.now() - startedAt;
    const isTimeout =
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError');
    const message = isTimeout
      ? 'Firebase RTDB request timed out (3s).'
      : 'Could not reach Firebase RTDB host. Check host spelling and network access.';
    return {
      ok: false,
      latencyMs,
      normalizedHost,
      normalizedPath,
      reading: {
        lat: null,
        lon: null,
        valid: false,
        sats: 0,
        hdop: null,
        speedKmh: 0,
        course: 0,
        alt: null,
        ageSec: null,
        gpsTime: null,
        ts: null,
        serverAgeSec: null,
        online: false,
        receivedAt: new Date().toISOString(),
        rawStatus: 'error',
        errorMessage: message,
        host: normalizedHost,
        path: normalizedPath,
      },
    };
  }
}

// Live background poller singleton state
let latestReading: FirebaseGpsReading | null = null;
let firebaseTrail: Array<{ lat: number; lon: number; ts: number }> = [];
let pollTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;
let onReadingCallback: ((reading: FirebaseGpsReading, trail: Array<{ lat: number; lon: number; ts: number }>) => void) | null = null;

export function getLatestFirebaseGps(): FirebaseGpsReading {
  const cfg = getEffectiveFirebaseConfig();
  if (!cfg.enabled || !cfg.host) {
    return {
      lat: null,
      lon: null,
      valid: false,
      sats: 0,
      hdop: null,
      speedKmh: 0,
      course: 0,
      alt: null,
      ageSec: null,
      gpsTime: null,
      ts: null,
      serverAgeSec: null,
      online: false,
      receivedAt: new Date().toISOString(),
      rawStatus: 'disabled',
      errorMessage: null,
      host: cfg.host,
      path: cfg.path,
    };
  }

  if (!latestReading) {
    return {
      lat: null,
      lon: null,
      valid: false,
      sats: 0,
      hdop: null,
      speedKmh: 0,
      course: 0,
      alt: null,
      ageSec: null,
      gpsTime: null,
      ts: null,
      serverAgeSec: null,
      online: false,
      receivedAt: new Date().toISOString(),
      rawStatus: 'empty',
      errorMessage: null,
      host: cfg.host,
      path: cfg.path,
    };
  }

  // Recompute live age dynamically on read
  if (latestReading.ts !== null) {
    const dynamicAge = Math.max(0, Math.round((Date.now() - latestReading.ts) / 1000));
    const online = dynamicAge <= ONLINE_WINDOW_SEC;
    return {
      ...latestReading,
      serverAgeSec: dynamicAge,
      online,
      rawStatus:
        latestReading.rawStatus === 'error'
          ? 'error'
          : online
            ? latestReading.valid
              ? 'fix'
              : 'online_no_fix'
            : 'offline',
    };
  }

  return latestReading;
}

export function getFirebaseGpsTrail(): Array<{ lat: number; lon: number; ts: number }> {
  return firebaseTrail;
}

export async function pollFirebaseGpsOnce(): Promise<FirebaseGpsReading> {
  const cfg = getEffectiveFirebaseConfig();
  if (!cfg.enabled || !cfg.host) {
    const disabled = getLatestFirebaseGps();
    latestReading = disabled;
    return disabled;
  }

  if (pollInFlight && latestReading) {
    return latestReading;
  }

  pollInFlight = true;
  try {
    const result = await fetchFirebaseRtdbReading({
      host: cfg.host,
      path: cfg.path,
      auth: cfg.auth,
    });
    latestReading = result.reading;

    if (result.reading.valid && result.reading.lat !== null && result.reading.lon !== null) {
      const pointTs = result.reading.ts ?? Date.now();
      const last = firebaseTrail[firebaseTrail.length - 1];
      const movedEnough =
        !last ||
        Math.abs(last.lat - result.reading.lat) > 0.00001 ||
        Math.abs(last.lon - result.reading.lon) > 0.00001;
      if (movedEnough) {
        firebaseTrail = [
          ...firebaseTrail,
          { lat: result.reading.lat, lon: result.reading.lon, ts: pointTs },
        ].slice(-100);
      }
    }

    if (onReadingCallback) {
      onReadingCallback(result.reading, firebaseTrail);
    }
    return result.reading;
  } finally {
    pollInFlight = false;
  }
}

export function startFirebaseGpsPoller(
  onUpdate: (
    reading: FirebaseGpsReading,
    trail: Array<{ lat: number; lon: number; ts: number }>
  ) => void
): void {
  onReadingCallback = onUpdate;
  restartFirebaseGpsPoller();
}

export function restartFirebaseGpsPoller(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  const cfg = getEffectiveFirebaseConfig();
  if (!cfg.enabled || !cfg.host) {
    latestReading = null;
    if (onReadingCallback) {
      onReadingCallback(getLatestFirebaseGps(), firebaseTrail);
    }
    return;
  }

  // Trigger an immediate poll and schedule interval
  void pollFirebaseGpsOnce();
  const intervalMs = Math.max(2000, Math.min(30000, cfg.pollSec * 1000));
  pollTimer = setInterval(() => {
    void pollFirebaseGpsOnce();
  }, intervalMs);
}

export interface FirebaseCameraFrame {
  ok: boolean;
  empty?: boolean;
  seq: number;
  ts: number | null;
  ageSec: number | null;
  bytes: number;
  imageBase64: string | null;
  host: string;
  path: string;
  errorMessage: string | null;
}

const CAMERA_FRAME_PATH = '/smart_glasses/frame';
const MAX_FIREBASE_FRAME_B64_LEN = 1_200_000; // ~900 KB decoded JPEG max

function parseRawCameraFrameObject(
  raw: Record<string, unknown> | null,
  safeHost: string
): FirebaseCameraFrame {
  if (!raw || typeof raw !== 'object') {
    return {
      ok: true,
      empty: true,
      seq: 0,
      ts: null,
      ageSec: null,
      bytes: 0,
      imageBase64: null,
      host: safeHost,
      path: CAMERA_FRAME_PATH,
      errorMessage: null,
    };
  }

  const b64Raw =
    typeof raw.imageBase64 === 'string'
      ? raw.imageBase64.replace(/^data:image\/\w+;base64,/, '').trim()
      : '';

  if (!b64Raw || b64Raw.length > MAX_FIREBASE_FRAME_B64_LEN) {
    return {
      ok: true,
      empty: true,
      seq: 0,
      ts: null,
      ageSec: null,
      bytes: 0,
      imageBase64: null,
      host: safeHost,
      path: CAMERA_FRAME_PATH,
      errorMessage: null,
    };
  }

  const buf = Buffer.from(b64Raw, 'base64');
  // Verify JPEG SOI magic bytes (0xFF 0xD8)
  if (buf.length < 32 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return {
      ok: false,
      seq: 0,
      ts: null,
      ageSec: null,
      bytes: 0,
      imageBase64: null,
      host: safeHost,
      path: CAMERA_FRAME_PATH,
      errorMessage: 'Invalid JPEG payload in Firebase /smart_glasses/frame.',
    };
  }

  const seqNum = Number(raw.seq);
  const tsVal = parseFiniteNum(raw.ts);
  const ts =
    tsVal !== null && tsVal > 0
      ? tsVal < 1e12
        ? Math.round(tsVal * 1000)
        : Math.round(tsVal)
      : null;
  const ageSec = ts !== null ? Math.max(0, Math.round((Date.now() - ts) / 1000)) : null;

  return {
    ok: true,
    empty: false,
    seq: Number.isFinite(seqNum) ? Math.round(seqNum) : 0,
    ts,
    ageSec,
    bytes: buf.length,
    imageBase64: b64Raw,
    host: safeHost,
    path: CAMERA_FRAME_PATH,
    errorMessage: null,
  };
}

export async function fetchFirebaseCameraFrame(): Promise<FirebaseCameraFrame> {
  const cfg = getEffectiveFirebaseConfig();
  const safeHost = normalizeFirebaseHost(cfg.host);
  if (!safeHost) {
    return {
      ok: false,
      seq: 0,
      ts: null,
      ageSec: null,
      bytes: 0,
      imageBase64: null,
      host: cfg.host || '',
      path: CAMERA_FRAME_PATH,
      errorMessage: 'Firebase RTDB host is not configured.',
    };
  }

  try {
    const url = buildSafeRtdbUrl(safeHost, CAMERA_FRAME_PATH, cfg.auth);
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });

    if (!response.ok) {
      return {
        ok: false,
        seq: 0,
        ts: null,
        ageSec: null,
        bytes: 0,
        imageBase64: null,
        host: safeHost,
        path: CAMERA_FRAME_PATH,
        errorMessage: `Firebase RTDB HTTP ${response.status}`,
      };
    }

    const raw = (await response.json()) as Record<string, unknown> | null;
    const parsed = parseRawCameraFrameObject(raw, safeHost);
    if (parsed.ok && !parsed.empty && parsed.imageBase64) {
      latestCachedCameraFrame = parsed;
    }
    return parsed;
  } catch (err: unknown) {
    const isTimeout =
      err instanceof Error &&
      (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      ok: false,
      seq: 0,
      ts: null,
      ageSec: null,
      bytes: 0,
      imageBase64: null,
      host: safeHost,
      path: CAMERA_FRAME_PATH,
      errorMessage: isTimeout
        ? 'Firebase camera frame request timed out.'
        : 'Could not reach Firebase RTDB.',
    };
  }
}

// ============================================================================
// Zero-Polling Firebase RTDB REST SSE Camera Stream (/smart_glasses/frame.json)
// Pushes frames to subscribers the millisecond ESP32 finishes HTTPS PUT!
// ============================================================================
export type FirebaseCameraStreamListener = (frame: FirebaseCameraFrame) => void;

const cameraStreamListeners = new Set<FirebaseCameraStreamListener>();
let cameraStreamAbort: AbortController | null = null;
let cameraStreamReconnectTimer: NodeJS.Timeout | null = null;
let cameraStreamRunning = false;
let cameraStreamConnected = false;
let cameraStreamBackoffMs = 700;
let latestCachedCameraFrame: FirebaseCameraFrame | null = null;
let lastBroadcastSignature = '';

export function getLatestCachedFirebaseFrame(): FirebaseCameraFrame | null {
  if (!latestCachedCameraFrame) return null;
  const ageSec =
    latestCachedCameraFrame.ts !== null
      ? Math.max(0, Math.round((Date.now() - latestCachedCameraFrame.ts) / 1000))
      : latestCachedCameraFrame.ageSec;
  return { ...latestCachedCameraFrame, ageSec };
}

export function isFirebaseCameraStreamConnected(): boolean {
  return cameraStreamConnected;
}

function stopFirebaseCameraStreamInternal(): void {
  cameraStreamRunning = false;
  cameraStreamConnected = false;
  if (cameraStreamReconnectTimer) {
    clearTimeout(cameraStreamReconnectTimer);
    cameraStreamReconnectTimer = null;
  }
  if (cameraStreamAbort) {
    cameraStreamAbort.abort();
    cameraStreamAbort = null;
  }
}

function scheduleCameraStreamReconnect(): void {
  if (!cameraStreamRunning || cameraStreamListeners.size === 0) return;
  if (cameraStreamReconnectTimer) return;
  const delay = cameraStreamBackoffMs;
  cameraStreamBackoffMs = Math.min(4000, Math.round(cameraStreamBackoffMs * 1.6));
  cameraStreamReconnectTimer = setTimeout(() => {
    cameraStreamReconnectTimer = null;
    if (cameraStreamRunning && cameraStreamListeners.size > 0) {
      void runFirebaseCameraSseLoop();
    }
  }, delay);
}

async function runFirebaseCameraSseLoop(): Promise<void> {
  if (!cameraStreamRunning || cameraStreamListeners.size === 0) return;

  const cfg = getEffectiveFirebaseConfig();
  const safeHost = normalizeFirebaseHost(cfg.host);
  if (!safeHost) {
    cameraStreamConnected = false;
    return;
  }

  if (cameraStreamAbort) {
    cameraStreamAbort.abort();
  }
  const abortController = new AbortController();
  cameraStreamAbort = abortController;

  // Maintains merged JSON state for partial put/patch SSE events
  let assembledState: Record<string, unknown> = {};

  try {
    const url = buildSafeRtdbUrl(safeHost, CAMERA_FRAME_PATH, cfg.auth);
    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
      redirect: 'error',
      signal: abortController.signal,
    });

    if (!response.ok || !response.body) {
      cameraStreamConnected = false;
      scheduleCameraStreamReconnect();
      return;
    }

    cameraStreamConnected = true;
    cameraStreamBackoffMs = 700;

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let currentEvent = 'message';
    let currentDataLines: string[] = [];

    const dispatchSseBlock = () => {
      if (currentDataLines.length === 0) {
        currentEvent = 'message';
        return;
      }
      const rawData = currentDataLines.join('\n').trim();
      const ev = currentEvent;
      currentEvent = 'message';
      currentDataLines = [];

      if (ev === 'keep-alive' || !rawData || rawData === 'null') return;
      if (ev === 'cancel' || ev === 'auth_revoked') {
        abortController.abort();
        return;
      }
      if (ev !== 'put' && ev !== 'patch') return;

      try {
        const parsed = JSON.parse(rawData) as { path?: string; data?: unknown };
        const p = typeof parsed.path === 'string' ? parsed.path : '/';

        if (p === '/' || p === '') {
          if (parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)) {
            if (ev === 'patch') {
              assembledState = {
                ...assembledState,
                ...(parsed.data as Record<string, unknown>),
              };
            } else {
              assembledState = parsed.data as Record<string, unknown>;
            }
          } else {
            assembledState = {};
          }
        } else {
          const key = p.replace(/^\//, '');
          if (key) {
            assembledState[key] = parsed.data;
          }
        }

        const frame = parseRawCameraFrameObject(assembledState, safeHost);
        if (frame.ok && !frame.empty && frame.imageBase64) {
          const sig = `${frame.seq}:${frame.bytes}:${frame.imageBase64.slice(-24)}`;
          if (sig !== lastBroadcastSignature) {
            lastBroadcastSignature = sig;
            latestCachedCameraFrame = frame;
            for (const listener of cameraStreamListeners) {
              try {
                listener(frame);
              } catch {
                // isolate listener errors
              }
            }
          }
        }
      } catch {
        // ignore malformed SSE JSON chunk
      }
    };

    while (cameraStreamRunning && !abortController.signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });

      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = lineBuffer.slice(0, newlineIdx).replace(/\r$/, '');
        lineBuffer = lineBuffer.slice(newlineIdx + 1);

        if (line === '') {
          dispatchSseBlock();
        } else if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          currentDataLines.push(line.slice(5).trimStart());
        }

        newlineIdx = lineBuffer.indexOf('\n');
      }
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      return;
    }
  } finally {
    cameraStreamConnected = false;
    if (cameraStreamRunning && cameraStreamListeners.size > 0) {
      scheduleCameraStreamReconnect();
    }
  }
}

export function subscribeFirebaseCameraStream(
  listener: FirebaseCameraStreamListener
): () => void {
  cameraStreamListeners.add(listener);

  // Immediately deliver cached frame if fresh (< 30s) so preview opens instantaneously
  const cached = getLatestCachedFirebaseFrame();
  if (cached && cached.ok && !cached.empty && cached.imageBase64) {
    try {
      listener(cached);
    } catch {
      // ignore
    }
  }

  if (!cameraStreamRunning) {
    cameraStreamRunning = true;
    cameraStreamBackoffMs = 700;
    void runFirebaseCameraSseLoop();
  }

  return () => {
    cameraStreamListeners.delete(listener);
    if (cameraStreamListeners.size === 0) {
      stopFirebaseCameraStreamInternal();
    }
  };
}

export function restartFirebaseCameraStream(): void {
  lastBroadcastSignature = '';
  latestCachedCameraFrame = null;
  if (cameraStreamListeners.size > 0) {
    stopFirebaseCameraStreamInternal();
    cameraStreamRunning = true;
    cameraStreamBackoffMs = 500;
    void runFirebaseCameraSseLoop();
  }
}
