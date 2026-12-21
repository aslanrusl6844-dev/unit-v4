-- Чат WhatsApp в админке: входящие и исходящие сообщения номера My Market.
CREATE TABLE IF NOT EXISTS "WaMessage" (
  "id" TEXT NOT NULL,
  "waId" TEXT,
  "phone" TEXT NOT NULL,
  "name" TEXT,
  "direction" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'text',
  "text" TEXT,
  "mediaId" TEXT,
  "mimeType" TEXT,
  "status" TEXT,
  "error" TEXT,
  "sentBy" TEXT,
  "system" BOOLEAN NOT NULL DEFAULT false,
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WaMessage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WaMessage_waId_key" ON "WaMessage"("waId");
CREATE INDEX IF NOT EXISTS "WaMessage_phone_createdAt_idx" ON "WaMessage"("phone", "createdAt");
CREATE INDEX IF NOT EXISTS "WaMessage_createdAt_idx" ON "WaMessage"("createdAt");
