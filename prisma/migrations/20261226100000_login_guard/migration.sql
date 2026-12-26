-- Защита входа по коду: неверные попытки и паузы по номеру. Новая таблица, старые не меняются.
CREATE TABLE "ShopLoginGuard" (
  "phone" TEXT NOT NULL,
  "fails" INTEGER NOT NULL DEFAULT 0,
  "strikes" INTEGER NOT NULL DEFAULT 0,
  "blockedUntil" TIMESTAMP(3),
  "sends" INTEGER NOT NULL DEFAULT 0,
  "sendsSince" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ShopLoginGuard_pkey" PRIMARY KEY ("phone")
);
-- Номер в чате с оператором: подтверждён входом или вписан со слов.
ALTER TABLE "SupportChat" ADD COLUMN "verified" BOOLEAN NOT NULL DEFAULT false;
