-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_sniper_suspects" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "targetId" INTEGER NOT NULL,
    "suspectUserId" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'normal',
    "llr" REAL NOT NULL DEFAULT 0,
    "llrTop1" REAL NOT NULL DEFAULT 0,
    "llrJoint" REAL NOT NULL DEFAULT 0,
    "llrDrop" REAL NOT NULL DEFAULT 0,
    "specMatches" INTEGER NOT NULL DEFAULT 0,
    "top1Count" INTEGER NOT NULL DEFAULT 0,
    "jointCount" INTEGER NOT NULL DEFAULT 0,
    "dropHits" INTEGER NOT NULL DEFAULT 0,
    "kills" INTEGER NOT NULL DEFAULT 0,
    "farKills" INTEGER NOT NULL DEFAULT 0,
    "outOfZoneKills" INTEGER NOT NULL DEFAULT 0,
    "suicideAfterTargets" INTEGER NOT NULL DEFAULT 0,
    "logoutAfterTargets" INTEGER NOT NULL DEFAULT 0,
    "deaths" INTEGER NOT NULL DEFAULT 0,
    "matches" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" DATETIME,
    "lastSeenAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "sniper_suspects_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_sniper_suspects" ("createdAt", "deaths", "dropHits", "farKills", "firstSeenAt", "id", "jointCount", "kills", "lastSeenAt", "level", "llr", "llrDrop", "llrJoint", "llrTop1", "matches", "nickname", "outOfZoneKills", "specMatches", "suicideAfterTargets", "suspectUserId", "targetId", "top1Count", "updatedAt") SELECT "createdAt", "deaths", "dropHits", "farKills", "firstSeenAt", "id", "jointCount", "kills", "lastSeenAt", "level", "llr", "llrDrop", "llrJoint", "llrTop1", "matches", "nickname", "outOfZoneKills", "specMatches", "suicideAfterTargets", "suspectUserId", "targetId", "top1Count", "updatedAt" FROM "sniper_suspects";
DROP TABLE "sniper_suspects";
ALTER TABLE "new_sniper_suspects" RENAME TO "sniper_suspects";
CREATE INDEX "sniper_suspects_targetId_level_idx" ON "sniper_suspects"("targetId", "level");
CREATE INDEX "sniper_suspects_targetId_level_llr_idx" ON "sniper_suspects"("targetId", "level", "llr");
CREATE UNIQUE INDEX "sniper_suspects_targetId_suspectUserId_key" ON "sniper_suspects"("targetId", "suspectUserId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
