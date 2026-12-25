-- «Что хотят покупатели»: какие товары спрашивают у Баурсака словами и по фото. Новая таблица, старые не трогаем.
CREATE TABLE "DemandAsk" (
  "id" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "source" TEXT NOT NULL,
  "product" TEXT NOT NULL,
  "phrase" TEXT,
  "found" TEXT NOT NULL,
  "city" TEXT,
  "client" TEXT,
  CONSTRAINT "DemandAsk_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DemandAsk_createdAt_idx" ON "DemandAsk"("createdAt");
CREATE INDEX "DemandAsk_client_createdAt_idx" ON "DemandAsk"("client", "createdAt");
