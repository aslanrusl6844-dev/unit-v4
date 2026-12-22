-- Доставлен ли код входа в WhatsApp (приложение показывает «Код не доставлен»).
ALTER TABLE "ShopWaOtpSend" ADD COLUMN IF NOT EXISTS "messageId" TEXT;
ALTER TABLE "ShopWaOtpSend" ADD COLUMN IF NOT EXISTS "status" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ShopWaOtpSend_messageId_key" ON "ShopWaOtpSend"("messageId");
