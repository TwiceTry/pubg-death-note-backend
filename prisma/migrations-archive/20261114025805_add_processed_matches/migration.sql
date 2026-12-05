-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_sniper_targets" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "stateBlob" BLOB,
    "stateVersion" INTEGER NOT NULL DEFAULT 2,
    "processedMatches" INTEGER NOT NULL DEFAULT 0,
    "lastIngestAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_sniper_targets" ("createdAt", "id", "lastIngestAt", "nickname", "stateBlob", "stateVersion", "updatedAt", "userId") SELECT "createdAt", "id", "lastIngestAt", "nickname", "stateBlob", "stateVersion", "updatedAt", "userId" FROM "sniper_targets";
DROP TABLE "sniper_targets";
ALTER TABLE "new_sniper_targets" RENAME TO "sniper_targets";
CREATE UNIQUE INDEX "sniper_targets_userId_key" ON "sniper_targets"("userId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
