-- CreateTable
CREATE TABLE "ShopWaLogin" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShopWaLogin_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShopWaLogin_code_idx" ON "ShopWaLogin"("code");

-- CreateIndex
CREATE INDEX "ShopWaLogin_phone_createdAt_idx" ON "ShopWaLogin"("phone", "createdAt");
