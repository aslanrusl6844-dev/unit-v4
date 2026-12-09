-- CreateTable
CREATE TABLE "ShopWaOtpSend" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopWaOtpSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShopWaOtpSend_phone_createdAt_idx" ON "ShopWaOtpSend"("phone", "createdAt");

-- CreateIndex
CREATE INDEX "ShopWaOtpSend_createdAt_idx" ON "ShopWaOtpSend"("createdAt");
