import { Request, Response } from 'express';
import prisma from '../config/db';
import { AppError } from '../lib/errors';
import { isVendorVerified } from '../lib/serializers';
import type { AuthRequest } from '../middleware/authMiddleware';
import { startNewsIngest } from '../services/newsIngest';

/** The enum values the app can render; anything else is a client mistake. */
const CATEGORIES = ['DISEASE', 'PEST', 'VIRUS', 'NUTRIENT_DEFICIENCY', 'WEATHER', 'MARKET', 'ADVISORY'] as const;
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;

function pickCategory(value: unknown): (typeof CATEGORIES)[number] {
  const candidate = typeof value === 'string' ? value.trim().toUpperCase().replace(/[-\s]/g, '_') : '';
  return (CATEGORIES as readonly string[]).includes(candidate)
    ? (candidate as (typeof CATEGORIES)[number])
    : 'DISEASE';
}

function pickSeverity(value: unknown): (typeof SEVERITIES)[number] {
  const candidate = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return (SEVERITIES as readonly string[]).includes(candidate)
    ? (candidate as (typeof SEVERITIES)[number])
    : 'LOW';
}

/** Wire shape the Flutter `NewsItem.fromJson` already expects. */
function toWire(item: {
  id: string;
  titleBn: string;
  titleEn: string | null;
  summaryBn: string;
  summaryEn: string | null;
  symptomsBn: string | null;
  advisedActionBn: string | null;
  category: string;
  crop: string | null;
  severity: string;
  affectedDistricts: string[];
  sourceName: string;
  sourceUrl: string | null;
  verifiedBy: string | null;
  publishedAt: Date | null;
  imageUrls: string[];
  isUrgent: boolean;
}, isRead: boolean) {
  return {
    id: item.id,
    title_bn: item.titleBn,
    title_en: item.titleEn,
    summary_bn: item.summaryBn,
    summary_en: item.summaryEn,
    symptoms_bn: item.symptomsBn,
    advised_action_bn: item.advisedActionBn,
    category: item.category.toLowerCase(),
    crop: item.crop,
    severity: item.severity.toLowerCase(),
    affected_districts: item.affectedDistricts,
    source: { name: item.sourceName, url: item.sourceUrl },
    verified_by: item.verifiedBy,
    published_at: (item.publishedAt ?? new Date()).toISOString(),
    images: item.imageUrls,
    is_urgent: item.isUrgent,
    read: isRead,
  };
}

/**
 * Published items only, newest first. Drafts and archived rows are filtered in
 * the query itself rather than in the client, so an unapproved item cannot leak
 * to a farmer through any code path.
 */
