-- «Мир одежды»: для кого товар, бренд, бренды с описанием, настройки витрины
ALTER TABLE "Product" ADD COLUMN "gender" TEXT;
ALTER TABLE "Product" ADD COLUMN "brand" TEXT;
ALTER TABLE "Showcase" ADD COLUMN "config" JSONB;
CREATE TABLE "ClothesBrand" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ClothesBrand_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ClothesBrand_name_key" ON "ClothesBrand"("name");
