-- Эфиры через Cloudflare Stream Live: вход (WHIP/WHEP) и запись-повтор
ALTER TABLE "LiveStream" ADD COLUMN "cfInputId" TEXT;
ALTER TABLE "LiveStream" ADD COLUMN "cfWhipUrl" TEXT;
ALTER TABLE "LiveStream" ADD COLUMN "cfWhepUrl" TEXT;
ALTER TABLE "LiveStream" ADD COLUMN "cfVideoId" TEXT;
