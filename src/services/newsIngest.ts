import { Prisma } from '../generated/prisma/client';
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
  failed: number;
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
    failed: 0,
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
      // The deadline covers the body read as well as the request: a feed that
      // accepts the connection and then stalls would otherwise hold this loop —
      // and the admin request, and the scheduler's next run — indefinitely.
      const response = await fetch(feed, {
        headers: { Accept: 'application/rss+xml, application/xml' },
        signal: AbortSignal.timeout(env.RSS_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        result.failed += 1;
        continue;
      }
      xml = await response.text();
    } catch {
      result.failed += 1;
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
      // Classify what will actually be shown, not the feed's markup: an
      // attribute value or a tag name can satisfy a term that the rendered text
      // does not contain.
      const titleText = plainText(item.title);
      // `parseRss` falls back to the headline when a feed carries no
      // description, so the card has something to show. That fallback must not
      // reach the gate, or two weak words in a headline count twice and a
      // headline-only item is queued as if its body agreed with it.
      const summaryText = item.summary === item.title ? '' : plainText(item.summary);

      const gate = classifyAgriculture(titleText, summaryText);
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

      try {
        await prisma.newsItem.create({
          data: {
            titleBn: titleText.slice(0, 190),
            summaryBn: plainText(item.summary).slice(0, 2000),
            category: guessCategory(titleText, summaryText),
            sourceName: host,
            sourceUrl: item.link,
            externalId,
            status: publish ? 'PUBLISHED' : 'DRAFT',
            publishedAt,
          },
        });
      } catch (error) {
        // The check above is not a reservation: a scheduled run and a manual one
        // can both look before either inserts. The unique constraint is the real
        // guard, so losing that race means "already have it", not a failed run.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          result.skipped += 1;
          continue;
        }
        throw error;
      }

      result.created += 1;
      if (publish) result.published += 1;
      else result.drafts += 1;
    }
  }

  // An empty refresh and an outage produced the same counts, so an operator could
  // not tell a quiet news day from every feed being down.
  if (result.failed === result.feeds) {
    throw new AppError(
      502,
      'rss_unreachable',
      'Every configured feed failed',
      { failed: result.failed },
      'সংবাদের উৎসগুলোতে এখন পৌঁছানো যাচ্ছে না।',
    );
  }

  return result;
}
