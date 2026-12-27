-- P34: WhatsApp AI 全自动托管（真实口吻学习、自动接待、待办与跟进、每日总结、实验室进阶推送与审计记录）

ALTER TABLE "WaChat"
  ADD COLUMN IF NOT EXISTS "autopilotMode" TEXT NOT NULL DEFAULT 'inherit',
  ADD COLUMN IF NOT EXISTS "autopilotPausedUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "autopilotLastReplyAt" TIMESTAMP(3);

ALTER TABLE "WaMessage"
  ADD COLUMN IF NOT EXISTS "sendSource" TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS "autopilotRunId" TEXT;

CREATE INDEX IF NOT EXISTS "WaMessage_accountId_fromMe_sendSource_timestamp_idx"
  ON "WaMessage"("accountId", "fromMe", "sendSource", "timestamp");

-- 历史数据回填：先前通过 CRM 发出的消息（sentById 非空）标为 crm_manual，避免与手机端手发混淆
UPDATE "WaMessage"
SET "sendSource" = 'crm_manual'
WHERE "fromMe" = true AND "sentById" IS NOT NULL AND "sendSource" = 'manual';

-- 历史数据回填：已知的系统快捷发送模板（报价单/产品卡/表单链接）标为 system，口吻学习时直接过滤
UPDATE "WaMessage"
SET "sendSource" = 'system'
WHERE "fromMe" = true
  AND (
    "body" LIKE '%/s/q/%'
    OR "body" LIKE '%/s/p/%'
    OR "body" LIKE '%/s/i/%'
    OR "body" LIKE '%/s/ship/%'
    OR "body" LIKE 'Please find our quotation%'
    OR "body" LIKE 'To quote you accurately, could you fill in this short inquiry form%'
    OR "body" LIKE 'Please confirm the consignee / shipping details here%'
  );

CREATE TABLE IF NOT EXISTS "WaAutopilotConfig" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "disclaimerAcceptedAt" TIMESTAMP(3),
  "disclaimerVersion" TEXT,
  "disclaimerIp" TEXT,
  "replyDelaySec" INTEGER NOT NULL DEFAULT 25,
  "humanTakeoverPauseMin" INTEGER NOT NULL DEFAULT 60,
  "maxDailyRepliesPerChat" INTEGER NOT NULL DEFAULT 20,
  "activeHoursEnabled" BOOLEAN NOT NULL DEFAULT false,
  "activeHoursStart" TEXT NOT NULL DEFAULT '09:00',
  "activeHoursEnd" TEXT NOT NULL DEFAULT '22:00',
  "autoCreateTodo" BOOLEAN NOT NULL DEFAULT true,
  "autoWriteFollowUp" BOOLEAN NOT NULL DEFAULT true,
  "followUpQuietMin" INTEGER NOT NULL DEFAULT 30,
  "dailyDigestEnabled" BOOLEAN NOT NULL DEFAULT true,
  "dailyDigestTime" TEXT NOT NULL DEFAULT '18:30',
  "dailyDigestLastDate" TEXT,
  "customSystemPrompt" TEXT,
  "labAutoPushEnabled" BOOLEAN NOT NULL DEFAULT false,
  "labRiskAcceptedAt" TIMESTAMP(3),
  "labPushProducts" BOOLEAN NOT NULL DEFAULT false,
  "labPushProductPrice" BOOLEAN NOT NULL DEFAULT false,
  "labPushQuotations" BOOLEAN NOT NULL DEFAULT false,
  "labPushForms" BOOLEAN NOT NULL DEFAULT false,
  "labPushFiles" BOOLEAN NOT NULL DEFAULT false,
  "labAllowedFileCategories" TEXT[] NOT NULL DEFAULT ARRAY['QUOTE', 'CERT', 'PHOTO']::TEXT[],
  "scopeMode" TEXT NOT NULL DEFAULT 'linked_customers',
  "includeUnlinked" BOOLEAN NOT NULL DEFAULT false,
  "scopeGrades" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "scopeStatusIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "scopeTags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "allowChatIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "blockChatIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "blockPhones" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "toneMode" TEXT NOT NULL DEFAULT 'learned',
  "tonePreset" TEXT NOT NULL DEFAULT 'friendly_pro',
  "toneCustomRules" TEXT,
  "toneForbiddenWords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "learnIncludeCrmManual" BOOLEAN NOT NULL DEFAULT true,
  "learnAutoRefresh" BOOLEAN NOT NULL DEFAULT true,
  "learnedStyle" JSONB,
  "learnedAt" TIMESTAMP(3),
  "learnedSampleCount" INTEGER NOT NULL DEFAULT 0,
  "filteredOutCount" INTEGER NOT NULL DEFAULT 0,
  "receptionFlow" JSONB,
  "escalationKeywords" TEXT[] NOT NULL DEFAULT ARRAY['complaint', 'refund', 'cancel', 'urgent', 'manager', 'bank account', '投诉', '退款', '换账号']::TEXT[],
  "unknownInfoPolicy" TEXT NOT NULL DEFAULT 'acknowledge_and_todo',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WaAutopilotConfig_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WaAutopilotConfig_userId_key" ON "WaAutopilotConfig"("userId");
