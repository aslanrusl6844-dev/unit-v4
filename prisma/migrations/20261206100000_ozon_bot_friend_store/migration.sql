-- AlterTable
ALTER TABLE "OzonCardChange" ADD COLUMN "store" TEXT NOT NULL DEFAULT 'own',
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'applied';

-- CreateTable
CREATE TABLE "OzonBotChatState" (
    "chatId" TEXT NOT NULL,
    "store" TEXT NOT NULL DEFAULT 'own',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OzonBotChatState_pkey" PRIMARY KEY ("chatId")
);
