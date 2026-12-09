-- Площадка эфира и учёт минут (Agora → Cloudflare Stream Live)
ALTER TABLE "LiveStream" ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'agora';

CREATE TABLE "LiveUsageMonth" (
    "month" TEXT NOT NULL,
    "agoraSec" INTEGER NOT NULL DEFAULT 0,
    "cloudflareSec" INTEGER NOT NULL DEFAULT 0,
    "warnedAt" TIMESTAMP(3),
    "limitAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LiveUsageMonth_pkey" PRIMARY KEY ("month")
);

CREATE TABLE "LiveProviderConfig" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "mode" TEXT NOT NULL DEFAULT 'auto',
    "limitMinutes" INTEGER NOT NULL DEFAULT 9500,
    "warnMinutes" INTEGER NOT NULL DEFAULT 9000,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LiveProviderConfig_pkey" PRIMARY KEY ("id")
);
