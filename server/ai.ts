import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export type VisionMode =
  | 'unified'
  | 'obstacle'
  | 'ocr_currency'
  | 'scene'
  | 'familiar_faces';
export type AudioLanguage = 'ar' | 'en';
export type HazardLevel = 'safe' | 'caution' | 'danger';
export type GuidanceDirection = 'clear' | 'left' | 'right' | 'stop' | 'caution';

export interface FamiliarReference {
  id: string;
  name: string;
  category: 'person' | 'object';
  relationNote: string;
  imageBase64: string;
  mimeType: string;
}

export interface VisionAnalysisResult {
  spokenGuidance: string;
  hazardLevel: HazardLevel;
  direction: GuidanceDirection;
  detectedObjects: Array<{
    label: string;
    position: string;
    estimatedDistance: string;
  }>;
  ocrText: string;
  currencyDetected: string;
  matchedProfiles: Array<{
    name: string;
    category: string;
    confidenceNote: string;
  }>;
  sceneSummary: string;
}

// Reuse singleton clients to avoid per-frame client setup overhead
let cachedKey = '';
let cachedDefaultClient: GoogleGenAI | null = null;
let cachedV1BetaClient: GoogleGenAI | null = null;

function getGeminiClient(apiVersion?: 'v1beta'): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  if (apiKey !== cachedKey) {
    cachedKey = apiKey;
    cachedDefaultClient = null;
    cachedV1BetaClient = null;
  }

  if (apiVersion === 'v1beta') {
    if (!cachedV1BetaClient) {
      cachedV1BetaClient = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });
    }
    return cachedV1BetaClient;
  }

  if (!cachedDefaultClient) {
    cachedDefaultClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedDefaultClient;
}

// Dedicated v1beta client required for Gemini Live API (BidiGenerateContent)
export function getLiveGeminiClient(): GoogleGenAI {
  return getGeminiClient('v1beta');
}

export function buildLiveVisionSystemInstruction(params: {
  mode: VisionMode;
  language: AudioLanguage;
  caneFrontCm?: number | null;
  caneGroundCm?: number | null;
  waterDetected?: boolean;
}): string {
  const isAr = params.language === 'ar';
  const langRule = isAr
    ? 'تحدث باللهجة المصرية الواضحة أو العربية البسيطة الفورية. كن سريعاً جداً ومباشراً: جملة واحدة قصيرة فقط (5 إلى 12 كلمة) في كل رد بدون مقدمات أو إطالة.'
    : 'Speak crisp, natural English immediately. Ultra-short responses: 1 direct sentence (5 to 12 words max), zero filler.';

  let focusRule = '';
  switch (params.mode) {
    case 'obstacle':
      focusRule = isAr
        ? 'التركيز الأساسي: تنبيه فوري لأي عائق أو سلالم أو باب أو شخص في الطريق مع تحديد الاتجاه (يمين، يسار، توقف، أو الطريق مفتوح).'
        : 'Focus strictly on obstacles, stairs, doors, vehicles, and clear walking direction (left, right, stop, clear).';
      break;
    case 'ocr_currency':
      focusRule = isAr
        ? 'التركيز الأساسي: قراءة أي نص واضح أو لافتة أو فئة عملة ورقية (جنيه مصري أو دولار أو يورو) بسرعة ودقة.'
        : 'Focus strictly on reading visible text, signs, labels, or banknote denominations clearly.';
      break;
    case 'scene':
      focusRule = isAr
        ? 'التركيز الأساسي: وصف سريع للمكان والأشياء والألوان والإضاءة أمام الكاميرا.'
        : 'Focus on describing the room, key objects, lighting, and colors concisely.';
      break;
    case 'familiar_faces':
      focusRule = isAr
        ? 'التركيز الأساسي: تحديد الأشخاص الموجودين أمام الكاميرا واتجاههم والمسافة التقريبية.'
        : 'Focus on people visible ahead, their direction, and approximate distance.';
      break;
    default:
      focusRule = isAr
        ? 'الوضع الشامل للنظارة الذكية: اذكر أولاً أي خطر أو عائق قريب واتجاه الحركة، ثم أي نص/عملة بارزة أو أهم شيء أمام المستخدم في جملة واحدة خاطفة.'
        : 'Unified Smart Glasses Mode: prioritize immediate obstacles/direction first, then notable text/currency or main scene subject in one brisk sentence.';
      break;
  }

  const sensorNotes: string[] = [];
  if (typeof params.caneFrontCm === 'number' && !Number.isNaN(params.caneFrontCm)) {
    sensorNotes.push(`Front cane ToF: ${Math.round(params.caneFrontCm)}cm`);
  }
  if (typeof params.caneGroundCm === 'number' && !Number.isNaN(params.caneGroundCm)) {
    sensorNotes.push(`Ground cane ToF: ${Math.round(params.caneGroundCm)}cm`);
  }
  if (params.waterDetected) {
    sensorNotes.push('Water detected on ground');
  }
  const sensorLine =
    sensorNotes.length > 0 ? `\nSmart Cane sensors: ${sensorNotes.join(', ')}.` : '';

  return `You are SMA-Vision, a real-time assistive AI Glasses voice guide watching live video frames from an ESP32-S3 camera.
${langRule}
${focusRule}
When watching continuous video proactively, stay quiet if nothing changed and speak immediately whenever a new obstacle, person, banknote, sign, or user question appears.${sensorLine}`;
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const status = (err as { status?: number })?.status;
      if (status && status >= 400 && status < 500) {
        throw err;
      }
      if (attempt < maxRetries) {
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

export function formatReadableGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as {
      error?: { code?: number; message?: string; status?: string };
    };
    if (
      parsed?.error?.code === 429 ||
      parsed?.error?.status === 'RESOURCE_EXHAUSTED'
    ) {
      return 'Gemini API quota reached (429). Please select a billing-enabled API key in Settings > Secrets to increase your quota.';
    }
    if (parsed?.error?.message) {
      return parsed.error.message;
    }
  } catch {
    // not JSON
  }
  return raw;
}

