import 'dotenv/config';
import crypto from 'crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  analyzeVisionFrame,
  formatReadableGeminiError,
  synthesizeSpeechWav,
  type AudioLanguage,
  type FamiliarReference,
  type VisionMode,
} from './server/ai.ts';
import {
  AUDIO_DIR,
  db,
  getEffectiveDeviceToken,
  getEffectiveFirebaseConfig,
  getSettings,
  resolveSafeAudioPath,
  updateSettings,
} from './server/db.ts';
import {
  fetchFirebaseCameraFrame,
  fetchFirebaseRtdbReading,
  getFirebaseGpsTrail,
  getLatestFirebaseGps,
  normalizeFirebaseHost,
  normalizeFirebasePath,
  pollFirebaseGpsOnce,
  restartFirebaseCameraStream,
  restartFirebaseGpsPoller,
  startFirebaseGpsPoller,
} from './server/firebaseRtdb.ts';
import {
  attachLiveVisionWebSockets,
  getLiveTransportStatus,
} from './server/liveVision.ts';

const PORT = Number(process.env.PORT) || 3000;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES },
});

// Real-time SSE client registry
const sseClients = new Set<Response>();

function broadcastSse(event: string, payload: unknown): void {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

function timingSafeEqualsStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Optional hardware token verification for ESP32-S3 endpoints when configured
function verifyEspTokenIfConfigured(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requiredToken = getEffectiveDeviceToken();
  if (!requiredToken) {
    next();
    return;
  }

  // Allow same-origin dashboard simulator requests marked with internal header
  // only when Origin/Referer matches host; external hardware must present X-Device-Token
  const provided =
    (req.header('x-device-token') ||
      (typeof req.query.token === 'string' ? req.query.token : '')).trim();

  if (provided && timingSafeEqualsStr(provided, requiredToken)) {
    next();
    return;
  }

  const isDashboardRequest = req.header('x-sma-source') === 'web-console';
  const origin = req.header('origin') || '';
  const host = (req.header('x-forwarded-host') || req.header('host') || '')
    .split(',')[0]
    .trim();
  if (isDashboardRequest && origin && host) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host === host) {
        next();
        return;
      }
    } catch {
      // invalid origin URL falls through to 401
    }
  }

  res.status(401).json({
    error: 'Unauthorized device request. Provide a valid X-Device-Token header.',
  });
}

function formatVisionEventRow(row: Record<string, unknown>) {
  let details: Record<string, unknown> = {};
  try {
    details = JSON.parse(String(row.details_json || '{}'));
  } catch {
    details = {};
  }
  return {
    id: String(row.id),
    source: String(row.source),
    mode: String(row.mode),
    language: String(row.language),
    hazardLevel: String(row.hazard_level),
    direction: String(row.direction),
    spokenText: String(row.spoken_text),
    details,
    caneDistanceCm:
      row.cane_distance_cm === null || row.cane_distance_cm === undefined
        ? null
        : Number(row.cane_distance_cm),
    latencyMs: Number(row.latency_ms),
    audioUrl: row.audio_filename ? `/api/audio/${String(row.audio_filename)}` : null,
    imageDataUrl: row.image_data_url ? String(row.image_data_url) : null,
    createdAt: String(row.created_at),
  };
}

function formatTelemetryRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    frontDistanceCm: Number(row.front_distance_cm),
    groundDistanceCm: Number(row.ground_distance_cm),
    sideDistanceCm:
      row.side_distance_cm === null || row.side_distance_cm === undefined
        ? 165
        : Number(row.side_distance_cm),
    espNowConnected:
      row.esp_now_connected === null || row.esp_now_connected === undefined
        ? true
        : Boolean(row.esp_now_connected),
    waterDetected: Boolean(row.water_detected),
    batteryPct: Number(row.battery_pct),
    lat: Number(row.lat),
    lng: Number(row.lng),
    rssi: Number(row.rssi),
    createdAt: String(row.created_at),
  };
}

function formatSosRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    status: String(row.status),
    lat: Number(row.lat),
    lng: Number(row.lng),
    note: String(row.note || ''),
    triggeredBy: String(row.triggered_by || 'cane_button'),
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);

  // Raw image body parser specifically for direct ESP32-S3 CAM JPEG uploads
  app.use(
    '/api/esp/analyze',
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
      limit: '6mb',
    })
  );

  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));

  // 1. Health & Server Capabilities
  app.get('/api/health', (_req, res) => {
    const settings = getSettings();
    res.json({
      status: 'ok',
      service: 'SMA-Vision Central Server',
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
      deviceTokenProtected: settings.deviceTokenConfigured,
      defaultMode: settings.defaultMode,
      audioLanguage: settings.audioLanguage,
      liveTransport: getLiveTransportStatus(),
      timestamp: new Date().toISOString(),
    });
  });

  // 2. Real-time Server-Sent Events Stream
  app.get('/api/events/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(
      `event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`
    );
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // 3. Hydrate full dashboard state
  app.get('/api/state', (_req, res) => {
    const telemetryRows = db
      .prepare('SELECT * FROM cane_telemetry ORDER BY id DESC LIMIT 30')
      .all() as Array<Record<string, unknown>>;
    const visionRows = db
      .prepare('SELECT * FROM vision_events ORDER BY created_at DESC LIMIT 40')
      .all() as Array<Record<string, unknown>>;
    const sosRows = db
      .prepare('SELECT * FROM sos_alerts ORDER BY created_at DESC LIMIT 20')
      .all() as Array<Record<string, unknown>>;
    const faceRows = db
      .prepare(
        'SELECT id, name, category, relation_note, image_base64, mime_type, created_at FROM familiar_profiles ORDER BY created_at DESC'
      )
      .all() as Array<Record<string, unknown>>;

    res.json({
      settings: getSettings(),
      latestTelemetry: telemetryRows[0] ? formatTelemetryRow(telemetryRows[0]) : null,
      telemetryHistory: telemetryRows.map(formatTelemetryRow).reverse(),
      visionEvents: visionRows.map(formatVisionEventRow),
      sosAlerts: sosRows.map(formatSosRow),
      familiarProfiles: faceRows.map((f) => ({
        id: String(f.id),
        name: String(f.name),
        category: String(f.category),
        relationNote: String(f.relation_note || ''),
        imageDataUrl: `data:${String(f.mime_type)};base64,${String(f.image_base64)}`,
        createdAt: String(f.created_at),
      })),
      firebaseGps: getLatestFirebaseGps(),
      firebaseTrail: getFirebaseGpsTrail(),
    });
  });

  // 4. Primary ESP32-S3 CAM & Web Vision Analysis + Direct WAV Synthesis
  app.post(
    '/api/esp/analyze',
    verifyEspTokenIfConfigured,
    (req, res, next) => {
      const contentType = req.headers['content-type'] || '';
      if (contentType.includes('multipart/form-data')) {
        upload.single('image')(req, res, next);
      } else {
        next();
      }
    },
    async (req, res) => {
      const startedAt = Date.now();
      try {
        const settings = getSettings();
        let imageBuffer: Buffer | null = null;
        let mimeType = 'image/jpeg';

        // Case A: Raw binary JPEG/PNG from ESP32-S3 CAM
        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          imageBuffer = req.body;
          const reqType = (req.headers['content-type'] || 'image/jpeg')
            .split(';')[0]
            .trim();
          mimeType = ALLOWED_IMAGE_MIMES.has(reqType) ? reqType : 'image/jpeg';
        }
        // Case B: Multipart upload
        else if (req.file && req.file.buffer.length > 0) {
          imageBuffer = req.file.buffer;
          mimeType = ALLOWED_IMAGE_MIMES.has(req.file.mimetype)
            ? req.file.mimetype
            : 'image/jpeg';
        }
        // Case C: JSON payload with base64 image
        else if (req.body && typeof req.body.imageBase64 === 'string') {
          const rawB64 = req.body.imageBase64.replace(/^data:image\/\w+;base64,/, '');
          imageBuffer = Buffer.from(rawB64, 'base64');
          const requestedMime =
            typeof req.body.mimeType === 'string' ? req.body.mimeType : 'image/jpeg';
          mimeType = ALLOWED_IMAGE_MIMES.has(requestedMime)
            ? requestedMime
            : 'image/jpeg';
        }
        // Case D: Direct server-to-Firebase HD frame pull (zero browser upload hop!)
        else if (req.query.from_firebase === '1') {
          const fbFrame = await fetchFirebaseCameraFrame();
          if (!fbFrame.ok || fbFrame.empty || !fbFrame.imageBase64) {
            res.status(404).json({
              error:
                fbFrame.errorMessage ||
                'No HD camera frame available yet in Firebase (/smart_glasses/frame).',
            });
            return;
          }
          imageBuffer = Buffer.from(fbFrame.imageBase64, 'base64');
          mimeType = 'image/jpeg';
        }

        if (!imageBuffer || imageBuffer.length < 32) {
          res.status(400).json({
            error:
              'Missing or invalid image payload. Send raw image/jpeg bytes, multipart "image", or JSON "imageBase64".',
          });
          return;
        }
        if (imageBuffer.length > MAX_IMAGE_BYTES) {
          res.status(413).json({ error: 'Image exceeds 6 MB maximum size.' });
          return;
        }

        const rawMode = String(
          req.query.mode ||
            req.header('x-sma-mode') ||
            (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)
              ? req.body.mode
              : '') ||
            settings.defaultMode
        );
        const mode: VisionMode = [
          'unified',
          'obstacle',
          'ocr_currency',
          'scene',
          'familiar_faces',
        ].includes(rawMode)
          ? (rawMode as VisionMode)
          : settings.defaultMode;

        const rawLang = String(
          req.query.lang ||
            req.header('x-sma-lang') ||
            (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)
              ? req.body.language
              : '') ||
            settings.audioLanguage
        );
        const language: AudioLanguage =
          rawLang === 'en' || rawLang === 'ar' ? rawLang : settings.audioLanguage;

        const rawFormat = String(
          req.query.format ||
            req.header('x-sma-format') ||
            (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)
              ? req.body.format
              : '') ||
            (Buffer.isBuffer(req.body) ? 'wav' : 'json')
        ).toLowerCase();

        const source =
          req.query.sim === 'esp32'
            ? 'esp32_sim'
            : req.header('x-sma-source') === 'web-console' ||
                (req.body && !Buffer.isBuffer(req.body) && req.body.source === 'web')
              ? 'web'
              : 'esp32';

        // Parse optional cane distance sensor readings
        const distVal =
          req.query.distance_cm ??
          req.header('x-cane-distance') ??
          (!Buffer.isBuffer(req.body) ? req.body?.caneDistanceCm : undefined);
        const caneDistanceCm =
          distVal !== undefined && distVal !== '' && !Number.isNaN(Number(distVal))
            ? Number(distVal)
            : null;

        const groundVal =
          req.query.ground_cm ??
          req.header('x-cane-ground') ??
          (!Buffer.isBuffer(req.body) ? req.body?.groundDistanceCm : undefined);
        const groundDistanceCm =
          groundVal !== undefined && groundVal !== '' && !Number.isNaN(Number(groundVal))
            ? Number(groundVal)
            : null;

        const waterVal =
          req.query.water ??
          req.header('x-cane-water') ??
          (!Buffer.isBuffer(req.body) ? req.body?.waterDetected : undefined);
        const waterDetected =
          waterVal === true || waterVal === '1' || waterVal === 'true';

        // Fetch enrolled familiar faces when in unified or familiar_faces mode
        let familiarReferences: FamiliarReference[] = [];
        if (mode === 'unified' || mode === 'familiar_faces') {
          const faceRows = db
            .prepare(
              'SELECT id, name, category, relation_note, image_base64, mime_type FROM familiar_profiles ORDER BY created_at DESC LIMIT 6'
            )
            .all() as Array<Record<string, unknown>>;
          familiarReferences = faceRows.map((row) => ({
            id: String(row.id),
            name: String(row.name),
            category: row.category === 'object' ? 'object' : 'person',
            relationNote: String(row.relation_note || ''),
            imageBase64: String(row.image_base64),
            mimeType: String(row.mime_type || 'image/jpeg'),
          }));
        }

        const imageBase64 = imageBuffer.toString('base64');

        // 1) Low-Latency Vision Reasoning
        const visionStart = Date.now();
        const analysis = await analyzeVisionFrame({
          imageBase64,
          mimeType,
          mode,
          language,
          caneDistanceCm,
          groundDistanceCm,
          waterDetected,
          hazardThresholdCm: settings.hazardThresholdCm,
          familiarReferences,
        });
        const visionMs = Date.now() - visionStart;

        // 2) Direct WAV Speech Synthesis (skip if client requested ?tts=0 for instant device speech)
        const skipServerTts = req.query.tts === '0' || req.query.tts === 'false';
        const ttsStart = Date.now();
        let wavBuffer: Buffer | null = null;
        let ttsWarning: string | null = null;
        if (!skipServerTts) {
          try {
            wavBuffer = await synthesizeSpeechWav({
              text: analysis.spokenGuidance,
              language,
              voiceName: settings.ttsVoice,
              urgent: analysis.hazardLevel === 'danger',
            });
          } catch (ttsErr: unknown) {
            ttsWarning = formatReadableGeminiError(ttsErr);
            // Only fail hard for physical non-sim ESP32 hardware requesting binary WAV
            if (rawFormat === 'wav' && source === 'esp32') {
              throw ttsErr;
            }
          }
        }
        const ttsMs = skipServerTts ? 0 : Date.now() - ttsStart;

        const eventId = `evt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const latencyMs = Date.now() - startedAt;
        const audioFilename = wavBuffer ? `${eventId}.wav` : null;

        const storedImageDataUrl =
          imageBuffer.length <= 750 * 1024
            ? `data:${mimeType};base64,${imageBase64}`
            : null;

        const createdAt = new Date().toISOString();
        const detailsJson = JSON.stringify({
          detectedObjects: analysis.detectedObjects,
          ocrText: analysis.ocrText,
          currencyDetected: analysis.currencyDetected,
          matchedProfiles: analysis.matchedProfiles,
          sceneSummary: analysis.sceneSummary,
          ttsWarning,
        });

        const eventPayload = {
          id: eventId,
          source,
          mode,
          language,
          hazardLevel: analysis.hazardLevel,
          direction: analysis.direction,
          spokenText: analysis.spokenGuidance,
          details: {
            detectedObjects: analysis.detectedObjects,
            ocrText: analysis.ocrText,
            currencyDetected: analysis.currencyDetected,
            matchedProfiles: analysis.matchedProfiles,
            sceneSummary: analysis.sceneSummary,
            ttsWarning,
          },
          caneDistanceCm,
          latencyMs,
          visionMs,
          ttsMs,
          audioUrl: audioFilename ? `/api/audio/${audioFilename}` : null,
          imageDataUrl: storedImageDataUrl,
          createdAt,
        };

        const persistEvent = () => {
          try {
            if (wavBuffer && audioFilename) {
              const targetPath = resolveSafeAudioPath(audioFilename);
              if (targetPath) {
                fs.writeFileSync(targetPath, wavBuffer);
              }
            }
            db.prepare(
              `INSERT INTO vision_events
                (id, source, mode, language, hazard_level, direction, spoken_text, details_json, cane_distance_cm, latency_ms, audio_filename, image_data_url, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              eventId,
              source,
              mode,
              language,
              analysis.hazardLevel,
              analysis.direction,
              analysis.spokenGuidance,
              detailsJson,
              caneDistanceCm,
              latencyMs,
              audioFilename,
              storedImageDataUrl,
              createdAt
            );
            broadcastSse('vision_event', eventPayload);
          } catch (persistErr) {
            console.error('Background persist error:', persistErr);
          }
        };

        // Return raw binary WAV IMMEDIATELY to ESP32-S3 / Phone before writing disk/DB
        if (rawFormat === 'wav' && wavBuffer) {
          res.setHeader('Content-Type', 'audio/wav');
          res.setHeader('Content-Length', String(wavBuffer.length));
          res.setHeader('X-SMA-Event-Id', eventId);
          res.setHeader('X-SMA-Hazard', analysis.hazardLevel);
          res.setHeader('X-SMA-Direction', analysis.direction);
          res.setHeader('X-SMA-Latency-Ms', String(latencyMs));
          res.setHeader('X-SMA-Vision-Ms', String(visionMs));
          res.setHeader('X-SMA-Tts-Ms', String(ttsMs));
          res.setHeader('X-SMA-Jpeg-Bytes', String(imageBuffer.length));
          res.setHeader('X-SMA-Text', encodeURIComponent(analysis.spokenGuidance));
          res.status(200).send(wavBuffer);
          setImmediate(persistEvent);
          return;
        }

        // If browser emulator requested WAV but TTS skipped or hit free-tier quota, return JSON + fallback header
        if (rawFormat === 'wav' && !wavBuffer) {
          res.setHeader('X-SMA-Jpeg-Bytes', String(imageBuffer.length));
          res.setHeader('X-SMA-Audio-Fallback', skipServerTts ? 'device-voice' : 'quota-fallback');
          res.setHeader('X-SMA-Event-Id', eventId);
          res.setHeader('X-SMA-Hazard', analysis.hazardLevel);
          res.setHeader('X-SMA-Direction', analysis.direction);
          res.setHeader('X-SMA-Latency-Ms', String(latencyMs));
          res.setHeader('X-SMA-Vision-Ms', String(visionMs));
          res.setHeader('X-SMA-Tts-Ms', '0');
          res.setHeader('X-SMA-Text', encodeURIComponent(analysis.spokenGuidance));
          setImmediate(persistEvent);
          res.status(200).json(eventPayload);
          return;
        }

        persistEvent();
        res.status(200).json(eventPayload);
      } catch (err: unknown) {
        console.error('Vision analysis error:', err);
        const status = (err as { status?: number })?.status;
        const httpStatus =
          status && status >= 400 && status < 600 ? status : 500;
        res.status(httpStatus).json({ error: formatReadableGeminiError(err) });
      }
    }
  );

  // 5. Serve Generated WAV Audio Clips (strictly confined to AUDIO_DIR)
  app.get('/api/audio/:filename', (req, res) => {
    const safePath = resolveSafeAudioPath(req.params.filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Audio clip not found.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(safePath);
  });

  // 6. Smart Cane Telemetry Ingestion (VL53L0X Multi-ToF + ESP-NOW + GPS)
  app.post('/api/esp/telemetry', verifyEspTokenIfConfigured, (req, res) => {
    const body = req.body || {};
    const frontDistanceCm = Math.max(
      0,
      Math.min(250, Number(body.frontDistanceCm ?? body.tofFrontCm ?? body.front_cm ?? 140))
    );
    const groundDistanceCm = Math.max(
      0,
      Math.min(250, Number(body.groundDistanceCm ?? body.tofGroundCm ?? body.ground_cm ?? 92))
    );
    const sideDistanceCm = Math.max(
      0,
      Math.min(250, Number(body.sideDistanceCm ?? body.tofSideCm ?? body.side_cm ?? 165))
    );
    const espNowRaw = body.espNowConnected ?? body.esp_now ?? true;
    const espNowConnected =
      espNowRaw === true || espNowRaw === 1 || espNowRaw === '1' || espNowRaw === 'true';
    const waterDetected = Boolean(body.waterDetected ?? body.water ?? false);
    const batteryPct = Math.max(
      0,
      Math.min(100, Math.round(Number(body.batteryPct ?? body.battery ?? 85)))
    );
    const lat = Number(body.lat ?? 30.0272);
    const lng = Number(body.lng ?? 31.2089);
    const rssi = Math.max(-120, Math.min(0, Math.round(Number(body.rssi ?? -62))));

    if (
      Number.isNaN(frontDistanceCm) ||
      Number.isNaN(groundDistanceCm) ||
      Number.isNaN(sideDistanceCm) ||
      Number.isNaN(lat) ||
      Number.isNaN(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      res.status(400).json({ error: 'Invalid telemetry coordinates or ToF sensor values.' });
      return;
    }

    const createdAt = new Date().toISOString();
    const info = db
      .prepare(
        `INSERT INTO cane_telemetry
          (front_distance_cm, ground_distance_cm, side_distance_cm, esp_now_connected, water_detected, battery_pct, lat, lng, rssi, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        frontDistanceCm,
        groundDistanceCm,
        sideDistanceCm,
        espNowConnected ? 1 : 0,
        waterDetected ? 1 : 0,
        batteryPct,
        lat,
        lng,
        rssi,
        createdAt
      );

    const record = {
      id: Number(info.lastInsertRowid),
      frontDistanceCm,
      groundDistanceCm,
      sideDistanceCm,
      espNowConnected,
      waterDetected,
      batteryPct,
      lat,
      lng,
      rssi,
      createdAt,
    };

    broadcastSse('telemetry', record);
    res.status(201).json(record);
  });

  // 7. SOS Emergency Alert Endpoint
  app.post('/api/esp/sos', verifyEspTokenIfConfigured, (req, res) => {
    const body = req.body || {};
    const latest = db
      .prepare('SELECT lat, lng FROM cane_telemetry ORDER BY id DESC LIMIT 1')
      .get() as { lat: number; lng: number } | undefined;

    const fbGps = getLatestFirebaseGps();
    const fbLat = fbGps.valid && fbGps.lat !== null ? fbGps.lat : undefined;
    const fbLng = fbGps.valid && fbGps.lon !== null ? fbGps.lon : undefined;

    const lat = Number(body.lat ?? fbLat ?? latest?.lat ?? 30.0272);
    const lng = Number(body.lng ?? fbLng ?? latest?.lng ?? 31.2089);
    if (Number.isNaN(lat) || Number.isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Invalid GPS coordinates for SOS alert.' });
      return;
    }

    const id = `sos_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const note = String(body.note || '').slice(0, 240);
    const triggeredBy = String(body.triggeredBy || 'cane_button').slice(0, 60);
    const createdAt = new Date().toISOString();

    db.prepare(
      `INSERT INTO sos_alerts (id, status, lat, lng, note, triggered_by, created_at)
       VALUES (?, 'active', ?, ?, ?, ?, ?)`
    ).run(id, lat, lng, note, triggeredBy, createdAt);

    const alert = {
      id,
      status: 'active',
      lat,
      lng,
      note,
      triggeredBy,
      createdAt,
      resolvedAt: null,
    };

    broadcastSse('sos_alert', alert);
    res.status(201).json(alert);
  });

  app.patch('/api/sos/:id', (req, res) => {
    const status = String(req.body?.status || '');
    if (!['acknowledged', 'resolved'].includes(status)) {
      res.status(400).json({ error: 'Status must be acknowledged or resolved.' });
      return;
    }
    const resolvedAt = status === 'resolved' ? new Date().toISOString() : null;
    const result = db
      .prepare('UPDATE sos_alerts SET status = ?, resolved_at = ? WHERE id = ?')
      .run(status, resolvedAt, req.params.id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'SOS alert not found.' });
      return;
    }

    const updated = db
      .prepare('SELECT * FROM sos_alerts WHERE id = ?')
      .get(req.params.id) as Record<string, unknown>;
    const formatted = formatSosRow(updated);
    broadcastSse('sos_update', formatted);
    res.json(formatted);
  });

  // 8. Familiar Faces & Personal Objects Registry
  app.get('/api/faces', (_req, res) => {
    const rows = db
      .prepare(
        'SELECT id, name, category, relation_note, image_base64, mime_type, created_at FROM familiar_profiles ORDER BY created_at DESC'
      )
      .all() as Array<Record<string, unknown>>;

    res.json(
      rows.map((f) => ({
        id: String(f.id),
        name: String(f.name),
        category: String(f.category),
        relationNote: String(f.relation_note || ''),
        imageDataUrl: `data:${String(f.mime_type)};base64,${String(f.image_base64)}`,
        createdAt: String(f.created_at),
      }))
    );
  });

  app.post('/api/faces', (req, res) => {
    const { name, category, relationNote, imageBase64, mimeType } = req.body || {};
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 80) : '';
    const cleanCategory = category === 'object' ? 'object' : 'person';
    const cleanNote =
      typeof relationNote === 'string' ? relationNote.trim().slice(0, 140) : '';
    const cleanMime =
      typeof mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(mimeType)
        ? mimeType
        : 'image/jpeg';

    if (!cleanName || typeof imageBase64 !== 'string' || imageBase64.length < 32) {
      res.status(400).json({ error: 'Name and a valid reference image are required.' });
      return;
    }

    const rawBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
    const decoded = Buffer.from(rawBase64, 'base64');
    if (decoded.length > 3 * 1024 * 1024) {
      res.status(413).json({ error: 'Reference photo must be under 3 MB.' });
      return;
    }

    const id = `prof_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = new Date().toISOString();

    db.prepare(
      `INSERT INTO familiar_profiles (id, name, category, relation_note, image_base64, mime_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, cleanName, cleanCategory, cleanNote, rawBase64, cleanMime, createdAt);

    const profile = {
      id,
      name: cleanName,
      category: cleanCategory,
      relationNote: cleanNote,
      imageDataUrl: `data:${cleanMime};base64,${rawBase64}`,
      createdAt,
    };

    broadcastSse('faces_update', { action: 'added', profile });
    res.status(201).json(profile);
  });

  app.delete('/api/faces/:id', (req, res) => {
    const info = db
      .prepare('DELETE FROM familiar_profiles WHERE id = ?')
      .run(req.params.id);
    if (info.changes === 0) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }
    broadcastSse('faces_update', { action: 'deleted', id: req.params.id });
    res.json({ deleted: true, id: req.params.id });
  });

  // 9. Vision Logs Delete
  app.delete('/api/logs/:id', (req, res) => {
    const existing = db
      .prepare('SELECT audio_filename FROM vision_events WHERE id = ?')
      .get(req.params.id) as { audio_filename: string | null } | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Event not found.' });
      return;
    }

    if (existing.audio_filename) {
      const safePath = resolveSafeAudioPath(existing.audio_filename);
      if (safePath && fs.existsSync(safePath)) {
        try {
          fs.unlinkSync(safePath);
        } catch {
          // ignore cleanup failure
        }
      }
    }

    db.prepare('DELETE FROM vision_events WHERE id = ?').run(req.params.id);
    res.json({ deleted: true, id: req.params.id });
  });

  // 10. System Settings
  app.get('/api/settings', (_req, res) => {
    res.json(getSettings());
  });

  app.put('/api/settings', (req, res) => {
    const body = req.body || {};
    if (typeof body.firebaseHost === 'string' && body.firebaseHost.trim().length > 0) {
      const normalized = normalizeFirebaseHost(body.firebaseHost);
      if (!normalized) {
        res.status(400).json({
          error:
            'Invalid FIREBASE_HOST. Use e.g. my-project-default-rtdb or my-project-default-rtdb.firebaseio.com (no https://).',
        });
        return;
      }
      body.firebaseHost = normalized;
    }
    if (typeof body.firebasePath === 'string') {
      body.firebasePath = normalizeFirebasePath(body.firebasePath);
    }

    const updated = updateSettings(body);
    restartFirebaseGpsPoller();
    restartFirebaseCameraStream();
    broadcastSse('settings_update', updated);
    res.json(updated);
  });

  // 11. Firebase Realtime Database Live Smart Cane GPS Endpoints
  app.get('/api/firebase-rtdb/status', (_req, res) => {
    res.json({
      reading: getLatestFirebaseGps(),
      trail: getFirebaseGpsTrail(),
    });
  });

  app.post('/api/firebase-rtdb/sync', async (_req, res) => {
    const reading = await pollFirebaseGpsOnce();
    res.json({
      reading,
      trail: getFirebaseGpsTrail(),
    });
  });

  app.post('/api/firebase-rtdb/test', async (req, res) => {
    const body = req.body || {};
    const effective = getEffectiveFirebaseConfig();
    const rawHost =
      typeof body.firebaseHost === 'string' && body.firebaseHost.trim()
        ? body.firebaseHost.trim()
        : effective.host;
    const rawPath =
      typeof body.firebasePath === 'string' && body.firebasePath.trim()
        ? body.firebasePath.trim()
        : effective.path;
    const rawAuth =
      body.clearFirebaseAuth === true
        ? ''
        : typeof body.firebaseAuth === 'string' && body.firebaseAuth.trim().length > 0
          ? body.firebaseAuth.trim()
          : effective.auth;

    if (!rawHost) {
      res.status(400).json({
        error: 'FIREBASE_HOST is required (e.g. my-project-default-rtdb).',
      });
      return;
    }

    const result = await fetchFirebaseRtdbReading({
      host: rawHost,
      path: rawPath,
      auth: rawAuth,
    });
    res.status(result.ok ? 200 : 422).json(result);
  });

  // 12. ESP32-S3-CAM Firebase RTDB HTTPS Live Camera Frame Relay
  app.get('/api/esp/firebase-frame', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const frame = await fetchFirebaseCameraFrame();
    res.status(frame.ok ? 200 : 502).json(frame);
  });

  // Start background Firebase RTDB GPS poller (broadcasts updates via SSE)
  startFirebaseGpsPoller((reading, trail) => {
    broadcastSse('firebase_gps', { reading, trail });
  });

  // Serve Vite dev middleware or production static files
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  attachLiveVisionWebSockets(httpServer, (event) => {
    broadcastSse('vision_event', event);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SMA-Vision Central Server listening on http://0.0.0.0:${PORT}`);
    console.log(`WebSockets ready: /ws/live-vision & /ws/esp-cam`);
    console.log(`Audio cache directory: ${AUDIO_DIR}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SMA-Vision server:', err);
  process.exit(1);
});
