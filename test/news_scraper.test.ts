import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  parseArticle,
  parseBanglaDate,
  parseListing,
  scrapeSourceName,
} from '../src/services/newsScraper';
import { classifyAgriculture } from '../src/services/rssService';

/// The fixtures are trimmed copies of the live markup, so the parsers are
/// tested against what the site actually serves rather than a guess at it.
const fixture = (name: string): string =>
  readFileSync(join(process.cwd(), 'test', 'fixtures', name), 'utf8');

describe('krishibarta24 listing parser', () => {
  it('extracts every article card with its headline', () => {
    const items = parseListing(fixture('krishibarta-listing.html'));

    expect(items.map((item) => item.url)).toEqual([
      'https://www.krishibarta24.com/cultivation/news/505',
      'https://www.krishibarta24.com/cultivation/news/502',
      'https://www.krishibarta24.com/cultivation/news/501',
    ]);
    expect(items[0].title).toBe(
      'দিনাজপুরে আগাম শীতকালীন সবজি চাষে ব্যস্ত কৃষকরা',
    );
    expect(items[2].title).toBe('পেঁয়াজের পচন ঠেকাতে কৃষকদের পরামর্শ');
  });

  it('keeps one copy of a story that appears twice on the page', () => {
    const items = parseListing(fixture('krishibarta-listing.html'));
    expect(items.filter((item) => item.url.endsWith('/news/505'))).toHaveLength(1);
    expect(items.map((item) => item.title)).not.toContain('ডুপ্লিকেট কার্ড');
  });

  it('ignores video links and links without a headline', () => {
    const items = parseListing(fixture('krishibarta-listing.html'));
    expect(items.map((item) => item.url)).not.toContain(
      'https://www.krishibarta24.com/video-gallery/bangladesh/1650',
    );
    expect(items.map((item) => item.url)).not.toContain(
      'https://www.krishibarta24.com/cultivation/news/499',
    );
  });
});

describe('krishibarta24 article parser', () => {
  const article = parseArticle(
    fixture('krishibarta-article.html'),
    'https://www.krishibarta24.com/cultivation/news/505',
  );

  it('reads the headline and image from Open Graph', () => {
    expect(article.title).toBe('দিনাজপুরে আগাম শীতকালীন সবজি চাষে ব্যস্ত কৃষকরা');
    expect(article.imageUrl).toBe(
      'https://www.krishibarta24.com/public/images/2026-10/lead.jpg',
    );
  });

  it('uses the lead paragraph as the summary, not the whole body', () => {
    expect(article.summary).toBe(
      'দিনাজপুরে আধুনিক পদ্ধতি ব্যবহার করে আগাম জাতের শীতকালীন সবজি চাষে ব্যস্ত হয়ে পড়েছেন কৃষকরা।',
    );
    expect(article.summary).not.toContain('অতিরিক্ত উপপরিচালক');
  });

  it('turns the Bangla publish time into the real instant', () => {
    // প্রকাশ: ২২ অক্টোবর ২০২৬ | ১১:০২ in Dhaka (UTC+6) is 05:02 UTC.
    expect(article.publishedAt?.toISOString()).toBe('2026-10-22T05:02:00.000Z');
  });

  it('percent-encodes a Bangla image filename so the app can request it', () => {
    const withBanglaImage = parseArticle(
      '<html><head><meta property="og:image" content="https://www.krishibarta24.com/public/images/আলু.jpg" /></head></html>',
      'https://www.krishibarta24.com/cultivation/news/1',
    );
    expect(withBanglaImage.imageUrl).toBe(
      'https://www.krishibarta24.com/public/images/%E0%A6%86%E0%A6%B2%E0%A7%81.jpg',
    );
  });

  it('does not invent a date when the page omits one', () => {
    const withoutDate = parseArticle(
      '<html><head><meta property="og:title" content="ধান চাষ" /></head><body></body></html>',
      'https://www.krishibarta24.com/cultivation/news/1',
    );
    expect(withoutDate.publishedAt).toBeNull();
  });
});

describe('Bangla date parsing', () => {
  it('reads Bangla digits and month names', () => {
    expect(parseBanglaDate('২২ অক্টোবর ২০২৬ | ১১:০২')?.toISOString()).toBe(
      '2026-10-22T05:02:00.000Z',
    );
    expect(parseBanglaDate('১ জানুয়ারি ২০২৭ | ০০:৩০')?.toISOString()).toBe(
      '2026-12-31T18:30:00.000Z',
    );
  });

  it('returns null for an impossible date instead of rolling it over', () => {
    expect(parseBanglaDate('৩১ ফেব্রুয়ারি ২০২৬ | ১০:০০')).toBeNull();
    expect(parseBanglaDate('২২ অক্টোবর ২০২৬ | ২৫:০০')).toBeNull();
    expect(parseBanglaDate('সম্পাদকীয়')).toBeNull();
  });
});

describe('source attribution', () => {
  it('credits the publisher and falls back to the hostname', () => {
    expect(scrapeSourceName('https://www.krishibarta24.com/cultivation/news/505')).toBe(
      'কৃষি বার্তা ২৪',
    );
    expect(scrapeSourceName('https://example.org/news/1')).toBe('example.org');
  });
});

describe('the same agriculture gate applies to scraped items', () => {
  it('publishes the site’s own headline, since it names crops', () => {
    expect(classifyAgriculture('আলু নিয়ে কৃষকের হাহাকার, কেজিতে দাম কম', '')).toBe(
      'auto',
    );
  });

  it('still rejects a non-farming story that slipped onto the listing', () => {
    expect(classifyAgriculture('প্রধানমন্ত্রী বক্তব্য দিলেন', '')).toBe('reject');
  });
});