export async function analyzeVisionFrame(params: {
  imageBase64: string;
  mimeType: string;
  mode: VisionMode;
  language: AudioLanguage;
  caneDistanceCm?: number | null;
  groundDistanceCm?: number | null;
  waterDetected?: boolean;
  hazardThresholdCm?: number;
  familiarReferences?: FamiliarReference[];
}): Promise<VisionAnalysisResult> {
  const ai = getGeminiClient();

  const langInstruction =
    params.language === 'ar'
      ? 'Respond in natural Arabic (no markdown, no emojis). SPEED RULE: Keep spokenGuidance ULTRA-SHORT (5 to 10 words max, 1 crisp sentence) so WAV audio generates in ~1 second.'
      : 'Respond in natural English (no markdown, no emojis). SPEED RULE: Keep spokenGuidance ULTRA-SHORT (5 to 10 words max, 1 crisp sentence) so WAV audio generates in ~1 second.';

  const sensorContextParts: string[] = [];
  if (typeof params.caneDistanceCm === 'number' && !Number.isNaN(params.caneDistanceCm)) {
    sensorContextParts.push(
      `Front Ultrasonic: ${Math.round(params.caneDistanceCm)} cm (threshold ${params.hazardThresholdCm ?? 120} cm).`
    );
  }
  if (typeof params.groundDistanceCm === 'number' && !Number.isNaN(params.groundDistanceCm)) {
    sensorContextParts.push(`Ground Ultrasonic: ${Math.round(params.groundDistanceCm)} cm.`);
  }
  if (params.waterDetected) {
    sensorContextParts.push('Moisture Sensor: WATER DETECTED.');
  }
  const sensorContext =
    sensorContextParts.length > 0 ? ` Hardware sensors: ${sensorContextParts.join(' ')}` : '';

  let modeInstructions = '';
  switch (params.mode) {
    case 'unified':
      modeInstructions =
        'UNIFIED SMART GLASSES MODE (All 4 abilities in ONE pass): Analyze ONLY the FINAL image labeled [LIVE_CAMERA_FRAME] and combine in strict priority order: ' +
        '(1) Immediate Obstacles & Path Safety (stairs, poles, barriers, cars, doors, clear path); ' +
        '(2) Familiar Faces & Personal Objects: ONLY if a person or matching object is ACTUALLY visible inside [LIVE_CAMERA_FRAME] and clearly matches a [REFERENCE_PROFILE] photo, announce their name. NEVER mention any reference name if that person/object is not genuinely present in [LIVE_CAMERA_FRAME]; ' +
        '(3) Visible Text, Signs & Banknotes (EGP/USD/EUR/SAR); ' +
        '(4) Brief scene/color context when path is clear.';
      break;
    case 'obstacle':
      modeInstructions =
        'OBSTACLE & PATH GUIDANCE: Focus on immediate hazards, stairs, obstacles, doors, and clear walking direction in [LIVE_CAMERA_FRAME].';
      break;
    case 'ocr_currency':
      modeInstructions =
        'OCR & CURRENCY: Read visible Arabic/English text, signs, labels, or banknotes (EGP, USD, EUR) inside [LIVE_CAMERA_FRAME].';
      break;
    case 'scene':
      modeInstructions =
        'SCENE & COLORS: Concisely describe surroundings, people, lighting, and dominant colors in [LIVE_CAMERA_FRAME].';
      break;
    case 'familiar_faces':
      modeInstructions =
        'FAMILIAR FACES & OBJECTS: Compare [LIVE_CAMERA_FRAME] against [REFERENCE_PROFILE] photos. Only report a match if clearly visible in [LIVE_CAMERA_FRAME].';
      break;
  }

  const systemInstruction = `You are SMA-Vision, an ultra-fast real-time assistive AI Glasses engine.
${modeInstructions}
${langInstruction}
SPEED BUDGET: Keep detectedObjects <= 2 items, sceneSummary <= 8 words, and omit empty/redundant words. Return strict JSON immediately.`;

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  const attachReferences =
    (params.mode === 'unified' || params.mode === 'familiar_faces') &&
    params.familiarReferences &&
    params.familiarReferences.length > 0;

  if (attachReferences && params.familiarReferences) {
    parts.push({
      text: 'The following are stored [REFERENCE_PROFILE] photos for identity lookup ONLY (they are NOT the live camera view):',
    });
    const maxRefs = params.mode === 'familiar_faces' ? 5 : 3;
    for (const ref of params.familiarReferences.slice(0, maxRefs)) {
      parts.push({
        text: `[REFERENCE_PROFILE] Name="${ref.name}", Category="${ref.category}", Note="${ref.relationNote}"`,
      });
      parts.push({
        inlineData: {
          mimeType: ref.mimeType,
          data: ref.imageBase64,
        },
      });
    }
    parts.push({
      text: `--- END OF REFERENCES ---\nNow analyze ONLY this [LIVE_CAMERA_FRAME] below. Ignore reference profiles unless clearly present in [LIVE_CAMERA_FRAME]:${sensorContext}`,
    });
  } else {
    parts.push({
      text: `Analyze this [LIVE_CAMERA_FRAME]:${sensorContext}`,
    });
  }

  parts.push({
    inlineData: {
      mimeType: params.mimeType,
      data: params.imageBase64,
    },
  });

  const schemaConfig = {
    systemInstruction,
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        spokenGuidance: {
          type: Type.STRING,
          description:
            'Ultra-short, direct 1-sentence spoken guidance (8-15 words max) for instant audio playback.',
        },
        hazardLevel: {
          type: Type.STRING,
          description: 'Must be one of: safe, caution, danger',
        },
        direction: {
          type: Type.STRING,
          description: 'Must be one of: clear, left, right, stop, caution',
        },
        detectedObjects: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING },
              position: { type: Type.STRING },
              estimatedDistance: { type: Type.STRING },
            },
            required: ['label', 'position', 'estimatedDistance'],
          },
        },
        ocrText: {
          type: Type.STRING,
          description: 'Key visible text or empty string.',
        },
        currencyDetected: {
          type: Type.STRING,
          description: 'Detected banknote denomination or empty string.',
        },
        matchedProfiles: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              category: { type: Type.STRING },
              confidenceNote: { type: Type.STRING },
            },
            required: ['name', 'category', 'confidenceNote'],
          },
        },
        sceneSummary: {
          type: Type.STRING,
          description: '1-line concise scene summary.',
        },
      },
      required: [
        'spokenGuidance',
        'hazardLevel',
        'direction',
        'detectedObjects',
        'ocrText',
        'currencyDetected',
        'matchedProfiles',
        'sceneSummary',
      ],
    },
  };

  // Primary: gemini-3.5-flash-lite (MINIMAL thinking + compact output = fastest single-shot vision)
  // Fallback: gemini-4-hydrogen (LOW thinking, no temperature param per Gemini 4 rules) if 429/503 occurs
  let response;
  try {
    response = await withRetry(() =>
      ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: { parts },
        config: {
          ...schemaConfig,
          temperature: 0.1,
          maxOutputTokens: 220,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        },
      })
    );
  } catch (primaryErr: unknown) {
    const status = (primaryErr as { status?: number })?.status;
    if (status === 429 || status === 503) {
      response = await withRetry(() =>
        ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: { parts },
          config: {
            ...schemaConfig,
            maxOutputTokens: 220,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        })
      );
    } else {
      throw primaryErr;
    }
  }

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as Partial<VisionAnalysisResult>;

  const validHazards: HazardLevel[] = ['safe', 'caution', 'danger'];
  const validDirections: GuidanceDirection[] = [
    'clear',
    'left',
    'right',
    'stop',
    'caution',
  ];

  let hazardLevel: HazardLevel = validHazards.includes(
    parsed.hazardLevel as HazardLevel
  )
    ? (parsed.hazardLevel as HazardLevel)
    : 'safe';

  if (
    typeof params.caneDistanceCm === 'number' &&
    params.caneDistanceCm <= 45
  ) {
    hazardLevel = 'danger';
  } else if (
    (typeof params.caneDistanceCm === 'number' &&
      params.caneDistanceCm <= (params.hazardThresholdCm ?? 120)) ||
    params.waterDetected
  ) {
    if (hazardLevel === 'safe') hazardLevel = 'caution';
  }

  return {
    spokenGuidance:
      parsed.spokenGuidance?.trim() ||
      (params.language === 'ar'
        ? 'الطريق واضح أمامك.'
        : 'Path looks clear ahead.'),
    hazardLevel,
    direction: validDirections.includes(parsed.direction as GuidanceDirection)
      ? (parsed.direction as GuidanceDirection)
      : hazardLevel === 'danger'
        ? 'stop'
        : 'clear',
    detectedObjects: Array.isArray(parsed.detectedObjects)
      ? parsed.detectedObjects.slice(0, 6)
      : [],
    ocrText: typeof parsed.ocrText === 'string' ? parsed.ocrText : '',
    currencyDetected:
      typeof parsed.currencyDetected === 'string'
        ? parsed.currencyDetected
        : '',
    matchedProfiles: Array.isArray(parsed.matchedProfiles)
      ? parsed.matchedProfiles.slice(0, 6)
      : [],
    sceneSummary:
      typeof parsed.sceneSummary === 'string'
        ? parsed.sceneSummary
        : parsed.spokenGuidance || '',
  };
}

