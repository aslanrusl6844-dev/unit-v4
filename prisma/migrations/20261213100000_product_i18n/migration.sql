-- Автоперевод витрины My Market на языки приложения
ALTER TABLE "Product" ADD COLUMN "i18n" JSONB;
ALTER TABLE "Product" ADD COLUMN "i18nHash" TEXT;
ALTER TABLE "Product" ADD COLUMN "i18nManual" JSONB;

CREATE TABLE "CatalogText" (
    "source" TEXT NOT NULL,
    "i18n" JSONB NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CatalogText_pkey" PRIMARY KEY ("source")
);
