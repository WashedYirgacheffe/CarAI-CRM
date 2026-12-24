-- AlterEnum
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'EnrollmentStatus' AND e.enumlabel = 'ABANDONED'
  ) THEN
    ALTER TYPE "EnrollmentStatus" ADD VALUE 'ABANDONED';
  END IF;
END $$;

-- AlterTable: MailSequence (未打开自动降频 & 连续未打开放弃)
ALTER TABLE "MailSequence" ADD COLUMN IF NOT EXISTS "unopenedFallback" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "MailSequence" ADD COLUMN IF NOT EXISTS "unopenedDelayDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "MailSequence" ADD COLUMN IF NOT EXISTS "unopenedMaxSends" INTEGER NOT NULL DEFAULT 12;

-- AlterTable: MailEnrollment (已发封数 & 首次打开时间)
ALTER TABLE "MailEnrollment" ADD COLUMN IF NOT EXISTS "sentCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "MailEnrollment" ADD COLUMN IF NOT EXISTS "openedAt" TIMESTAMP(3);

-- Backfill sentCount and openedAt from existing MailMessage rows
UPDATE "MailEnrollment" e
SET
  "sentCount" = COALESCE(m.cnt, 0),
  "openedAt" = COALESCE(e."openedAt", m.first_open)
FROM (
  SELECT
    "enrollmentId",
    COUNT(*)::INTEGER AS cnt,
    MIN("openedAt") AS first_open
  FROM "MailMessage"
  WHERE "enrollmentId" IS NOT NULL AND "folder" = 'SENT'
  GROUP BY "enrollmentId"
) m
WHERE e."id" = m."enrollmentId" AND (e."sentCount" = 0 OR e."openedAt" IS NULL);

-- CreateTable: Notification (站内通知历史)
CREATE TABLE IF NOT EXISTS "Notification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'system',
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "dedupeKey" TEXT,
    "readAt" TIMESTAMP(3),
    "pushedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable: PushSubscription (浏览器 Web Push 订阅)
CREATE TABLE IF NOT EXISTS "PushSubscription" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable: AppSetting (全局应用配置，如自动生成的 VAPID 密钥对)
CREATE TABLE IF NOT EXISTS "AppSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");
CREATE INDEX IF NOT EXISTS "Notification_tenantId_userId_readAt_createdAt_idx" ON "Notification"("tenantId", "userId", "readAt", "createdAt");
CREATE INDEX IF NOT EXISTS "Notification_tenantId_userId_createdAt_idx" ON "Notification"("tenantId", "userId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");
CREATE INDEX IF NOT EXISTS "PushSubscription_tenantId_userId_idx" ON "PushSubscription"("tenantId", "userId");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Notification_tenantId_fkey') THEN
    ALTER TABLE "Notification" ADD CONSTRAINT "Notification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Notification_userId_fkey') THEN
    ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PushSubscription_tenantId_fkey') THEN
    ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PushSubscription_userId_fkey') THEN
    ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
