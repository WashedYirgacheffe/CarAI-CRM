-- AlterTable
ALTER TABLE "Tenant"
ADD COLUMN "docLogoUrl" TEXT,
ADD COLUMN "docStampUrl" TEXT,
ADD COLUMN "docSignatureUrl" TEXT,
ADD COLUMN "docSalesContact" TEXT;

-- AlterTable
ALTER TABLE "TradeDoc"
ADD COLUMN "setId" TEXT,
ADD COLUMN "orderId" TEXT,
ADD COLUMN "customerId" TEXT,
ADD COLUMN "templateId" TEXT;

-- CreateTable
CREATE TABLE "TradeDocTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "createdById" TEXT,
    "name" TEXT NOT NULL,
    "docType" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileFormat" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sheetName" TEXT,
    "sheets" JSONB,
    "mapping" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradeDocTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TradeDoc_tenantId_setId_idx" ON "TradeDoc"("tenantId", "setId");

-- CreateIndex
CREATE INDEX "TradeDoc_tenantId_orderId_idx" ON "TradeDoc"("tenantId", "orderId");

-- CreateIndex
CREATE INDEX "TradeDocTemplate_tenantId_docType_updatedAt_idx" ON "TradeDocTemplate"("tenantId", "docType", "updatedAt");

-- AddForeignKey
ALTER TABLE "TradeDocTemplate" ADD CONSTRAINT "TradeDocTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TradeDocTemplate" ADD CONSTRAINT "TradeDocTemplate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
