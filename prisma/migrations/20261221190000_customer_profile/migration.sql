-- Профиль покупателя в аккаунте (раньше жил только в телефоне) и токен входа покупателя.
CREATE TABLE IF NOT EXISTS "ShopCustomerProfile" (
  "phone" TEXT NOT NULL,
  "firstName" TEXT,
  "lastName" TEXT,
  "email" TEXT,
  "birthDate" TEXT,
  "gender" TEXT,
  "avatarUrl" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopCustomerProfile_pkey" PRIMARY KEY ("phone")
);
CREATE TABLE IF NOT EXISTS "ShopCustomerSession" (
  "id" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ShopCustomerSession_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ShopCustomerSession_tokenHash_key" ON "ShopCustomerSession"("tokenHash");
CREATE INDEX IF NOT EXISTS "ShopCustomerSession_phone_idx" ON "ShopCustomerSession"("phone");
