-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_nickname_history" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pubgId" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "firstSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_nickname_history" ("firstSeenAt", "id", "lastSeenAt", "nickname", "pubgId") SELECT "firstSeenAt", "id", "lastSeenAt", "nickname", "pubgId" FROM "nickname_history";
DROP TABLE "nickname_history";
ALTER TABLE "new_nickname_history" RENAME TO "nickname_history";
CREATE INDEX "nickname_history_pubgId_idx" ON "nickname_history"("pubgId");
CREATE INDEX "nickname_history_isCurrent_pubgId_idx" ON "nickname_history"("isCurrent", "pubgId");
CREATE UNIQUE INDEX "nickname_history_pubgId_nickname_key" ON "nickname_history"("pubgId", "nickname");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
