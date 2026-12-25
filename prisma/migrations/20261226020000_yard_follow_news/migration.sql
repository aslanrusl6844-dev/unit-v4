-- «Двор»: часы работы, изменения Kaspi на проверке, подписчики и новости. Только новые колонки и таблицы.
ALTER TABLE "YardShop" ADD COLUMN "closedNow" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "YardShop" ADD COLUMN "hoursFrom" TEXT;
ALTER TABLE "YardShop" ADD COLUMN "hoursTo" TEXT;
ALTER TABLE "YardShop" ADD COLUMN "pendingChanges" JSONB;
ALTER TABLE "YardShop" ADD COLUMN "newsPushAt" TIMESTAMP(3);

CREATE TABLE "YardFollow" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "level" TEXT NOT NULL DEFAULT 'all',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "YardFollow_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "YardFollow_shopId_phone_key" ON "YardFollow"("shopId", "phone");
CREATE INDEX "YardFollow_phone_idx" ON "YardFollow"("phone");
ALTER TABLE "YardFollow" ADD CONSTRAINT "YardFollow_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "YardShop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "YardNews" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT,
  "photo" TEXT,
  "notified" INTEGER NOT NULL DEFAULT 0,
  "hidden" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "YardNews_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "YardNews_shopId_createdAt_idx" ON "YardNews"("shopId", "createdAt");
ALTER TABLE "YardNews" ADD CONSTRAINT "YardNews_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "YardShop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Код входа пушем уходит только на телефон, где вход с этим номером уже подтверждён.
ALTER TABLE "ShopCustomerPushToken" ADD COLUMN "trusted" BOOLEAN NOT NULL DEFAULT false;
UPDATE "ShopCustomerPushToken" SET "trusted" = true;
