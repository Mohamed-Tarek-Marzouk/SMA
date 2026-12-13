import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import {
  Modality,
  type LiveServerMessage,
  type Session,
} from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  buildLiveVisionSystemInstruction,
  formatReadableGeminiError,
  getLiveGeminiClient,
  type AudioLanguage,
  type VisionMode,
} from './ai.ts';
import { db, getEffectiveDeviceToken, getSettings } from './db.ts';
import {
  isFirebaseCameraStreamConnected,
  subscribeFirebaseCameraStream,
  type FirebaseCameraFrame,
} from './firebaseRtdb.ts';

export type LiveCameraSource = 'firebase_sse' | 'esp_ws' | 'browser_cam';

export interface IncomingCameraFrame {
  source: LiveCameraSource;
  imageBase64: string;
  bytes: number;
  seq: number;
  receivedAt: number;
}

interface EspWsClientMeta {
  ws: WebSocket;
  wantsAudio: boolean;
  connectedAt: number;
  lastFrameAt: number;
  framesReceived: number;
}

type EspFrameListener = (frame: IncomingCameraFrame) => void;

const MAX_WS_JPEG_BYTES = 1024 * 1024; // 1 MB safety cap for binary frames
const LIVE_VIDEO_MIN_INTERVAL_MS = 980; // Max ~1 FPS into Gemini Live API

const espWsClients = new Set<EspWsClientMeta>();
const espFrameListeners = new Set<EspFrameListener>();
let latestEspWsFrame: IncomingCameraFrame | null = null;
let espWsSeqCounter = 0;

function timingSafeEqualsStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyWsDeviceToken(req: IncomingMessage): boolean {
  const required = getEffectiveDeviceToken();
  if (!required) return true;

  try {
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const queryToken = (parsedUrl.searchParams.get('token') || '').trim();
    const headerToken = String(req.headers['x-device-token'] || '').trim();
    const provided = headerToken || queryToken;
    if (!provided) return false;
    return timingSafeEqualsStr(provided, required);
  } catch {
    return false;
  }
}

function safeSendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore closed socket race
    }
  }
}

export function getLiveTransportStatus() {
  return {
    espWsConnected: espWsClients.size > 0,
    espWsClientCount: espWsClients.size,
    espWsLastFrameAt: latestEspWsFrame?.receivedAt ?? null,
    espWsLastSeq: latestEspWsFrame?.seq ?? 0,
    espWsLastBytes: latestEspWsFrame?.bytes ?? 0,
    firebaseSseConnected: isFirebaseCameraStreamConnected(),
  };
}

function broadcastEspAudioChunkToHardware(pcm24kBase64: string): void {
  if (espWsClients.size === 0) return;
  let pcmBuf: Buffer | null = null;
  for (const client of espWsClients) {
    if (client.wantsAudio && client.ws.readyState === WebSocket.OPEN) {
      if (!pcmBuf) {
        pcmBuf = Buffer.from(pcm24kBase64, 'base64');
      }
      try {
        client.ws.send(pcmBuf, { binary: true });
      } catch {
        // ignore write failure
      }
    }
  }
}

function broadcastEspConnectionState(): void {
  const statusPayload = {
    type: 'transport_status',
    ...getLiveTransportStatus(),
  };
  for (const ws of activeLiveVisionClients) {
    safeSendJson(ws, statusPayload);
  }
}

const activeLiveVisionClients = new Set<WebSocket>();

