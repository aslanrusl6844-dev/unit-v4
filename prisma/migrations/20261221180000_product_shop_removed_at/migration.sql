-- Когда товар сняли с продажи в телефонной админке (раздел «Снято с продажи»). null — не снимали.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "shopRemovedAt" TIMESTAMP(3);