const wavPhraseCache = new Map<string, Buffer>();
const MAX_WAV_CACHE_ENTRIES = 60;

async function callGeminiTtsModel(
  ai: GoogleGenAI,
  model: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts',
  text: string,
  style: string,
  voiceName: string
): Promise<Buffer> {
  const response = await withRetry(() =>
    ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text,
              speechMetadata: {
                style,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName,
            },
          },
        },
      },
    })
  );

  const base64Audio =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

  if (!base64Audio) {
    throw new Error('TTS model returned an empty audio payload.');
  }

  return Buffer.from(base64Audio, 'base64');
}

export async function synthesizeSpeechWav(params: {
  text: string;
  language: AudioLanguage;
  voiceName?: 'Kore' | 'Zephyr' | 'Charon' | 'Puck' | 'Fenrir';
  urgent?: boolean;
}): Promise<Buffer> {
  const normalizedKey = `${params.language}|${params.voiceName || 'Kore'}|${params.urgent ? '1' : '0'}|${params.text.trim().toLowerCase()}`;
  const cached = wavPhraseCache.get(normalizedKey);
  if (cached) {
    return cached;
  }

  const ai = getGeminiClient('v1beta');
  const voice = params.voiceName || 'Kore';

  const style = params.urgent
    ? params.language === 'ar'
      ? 'Brisk, clear urgent Arabic safety alert'
      : 'Brisk, clear urgent English safety alert'
    : params.language === 'ar'
      ? 'Crisp, brisk natural Arabic guide'
      : 'Crisp, brisk natural English guide';

  let wavBuffer: Buffer;
  try {
    wavBuffer = await callGeminiTtsModel(
      ai,
      'gemini-3.8-flash-lite-tts',
      params.text,
      style,
      voice
    );
  } catch (primaryErr: unknown) {
    const status = (primaryErr as { status?: number })?.status;
    if (status === 429 || status === 503) {
      wavBuffer = await callGeminiTtsModel(
        ai,
        'gemini-3.8-flash-tts',
        params.text,
        style,
        voice
      );
    } else {
      throw primaryErr;
    }
  }

  if (wavPhraseCache.size >= MAX_WAV_CACHE_ENTRIES) {
    const firstKey = wavPhraseCache.keys().next().value;
    if (firstKey) wavPhraseCache.delete(firstKey);
  }
  wavPhraseCache.set(normalizedKey, wavBuffer);

  return wavBuffer;
}