CREATE UNIQUE INDEX IF NOT EXISTS "WaAutopilotConfig_accountId_key" ON "WaAutopilotConfig"("accountId");
CREATE INDEX IF NOT EXISTS "WaAutopilotConfig_tenantId_enabled_idx" ON "WaAutopilotConfig"("tenantId", "enabled");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotConfig_tenantId_fkey') THEN
    ALTER TABLE "WaAutopilotConfig" ADD CONSTRAINT "WaAutopilotConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotConfig_userId_fkey') THEN
    ALTER TABLE "WaAutopilotConfig" ADD CONSTRAINT "WaAutopilotConfig_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotConfig_accountId_fkey') THEN
    ALTER TABLE "WaAutopilotConfig" ADD CONSTRAINT "WaAutopilotConfig_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "WaAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "WaAutopilotRun" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "configId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "chatId" TEXT,
  "customerId" TEXT,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "triggerMsgIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "triggerSnippet" TEXT,
  "customerIntent" TEXT,
  "receptionStage" TEXT,
  "confidence" INTEGER,
  "reasoning" TEXT,
  "escalated" BOOLEAN NOT NULL DEFAULT false,
  "escalationReason" TEXT,
  "replyText" TEXT,
  "replyMessageIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "dataReads" JSONB NOT NULL DEFAULT '[]',
  "actionsTaken" JSONB NOT NULL DEFAULT '[]',
  "durationMs" INTEGER,
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WaAutopilotRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WaAutopilotRun_tenantId_userId_createdAt_idx" ON "WaAutopilotRun"("tenantId", "userId", "createdAt");
CREATE INDEX IF NOT EXISTS "WaAutopilotRun_configId_kind_createdAt_idx" ON "WaAutopilotRun"("configId", "kind", "createdAt");
CREATE INDEX IF NOT EXISTS "WaAutopilotRun_chatId_kind_createdAt_idx" ON "WaAutopilotRun"("chatId", "kind", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotRun_tenantId_fkey') THEN
    ALTER TABLE "WaAutopilotRun" ADD CONSTRAINT "WaAutopilotRun_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotRun_configId_fkey') THEN
    ALTER TABLE "WaAutopilotRun" ADD CONSTRAINT "WaAutopilotRun_configId_fkey" FOREIGN KEY ("configId") REFERENCES "WaAutopilotConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotRun_accountId_fkey') THEN
    ALTER TABLE "WaAutopilotRun" ADD CONSTRAINT "WaAutopilotRun_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "WaAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotRun_userId_fkey') THEN
    ALTER TABLE "WaAutopilotRun" ADD CONSTRAINT "WaAutopilotRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotRun_chatId_fkey') THEN
    ALTER TABLE "WaAutopilotRun" ADD CONSTRAINT "WaAutopilotRun_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "WaChat"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotRun_customerId_fkey') THEN
    ALTER TABLE "WaAutopilotRun" ADD CONSTRAINT "WaAutopilotRun_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "WaAutopilotDigest" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "configId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "dateKey" TEXT NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "chatCount" INTEGER NOT NULL DEFAULT 0,
  "replyCount" INTEGER NOT NULL DEFAULT 0,
  "todoCount" INTEGER NOT NULL DEFAULT 0,
  "followupCount" INTEGER NOT NULL DEFAULT 0,
  "escalatedCount" INTEGER NOT NULL DEFAULT 0,
  "labPushCount" INTEGER NOT NULL DEFAULT 0,
  "summary" TEXT NOT NULL,
  "chatSummaries" JSONB NOT NULL DEFAULT '[]',
  "notificationId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WaAutopilotDigest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WaAutopilotDigest_configId_dateKey_key" ON "WaAutopilotDigest"("configId", "dateKey");
CREATE INDEX IF NOT EXISTS "WaAutopilotDigest_tenantId_userId_createdAt_idx" ON "WaAutopilotDigest"("tenantId", "userId", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotDigest_tenantId_fkey') THEN
    ALTER TABLE "WaAutopilotDigest" ADD CONSTRAINT "WaAutopilotDigest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotDigest_configId_fkey') THEN
    ALTER TABLE "WaAutopilotDigest" ADD CONSTRAINT "WaAutopilotDigest_configId_fkey" FOREIGN KEY ("configId") REFERENCES "WaAutopilotConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'WaAutopilotDigest_userId_fkey') THEN
    ALTER TABLE "WaAutopilotDigest" ADD CONSTRAINT "WaAutopilotDigest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
