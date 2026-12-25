-- Кабинеты курьера и креатора: изменения ждут «Одобрить», у креатора появились реквизиты. Только новые колонки.
ALTER TABLE "Courier" ADD COLUMN "pendingChanges" JSONB;
ALTER TABLE "Creator" ADD COLUMN "requisitesType" TEXT;
ALTER TABLE "Creator" ADD COLUMN "requisitesValue" TEXT;
ALTER TABLE "Creator" ADD COLUMN "pendingChanges" JSONB;
