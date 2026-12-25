-- «Напомнить, когда появится»: просьбы покупателей и что по ним уже нашлось. Новые таблицы, старые не трогаем.
CREATE TABLE "ProductReminder" (
  "id" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "phone" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "query" TEXT NOT NULL,
  "memory" TEXT,
  "maxPrice" DOUBLE PRECISION,
  "without" TEXT,
  "productId" TEXT,
  "source" TEXT NOT NULL DEFAULT 'search',
  "lang" TEXT,
  "city" TEXT,
  "lat" DOUBLE PRECISION,
  "lng" DOUBLE PRECISION,
  "lastPushAt" TIMESTAMP(3),
  "removedAt" TIMESTAMP(3),
  CONSTRAINT "ProductReminder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductReminder_phone_key_key" ON "ProductReminder"("phone", "key");
CREATE INDEX "ProductReminder_removedAt_idx" ON "ProductReminder"("removedAt");
CREATE TABLE "ProductReminderHit" (
  "id" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reminderId" TEXT NOT NULL,
  "ref" TEXT NOT NULL,
  "sku" TEXT,
  "shopId" TEXT,
  "name" TEXT NOT NULL,
  "price" DOUBLE PRECISION NOT NULL,
  "image" TEXT,
  "baseline" BOOLEAN NOT NULL DEFAULT false,
  "pushed" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "ProductReminderHit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductReminderHit_reminderId_ref_key" ON "ProductReminderHit"("reminderId", "ref");
ALTER TABLE "ProductReminderHit" ADD CONSTRAINT "ProductReminderHit_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "ProductReminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
