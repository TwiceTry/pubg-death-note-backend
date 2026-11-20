-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_sniper_match_evidence" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "suspectId" INTEGER NOT NULL,
    "targetId" INTEGER NOT NULL DEFAULT 0,
    "matchId" TEXT NOT NULL,
    "playedAt" DATETIME NOT NULL,
    "targetSec" REAL NOT NULL,
    "medianDist" REAL,
    "damage" REAL NOT NULL DEFAULT 0,
    "kill" BOOLEAN NOT NULL DEFAULT false,
    "dropOverlap" BOOLEAN NOT NULL DEFAULT false,
    "top1" BOOLEAN NOT NULL DEFAULT false,
    "joint" BOOLEAN NOT NULL DEFAULT false,
    "p0Top1" REAL NOT NULL,
    "dropBaseRate" REAL NOT NULL,
    CONSTRAINT "sniper_match_evidence_suspectId_fkey" FOREIGN KEY ("suspectId") REFERENCES "sniper_suspects" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_sniper_match_evidence" ("damage", "dropBaseRate", "dropOverlap", "id", "joint", "kill", "matchId", "medianDist", "p0Top1", "playedAt", "suspectId", "targetSec", "top1") SELECT "damage", "dropBaseRate", "dropOverlap", "id", "joint", "kill", "matchId", "medianDist", "p0Top1", "playedAt", "suspectId", "targetSec", "top1" FROM "sniper_match_evidence";
DROP TABLE "sniper_match_evidence";
ALTER TABLE "new_sniper_match_evidence" RENAME TO "sniper_match_evidence";
CREATE INDEX "sniper_match_evidence_suspectId_playedAt_idx" ON "sniper_match_evidence"("suspectId", "playedAt");
CREATE INDEX "sniper_match_evidence_targetId_playedAt_idx" ON "sniper_match_evidence"("targetId", "playedAt");
CREATE INDEX "sniper_match_evidence_targetId_matchId_idx" ON "sniper_match_evidence"("targetId", "matchId");
CREATE UNIQUE INDEX "sniper_match_evidence_suspectId_matchId_key" ON "sniper_match_evidence"("suspectId", "matchId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
