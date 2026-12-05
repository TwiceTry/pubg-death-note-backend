-- CreateTable
CREATE TABLE "nickname_history" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pubgId" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "nickname_history_pubgId_idx" ON "nickname_history"("pubgId");

-- CreateIndex
CREATE UNIQUE INDEX "nickname_history_pubgId_nickname_key" ON "nickname_history"("pubgId", "nickname");
