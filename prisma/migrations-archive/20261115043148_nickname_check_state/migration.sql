-- CreateTable
CREATE TABLE "nickname_check_state" (
    "pubgId" TEXT NOT NULL PRIMARY KEY,
    "nickname" TEXT NOT NULL,
    "lastCheckedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changedAt" DATETIME,
    "changeCount" INTEGER NOT NULL DEFAULT 0
);

-- CreateIndex
CREATE INDEX "nickname_check_state_lastCheckedAt_idx" ON "nickname_check_state"("lastCheckedAt");
