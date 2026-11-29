-- Bring the migration history in line with prisma/schema.prisma.
--
-- Four models were added to the schema without a migration: OrderEvent,
-- VendorRating, NewsItem and NewsRead. Order gained five columns and Vendor
-- gained the rating aggregate. Any database built from migrations alone was
-- missing all of it, which is why the test suite failed with
-- P2022 "column Vendor.rating does not exist".
--
-- Three things from `prisma migrate diff` are deliberately NOT applied:
--
--   1. DROP INDEX knowledge_chunks_crop_idx - the index exists and the schema
--      simply never declared it. It is declared now, so this stays.
--   2. DROP INDEX knowledge_chunks_embedding_idx - a pgvector HNSW index.
--      Prisma cannot express one in the schema, so the diff will always want to
--      drop it. Dropping it turns every RAG lookup into a full scan.
--   3. ALTER COLUMN knowledge_chunks.id DROP DEFAULT - prisma/seedKnowledge.ts
--      inserts rows without an id and relies on gen_random_uuid(). The default
--      stays.
--
-- Statements are written to be re-runnable so this migration is safe on a
-- database that was previously populated with `prisma db push`.

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "NewsCategory" AS ENUM ('DISEASE', 'PEST', 'VIRUS', 'NUTRIENT_DEFICIENCY', 'WEATHER', 'MARKET', 'ADVISORY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "NewsSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'URGENT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "NewsStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable
ALTER TABLE "Order"
  ADD COLUMN IF NOT EXISTS "clientUuid" UUID,
  ADD COLUMN IF NOT EXISTS "note" TEXT,
  ADD COLUMN IF NOT EXISTS "orderNo" VARCHAR(24),
  ADD COLUMN IF NOT EXISTS "placedVia" VARCHAR(10) NOT NULL DEFAULT 'touch',
  ADD COLUMN IF NOT EXISTS "vendorId" UUID;

-- AlterTable
ALTER TABLE "Vendor"
  ADD COLUMN IF NOT EXISTS "rating" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "ratingCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE IF NOT EXISTS "OrderEvent" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "status" VARCHAR(30) NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "VendorRating" (
    "id" UUID NOT NULL,
    "vendorId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VendorRating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewsItem" (
    "id" UUID NOT NULL,
    "titleBn" VARCHAR(200) NOT NULL,
    "titleEn" VARCHAR(200),
    "summaryBn" TEXT NOT NULL,
    "summaryEn" TEXT,
    "symptomsBn" TEXT,
    "advisedActionBn" TEXT,
    "category" "NewsCategory" NOT NULL DEFAULT 'DISEASE',
    "crop" VARCHAR(40),
    "severity" "NewsSeverity" NOT NULL DEFAULT 'LOW',
    "affectedDistricts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceName" VARCHAR(160) NOT NULL,
    "sourceUrl" TEXT,
    "verifiedBy" VARCHAR(120),
    "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isUrgent" BOOLEAN NOT NULL DEFAULT false,
    "status" "NewsStatus" NOT NULL DEFAULT 'DRAFT',
    "externalId" VARCHAR(300),
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "authorId" UUID,

    CONSTRAINT "NewsItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NewsRead" (
    "newsId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsRead_pkey" PRIMARY KEY ("newsId","userId")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OrderEvent_orderId_idx" ON "OrderEvent"("orderId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "VendorRating_vendorId_idx" ON "VendorRating"("vendorId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "VendorRating_vendorId_userId_key" ON "VendorRating"("vendorId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "NewsItem_externalId_key" ON "NewsItem"("externalId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewsItem_status_publishedAt_idx" ON "NewsItem"("status", "publishedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewsItem_category_idx" ON "NewsItem"("category");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewsItem_crop_idx" ON "NewsItem"("crop");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewsItem_authorId_idx" ON "NewsItem"("authorId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NewsRead_userId_idx" ON "NewsRead"("userId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Order_orderNo_key" ON "Order"("orderNo");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Order_clientUuid_key" ON "Order"("clientUuid");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Order_vendorId_idx" ON "Order"("vendorId");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "Order" ADD CONSTRAINT "Order_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "OrderEvent" ADD CONSTRAINT "OrderEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "VendorRating" ADD CONSTRAINT "VendorRating_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "NewsItem" ADD CONSTRAINT "NewsItem_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "NewsRead" ADD CONSTRAINT "NewsRead_newsId_fkey" FOREIGN KEY ("newsId") REFERENCES "NewsItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "NewsRead" ADD CONSTRAINT "NewsRead_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
