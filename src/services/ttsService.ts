import { env } from '../config/env';
import { AppError } from '../lib/errors';

/**
 * Server-side speech synthesis.
 *
 * Device TTS is not enough for this app: many Android phones in Bangladesh ship
 * with no Bangla voice, so `setLanguage('bn-BD')` silently falls back to an
 * English voice — and on desktop Chrome with no Bangla voice the engine reads
 * only the Latin words inside the sentence (BRRI, BAMIS) and drops the Bangla
 * entirely. Synthesising on the server gives every phone the same Bangla voice.
 *
 * Two engines, in order:
 *   1. The local bangla-tts sidecar (`agrisense_tts/`), which needs no API key
 *      and speaks Bangla on our own hardware.
 *   2. Google Cloud Text-to-Speech, when `GOOGLE_TTS_API_KEY` is set. The Gemini
 *      key from AI Studio does not authorise this API.
 *
 * Without either, the endpoint returns 503 and the app keeps using the device
 * voice rather than pretending to speak.
 */

const TTS_BASE = 'https://texttospeech.googleapis.com/v1';
/// A full treatment answer (steps, organic and chemical options, precautions)
/// must fit in one request, or the app would need to stitch audio together.
const MAX_CHARS = 1800;
const CACHE_LIMIT = 200;
/// The sidecar runs Griffin-Lim on a CPU at roughly 0.25 s per character, so a
/// full 1800-character treatment needs several minutes. Timing out here is not a
/// slow answer: it is the app falling back to a voice that cannot read Bangla at
/// all, so the budget covers the worst case the endpoint accepts.
const LOCAL_TIMEOUT_MS = 600_000;

interface VoiceChoice {
  name: string;
  languageCode: string;
}

const voiceByLanguage = new Map<string, VoiceChoice | null>();
const audioCache = new Map<string, { audio: string; mime: string; voice: string }>();

function apiKey(): string {
  return (env.GOOGLE_TTS_API_KEY ?? '').trim();
}

/// An empty value disables the sidecar, which is how a deployment without the
/// Python service (or without its 628 MB weights) skips it.
function sidecarUrl(): string {
  return (env.BANGLA_TTS_URL ?? '').trim().replace(/\/+$/, '');
}

function unavailable(): AppError {
  return new AppError(
    503,
    'tts_unavailable',
    'Text-to-speech is not configured',
    undefined,
    'কণ্ঠস্বর সেবা এখনো চালু হয়নি।',
  );
}

function remember(
  cacheKey: string,
  audio: string,
  mime: string,
  voice: string,
  language: string,
  cached = false,
): SynthesizedSpeech {
  audioCache.set(cacheKey, { audio, mime, voice });
  if (audioCache.size > CACHE_LIMIT) {
    const oldest = audioCache.keys().next().value;
    if (oldest !== undefined) audioCache.delete(oldest);
  }
  return { audio_base64: audio, mime_type: mime, voice, language, cached };
}

/**
 * Asks the local bangla-tts sidecar for WAV audio.
 *
 * Returns null on any failure — sidecar down, model error, timeout — so the
 * caller can fall through to Google or report 503. A partial failure must never
 * surface as a broken read-aloud button.
 */
