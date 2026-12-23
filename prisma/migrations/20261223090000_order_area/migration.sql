-- Район и микрорайон заказа по 2ГИС (только новые колонки и новая таблица).
ALTER TABLE "ShopOrder" ADD COLUMN "district" TEXT;
ALTER TABLE "ShopOrder" ADD COLUMN "area" TEXT;
ALTER TABLE "ShopOrder" ADD COLUMN "geoLat" DOUBLE PRECISION;
ALTER TABLE "ShopOrder" ADD COLUMN "geoLng" DOUBLE PRECISION;
ALTER TABLE "ShopOrder" ADD COLUMN "geoStatus" TEXT;

CREATE TABLE "ShopGeoArea" (
    "key" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "radius" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ShopGeoArea_pkey" PRIMARY KEY ("key")
);
