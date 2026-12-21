-- Покупка из эфира / видео креатора
ALTER TABLE "ShopOrder" ADD COLUMN "creatorId" TEXT;
CREATE INDEX "ShopOrder_creatorId_createdAt_idx" ON "ShopOrder"("creatorId", "createdAt");
