import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '../src/lib/errors';
import { synthesizeSpeech } from '../src/services/ttsService';

/**
 * The sidecar answers 422 when the phonemiser produces no audio for a text
 * ("!!!" is the cheap example). That is an answer about the text, not a failure
 * of the service, so it must not be flattened into the 503 that means "speech
 * is unavailable" — the app shows a different message for each.
 */
describe('speech fallback chain', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('passes a 422 from the sidecar through instead of reporting 503', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"empty_synthesis"}', { status: 422 })),
    );

    const error = await synthesizeSpeech('!!!', 'bn-BD', 'FEMALE').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(422);
    expect((error as AppError).code).toBe('tts_empty');
  });

  it('actually reaches the cloud voice when the sidecar is unreachable', async () => {
    // A fresh module so the API key is read after stubEnv, and a text no other
    // test uses so the disk cache cannot answer for the network.
    vi.stubEnv('GOOGLE_TTS_API_KEY', 'test-key');
    vi.resetModules();

    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('127.0.0.1:5050')) throw new Error('ECONNREFUSED');
        if (url.includes('/voices')) {
          return new Response(
            JSON.stringify({
              voices: [{ name: 'bn-BD-Standard-A', languageCodes: ['bn-BD'], ssmlGender: 'FEMALE' }],
            }),
            { status: 200 },
          );
        }
        if (url.includes(':synthesize')) {
          return new Response(
            JSON.stringify({ audioContent: Buffer.from('fake-mp3-bytes').toString('base64') }),
            { status: 200 },
          );
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const { synthesizeSpeech: fresh } = await import('../src/services/ttsService.js');
    const result = await fresh(`আপনার ধানে রোগ হয়েছে ${Date.now()}.`, 'bn-BD', 'FEMALE');

    // Compare parsed hosts, not substrings: `includes('example.com')` also
    // matches evil.example.com.evil.test, which is exactly the check CodeQL
    // flags — and it is a weaker assertion than the one we want anyway.
    const hosts = calls.map((u) => {
      try {
        return new URL(u).host;
      } catch {
        return '';
      }
    });
    expect(hosts).toContain('127.0.0.1:5050');
    expect(hosts).toContain('texttospeech.googleapis.com');
    expect(result.voice).toBe('bn-BD-Standard-A');
    expect(result.audio_base64).toBe(Buffer.from('fake-mp3-bytes').toString('base64'));
  });
});
