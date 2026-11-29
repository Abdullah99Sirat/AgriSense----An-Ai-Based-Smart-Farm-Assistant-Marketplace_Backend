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

  it('still falls through to the cloud voice when the sidecar is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );

    // No Google credentials in the test environment, so the chain ends at the
    // "unavailable" error — which is the point: an unreachable sidecar is not
    // the same thing as unreadable text.
    const error = await synthesizeSpeech('আপনার ধানে ব্লাস্ট রোগ হয়েছে।', 'bn-BD', 'FEMALE').catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(503);
  });
});
