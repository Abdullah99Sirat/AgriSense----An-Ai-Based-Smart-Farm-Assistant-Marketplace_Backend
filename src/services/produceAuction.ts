import { AppError } from '../lib/errors';
import prisma from '../config/db';
import { MAUND_KG, totalFor } from '../lib/auction';
import { notify } from './notifications';

/**
 * Closing the auction.
 *
 * A lot is sold when the 60-second window after its highest bid expires with no
 * higher bid. That moment is not tied to a request, so a small tick settles
 * whatever is due; the same function is what the tests call directly, so the
 * rule that sells a lot is the rule that is tested.
 *
 * Every claim is a conditional `updateMany`: two ticks, or a tick racing a bid,
 * can never sell the same lot twice or sell one that was withdrawn a moment
 * earlier. `CropSale.lotId` is unique as the last line of defence.
 */

export interface SettlementResult {
  sold: number;
  expired: number;
}

export async function settleDueLots(now: Date = new Date()): Promise<SettlementResult> {
  const due = await prisma.cropLot.findMany({
    where: {
      status: 'ACTIVE',
      currentBidderId: { not: null },
      currentBidPerMaund: { not: null },
      bidClosesAt: { lte: now },
    },
    select: {
      id: true,
      title: true,
      farmerId: true,
      quantityKg: true,
      currentBidderId: true,
      currentBidPerMaund: true,
      farmer: { select: { userId: true } },
      currentBidder: { select: { userId: true } },
    },
    take: 200,
  });

  let sold = 0;
  /** Deals to announce once the money is committed, never before. */
  const settled: Array<{
    title: string;
    rate: number;
    quantityKg: number;
    farmerUserId: string;
    buyerUserId: string | null;
  }> = [];

  for (const lot of due) {
    const vendorId = lot.currentBidderId!;
    const rate = lot.currentBidPerMaund!;

    const soldNow = await prisma.$transaction(async (tx) => {
      const claimed = await tx.cropLot.updateMany({
        where: {
          id: lot.id,
          status: 'ACTIVE',
          bidClosesAt: { lte: now },
          currentBidderId: vendorId,
          currentBidPerMaund: rate,
        },
        data: {
          status: 'SOLD',
          soldAt: now,
          soldPricePerMaund: rate,
          buyerVendorId: vendorId,
          // The clock is spent; leaving it set would make a sold lot look like
          // it is still counting down wherever the row is read.
          bidClosesAt: null,
        },
      });
      if (claimed.count === 0) return false;

      await tx.cropSale.upsert({
        where: { lotId: lot.id },
        update: {},
        create: {
          lotId: lot.id,
          farmerId: lot.farmerId,
          vendorId,
          quantityKg: lot.quantityKg,
          ratePerMaund: rate,
          total: totalFor(lot.quantityKg, rate),
        },
      });
      return true;
    });

    if (!soldNow) continue;
    sold += 1;
    settled.push({
      title: lot.title,
      rate,
      quantityKg: lot.quantityKg,
      farmerUserId: lot.farmer.userId,
      buyerUserId: lot.currentBidder?.userId ?? null,
    });
  }

  // Outside the transaction on purpose: a notification is a courtesy, and a
  // failure to store one must not roll back a sale that already happened.
  for (const deal of settled) {
    const maunds = Math.round((deal.quantityKg / MAUND_KG) * 10) / 10;
    const total = Math.round(totalFor(deal.quantityKg, deal.rate));
    await notify({
      userId: deal.farmerUserId,
      kind: 'auction',
      titleBn: 'আপনার ফসল নিলামে বিক্রি হয়েছে',
      bodyBn: `${deal.title} — ${maunds} মণ, ৳${deal.rate}/মণ, মোট ৳${total}।`,
    });
    if (deal.buyerUserId) {
      await notify({
        userId: deal.buyerUserId,
        kind: 'auction',
        titleBn: 'নিলামে আপনার দামেই ফসলটি এসেছে',
        bodyBn: `${deal.title} — ${maunds} মণ, ৳${deal.rate}/মণ, মোট ৳${total}।`,
      });
    }
  }

  // A lot nobody bid on simply runs out of time; one with a live bid already
  // sold above, so it is excluded here rather than closed under the bidder.
  const expired = await prisma.cropLot.updateMany({
    where: { status: 'ACTIVE', expiresAt: { lte: now }, currentBidderId: null },
    data: { status: 'EXPIRED' },
  });

  // Only the rows this statement just closed. `updatedAt` is the marker, so a
  // lot that expired yesterday is not announced again on every tick.
  if (expired.count > 0) {
    const closed = await prisma.cropLot.findMany({
      where: { status: 'EXPIRED', updatedAt: { gte: new Date(now.getTime() - 1_000) } },
      select: { title: true, farmer: { select: { userId: true } } },
      take: 200,
    });
    for (const lot of closed) {
      await notify({
        userId: lot.farmer.userId,
        kind: 'auction',
        titleBn: 'নিলামের সময় শেষ, কেউ দাম দেয়নি',
        bodyBn: `${lot.title} — আবার নিলামে দিতে পারেন।`,
      });
    }
  }

  return { sold, expired: expired.count };
}

/**
 * Ticks the settlement every ten seconds.
 *
 * A minute is the shortest window a bidder is promised, so ten seconds is fine:
 * the worst case is a lot closing ten seconds late, never early. `unref` keeps
 * the timer from holding a test process open.
 */
export function startAuctionScheduler(intervalMs = 10_000): NodeJS.Timeout {
  const timer = setInterval(() => {
    void settleDueLots().catch((error: unknown) => {
      console.warn('[auction] settlement tick failed:', error);
    });
  }, intervalMs);
  timer.unref?.();
  return timer;
}

/**
 * Used by the bid endpoint so a lot never accepts a bid after it is closed.
 *
 * The window check is the important one: the settlement tick runs every ten
 * seconds, so between the sixtieth second and the next tick a lot is still
 * `ACTIVE` while it is already decided. Without this a bid arriving in that gap
 * would reset the clock and steal a lot that had in fact been sold to the last
 * bidder — the bid arrives after the promise the auction made to them.
 */
export function ensureBiddable(
  lot: {
    status: string;
    expiresAt: Date;
    bidClosesAt: Date | null;
    currentBidderId: string | null;
  },
  now: Date,
): void {
  if (lot.status !== 'ACTIVE') {
    throw new AppError(409, 'lot_closed', 'This lot is no longer in the auction', undefined, 'এই ফসলটি আর নিলামে নেই।');
  }
  if (lot.expiresAt.getTime() <= now.getTime()) {
    throw new AppError(409, 'lot_expired', 'This lot has expired', undefined, 'এই ফসলের নিলামের সময় শেষ।');
  }
  if (
    lot.currentBidderId != null &&
    lot.bidClosesAt != null &&
    lot.bidClosesAt.getTime() <= now.getTime()
  ) {
    throw new AppError(
      409,
      'bid_window_closed',
      'The bidding window for this lot has closed',
      undefined,
      'এই ফসলের দাম দেওয়ার সময় শেষ হয়েছে।',
    );
  }
}