export const listNews = async (req: AuthRequest, res: Response): Promise<void> => {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
  const crop = typeof req.query.crop === 'string' ? req.query.crop : undefined;
  const requestedCategory =
    typeof req.query.category === 'string' ? req.query.category.trim().toUpperCase().replace(/[-\s]/g, '_') : '';
  const category = (CATEGORIES as readonly string[]).includes(requestedCategory)
    ? (requestedCategory as (typeof CATEGORIES)[number])
    : undefined;

  const where = {
    status: 'PUBLISHED' as const,
    ...(crop ? { crop } : {}),
    ...(category ? { category } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.newsItem.findMany({
      where,
      orderBy: [{ isUrgent: 'desc' }, { publishedAt: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.newsItem.count({ where }),
  ]);

  const readIds = new Set<string>();
  if (req.user?.id && items.length > 0) {
    const reads = await prisma.newsRead.findMany({
      where: { userId: req.user.id, newsId: { in: items.map((i) => i.id) } },
      select: { newsId: true },
    });
    for (const read of reads) readIds.add(read.newsId);
  }

  res.status(200).json({
    success: true,
    page,
    total,
    items: items.map((item) => toWire(item, readIds.has(item.id))),
  });
};

export const getNews = async (req: AuthRequest, res: Response): Promise<void> => {
  const item = await prisma.newsItem.findUnique({ where: { id: String(req.params.id) } });
  if (!item || item.status !== 'PUBLISHED') {
    throw new AppError(404, 'not_found', 'News item not found', undefined, 'খবরটি পাওয়া যায়নি।');
  }

  const read = req.user?.id
    ? await prisma.newsRead.findUnique({
        where: { newsId_userId: { newsId: item.id, userId: req.user.id } },
      })
    : null;

  res.status(200).json({ success: true, item: toWire(item, Boolean(read)) });
};

/** FR-46: idempotent read receipt. */
export const markNewsRead = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) throw new AppError(401, 'unauthenticated', 'Authentication required');
  const newsId = String(req.params.id);

  const item = await prisma.newsItem.findUnique({ where: { id: newsId }, select: { id: true } });
  if (!item) {
    throw new AppError(404, 'not_found', 'News item not found', undefined, 'খবরটি পাওয়া যায়নি।');
  }

  await prisma.newsRead.upsert({
    where: { newsId_userId: { newsId, userId } },
    create: { newsId, userId },
    update: {},
  });

  res.status(204).send();
};

/**
 * Products shown under a disease item (FR-49).
 *
 * These are the in-stock catalogue entries, not a claim that a product treats
 * this specific disease — the corpus does not model that link, and inventing it
 * would be a safety problem.
 */
export const getNewsProducts = async (req: Request, res: Response): Promise<void> => {
  const item = await prisma.newsItem.findUnique({
    where: { id: String(req.params.id) },
    select: { crop: true, category: true },
  });
  if (!item) {
    throw new AppError(404, 'not_found', 'News item not found', undefined, 'খবরটি পাওয়া যায়নি।');
  }

  const products = await prisma.product.findMany({
    where: {
      stockLevel: { gt: 0 },
      ...(item.category === 'PEST' || item.category === 'DISEASE'
        ? { category: { in: ['Pesticide', 'Fungicide'] } }
        : {}),
    },
    include: { vendor: { include: { user: { select: { name: true } } } } },
    orderBy: { rating: 'desc' },
    take: 6,
  });

  res.status(200).json({
    success: true,
    products: products.map((product) => ({
      id: product.id,
      name: product.name,
      category: product.category,
      price: Math.round(product.price),
      stock: product.stockLevel,
      in_stock: product.stockLevel > 0,
      description: product.description,
      image_url: product.imageUrl,
      vendor: {
        id: product.vendorId,
        shop_name: product.vendor?.shopName ?? '',
        verified: isVendorVerified(product.vendor?.verificationStatus),
        rating: product.rating,
      },
    })),
  });
};

/** Expert/admin authoring. Always creates a DRAFT unless publish is explicit. */
export const createNews = async (req: AuthRequest, res: Response): Promise<void> => {
  const userId = req.user?.id;
  if (!userId) throw new AppError(401, 'unauthenticated', 'Authentication required');

  const body = req.body as Record<string, unknown>;
  const titleBn = typeof body.title_bn === 'string' ? body.title_bn.trim() : '';
  const summaryBn = typeof body.summary_bn === 'string' ? body.summary_bn.trim() : '';
  if (titleBn.length < 3 || summaryBn.length < 10) {
    throw new AppError(
      400,
      'validation_error',
      'title_bn and summary_bn are required',
      undefined,
      'শিরোনাম ও সারসংক্ষেপ লিখুন।',
    );
  }

  const publish = body.publish === true;
  const category = pickCategory(body.category);
  const severity = pickSeverity(body.severity);

  const item = await prisma.newsItem.create({
    data: {
      titleBn,
      titleEn: typeof body.title_en === 'string' ? body.title_en : null,
      summaryBn,
      summaryEn: typeof body.summary_en === 'string' ? body.summary_en : null,
      symptomsBn: typeof body.symptoms_bn === 'string' ? body.symptoms_bn : null,
      advisedActionBn: typeof body.advised_action_bn === 'string' ? body.advised_action_bn : null,
      category,
      severity,
      crop: typeof body.crop === 'string' && body.crop ? body.crop : null,
      sourceName: typeof body.source === 'string' && body.source ? body.source : 'AgriSense',
      sourceUrl: typeof body.source_url === 'string' ? body.source_url : null,
      verifiedBy: typeof body.verified_by === 'string' ? body.verified_by : null,
      isUrgent: body.is_urgent === true,
      status: publish ? 'PUBLISHED' : 'DRAFT',
      publishedAt: publish ? new Date() : null,
      authorId: userId,
    },
  });

  res.status(201).json({ success: true, item: toWire(item, false) });
};

/**
 * Starts a pull of the configured feeds and returns without waiting.
 *
 * The scraper is throttled on purpose, so a full run can take half a minute and
 * would sit close to an HTTP timeout. The work is idempotent and logged, so the
 * admin is told it started (202) rather than being made to hold the request
 * open. A strong agriculture term in the title still publishes immediately;
 * everything else lands in the draft queue for a human.
 */
export const ingestNews = async (_req: AuthRequest, res: Response): Promise<void> => {
  const started = startNewsIngest('manual');
  res.status(202).json({
    success: true,
    status: started ? 'started' : 'already_running',
  });
};
