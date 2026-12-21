-- Отзывы: закрепление (показывается первым на карточке товара) и ответ продавца.
ALTER TABLE "ShopReview" ADD COLUMN IF NOT EXISTS "pinned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ShopReview" ADD COLUMN IF NOT EXISTS "pinnedAt" TIMESTAMP(3);
ALTER TABLE "ShopReview" ADD COLUMN IF NOT EXISTS "reply" TEXT;
ALTER TABLE "ShopReview" ADD COLUMN IF NOT EXISTS "replyAt" TIMESTAMP(3);