export function attachLiveVisionWebSockets(
  httpServer: HttpServer,
  onVisionEventLogged?: (event: Record<string, unknown>) => void
): void {
  const espCamWss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_JPEG_BYTES + 65536,
  });

  const liveClientWss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  // Only upgrade our two dedicated paths; leave Vite / platform upgrades untouched
  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      return;
    }

    if (pathname === '/ws/esp-cam') {
      if (!verifyWsDeviceToken(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      espCamWss.handleUpgrade(req, socket, head, (ws) => {
        espCamWss.emit('connection', ws, req);
      });
      return;
    }

    if (pathname === '/ws/live-vision') {
      liveClientWss.handleUpgrade(req, socket, head, (ws) => {
        liveClientWss.emit('connection', ws, req);
      });
    }
  });

  // ==========================================================================
  // 1. Direct Binary ESP32-S3-CAM WebSocket Ingestion (/ws/esp-cam)
  //    Receives raw HVGA JPEG bytes (<15ms LAN hop), optional 24kHz PCM return
  // ==========================================================================
  espCamWss.on('connection', (ws, req) => {
    let wantsAudio = false;
    let sendAck = true;
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      wantsAudio = parsed.searchParams.get('audio') === '1';
      sendAck = parsed.searchParams.get('ack') !== '0';
    } catch {
      // defaults
    }

    const meta: EspWsClientMeta = {
      ws,
      wantsAudio,
      connectedAt: Date.now(),
      lastFrameAt: 0,
      framesReceived: 0,
    };
    espWsClients.add(meta);
    broadcastEspConnectionState();

    safeSendJson(ws, {
      type: 'connected',
      service: 'SMA-Vision ESP32-S3 Direct WS',
      audioReturn: wantsAudio,
    });

    ws.on('message', (data, isBinary) => {
      try {
        let jpegBuf: Buffer | null = null;
        if (isBinary) {
          jpegBuf = Buffer.isBuffer(data)
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.from(data);
        } else {
          const text = data.toString('utf8').trim();
          if (text === 'ping') {
            ws.send('pong');
            return;
          }
          const json = JSON.parse(text) as { imageBase64?: string };
          if (typeof json.imageBase64 === 'string' && json.imageBase64.length > 32) {
            const cleanB64 = json.imageBase64.replace(/^data:image\/\w+;base64,/, '');
            jpegBuf = Buffer.from(cleanB64, 'base64');
          }
        }

        if (
          !jpegBuf ||
          jpegBuf.length < 32 ||
          jpegBuf.length > MAX_WS_JPEG_BYTES ||
          jpegBuf[0] !== 0xff ||
          jpegBuf[1] !== 0xd8
        ) {
          return;
        }

        espWsSeqCounter += 1;
        const now = Date.now();
        meta.lastFrameAt = now;
        meta.framesReceived += 1;

        const frame: IncomingCameraFrame = {
          source: 'esp_ws',
          imageBase64: jpegBuf.toString('base64'),
          bytes: jpegBuf.length,
          seq: espWsSeqCounter,
          receivedAt: now,
        };
        latestEspWsFrame = frame;

        for (const listener of espFrameListeners) {
          try {
            listener(frame);
          } catch {
            // isolate listener error
          }
        }

        if (sendAck) {
          safeSendJson(ws, { ok: true, seq: frame.seq, bytes: frame.bytes });
        }
      } catch {
        // ignore malformed packet
      }
    });

    ws.on('close', () => {
      espWsClients.delete(meta);
      broadcastEspConnectionState();
    });

    ws.on('error', () => {
      espWsClients.delete(meta);
      broadcastEspConnectionState();
    });
  });

  // ==========================================================================
  // 2. Browser Live Vision & Voice Bridge (/ws/live-vision)
  //    Bridges Firebase SSE / ESP32 WS / Browser Cam <-> Gemini Live (v1beta)
  // ==========================================================================
  liveClientWss.on('connection', (clientWs) => {
    activeLiveVisionClients.add(clientWs);

    const defaults = getSettings();
    let cameraSource: LiveCameraSource = 'firebase_sse';
    let mode: VisionMode = defaults.defaultMode;
    let language: AudioLanguage = defaults.audioLanguage;
    let voiceName: string = defaults.ttsVoice || 'Zephyr';
    let proactive = true;

    let caneFrontCm: number | null = null;
    let caneGroundCm: number | null = null;
    let waterDetected = false;

    let liveSession: Session | null = null;
    let liveConnecting = false;
    let liveActive = false;

    let lastVideoSentToAiAt = 0;
    let latestFrame: IncomingCameraFrame | null = null;
    let lastTriggerAtMs = 0;
    let measuredTurnLatencyMs: number | null = null;
    let turnTranscriptBuffer = '';
    let turnHasAudio = false;

    let unsubFirebase: (() => void) | null = null;
    let unsubEspWs: (() => void) | null = null;

    const sendFrameToAiIfReady = (frame: IncomingCameraFrame, force = false) => {
      latestFrame = frame;
      if (!liveSession || !liveActive) return;

      const now = Date.now();
      if (!force && now - lastVideoSentToAiAt < LIVE_VIDEO_MIN_INTERVAL_MS) {
        return;
      }
      lastVideoSentToAiAt = now;

      try {
        liveSession.sendRealtimeInput({
          video: {
            data: frame.imageBase64,
            mimeType: 'image/jpeg',
          },
        });
        // If no prompt trigger is already pending, stamp frame arrival as trigger baseline
        if (lastTriggerAtMs === 0) {
          lastTriggerAtMs = now;
        }
      } catch {
        // ignore send errors on closing session
      }
    };

    const forwardIncomingFrame = (frame: IncomingCameraFrame) => {
      latestFrame = frame;
      // Forward frame instantaneously to browser viewfinder preview (0ms polling!)
      if (frame.source !== 'browser_cam') {
        safeSendJson(clientWs, {
          type: 'camera_frame',
          source: frame.source,
          imageBase64: frame.imageBase64,
          bytes: frame.bytes,
          seq: frame.seq,
          receivedAt: frame.receivedAt,
        });
      }
      sendFrameToAiIfReady(frame, false);
    };

    const rebindCameraSource = (nextSource: LiveCameraSource) => {
      cameraSource = nextSource;

      if (unsubFirebase) {
        unsubFirebase();
        unsubFirebase = null;
      }
      if (unsubEspWs) {
        unsubEspWs();
        unsubEspWs = null;
      }

      if (nextSource === 'firebase_sse') {
        unsubFirebase = subscribeFirebaseCameraStream((fbFrame: FirebaseCameraFrame) => {
          if (!fbFrame.ok || fbFrame.empty || !fbFrame.imageBase64) return;
          forwardIncomingFrame({
            source: 'firebase_sse',
            imageBase64: fbFrame.imageBase64,
            bytes: fbFrame.bytes,
            seq: fbFrame.seq,
            receivedAt: Date.now(),
          });
        });
      } else if (nextSource === 'esp_ws') {
        const listener: EspFrameListener = (frame) => {
          forwardIncomingFrame(frame);
        };
        espFrameListeners.add(listener);
        unsubEspWs = () => {
          espFrameListeners.delete(listener);
        };
        if (latestEspWsFrame && Date.now() - latestEspWsFrame.receivedAt < 15000) {
          forwardIncomingFrame(latestEspWsFrame);
        }
      }

      safeSendJson(clientWs, {
        type: 'transport_status',
        activeSource: cameraSource,
        ...getLiveTransportStatus(),
      });
    };

    const closeLiveSession = () => {
      liveActive = false;
      liveConnecting = false;
      if (liveSession) {
        const toClose = liveSession;
        liveSession = null;
        try {
          toClose.close();
        } catch {
          // ignore close errors
        }
      }
      safeSendJson(clientWs, { type: 'live_status', status: 'idle' });
    };

    const persistLiveTurnToDb = (spokenText: string, latencyMs: number) => {
      const clean = spokenText.trim();
      if (!clean || clean.length < 2) return;
      try {
        const eventId = `live_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const createdAt = new Date().toISOString();
        const sourceTag = cameraSource === 'browser_cam' ? 'web' : 'esp32';
        const hazardLevel =
          /توقف|خطر|احذر|سلالم|سلم|سيارة|حفرة|stop|danger|stairs|careful/i.test(clean)
            ? 'danger'
            : /انتبه|عائق|يمين|يسار|قريب|caution|obstacle|left|right/i.test(clean)
              ? 'caution'
              : 'safe';
        const direction =
          /توقف|stop/i.test(clean)
            ? 'stop'
            : /يسار|شمال|left/i.test(clean)
              ? 'left'
              : /يمين|right/i.test(clean)
                ? 'right'
                : hazardLevel === 'caution'
                  ? 'caution'
                  : 'clear';
        const thumbDataUrl =
          latestFrame && latestFrame.bytes <= 250 * 1024
            ? `data:image/jpeg;base64,${latestFrame.imageBase64}`
            : null;

        const detailsObj = {
          detectedObjects: [],
          ocrText: '',
          currencyDetected: '',
          matchedProfiles: [],
          sceneSummary: clean,
          liveStream: true,
        };

        db.prepare(
          `INSERT INTO vision_events
            (id, source, mode, language, hazard_level, direction, spoken_text, details_json, cane_distance_cm, latency_ms, audio_filename, image_data_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          eventId,
          sourceTag,
          mode,
          language,
          hazardLevel,
          direction,
          clean,
          JSON.stringify(detailsObj),
          caneFrontCm,
          latencyMs,
          null,
          thumbDataUrl,
          createdAt
        );

        if (onVisionEventLogged) {
          onVisionEventLogged({
            id: eventId,
            source: sourceTag,
            mode,
            language,
            hazardLevel,
            direction,
            spokenText: clean,
            details: detailsObj,
            caneDistanceCm: caneFrontCm,
            latencyMs,
            audioUrl: null,
            imageDataUrl: thumbDataUrl,
            createdAt,
          });
        }
      } catch (err) {
        console.error('Failed to persist live vision turn:', err);
      }
    };

    const startLiveSession = async () => {
      if (liveConnecting || liveActive) return;
      liveConnecting = true;
      safeSendJson(clientWs, { type: 'live_status', status: 'connecting' });

      try {
        const liveAi = getLiveGeminiClient();
        const systemInstruction = buildLiveVisionSystemInstruction({
          mode,
          language,
          caneFrontCm,
          caneGroundCm,
          waterDetected,
        });

        const session = await liveAi.live.connect({
          model: 'gemini-4-live',
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName,
                },
              },
            },
            outputAudioTranscription: {},
            inputAudioTranscription: {},
            ...(proactive
              ? {
                  proactivity: {
                    proactiveAudio: true,
                    proactiveVideo: true,
                  },
                }
              : {}),
            systemInstruction,
          },
          callbacks: {
            onopen: () => {
              liveActive = true;
              liveConnecting = false;
              safeSendJson(clientWs, {
                type: 'live_status',
                status: 'live',
                model: 'gemini-4-live',
                proactive,
                voiceName,
                mode,
                language,
              });
            },
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (!content) return;

              if (content.interrupted) {
                turnTranscriptBuffer = '';
                turnHasAudio = false;
                measuredTurnLatencyMs = null;
                lastTriggerAtMs = 0;
                safeSendJson(clientWs, { type: 'interrupted' });
                return;
              }

              if (content.inputTranscription?.text) {
                safeSendJson(clientWs, {
                  type: 'input_transcript',
                  text: content.inputTranscription.text,
                });
              }

              if (content.outputTranscription?.text) {
                turnTranscriptBuffer += content.outputTranscription.text;
                safeSendJson(clientWs, {
                  type: 'output_transcript',
                  text: content.outputTranscription.text,
                  fullText: turnTranscriptBuffer.trim(),
                });
              }

              for (const part of content.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  if (!turnHasAudio) {
                    turnHasAudio = true;
                    measuredTurnLatencyMs =
                      lastTriggerAtMs > 0
                        ? Math.max(80, Date.now() - lastTriggerAtMs)
                        : null;
                  }
                  safeSendJson(clientWs, {
                    type: 'audio',
                    data: part.inlineData.data,
                    latencyMs: measuredTurnLatencyMs,
                  });
                  broadcastEspAudioChunkToHardware(part.inlineData.data);
                }
              }

              if (content.turnComplete) {
                const finalLatency = measuredTurnLatencyMs ?? 900;
                const finalText = turnTranscriptBuffer.trim();
                safeSendJson(clientWs, {
                  type: 'turn_complete',
                  text: finalText,
                  latencyMs: finalLatency,
                });
                if (finalText) {
                  setImmediate(() => persistLiveTurnToDb(finalText, finalLatency));
                }
                turnTranscriptBuffer = '';
                turnHasAudio = false;
                measuredTurnLatencyMs = null;
                lastTriggerAtMs = 0;
              }
            },
            onerror: (errEvent) => {
              const msg =
                errEvent && typeof errEvent === 'object' && 'message' in errEvent
                  ? String((errEvent as { message?: unknown }).message)
                  : 'Gemini Live connection error';
              safeSendJson(clientWs, {
                type: 'error',
                message: formatReadableGeminiError(msg),
              });
            },
            onclose: () => {
              liveActive = false;
              liveConnecting = false;
              liveSession = null;
              safeSendJson(clientWs, { type: 'live_status', status: 'idle' });
            },
          },
        });

        liveSession = session;
        liveActive = true;
        liveConnecting = false;

        // Immediately seed the model with the freshest camera frame if available
        if (latestFrame && Date.now() - latestFrame.receivedAt < 12000) {
          sendFrameToAiIfReady(latestFrame, true);
        }
      } catch (err: unknown) {
        liveActive = false;
        liveConnecting = false;
        liveSession = null;
        safeSendJson(clientWs, {
          type: 'error',
          message: formatReadableGeminiError(err),
        });
        safeSendJson(clientWs, { type: 'live_status', status: 'error' });
      }
    };

    // Initial handshake status
    safeSendJson(clientWs, {
      type: 'transport_status',
      activeSource: cameraSource,
      ...getLiveTransportStatus(),
    });

    clientWs.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const msgType = String(msg.type || '');

        if (msgType === 'set_source') {
          const next = String(msg.source || 'firebase_sse');
          if (next === 'firebase_sse' || next === 'esp_ws' || next === 'browser_cam') {
            rebindCameraSource(next);
          }
          return;
        }

        if (msgType === 'start_live') {
          if (
            msg.source === 'firebase_sse' ||
            msg.source === 'esp_ws' ||
            msg.source === 'browser_cam'
          ) {
            rebindCameraSource(msg.source);
          }
          if (
            msg.mode === 'unified' ||
            msg.mode === 'obstacle' ||
            msg.mode === 'ocr_currency' ||
            msg.mode === 'scene' ||
            msg.mode === 'familiar_faces'
          ) {
            mode = msg.mode;
          }
          if (msg.language === 'ar' || msg.language === 'en') {
            language = msg.language;
          }
          if (typeof msg.voiceName === 'string' && msg.voiceName.trim()) {
            voiceName = msg.voiceName.trim();
          }
          if (typeof msg.proactive === 'boolean') {
            proactive = msg.proactive;
          }
          void startLiveSession();
          return;
        }

        if (msgType === 'stop_live') {
          closeLiveSession();
          return;
        }

        if (msgType === 'update_mode') {
          if (
            msg.mode === 'unified' ||
            msg.mode === 'obstacle' ||
            msg.mode === 'ocr_currency' ||
            msg.mode === 'scene' ||
            msg.mode === 'familiar_faces'
          ) {
            mode = msg.mode;
          }
          if (msg.language === 'ar' || msg.language === 'en') {
            language = msg.language;
          }
          if (liveSession && liveActive) {
            const nextInstruction = buildLiveVisionSystemInstruction({
              mode,
              language,
              caneFrontCm,
              caneGroundCm,
              waterDetected,
            });
            try {
              liveSession.sendContextUpdate({ systemInstruction: nextInstruction });
            } catch {
              // ignore update failure
            }
          }
          return;
        }

        if (msgType === 'video' && typeof msg.data === 'string') {
          const cleanB64 = msg.data.replace(/^data:image\/\w+;base64,/, '');
          const frame: IncomingCameraFrame = {
            source: 'browser_cam',
            imageBase64: cleanB64,
            bytes: Number(msg.bytes) || Math.round((cleanB64.length * 3) / 4),
            seq: Number(msg.seq) || Date.now(),
            receivedAt: Date.now(),
          };
          sendFrameToAiIfReady(frame, false);
          return;
        }

        if (msgType === 'audio' && typeof msg.data === 'string' && liveSession && liveActive) {
          lastTriggerAtMs = Date.now();
          try {
            liveSession.sendRealtimeInput({
              audio: {
                data: msg.data,
                mimeType: 'audio/pcm;rate=16000',
              },
            });
          } catch {
            // ignore audio send failure
          }
          return;
        }

        if (msgType === 'prompt' && typeof msg.text === 'string' && liveSession && liveActive) {
          const promptText = msg.text.trim().slice(0, 240);
          if (!promptText) return;
          // Push freshest camera frame right before the prompt so Gemini sees the exact scene
          if (latestFrame && Date.now() - lastVideoSentToAiAt >= 300) {
            sendFrameToAiIfReady(latestFrame, true);
          }
          lastTriggerAtMs = Date.now();
          turnTranscriptBuffer = '';
          turnHasAudio = false;
          try {
            liveSession.sendRealtimeInput({ text: promptText });
          } catch {
            // ignore prompt send failure
          }
          return;
        }

        if (msgType === 'cane_context') {
          caneFrontCm =
            typeof msg.frontCm === 'number' && Number.isFinite(msg.frontCm)
              ? msg.frontCm
              : null;
          caneGroundCm =
            typeof msg.groundCm === 'number' && Number.isFinite(msg.groundCm)
              ? msg.groundCm
              : null;
          waterDetected = Boolean(msg.waterDetected);
          if (liveSession && liveActive) {
            try {
              liveSession.sendContextUpdate({
                systemInstruction: buildLiveVisionSystemInstruction({
                  mode,
                  language,
                  caneFrontCm,
                  caneGroundCm,
                  waterDetected,
                }),
              });
            } catch {
              // ignore
            }
          }
        }
      } catch {
        // ignore invalid client JSON
      }
    });

    clientWs.on('close', () => {
      activeLiveVisionClients.delete(clientWs);
      if (unsubFirebase) unsubFirebase();
      if (unsubEspWs) unsubEspWs();
      closeLiveSession();
    });

    clientWs.on('error', () => {
      activeLiveVisionClients.delete(clientWs);
      if (unsubFirebase) unsubFirebase();
      if (unsubEspWs) unsubEspWs();
      closeLiveSession();
    });
  });
}
