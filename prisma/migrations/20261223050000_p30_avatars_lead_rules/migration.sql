-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "leadIntakeRules" JSONB;

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "avatarUrl" TEXT;
