-- Память Баурсака: готовые ответы, учёт расхода на ИИ и потолок. Новые таблицы, старые не трогаем.
CREATE TABLE "AssistantAnswer" (
  "id" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "key" TEXT NOT NULL,
  "lang" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "question" TEXT NOT NULL,
  "answer" TEXT NOT NULL,
  "print" TEXT,
  "asks" TEXT,
  "offer" TEXT,
  "hits" INTEGER NOT NULL DEFAULT 0,
  "lastUsedAt" TIMESTAMP(3),
  CONSTRAINT "AssistantAnswer_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AssistantAnswer_key_key" ON "AssistantAnswer"("key");
CREATE INDEX "AssistantAnswer_kind_hits_idx" ON "AssistantAnswer"("kind", "hits");
CREATE TABLE "AssistantUsage" (
  "day" TEXT NOT NULL,
  "what" TEXT NOT NULL,
  "calls" INTEGER NOT NULL DEFAULT 0,
  "inputTokens" BIGINT NOT NULL DEFAULT 0,
  "outputTokens" BIGINT NOT NULL DEFAULT 0,
  "usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  CONSTRAINT "AssistantUsage_pkey" PRIMARY KEY ("day", "what")
);
CREATE TABLE "AssistantSettings" (
  "id" TEXT NOT NULL DEFAULT 'main',
  "monthlyUsd" DOUBLE PRECISION NOT NULL DEFAULT 50,
  "told" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AssistantSettings_pkey" PRIMARY KEY ("id")
);
