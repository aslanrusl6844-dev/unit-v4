-- Отзывы как у Озона: лайки, жалобы, вопросы покупателей с ответом My Market Manager
ALTER TABLE "ShopReview" ADD COLUMN "reports" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ShopReviewLike" (
    "id" TEXT NOT NULL,
    "reviewId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ShopReviewLike_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ShopReviewLike_reviewId_phone_key" ON "ShopReviewLike"("reviewId", "phone");
CREATE INDEX "ShopReviewLike_reviewId_idx" ON "ShopReviewLike"("reviewId");

CREATE TABLE "ShopQuestion" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "authorPhone" TEXT,
    "authorName" TEXT,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answer" TEXT,
    "answeredAt" TIMESTAMP(3),
    "answeredBy" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "ShopQuestion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ShopQuestion_sku_createdAt_idx" ON "ShopQuestion"("sku", "createdAt");
CREATE INDEX "ShopQuestion_authorPhone_createdAt_idx" ON "ShopQuestion"("authorPhone", "createdAt");
