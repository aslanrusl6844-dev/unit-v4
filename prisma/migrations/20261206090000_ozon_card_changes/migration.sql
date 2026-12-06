-- CreateTable
CREATE TABLE "OzonCardChange" (
    "id" TEXT NOT NULL,
    "offerId" TEXT NOT NULL,
    "changes" TEXT NOT NULL,
    "reason" TEXT,
    "taskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revertedAt" TIMESTAMP(3),

    CONSTRAINT "OzonCardChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OzonCardChange_offerId_createdAt_idx" ON "OzonCardChange"("offerId", "createdAt");
