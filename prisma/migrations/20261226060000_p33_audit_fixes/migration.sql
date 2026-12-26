-- AlterTable: ApiToken (只读标记)
ALTER TABLE "ApiToken" ADD COLUMN IF NOT EXISTS "readonly" BOOLEAN NOT NULL DEFAULT false;

-- Backfill existing readonly tokens (non-empty scopes with no outward/delete permissions)
UPDATE "ApiToken"
SET "readonly" = true
WHERE "allowOutward" = false
  AND "allowDelete" = false
  AND array_length("scopes", 1) > 0
  AND NOT ("scopes" && ARRAY['customer.create','customer.edit','customer.delete','customer.transfer','pool.claim','pool.assign','lead.create','lead.edit','lead.delete','lead.assign','opportunity.create','opportunity.edit','opportunity.delete','quotation.create','quotation.edit','quotation.delete','order.create','order.edit','order.delete','product.manage','approval.review','settings.company','settings.org','settings.role','settings.business']::text[]);

-- AlterTable: OrderPayment (银行扣费由我方承担/核销)
ALTER TABLE "OrderPayment" ADD COLUMN IF NOT EXISTS "feeAbsorbed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: MailMessage (是否自动/群发/休假自动回复邮件)
ALTER TABLE "MailMessage" ADD COLUMN IF NOT EXISTS "isAutomated" BOOLEAN NOT NULL DEFAULT false;
