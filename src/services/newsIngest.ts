import prisma from '../config/db';
import { env } from '../config/env';
import { AppError } from '../lib/errors';
import {
  classifyAgriculture,
  guessCategory,
  parseRss,
  plainText,
} from './rssService';

const DAY_MS = 86_400_000;
/// Feeds occasionally stamp an item a few minutes ahead; only reject real
/// time-travel.
const FUTURE_TOLERANCE_MS = 6 * 3_600_000;

export interface NewsIngestResult {
  feeds: number;
  created: number;
  published: number;
  drafts: number;
  skipped: number;
  rejected: number;
  stale: number;
}

/**
 * The one ingest path. The admin route and the daily scheduler both call this,
 * so a manual run and a scheduled run can never drift apart.
 */
export async function runNewsIngest(now: Date = new Date()): Promise<NewsIngestResult> {
  const feeds = env.RSS_FEEDS.split(',')
    .map((feed) => feed.trim())
    .filter(Boolean);

  if (feeds.length === 0) {
    throw new AppError(
      503,
      'rss_not_configured',
      'RSS_FEEDS is empty',
      undefined,
      'কোনো সংবাদ উৎস এখনো যুক্ত হয়নি।',
    );
  }

  const oldestAllowed = now.getTime() - env.NEWS_MAX_AGE_DAYS * DAY_MS;
  const newestAllowed = now.getTime() + FUTURE_TOLERANCE_MS;
  const result: NewsIngestResult = {
    feeds: feeds.length,
    created: 0,
    published: 0,
    drafts: 0,
    skipped: 0,
    rejected: 0,
    stale: 0,
  };

  for (const feed of feeds) {
    let xml = '';
    try {
      const response = await fetch(feed, {
        headers: { Accept: 'application/rss+xml, application/xml' },
      });
      if (!response.ok) continue;
      xml = await response.text();
    } catch {
      continue;
    }

    const host = (() => {
      try {
        return new URL(feed).host;
      } catch {
        return feed;
      }
    })();

    for (const item of parseRss(xml)) {
      const gate = classifyAgriculture(item.title, item.summary);
      if (gate === 'reject') {
        result.rejected += 1;
        continue;
      }

      // A daily feed is only useful if the dates it shows are real. An item
      // with no date, or one that is days old, is dropped rather than served
      // with "now" as its timestamp.
      const publishedAt = item.publishedAt;
      if (
        !publishedAt ||
        publishedAt.getTime() < oldestAllowed ||
        publishedAt.getTime() > newestAllowed
      ) {
        result.stale += 1;
        continue;
      }

      const externalId = `rss:${item.link}`.slice(0, 290);
      const existing = await prisma.newsItem.findUnique({
        where: { externalId },
        select: { id: true },
      });
      if (existing) {
        result.skipped += 1;
        continue;
      }

      // Only a strong term in the title publishes on its own; everything else
      // waits for a human, which is the existing contract for this table.
      const publish = gate === 'auto';

      await prisma.newsItem.create({
        data: {
          titleBn: plainText(item.title).slice(0, 190),
          summaryBn: plainText(item.summary).slice(0, 2000),
          category: guessCategory(item.title, item.summary),
          sourceName: host,
          sourceUrl: item.link,
          externalId,
          status: publish ? 'PUBLISHED' : 'DRAFT',
          publishedAt,
        },
      });

      result.created += 1;
      if (publish) result.published += 1;
      else result.drafts += 1;
    }
  }

  return result;
}