async function synthesizeLocally(clean: string): Promise<SynthesizedSpeech | null> {
  const base = sidecarUrl();
  if (!base) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOCAL_TIMEOUT_MS);
  try {
    const response = await fetch(`${base}/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: clean }),
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn(`[TTS] sidecar returned ${response.status}`);
      return null;
    }
    const payload = (await response.json()) as {
      audio_base64?: string;
      mime_type?: string;
      voice?: string;
      elapsed_seconds?: number;
    };
    if (!payload.audio_base64) {
      console.warn('[TTS] sidecar response had no audio');
      return null;
    }
    console.info(
      `[TTS] sidecar synthesised ${clean.length} chars in ${payload.elapsed_seconds ?? '?'}s`,
    );
    return {
      audio_base64: payload.audio_base64,
      mime_type: payload.mime_type ?? 'audio/wav',
      voice: payload.voice ?? 'bangla-tts',
      language: 'bn-BD',
      cached: false,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name : 'unknown';
    console.warn(`[TTS] sidecar unavailable (${reason})`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks the API which voices exist instead of hard-coding a name, so a renamed or
 * retired voice surfaces as a clear error rather than a silent English fallback.
 */
async function pickVoice(languageCode: string, key: string): Promise<VoiceChoice> {
  const cached = voiceByLanguage.get(languageCode);
  if (cached) return cached;

  const response = await fetch(
    `${TTS_BASE}/voices?languageCode=${encodeURIComponent(languageCode)}&key=${encodeURIComponent(key)}`,
  );
  if (!response.ok) {
    const detail = await response.text();
    console.warn(`[TTS] voice lookup failed (${response.status}): ${detail.slice(0, 200)}`);
    throw unavailable();
  }

  const payload = (await response.json()) as {
    voices?: Array<{ name?: string; languageCodes?: string[]; ssmlGender?: string }>;
  };
  const voices = payload.voices ?? [];
  if (voices.length === 0) {
    console.warn(`[TTS] no voices for ${languageCode}`);
    throw unavailable();
  }

  // Female first: the Bangla voice this app promises is female.
  const chosen = voices.find((voice) => voice.ssmlGender === 'FEMALE') ?? voices[0];
  const choice: VoiceChoice = {
    name: chosen.name ?? '',
    languageCode: chosen.languageCodes?.[0] ?? languageCode,
  };
  voiceByLanguage.set(languageCode, choice);
  return choice;
}

export interface SynthesizedSpeech {
  audio_base64: string;
  mime_type: string;
  voice: string;
  language: string;
  cached: boolean;
}

export async function synthesizeSpeech(
  text: string,
  languageCode = 'bn-BD',
): Promise<SynthesizedSpeech> {
  const clean = text.trim();
  if (!clean) {
    throw new AppError(400, 'validation_error', 'Text is required', undefined, 'পড়ার জন্য লেখা দিন।');
  }
  if (clean.length > MAX_CHARS) {
    throw new AppError(
      400,
      'validation_error',
      `Text must be at most ${MAX_CHARS} characters`,
      undefined,
      `লেখাটি ${MAX_CHARS} অক্ষরের মধ্যে রাখুন।`,
    );
  }

  const language = languageCode.startsWith('en') ? 'en-US' : 'bn-BD';
  const cacheKey = `${language}\u0000${clean}`;
  const hit = audioCache.get(cacheKey);
  if (hit) {
    return {
      audio_base64: hit.audio,
      mime_type: hit.mime,
      voice: hit.voice,
      language,
      cached: true,
    };
  }

  // The sidecar speaks Bangla only; English answers keep the Google path.
  if (language === 'bn-BD') {
    const local = await synthesizeLocally(clean);
    if (local) {
      return remember(cacheKey, local.audio_base64, local.mime_type, local.voice, language);
    }
  }

  const key = apiKey();
  if (!key) throw unavailable();

  const voice = await pickVoice(language, key);
  const response = await fetch(`${TTS_BASE}/text:synthesize?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: { text: clean },
      voice: { languageCode: voice.languageCode, name: voice.name },
      audioConfig: { audioEncoding: 'MP3', speakingRate: 0.95, pitch: 0 },
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    console.warn(`[TTS] synthesis failed (${response.status}): ${detail.slice(0, 200)}`);
    throw unavailable();
  }

  const payload = (await response.json()) as { audioContent?: string };
  if (!payload.audioContent) {
    console.warn('[TTS] response had no audioContent');
    throw unavailable();
  }

  return remember(cacheKey, payload.audioContent, 'audio/mpeg', voice.name, language);
}
