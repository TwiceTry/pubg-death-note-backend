-- CreateTable
CREATE TABLE "sniper_suspect_state" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "targetId" INTEGER NOT NULL,
    "suspectUserId" TEXT NOT NULL,
    "nickname" TEXT,
    "matches" INTEGER NOT NULL DEFAULT 0,
    "contacts" INTEGER NOT NULL DEFAULT 0,
    "dropOverlaps" INTEGER NOT NULL DEFAULT 0,
    "proximitySeconds" REAL NOT NULL DEFAULT 0,
    "damage" INTEGER NOT NULL DEFAULT 0,
    "kills" INTEGER NOT NULL DEFAULT 0,
    "farKills" INTEGER NOT NULL DEFAULT 0,
    "outOfZoneKills" INTEGER NOT NULL DEFAULT 0,
    "suicideAfterTargets" INTEGER NOT NULL DEFAULT 0,
    "logoutAfterTargets" INTEGER NOT NULL DEFAULT 0,
    "deaths" INTEGER NOT NULL DEFAULT 0,
    "nearTargetSec" REAL NOT NULL DEFAULT 0,
    "nearOthersSec" REAL NOT NULL DEFAULT 0,
    "top1Count" INTEGER NOT NULL DEFAULT 0,
    "specMatches" INTEGER NOT NULL DEFAULT 0,
    "specP" REAL NOT NULL DEFAULT 0,
    "jointCount" INTEGER NOT NULL DEFAULT 0,
    "jointMatches" INTEGER NOT NULL DEFAULT 0,
    "jointP" REAL NOT NULL DEFAULT 0,
    "earlyDropHits" INTEGER NOT NULL DEFAULT 0,
    "dropHitCount" INTEGER NOT NULL DEFAULT 0,
    "lagPassCount" INTEGER NOT NULL DEFAULT 0,
    "lagRatioSum" REAL NOT NULL DEFAULT 0,
    "lagRatioN" INTEGER NOT NULL DEFAULT 0,
    "dwellSec" REAL NOT NULL DEFAULT 0,
    "dwellEpisodes" INTEGER NOT NULL DEFAULT 0,
    "sessionMatches" INTEGER NOT NULL DEFAULT 0,
    "sessionContacts" INTEGER NOT NULL DEFAULT 0,
    "llr" REAL NOT NULL DEFAULT 0,
    "llrAt" INTEGER NOT NULL DEFAULT 0,
    "peakLlr" REAL NOT NULL DEFAULT 0,
    "lastEvidenceAt" INTEGER,
    "pList" TEXT NOT NULL DEFAULT '[]',
    "jointPList" TEXT NOT NULL DEFAULT '[]',
    "dropPList" TEXT NOT NULL DEFAULT '[]',
    "dropHitList" TEXT NOT NULL DEFAULT '[]',
    "matchTimes" TEXT NOT NULL DEFAULT '[]',
    "earlyDropSamples" TEXT,
    "dayStats" TEXT,
    "firstSeenAt" INTEGER NOT NULL,
    "lastSeenAt" INTEGER NOT NULL
);

-- CreateIndex
CREATE INDEX "sniper_suspect_state_targetId_idx" ON "sniper_suspect_state"("targetId");

-- CreateIndex
CREATE INDEX "sniper_suspect_state_targetId_specMatches_idx" ON "sniper_suspect_state"("targetId", "specMatches");

-- CreateIndex
CREATE UNIQUE INDEX "sniper_suspect_state_targetId_suspectUserId_key" ON "sniper_suspect_state"("targetId", "suspectUserId");
