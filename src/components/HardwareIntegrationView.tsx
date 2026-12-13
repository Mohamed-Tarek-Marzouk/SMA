import React, { useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Save,
  Server,
  Terminal,
} from 'lucide-react';
import { getModeLabel, translations } from '../i18n';
import type {
  AudioLanguage,
  SystemSettings,
  UILanguage,
  VisionMode,
} from '../types';

interface HardwareIntegrationViewProps {
  uiLang: UILanguage;
  settings: SystemSettings;
  onSettingsUpdated: (settings: SystemSettings) => void;
}

export default function HardwareIntegrationView({
  uiLang,
  settings,
  onSettingsUpdated,
}: HardwareIntegrationViewProps) {
  const t = translations[uiLang].hardware;

  const [defaultMode, setDefaultMode] = useState<VisionMode>(settings.defaultMode);
  const [audioLanguage, setAudioLanguage] = useState<AudioLanguage>(
    settings.audioLanguage
  );
  const [ttsVoice, setTtsVoice] = useState(settings.ttsVoice);
  const [hazardThresholdCm, setHazardThresholdCm] = useState(
    settings.hazardThresholdCm
  );
  const [deviceToken, setDeviceToken] = useState(settings.deviceTokenValue || '');

  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [healthResult, setHealthResult] = useState<string | null>(null);
  const [testingHealth, setTestingHealth] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [firmwareTab, setFirmwareTab] = useState<
    'glasses_live_hvga' | 'glasses_n16r8' | 'cane_dualcore' | 'pinout_guide'
  >('glasses_live_hvga');

  const serverOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-vps-domain.com';

  const fbHostForSketch = settings.firebaseHost || 'my-project-default-rtdb';
  const fbPathForSketch = settings.firebasePath || '/smart_cane/location';
  const fbAuthForSketch = settings.firebaseAuthConfigured
    ? '<YOUR_FIREBASE_AUTH_TOKEN>'
    : '';

  const tokenPlaceholder = settings.deviceTokenConfigured
    ? settings.deviceTokenSource === 'env'
      ? '<YOUR_ENV_ESP_DEVICE_TOKEN>'
      : deviceToken || '<YOUR_DEVICE_TOKEN>'
    : '';

  const glassesLiveHvgaCode = `/*
 * ============================================================================
 * SMA-Vision Ultra-Fast Live Stream — ESP32-S3-CAM N16R8 (OV3660)
 * Target Latency: 1–2s End-to-End with Gemini Live Arabic Audio
 * Resolution: HVGA 480x320 · Quality: 12 (~12–22 KB JPEG) · 8MB OPI PSRAM
 *
 * Dual Transport Mode (change TRANSPORT_MODE below):
 *   1 = Firebase HTTPS Keep-Alive (Recommended for AI Studio Preview — 0ms server SSE push)
 *   2 = Direct Binary WebSocket (/ws/esp-cam) for Local PC / Public VPS (<15ms LAN hop)
 *       (Requires Arduino library: "WebSockets" by Markus Sattler)
 *
 * Arduino IDE Settings (CRITICAL for N16R8):
 *   Board:            ESP32S3 Dev Module
 *   Flash Size:       16MB (128Mb)
 *   PSRAM:            OPI PSRAM  <-- Mandatory
 *   USB CDC On Boot:  Enabled
 * ============================================================================
 */

#define TRANSPORT_MODE 1  // 1 = Firebase HTTPS Keep-Alive | 2 = Direct Binary WebSocket

#include "esp_camera.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <mbedtls/base64.h>
#if TRANSPORT_MODE == 2
  #include <WebSocketsClient.h>
#endif

// ================= 1) Wi-Fi (2.4 GHz) =================
const char* WIFI_SSID     = "YOUR_2_4GHZ_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";

// ================= 2) Firebase RTDB (Mode 1) =================
const char* FIREBASE_HOST = "${fbHostForSketch}";
const char* FIREBASE_AUTH = "${fbAuthForSketch}"; // Leave "" if RTDB rules are open

// ================= 3) Direct WebSocket Server (Mode 2: Local PC / VPS) =================
const char* WS_HOST       = "192.168.100.10";     // Replace with your PC/VPS IP or domain
const uint16_t WS_PORT    = 3000;
const bool WS_USE_SSL     = false;                // true for wss:// on HTTPS VPS
const char* DEVICE_TOKEN  = "${tokenPlaceholder}";

// ================= 4) Frame Rate & HVGA Quality =================
#define CAM_FRAME_SIZE    FRAMESIZE_HVGA          // 480x320 — optimal clarity + 5x faster upload
#define CAM_JPEG_QUALITY  12                      // Crisp text/obstacles (~14–22 KB per frame)
const unsigned long FRAME_INTERVAL_MS = 950;      // Matches Gemini Live optimal ~1 FPS rate

// ================= 5) ESP32-S3-CAM N16R8 Pinout =================
#define PWDN_GPIO_NUM     -1
#define RESET_GPIO_NUM    -1
#define XCLK_GPIO_NUM     15
#define SIOD_GPIO_NUM      4
#define SIOC_GPIO_NUM      5
#define Y9_GPIO_NUM       16
#define Y8_GPIO_NUM       17
#define Y7_GPIO_NUM       18
#define Y6_GPIO_NUM       12
#define Y5_GPIO_NUM       10
#define Y4_GPIO_NUM        8
#define Y3_GPIO_NUM        9
#define Y2_GPIO_NUM       11
#define VSYNC_GPIO_NUM     6
#define HREF_GPIO_NUM      7
#define PCLK_GPIO_NUM     13

// Reusable buffers in 8MB OPI PSRAM (zero heap fragmentation)
static const size_t MAX_B64_BUF = 96 * 1024;
char* b64Buf = nullptr;
uint32_t frameSeq = 0;
unsigned long lastSentMs = 0;

#if TRANSPORT_MODE == 1
WiFiClientSecure fbSecureClient;
HTTPClient fbHttp;
bool fbHttpReady = false;
String fbUrl;
#else
WebSocketsClient webSocket;
volatile bool wsConnected = false;
void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  if (type == WStype_CONNECTED) {
    wsConnected = true;
    Serial.println("[WS] Connected directly to /ws/esp-cam!");
  } else if (type == WStype_DISCONNECTED) {
    wsConnected = false;
    Serial.println("[WS] Disconnected, retrying...");
  }
}
#endif

bool initCameraOV3660() {
  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;   config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;   config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;   config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;   config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;

  if (psramFound()) {
    config.frame_size   = CAM_FRAME_SIZE;
    config.jpeg_quality = CAM_JPEG_QUALITY;
    config.fb_count     = 2;
    config.grab_mode    = CAMERA_GRAB_LATEST; // Always grab newest frame
    config.fb_location  = CAMERA_FB_IN_PSRAM;
  } else {
    Serial.println("[WARN] PSRAM OFF! Enable OPI PSRAM in Tools.");
    config.frame_size   = FRAMESIZE_QVGA;
    config.jpeg_quality = 16;
    config.fb_count     = 1;
    config.grab_mode    = CAMERA_GRAB_WHEN_EMPTY;
    config.fb_location  = CAMERA_FB_IN_DRAM;
  }

  if (esp_camera_init(&config) != ESP_OK) {
    Serial.println("[CAM] Init failed!");
    return false;
  }

  sensor_t* s = esp_camera_sensor_get();
  if (s && s->id.PID == OV3660_PID) {
    s->set_vflip(s, 1);
    s->set_hmirror(s, 0);
    s->set_brightness(s, 1);
    s->set_contrast(s, 1);
    s->set_saturation(s, 0);
    if (s->set_sharpness) s->set_sharpness(s, 1);
    s->set_whitebal(s, 1);
    s->set_awb_gain(s, 1);
    s->set_exposure_ctrl(s, 1);
    s->set_aec2(s, 1);
    s->set_gain_ctrl(s, 1);
    s->set_bpc(s, 1);
    s->set_wpc(s, 1);
    s->set_lenc(s, 1);
  }
  return true;
}

#if TRANSPORT_MODE == 1
void pushFrameFirebaseKeepAlive(camera_fb_t* fb) {
  if (!b64Buf) return;
  size_t b64Len = 0;
  int encRes = mbedtls_base64_encode((unsigned char*)b64Buf, MAX_B64_BUF - 1, &b64Len, fb->buf, fb->len);
  if (encRes != 0) return;
  b64Buf[b64Len] = '\\0';

  frameSeq++;
  String payload;
  payload.reserve(b64Len + 96);
  payload += "{\\"seq\\":";
  payload += String(frameSeq);
  payload += ",\\"ts\\":{\\".sv\\":\\"timestamp\\"},\\"imageBase64\\":\\"";
  payload += b64Buf;
  payload += "\\"}";

  if (!fbHttpReady) {
    fbSecureClient.setInsecure();
    fbSecureClient.setNoDelay(true); // Disable Nagle for lowest latency
    fbHttp.setReuse(true);           // Persistent HTTPS Keep-Alive (saves ~500ms TLS per frame!)
    fbHttp.setTimeout(3500);
    fbHttpReady = fbHttp.begin(fbSecureClient, fbUrl);
  }

  if (fbHttpReady) {
    fbHttp.addHeader("Content-Type", "application/json");
    unsigned long t0 = millis();
    int code = fbHttp.PUT(payload);
    unsigned long dt = millis() - t0;
    if (code == 200) {
      Serial.printf("[FB-SSE] #%u | %.1f KB | %lu ms\\n", frameSeq, fb->len / 1024.0f, dt);
    } else {
      Serial.printf("[FB-SSE] HTTP %d -> reconnecting TLS\\n", code);
      fbHttp.end();
      fbHttpReady = false;
    }
  }
}
#endif

void setup() {
  Serial.begin(115200);
  Serial.println("\\nStarting SMA-Vision Ultra-Fast HVGA Stream...");

  if (!initCameraOV3660()) return;
  b64Buf = (char*)(psramFound() ? ps_malloc(MAX_B64_BUF) : malloc(MAX_B64_BUF));

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false); // Critical for low ping
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.print("Connecting Wi-Fi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.printf("\\nWi-Fi Ready! IP: %s\\n", WiFi.localIP().toString().c_str());

#if TRANSPORT_MODE == 1
  String host = String(FIREBASE_HOST);
  if (host.indexOf('.') < 0) host += ".firebaseio.com";
  fbUrl = "https://" + host + "/smart_glasses/frame.json";
  if (strlen(FIREBASE_AUTH) > 0) fbUrl += "?auth=" + String(FIREBASE_AUTH);
  Serial.println("[MODE 1] Firebase HTTPS Keep-Alive Active");
#else
  String wsPath = "/ws/esp-cam?ack=0";
  if (strlen(DEVICE_TOKEN) > 0) wsPath += "&token=" + String(DEVICE_TOKEN);
  if (WS_USE_SSL) {
    webSocket.beginSSL(WS_HOST, WS_PORT, wsPath.c_str());
  } else {
    webSocket.begin(WS_HOST, WS_PORT, wsPath.c_str());
  }
  webSocket.onEvent(onWsEvent);
  webSocket.setReconnectInterval(1500);
  Serial.println("[MODE 2] Direct Binary WebSocket Active");
#endif
}

void loop() {
#if TRANSPORT_MODE == 2
  webSocket.loop();
#endif

  if (WiFi.status() != WL_CONNECTED) {
    delay(200);
    return;
  }

  unsigned long now = millis();
  if (now - lastSentMs < FRAME_INTERVAL_MS) {
    delay(5);
    return;
  }
  lastSentMs = now;

  camera_fb_t* fb = esp_camera_fb_get();
  if (!fb) return;

#if TRANSPORT_MODE == 1
  pushFrameFirebaseKeepAlive(fb);
#else
  if (wsConnected) {
    unsigned long t0 = millis();
    webSocket.sendBIN(fb->buf, fb->len); // Raw binary JPEG (<15ms on LAN!)
    frameSeq++;
    Serial.printf("[WS-BIN] #%u | %.1f KB | %lu ms\\n", frameSeq, fb->len / 1024.0f, millis() - t0);
  }
#endif

  esp_camera_fb_return(fb);
}`;

  const glassesN16R8Code = `/*
 * ============================================================================
 * SMA-Vision AI Glasses — Single-Board ESP32-S3-CAM N16R8 (OV3660)
 * Flash: 16MB | PSRAM: 8MB OPI PSRAM | Audio: MAX98357A (I2S) | Link: ESP-NOW
 *
 * Arduino IDE Settings (CRITICAL for N16R8):
 *   Board:            ESP32S3 Dev Module
 *   Flash Size:       16MB (128Mb)
 *   Partition Scheme: 16M Flash (3MB APP / 9.9MB FATFS)
 *   PSRAM:            OPI PSRAM  <-- MUST be OPI (GPIOs 33-37 reserved!)
 *   USB CDC On Boot:  Enabled
 * ============================================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <HTTPClient.h>
#include <driver/i2s.h>
#include <math.h>
#include "esp_camera.h"

// 1) Shared 2.4 GHz Wi-Fi (same hotspot/router as Smart Cane for ESP-NOW channel lock)
const char* WIFI_SSID     = "YOUR_2_4GHZ_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const uint8_t FALLBACK_ESPNOW_CHANNEL = 1; // Used when 100% offline (no Wi-Fi)

// 2) SMA-Vision Central AI Server
const char* SERVER_BASE   = "${serverOrigin}";
const char* DEVICE_TOKEN  = "${tokenPlaceholder}";

// 3) Built-in OV3660 Camera Pinout for ESP32-S3-CAM N16R8 (WROOM-1)
#define PWDN_GPIO_NUM   -1
#define RESET_GPIO_NUM  -1
#define XCLK_GPIO_NUM   15
#define SIOD_GPIO_NUM    4
#define SIOC_GPIO_NUM    5
#define Y9_GPIO_NUM     16
#define Y8_GPIO_NUM     17
#define Y7_GPIO_NUM     18
#define Y6_GPIO_NUM     12
#define Y5_GPIO_NUM     10
#define Y4_GPIO_NUM      8
#define Y3_GPIO_NUM      9
#define Y2_GPIO_NUM     11
#define VSYNC_GPIO_NUM   6
#define HREF_GPIO_NUM    7
#define PCLK_GPIO_NUM   13

// 4) Safe Free GPIOs for MAX98357A I2S Amp (NEVER use GPIO 33-37 OPI PSRAM!)
#define I2S_BCLK_PIN    41
#define I2S_LRC_PIN     42
#define I2S_DOUT_PIN     2
#define CAPTURE_BTN_PIN  0   // Built-in BOOT button (or external button on GPIO 1)

// 5) Compact 16-byte ESP-NOW Hazard Packet from Smart Cane
typedef struct __attribute__((packed)) {
  uint16_t frontMm;
  uint16_t groundMm;
  uint16_t sideMm;
  uint8_t  hazardCode;   // 0=safe, 1=front obstacle, 2=drop-off/stairs, 3=side, 4=SOS
  uint8_t  batteryPct;
  uint8_t  wifiChannel;
  uint8_t  reserved[7];
} CaneHazardPacket;

volatile bool isAudioPlaying = false;
volatile uint8_t pendingLocalHazard = 0;
volatile uint16_t latestCaneFrontMm = 2000;
unsigned long lastLocalBeepMs = 0;

// 8MB OPI PSRAM buffer for smooth jitter-free 24kHz WAV playback (~320KB max clip)
static const size_t MAX_WAV_PSRAM_BYTES = 320 * 1024;
uint8_t* wavPsramBuffer = nullptr;

void setupI2S() {
  i2s_config_t i2s_cfg = {
    .mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_TX),
    .sample_rate = 24000, // Matches Gemini WAV output
    .bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT,
    .channel_format = I2S_CHANNEL_FMT_ONLY_LEFT,
    .communication_format = I2S_COMM_FORMAT_STAND_I2S,
    .intr_alloc_flags = ESP_INTR_FLAG_LEVEL1,
    .dma_buf_count = 8,
    .dma_buf_len = 512,
    .use_apll = false
  };
  i2s_pin_config_t pin_cfg = {
    .bck_io_num = I2S_BCLK_PIN,
    .ws_io_num = I2S_LRC_PIN,
    .data_out_num = I2S_DOUT_PIN,
    .data_in_num = I2S_PIN_NO_CHANGE
  };
  i2s_driver_install(I2S_NUM_0, &i2s_cfg, 0, NULL);
  i2s_set_pin(I2S_NUM_0, &pin_cfg);
  i2s_zero_dma_buffer(I2S_NUM_0);
}

// Instant offline tone generator via MAX98357A (zero SD card / zero DFPlayer needed)
void playLocalHazardTone(uint8_t hazardCode) {
  if (isAudioPlaying) return;
  isAudioPlaying = true;
  float freqHz = (hazardCode == 2) ? 1200.0f : (hazardCode == 1) ? 880.0f : 620.0f;
  int pulses   = (hazardCode == 2) ? 3 : (hazardCode == 1) ? 2 : 1;
  int16_t samples[240]; // 10ms chunk @ 24kHz
  size_t written = 0;

  for (int p = 0; p < pulses; p++) {
    for (int chunk = 0; chunk < 9; chunk++) { // 90ms beep
      for (int i = 0; i < 240; i++) {
        float t = (float)(chunk * 240 + i) / 24000.0f;
        samples[i] = (int16_t)(sinf(2.0f * PI * freqHz * t) * 7500.0f);
      }
      i2s_write(I2S_NUM_0, samples, sizeof(samples), &written, portMAX_DELAY);
    }
    i2s_zero_dma_buffer(I2S_NUM_0);
    delay(55);
  }
  isAudioPlaying = false;
}

bool setupCameraOV3660() {
  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer   = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;   config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;   config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;   config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;   config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  if (psramFound() && ESP.getPsramSize() > 0) {
    config.frame_size   = FRAMESIZE_HVGA;      // 480x320 -> ultra-fast upload
    config.jpeg_quality = 14;                  // Crisp quality, compact bytes
    config.fb_count     = 2;
    config.fb_location  = CAMERA_FB_IN_PSRAM;  // Uses 8MB OPI PSRAM
    config.grab_mode    = CAMERA_GRAB_LATEST;  // Always capture fresh scene
  } else {
    Serial.println("[SYS] PSRAM OFF -> Fallback to DRAM (Enable Tools -> PSRAM -> OPI PSRAM)");
    config.frame_size   = FRAMESIZE_QVGA;      // 320x240 safe in DRAM
    config.jpeg_quality = 18;
    config.fb_count     = 1;
    config.fb_location  = CAMERA_FB_IN_DRAM;
    config.grab_mode    = CAMERA_GRAB_WHEN_EMPTY;
  }

  if (esp_camera_init(&config) != ESP_OK) {
    Serial.println("[CAM] OV3660 init failed!");
    return false;
  }

  // Exact OV3660 Sensor Orientation & Color Tuning for N16R8
  sensor_t* s = esp_camera_sensor_get();
  if (s && s->id.PID == OV3660_PID) {
    s->set_vflip(s, 1);       // Correct vertical inversion on N16R8
    s->set_brightness(s, 1);  // Slight lift for indoor clarity
    s->set_saturation(s, -2); // Prevent OV3660 oversaturation
    Serial.println("[CAM] OV3660 detected and tuned.");
  }
  return true;
}

// ESP-NOW receive callback (ESP32 Arduino Core 3.x signature)
void onCaneEspNowRecv(const esp_now_recv_info_t* info, const uint8_t* data, int len) {
  if (len != sizeof(CaneHazardPacket)) return;
  CaneHazardPacket pkt;
  memcpy(&pkt, data, sizeof(pkt));
  latestCaneFrontMm = pkt.frontMm;
  if (pkt.hazardCode > 0 && !isAudioPlaying) {
    pendingLocalHazard = pkt.hazardCode;
  }
}

void captureAndSpeakAI(const char* mode, const char* lang) {
  if (WiFi.status() != WL_CONNECTED) {
    playLocalHazardTone(3); // Offline notification beep
    return;
  }

  camera_fb_t* fb = esp_camera_fb_get();
  if (!fb) return;

  isAudioPlaying = true; // Pause local Cane tones while AI speaks
  HTTPClient http;
  WiFiClientSecure secureClient;
  String url = String(SERVER_BASE) + "/api/esp/analyze?format=wav"
             + "&mode=" + mode
             + "&lang=" + lang
             + "&distance_cm=" + String(latestCaneFrontMm / 10);

  if (url.startsWith("https://")) {
    secureClient.setInsecure();
    http.begin(secureClient, url);
  } else {
    http.begin(url);
  }
  http.setTimeout(15000);
  http.addHeader("Content-Type", "image/jpeg");
  if (strlen(DEVICE_TOKEN) > 0) http.addHeader("X-Device-Token", DEVICE_TOKEN);

  int httpCode = http.POST(fb->buf, fb->len);
  esp_camera_fb_return(fb);

  if (httpCode == HTTP_CODE_OK && wavPsramBuffer) {
    WiFiClient* stream = http.getStreamPtr();
    int totalLen = http.getSize();
    size_t received = 0;

    // Buffer complete WAV response into 8MB OPI PSRAM to eliminate Wi-Fi audio stutter
    unsigned long dlStart = millis();
    while ((http.connected() || stream->available()) && received < MAX_WAV_PSRAM_BYTES) {
      int avail = stream->available();
      if (avail > 0) {
        size_t toRead = min((size_t)avail, MAX_WAV_PSRAM_BYTES - received);
        received += stream->readBytes(wavPsramBuffer + received, toRead);
      } else if (totalLen > 0 && (int)received >= totalLen) {
        break;
      } else if (millis() - dlStart > 12000) {
        break;
      } else {
        delay(2);
      }
    }
    http.end();

    // Skip 44-byte RIFF WAV header and play smooth 16-bit PCM via MAX98357A
    if (received > 44) {
      size_t offset = 44;
      size_t written = 0;
      while (offset < received) {
        size_t chunk = min((size_t)1024, received - offset);
        i2s_write(I2S_NUM_0, wavPsramBuffer + offset, chunk, &written, portMAX_DELAY);
        offset += chunk;
      }
      i2s_zero_dma_buffer(I2S_NUM_0);
    }
  } else {
    Serial.printf("[AI] HTTP error: %d\\n", httpCode);
    http.end();
  }
  isAudioPlaying = false;
}

void setup() {
  Serial.begin(115200);
  pinMode(CAPTURE_BTN_PIN, INPUT_PULLUP);

  setupCameraOV3660();
  if (psramFound()) {
    wavPsramBuffer = (uint8_t*)ps_malloc(MAX_WAV_PSRAM_BYTES);
  }
  setupI2S();

  // Wi-Fi STA + ESP-NOW Shared Channel Sync
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 8000) {
    delay(200);
  }
  if (WiFi.status() != WL_CONNECTED) {
    // Offline fallback: lock to shared ESP-NOW Channel 1
    WiFi.disconnect(false, false);
    esp_wifi_set_channel(FALLBACK_ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
    Serial.println("[NET] Offline mode -> ESP-NOW locked to Channel 1");
  } else {
    Serial.printf("[NET] Connected! Wi-Fi + ESP-NOW Channel = %d\\n", WiFi.channel());
  }

  Serial.print("[GLASSES MAC] Copy into Smart Cane sketch: ");
  Serial.println(WiFi.macAddress());

  if (esp_now_init() == ESP_OK) {
    esp_now_register_recv_cb(onCaneEspNowRecv);
  }
}

void loop() {
  // 1) Immediate local hazard tone from Cane ESP-NOW (<5ms latency)
  if (pendingLocalHazard > 0 && !isAudioPlaying && (millis() - lastLocalBeepMs > 500)) {
    uint8_t code = pendingLocalHazard;
    pendingLocalHazard = 0;
    lastLocalBeepMs = millis();
    playLocalHazardTone(code);
  }

  // 2) Tactile button press -> Unified AI Vision + WAV speech
  if (digitalRead(CAPTURE_BTN_PIN) == LOW && !isAudioPlaying) {
    delay(40);
    if (digitalRead(CAPTURE_BTN_PIN) == LOW) {
      captureAndSpeakAI("${defaultMode}", "${audioLanguage}");
      while (digitalRead(CAPTURE_BTN_PIN) == LOW) delay(10);
    }
  }
  delay(10);
}`;

  const caneDualCoreCode = `/*
 * ============================================================================
 * SMA-Vision Smart Cane — Dual-Core FreeRTOS (ESP32)
 *   CORE 1 (High Priority, ~55ms): 3x VL53L0X ToF (XSHUT 0x30..0x32)
 *                                  + Vibration/Buzzer + <5ms ESP-NOW TX
 *   CORE 0 (Background Network):   UART2 GPS (TinyGPSPlus) + Wi-Fi Channel Sync
 *                                  + Firebase RTDB HTTPS PUT (3s timeout)
 *
 * ZERO sensor blocking: Even if Firebase takes 3s to timeout, Core 1 keeps
 * scanning VL53L0X obstacles continuously at ~18 Hz!
 * ============================================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <Wire.h>
#include <Adafruit_VL53L0X.h>
#include <TinyGPSPlus.h>

// 1) Shared 2.4 GHz Wi-Fi (must match Glasses SSID for automatic channel lock)
const char* WIFI_SSID     = "YOUR_2_4GHZ_WIFI_SSID";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const uint8_t FALLBACK_ESPNOW_CHANNEL = 1; // Offline fallback channel

// 2) Glasses ESP32-S3-CAM N16R8 MAC Address (Verified from Serial Monitor: E0:72:A1:D2:91:E0)
uint8_t GLASSES_MAC[6] = { 0xE0, 0x72, 0xA1, 0xD2, 0x91, 0xE0 };

// 3) Firebase Realtime Database (no https:// prefix)
const char* FIREBASE_HOST = "${fbHostForSketch}";
const char* FIREBASE_PATH = "${fbPathForSketch}";
const char* FIREBASE_AUTH = "${fbAuthForSketch}"; // Leave "" for Test mode

// 4) Hardware Pinout (ESP32 DevKit)
#define I2C_SDA_PIN         21
#define I2C_SCL_PIN         22
#define XSHUT_FRONT_PIN     25   // Assigned I2C 0x30
#define XSHUT_GROUND_PIN    26   // Assigned I2C 0x31
#define XSHUT_SIDE_PIN      27   // Assigned I2C 0x32
#define USE_SIDE_TOF        true // Set false if using 2 VL53L0X sensors only

#define MOTOR_BUZZER_PIN    32
#define SOS_BUTTON_PIN      33
#define GPS_RX_PIN          16
#define GPS_TX_PIN          17

const uint16_t HAZARD_THRESHOLD_MM = ${hazardThresholdCm * 10}; // Synced with console setting
const uint16_t DROP_OFF_DELTA_MM   = 1350; // Ground ToF reading indicating stairs/drop-off
const unsigned long GPS_PUSH_INTERVAL_MS = 4000;
const int FIREBASE_TIMEOUT_MS = 3000;      // Strict 3-second timeout

Adafruit_VL53L0X tofFront, tofGround, tofSide;
TinyGPSPlus gps;
HardwareSerial gpsSerial(2);

typedef struct __attribute__((packed)) {
  uint16_t frontMm;
  uint16_t groundMm;
  uint16_t sideMm;
  uint8_t  hazardCode;   // 0=safe, 1=front, 2=drop-off/stairs, 3=side, 4=SOS
  uint8_t  batteryPct;
  uint8_t  wifiChannel;
  uint8_t  reserved[7];
} CaneHazardPacket;

volatile bool hazardActive = false; // Pauses Firebase push during active hazard/audio
volatile bool espNowReady  = false;

uint16_t readSafeTofMm(Adafruit_VL53L0X& sensor) {
  VL53L0X_RangingMeasurementData_t m;
  sensor.rangingTest(&m, false);
  // Filter VL53L0X PhaseFail & 8190mm out-of-range values
  if (m.RangeStatus != 4 && m.RangeMilliMeter > 20 && m.RangeMilliMeter < 2000) {
    return m.RangeMilliMeter;
  }
  return 2000;
}

void initMultiVL53L0X() {
  pinMode(XSHUT_FRONT_PIN, OUTPUT);
  pinMode(XSHUT_GROUND_PIN, OUTPUT);
  pinMode(XSHUT_SIDE_PIN, OUTPUT);

  // Hold all sensors in reset first (factory address is 0x29 for all)
  digitalWrite(XSHUT_FRONT_PIN, LOW);
  digitalWrite(XSHUT_GROUND_PIN, LOW);
  digitalWrite(XSHUT_SIDE_PIN, LOW);
  delay(20);

  // 1) Front ToF -> 0x30
  digitalWrite(XSHUT_FRONT_PIN, HIGH);
  delay(15);
  if (!tofFront.begin(0x30)) Serial.println("[ToF] Front (0x30) failed!");

  // 2) Ground/Stairs ToF -> 0x31
  digitalWrite(XSHUT_GROUND_PIN, HIGH);
  delay(15);
  if (!tofGround.begin(0x31)) Serial.println("[ToF] Ground (0x31) failed!");

  // 3) Side ToF -> 0x32 (optional)
  if (USE_SIDE_TOF) {
    digitalWrite(XSHUT_SIDE_PIN, HIGH);
    delay(15);
    if (!tofSide.begin(0x32)) Serial.println("[ToF] Side (0x32) failed!");
  }
}

void syncEspNowPeerChannel() {
  if (!espNowReady) return;
  esp_now_peer_info_t peerInfo = {};
  memcpy(peerInfo.peer_addr, GLASSES_MAC, 6);
  peerInfo.channel = 0; // 0 = follow active Wi-Fi channel automatically!
  peerInfo.encrypt = false;
  if (esp_now_is_peer_exist(GLASSES_MAC)) {
    esp_now_mod_peer(&peerInfo);
  } else {
    esp_now_add_peer(&peerInfo);
  }
}

String buildFirebaseUrl() {
  String host = String(FIREBASE_HOST);
  if (host.indexOf('.') < 0) host += ".firebaseio.com";
  String url = "https://" + host + String(FIREBASE_PATH) + ".json";
  if (strlen(FIREBASE_AUTH) > 0) url += "?auth=" + String(FIREBASE_AUTH);
  return url;
}

String buildGpsJsonPayload() {
  bool hasFix = gps.location.isValid() && gps.location.age() < 10000;
  int sats = gps.satellites.isValid() ? (int)gps.satellites.value() : 0;
  double hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 99.9;
  double speedKmh = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
  double course = gps.course.isValid() ? gps.course.deg() : 0.0;
  double alt = gps.altitude.isValid() ? gps.altitude.meters() : 0.0;
  unsigned long ageSec = gps.location.isValid() ? (gps.location.age() / 1000UL) : 0;

  char gpsTimeBuf[24] = "";
  if (gps.date.isValid() && gps.time.isValid()) {
    snprintf(gpsTimeBuf, sizeof(gpsTimeBuf), "%02d:%02d:%02d %02d/%02d/%04d",
      gps.time.hour(), gps.time.minute(), gps.time.second(),
      gps.date.day(), gps.date.month(), gps.date.year());
  }

  String json = "{";
  if (hasFix) {
    json += "\\"lat\\":" + String(gps.location.lat(), 6) + ",";
    json += "\\"lon\\":" + String(gps.location.lng(), 6) + ",";
    json += "\\"valid\\":true,";
  } else {
    // Device ONLINE heartbeat even before GPS lock
    json += "\\"lat\\":null,\\"lon\\":null,\\"valid\\":false,";
  }
  json += "\\"sats\\":" + String(sats) + ",";
  json += "\\"hdop\\":" + String(hdop, 1) + ",";
  json += "\\"speedKmh\\":" + String(speedKmh, 1) + ",";
  json += "\\"course\\":" + String(course, 1) + ",";
  json += "\\"alt\\":" + String(alt, 1) + ",";
  json += "\\"ageSec\\":" + String(ageSec) + ",";
  json += "\\"gpsTime\\":\\"" + String(gpsTimeBuf) + "\\",";
  json += "\\"ts\\":{\\".sv\\":\\"timestamp\\"}";
  json += "}";
  return json;
}

// ============================================================================
// CORE 1 TASK — Real-Time VL53L0X Obstacle Detection + Local Motor + ESP-NOW
// ============================================================================
void safetyTaskCore1(void* pvParameters) {
  unsigned long lastHeartbeatMs = 0;
  for (;;) {
    uint16_t frontMm  = readSafeTofMm(tofFront);
    uint16_t groundMm = readSafeTofMm(tofGround);
    uint16_t sideMm   = USE_SIDE_TOF ? readSafeTofMm(tofSide) : 2000;

    uint8_t hazard = 0;
    if (digitalRead(SOS_BUTTON_PIN) == LOW) {
      hazard = 4; // SOS
    } else if (groundMm > DROP_OFF_DELTA_MM) {
      hazard = 2; // Drop-off / Stairs ahead
    } else if (frontMm <= HAZARD_THRESHOLD_MM) {
      hazard = 1; // Front obstacle
    } else if (USE_SIDE_TOF && sideMm <= 500) {
      hazard = 3; // Close side obstacle
    }

    hazardActive = (hazard > 0);
    digitalWrite(MOTOR_BUZZER_PIN, hazardActive ? HIGH : LOW);

    // Send <5ms ESP-NOW packet immediately on hazard, or every 1s as telemetry heartbeat
    if (espNowReady && (hazardActive || millis() - lastHeartbeatMs >= 1000)) {
      lastHeartbeatMs = millis();
      CaneHazardPacket pkt = {};
      pkt.frontMm = frontMm;
      pkt.groundMm = groundMm;
      pkt.sideMm = sideMm;
      pkt.hazardCode = hazard;
      pkt.batteryPct = 90;
      pkt.wifiChannel = WiFi.channel();
      esp_now_send(GLASSES_MAC, (uint8_t*)&pkt, sizeof(pkt));
    }
    vTaskDelay(pdMS_TO_TICKS(55)); // ~18 Hz non-stop
  }
}

// ============================================================================
// CORE 0 TASK — Background UART2 GPS + Wi-Fi Sync + Firebase RTDB (3s timeout)
// ============================================================================
void networkGpsTaskCore0(void* pvParameters) {
  unsigned long lastPushMs = 0;
  bool wasConnected = false;

  for (;;) {
    while (gpsSerial.available() > 0) {
      gps.encode(gpsSerial.read());
    }

    bool connected = (WiFi.status() == WL_CONNECTED);
    if (connected != wasConnected) {
      wasConnected = connected;
      if (!connected) {
        esp_wifi_set_channel(FALLBACK_ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
      }
      syncEspNowPeerChannel();
    }

    if (connected && !hazardActive && (millis() - lastPushMs >= GPS_PUSH_INTERVAL_MS)) {
      lastPushMs = millis();
      WiFiClientSecure client;
      client.setInsecure(); // Pin Google Trust Services CA for production
      HTTPClient http;
      http.setTimeout(FIREBASE_TIMEOUT_MS);
      http.setConnectTimeout(FIREBASE_TIMEOUT_MS);
      if (http.begin(client, buildFirebaseUrl())) {
        http.addHeader("Content-Type", "application/json");
        int code = http.PUT(buildGpsJsonPayload());
        Serial.printf("[Core0 Firebase] HTTP %d\\n", code);
        http.end();
      }
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(MOTOR_BUZZER_PIN, OUTPUT);
  pinMode(SOS_BUTTON_PIN, INPUT_PULLUP);
  Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
  gpsSerial.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  initMultiVL53L0X();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 6000) delay(200);
  if (WiFi.status() != WL_CONNECTED) {
    esp_wifi_set_channel(FALLBACK_ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
  }

  if (esp_now_init() == ESP_OK) {
    espNowReady = true;
    syncEspNowPeerChannel();
  }

  // Pin Real-Time Safety to Core 1 and Background GPS/Firebase to Core 0
  xTaskCreatePinnedToCore(safetyTaskCore1, "SafetyToF", 4096, NULL, 2, NULL, 1);
  xTaskCreatePinnedToCore(networkGpsTaskCore0, "GpsFirebase", 8192, NULL, 1, NULL, 0);
}

void loop() {
  vTaskDelay(pdMS_TO_TICKS(1000)); // Work handled by Dual-Core FreeRTOS tasks
}`;

  const activeFirmwareCode =
    firmwareTab === 'glasses_live_hvga'
      ? glassesLiveHvgaCode
      : firmwareTab === 'cane_dualcore'
        ? caneDualCoreCode
        : glassesN16R8Code;

  const curlExample = `curl -X POST "${serverOrigin}/api/esp/analyze?format=wav&mode=${defaultMode}&lang=${audioLanguage}&distance_cm=85" \\
  -H "Content-Type: image/jpeg"${tokenPlaceholder ? ` \\\n  -H "X-Device-Token: ${tokenPlaceholder}"` : ''} \\
  --data-binary "@frame.jpg" \\
  --output guidance.wav`;

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultMode,
          audioLanguage,
          ttsVoice,
          hazardThresholdCm,
          ...(settings.deviceTokenSource !== 'env' ? { deviceToken } : {}),
        }),
      });
      if (res.ok) {
        const updated = await res.json();
        onSettingsUpdated(updated);
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 2000);
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleTestHealth() {
    setTestingHealth(true);
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      setHealthResult(JSON.stringify(data, null, 2));
    } catch (err) {
      setHealthResult(
        err instanceof Error ? err.message : 'Health check failed'
      );
    } finally {
      setTestingHealth(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#2B3740] pb-5">
        <h1 className="text-2xl font-bold text-[#F1F5F9] tracking-tight">
          {t.title}
        </h1>
        <p className="text-sm text-[#94A3B8] mt-1">{t.subtitle}</p>
      </div>

      {/* Top Grid: Settings Form + Live Health & Endpoints */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSaveSettings}
          className="xl:col-span-5 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 space-y-4"
        >
          <h2 className="text-base font-bold text-[#F1F5F9] flex items-center gap-2">
            <Server className="w-4 h-4 text-[#2EA3F2]" />
            <span>{t.settingsTitle}</span>
          </h2>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#CBD5E1] block">
              {t.defaultMode}
            </label>
            <select
              value={defaultMode}
              onChange={(e) => setDefaultMode(e.target.value as VisionMode)}
              className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] focus:outline-none focus:border-[#2EA3F2]"
            >
              {(
                ['unified', 'obstacle', 'ocr_currency', 'scene', 'familiar_faces'] as const
              ).map((m) => (
                <option key={m} value={m}>
                  {getModeLabel(m, uiLang)}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#CBD5E1] block">
                {t.defaultAudioLang}
              </label>
              <select
                value={audioLanguage}
                onChange={(e) => setAudioLanguage(e.target.value as AudioLanguage)}
                className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] focus:outline-none focus:border-[#2EA3F2]"
              >
                <option value="ar">العربية (Arabic)</option>
                <option value="en">English</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[#CBD5E1] block">
                {t.ttsVoice}
              </label>
              <select
                value={ttsVoice}
                onChange={(e) =>
                  setTtsVoice(e.target.value as SystemSettings['ttsVoice'])
                }
                className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] focus:outline-none focus:border-[#2EA3F2]"
              >
                {(['Kore', 'Zephyr', 'Charon', 'Puck', 'Fenrir'] as const).map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-xs">
              <label className="font-semibold text-[#CBD5E1]">
                {t.hazardThreshold}
              </label>
              <span className="font-mono-tabular text-[#24D1A9]">
                {hazardThresholdCm} cm
              </span>
            </div>
            <input
              type="range"
              min={40}
              max={250}
              step={5}
              value={hazardThresholdCm}
              onChange={(e) => setHazardThresholdCm(Number(e.target.value))}
              className="w-full accent-[#24D1A9] cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#CBD5E1] block">
              {t.deviceToken}
            </label>
            {settings.deviceTokenSource === 'env' ? (
              <div className="px-3 py-2 rounded-lg bg-[#13191E] border border-[#24D1A9]/40 text-xs text-[#24D1A9]">
                {t.envTokenLocked}
              </div>
            ) : (
              <input
                type="password"
                value={deviceToken}
                onChange={(e) => setDeviceToken(e.target.value)}
                placeholder={t.deviceTokenPlaceholder}
                className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] placeholder-[#64748B] font-mono-tabular focus:outline-none focus:border-[#2EA3F2]"
              />
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-[#2EA3F2] text-[#0B1218] text-sm font-bold hover:bg-[#53B5F6] transition-colors cursor-pointer"
          >
            {savedNotice ? (
              <Check className="w-4 h-4" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>{savedNotice ? t.saved : t.saveSettings}</span>
          </button>
        </form>

        {/* Right: Endpoints + Live Health Test */}
        <div className="xl:col-span-7 space-y-6">
          <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-bold text-[#F1F5F9]">
                {t.endpointTableTitle}
              </h2>
              <button
                type="button"
                onClick={handleTestHealth}
                disabled={testingHealth}
                className="px-3 py-1.5 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold hover:bg-[#3CE0BA] transition-colors cursor-pointer"
              >
                {t.testHealth}
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-start" dir="ltr">
                <thead className="bg-[#13191E] text-[#94A3B8] border-b border-[#2B3740]">
                  <tr>
                    <th className="py-2.5 px-3 text-left">Method</th>
                    <th className="py-2.5 px-3 text-left">Endpoint</th>
                    <th className="py-2.5 px-3 text-left">Payload / Output</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2B3740] font-mono-tabular">
                  <tr>
                    <td className="py-2.5 px-3 text-[#24D1A9] font-bold">POST</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/api/esp/analyze?format=wav</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">image/jpeg → audio/wav (24kHz)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#24D1A9] font-bold">POST</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/api/esp/telemetry</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">JSON ultrasonic, water, GPS, battery</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#F87171] font-bold">POST</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/api/esp/sos</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">Immediate GPS emergency broadcast</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#2EA3F2] font-bold">GET</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/api/audio/:id.wav</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">Cached RIFF WAV audio playback</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#2EA3F2] font-bold">GET</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/api/firebase-rtdb/status</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">Live Smart Cane GPS JSON from Firebase RTDB</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#24D1A9] font-bold">WS</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/ws/esp-cam</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">Direct binary HVGA JPEG stream (&lt;15ms LAN/VPS)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#24D1A9] font-bold">WS</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/ws/live-vision</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">Gemini Live 24kHz Arabic audio + zero-polling SSE preview</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 text-[#24D1A9] font-bold">POST</td>
                    <td className="py-2.5 px-3 text-[#F1F5F9]">/api/firebase-rtdb/sync</td>
                    <td className="py-2.5 px-3 text-[#94A3B8]">Force immediate RTDB fetch & SSE broadcast</td>
                  </tr>
                </tbody>
              </table>
            </div>

            {healthResult && (
              <pre
                dir="ltr"
                className="p-3 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs font-mono-tabular text-[#24D1A9] overflow-x-auto"
              >
                {healthResult}
              </pre>
            )}
          </div>

          {/* cURL Quick Test */}
          <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-[#F1F5F9]">
                <Terminal className="w-4 h-4 text-[#24D1A9]" />
                <span>cURL Direct WAV Test</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(curlExample);
                  setCopiedCurl(true);
                  setTimeout(() => setCopiedCurl(false), 1800);
                }}
                className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#2B3740] bg-[#13191E] text-xs text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                {copiedCurl ? (
                  <Check className="w-3.5 h-3.5 text-[#24D1A9]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedCurl ? t.copied : t.copyCode}</span>
              </button>
            </div>
            <pre
              dir="ltr"
              className="p-3 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs font-mono-tabular text-[#CBD5E1] overflow-x-auto"
            >
              {curlExample}
            </pre>
          </div>
        </div>
      </div>

      {/* Dual-Board ESP32 Firmware & Pinout Studio */}
      <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-[#2B3740] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#2EA3F2]" />
              <h2 className="text-base font-bold text-[#F1F5F9]">
                {t.firmwareTitle}
              </h2>
            </div>
            <div className="inline-flex flex-wrap rounded-lg bg-[#13191E] border border-[#2B3740] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setFirmwareTab('glasses_live_hvga')}
                className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  firmwareTab === 'glasses_live_hvga'
                    ? 'bg-[#24D1A9] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {uiLang === 'ar'
                  ? 'البث الحي فائق السرعة HVGA (1–2 ثانية)'
                  : 'Ultra-Fast Live HVGA (1–2s)'}
              </button>
              <button
                type="button"
                onClick={() => setFirmwareTab('glasses_n16r8')}
                className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  firmwareTab === 'glasses_n16r8'
                    ? 'bg-[#2EA3F2] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {uiLang === 'ar'
                  ? 'النظارة N16R8 (WAV + MAX98357A)'
                  : 'Glasses N16R8 (WAV + MAX98357A)'}
              </button>
              <button
                type="button"
                onClick={() => setFirmwareTab('cane_dualcore')}
                className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  firmwareTab === 'cane_dualcore'
                    ? 'bg-[#24D1A9] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {uiLang === 'ar'
                  ? 'العصا Dual-Core (VL53L0X + GPS + Firebase)'
                  : 'Cane Dual-Core (VL53L0X + GPS + Firebase)'}
              </button>
              <button
                type="button"
                onClick={() => setFirmwareTab('pinout_guide')}
                className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  firmwareTab === 'pinout_guide'
                    ? 'bg-[#F1F5F9] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {uiLang === 'ar'
                  ? 'دليل الأرجل وإعدادات Arduino IDE'
                  : 'Pinout & Arduino IDE Guide'}
              </button>
            </div>
          </div>
          {firmwareTab !== 'pinout_guide' && (
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(activeFirmwareCode);
                setCopiedCode(true);
                setTimeout(() => setCopiedCode(false), 1800);
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2EA3F2] text-[#0B1218] text-xs font-bold hover:bg-[#53B5F6] transition-colors whitespace-nowrap cursor-pointer"
            >
              {copiedCode ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedCode ? t.copied : t.copyCode}</span>
            </button>
          )}
        </div>

        {firmwareTab === 'pinout_guide' ? (
          <div className="p-5 bg-[#13191E] space-y-5 text-xs">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-lg border border-[#2B3740] bg-[#1A2126] p-4 space-y-2.5">
                <h3 className="text-sm font-bold text-[#2EA3F2]">
                  {uiLang === 'ar'
                    ? 'إعدادات Arduino IDE المطلوبة للوحة ESP32-S3-CAM N16R8'
                    : 'Required Arduino IDE Settings for ESP32-S3-CAM N16R8'}
                </h3>
                <div className="grid grid-cols-2 gap-2 font-mono-tabular text-[#CBD5E1]" dir="ltr">
                  <span className="text-[#94A3B8]">Board:</span>
                  <span>ESP32S3 Dev Module</span>
                  <span className="text-[#94A3B8]">Flash Size:</span>
                  <span>16MB (128Mb)</span>
                  <span className="text-[#94A3B8]">Partition Scheme:</span>
                  <span>16M Flash (3MB APP / 9.9MB FATFS)</span>
                  <span className="text-[#94A3B8]">PSRAM:</span>
                  <span className="text-[#24D1A9] font-bold">OPI PSRAM (Mandatory)</span>
                  <span className="text-[#94A3B8]">USB CDC On Boot:</span>
                  <span>Enabled</span>
                </div>
              </div>

              <div className="rounded-lg border border-[#D97706]/40 bg-[#D97706]/8 p-4 space-y-2">
                <h3 className="text-sm font-bold text-[#FCD34D]">
                  {uiLang === 'ar'
                    ? 'تنبيهات هندسية حرجة (OV3660 · OPI PSRAM · ESP-NOW)'
                    : 'Critical Hardware Notes (OV3660 · OPI PSRAM · ESP-NOW)'}
                </h3>
                <ul className="space-y-1.5 text-[#E2E8F0] leading-relaxed list-disc list-inside">
                  <li>
                    {uiLang === 'ar'
                      ? 'لا توصل أي سلك على الأرجل GPIO 33 إلى GPIO 37 في لوحة N16R8 لأنها محجوزة لذاكرة 8MB OPI PSRAM وتسبب Boot-Loop.'
                      : 'Never wire GPIO 33–37 on N16R8 — reserved internally for 8MB OPI PSRAM.'}
                  </li>
                  <li>
                    {uiLang === 'ar'
                      ? 'انسخ عنوان MAC الخاص بالنظارة من Serial Monitor وضعه في GLASSES_MAC داخل كود العصا، واربط اللوحتين بنفس شبكة 2.4 GHz (أو يعملان Offline على القناة 1 تلقائياً).'
                      : 'Copy Glasses MAC from Serial Monitor into GLASSES_MAC on the Cane; both sync Wi-Fi channel automatically (Channel 1 fallback offline).'}
                  </li>
                  <li>
                    {uiLang === 'ar'
                      ? 'يفضل تركيب غطاء ظل صغير (Optical Hood) فوق عدسات VL53L0X عند المشي تحت الشمس المباشرة لتقليل التشويش تحت الأحمر.'
                      : 'Add a small dark optical hood over VL53L0X lenses to reduce infrared interference in direct sunlight.'}
                  </li>
                </ul>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-[#2B3740]">
              <table className="w-full text-start">
                <thead className="bg-[#1A2126] text-[#94A3B8] border-b border-[#2B3740]">
                  <tr>
                    <th className="py-2.5 px-3 text-start">{uiLang === 'ar' ? 'اللوحة' : 'Board'}</th>
                    <th className="py-2.5 px-3 text-start">{uiLang === 'ar' ? 'المكون' : 'Module'}</th>
                    <th className="py-2.5 px-3 text-start">{uiLang === 'ar' ? 'الأرجل (GPIO)' : 'GPIO Pins'}</th>
                    <th className="py-2.5 px-3 text-start">{uiLang === 'ar' ? 'ملاحظات' : 'Notes'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2B3740] text-[#CBD5E1]">
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#2EA3F2]">ESP32-S3 N16R8</td>
                    <td className="py-2.5 px-3">OV3660 Camera</td>
                    <td className="py-2.5 px-3 font-mono-tabular" dir="ltr">SIOD=4, SIOC=5, XCLK=15, PCLK=13, VSYNC=6, HREF=7, Y2..Y9</td>
                    <td className="py-2.5 px-3">vflip=1, saturation=-2, GRAB_LATEST</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#F87171]">ESP32-S3 N16R8</td>
                    <td className="py-2.5 px-3">8MB OPI PSRAM</td>
                    <td className="py-2.5 px-3 font-mono-tabular text-[#FCA5A5]" dir="ltr">GPIO 33 – 37 (DO NOT USE)</td>
                    <td className="py-2.5 px-3">{uiLang === 'ar' ? 'محجوز داخلياً للذاكرة' : 'Reserved for Octal PSRAM'}</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#2EA3F2]">ESP32-S3 N16R8</td>
                    <td className="py-2.5 px-3">MAX98357A (I2S Amp)</td>
                    <td className="py-2.5 px-3 font-mono-tabular" dir="ltr">BCLK=41, LRC=42, DIN=2, VIN=5V</td>
                    <td className="py-2.5 px-3">24kHz WAV (PSRAM Buffer) + Local Tones</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#2EA3F2]">ESP32-S3 N16R8</td>
                    <td className="py-2.5 px-3">Capture Button</td>
                    <td className="py-2.5 px-3 font-mono-tabular" dir="ltr">GPIO 0 (or GPIO 1)</td>
                    <td className="py-2.5 px-3">INPUT_PULLUP</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#24D1A9]">ESP32 Smart Cane</td>
                    <td className="py-2.5 px-3">3x VL53L0X ToF</td>
                    <td className="py-2.5 px-3 font-mono-tabular" dir="ltr">SDA=21, SCL=22 · XSHUT=25, 26, 27</td>
                    <td className="py-2.5 px-3">Core 1 (~18 Hz) · I2C 0x30 / 0x31 / 0x32</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#24D1A9]">ESP32 Smart Cane</td>
                    <td className="py-2.5 px-3">GPS (NEO-6M / M8N)</td>
                    <td className="py-2.5 px-3 font-mono-tabular" dir="ltr">RX2=16, TX2=17 (9600 baud)</td>
                    <td className="py-2.5 px-3">Core 0 → Firebase RTDB (3s timeout)</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-semibold text-[#24D1A9]">ESP32 Smart Cane</td>
                    <td className="py-2.5 px-3">Vibration / Buzzer &amp; SOS</td>
                    <td className="py-2.5 px-3 font-mono-tabular" dir="ltr">Motor=32, SOS=33</td>
                    <td className="py-2.5 px-3">Core 1 Instant Offline Safety</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <pre
            dir="ltr"
            className="p-5 bg-[#13191E] text-xs font-mono-tabular text-[#CBD5E1] overflow-x-auto max-h-[500px] leading-relaxed"
          >
            {activeFirmwareCode}
          </pre>
        )}
      </div>

      {/* VPS Deployment Checklist */}
      <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 space-y-3">
        <h2 className="text-base font-bold text-[#F1F5F9]">{t.vpsTitle}</h2>
        <pre
          dir="ltr"
          className="p-4 rounded-lg bg-[#13191E] border border-[#2B3740] text-xs font-mono-tabular text-[#94A3B8] overflow-x-auto leading-relaxed"
        >
{`# 1. Install Node.js 22+ on Ubuntu VPS & clone this project
npm install
npm run build

# 2. Configure environment variables (.env)
GEMINI_API_KEY="your_gemini_api_key"
ESP_DEVICE_TOKEN="your_strong_random_esp32_token"
FIREBASE_RTDB_HOST="my-project-default-rtdb"
FIREBASE_RTDB_PATH="/smart_cane/location"
FIREBASE_RTDB_AUTH=""
NODE_ENV="production"
PORT="3000"

# 3. Run persistently with PM2 (auto-restarts on reboot)
npm install -g pm2
pm2 start "npm start" --name sma-vision
pm2 save && pm2 startup`}
        </pre>
      </div>
    </div>
  );
}
