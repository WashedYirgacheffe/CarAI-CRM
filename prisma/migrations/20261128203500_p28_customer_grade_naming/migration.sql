-- P28: 客户等级(S/A/B/C/D)、展会待补公司名、联系人称呼与标准档案/微信备注模板
ALTER TABLE "Tenant"
  ADD COLUMN IF NOT EXISTS "customerNameTemplate" TEXT;

ALTER TABLE "Customer"
  ADD COLUMN IF NOT EXISTS "grade" TEXT,
  ADD COLUMN IF NOT EXISTS "companyPending" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "Customer_tenantId_grade_idx" ON "Customer"("tenantId", "grade");

ALTER TABLE "Contact"
  ADD COLUMN IF NOT EXISTS "nickname" TEXT;
