-- CreateTable
CREATE TABLE "sniper_targets" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "stateBlob" BLOB,
    "stateVersion" INTEGER NOT NULL DEFAULT 2,
    "lastIngestAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "sniper_suspects" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "targetId" INTEGER NOT NULL,
    "suspectUserId" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'normal',
    "llr" REAL NOT NULL DEFAULT 0,
    "specMatches" INTEGER NOT NULL DEFAULT 0,
    "top1Count" INTEGER NOT NULL DEFAULT 0,
    "jointCount" INTEGER NOT NULL DEFAULT 0,
    "dropHits" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" DATETIME,
    "lastSeenAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "sniper_suspects_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sniper_match_evidence" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "suspectId" INTEGER NOT NULL,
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

-- CreateTable
CREATE TABLE "sniper_transitions" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "targetId" INTEGER NOT NULL,
    "nickname" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "llr" REAL NOT NULL,
    "matches" INTEGER NOT NULL,
    CONSTRAINT "sniper_transitions_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sniper_ingest_runs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "targetId" INTEGER NOT NULL,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'running',
    "matchesProcessed" INTEGER NOT NULL DEFAULT 0,
    "matchesSkipped" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    CONSTRAINT "sniper_ingest_runs_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "sniper_targets_userId_key" ON "sniper_targets"("userId");

-- CreateIndex
CREATE INDEX "sniper_suspects_targetId_level_llr_idx" ON "sniper_suspects"("targetId", "level", "llr");

-- CreateIndex
CREATE UNIQUE INDEX "sniper_suspects_targetId_suspectUserId_key" ON "sniper_suspects"("targetId", "suspectUserId");

-- CreateIndex
CREATE INDEX "sniper_match_evidence_suspectId_playedAt_idx" ON "sniper_match_evidence"("suspectId", "playedAt");

-- CreateIndex
CREATE UNIQUE INDEX "sniper_match_evidence_suspectId_matchId_key" ON "sniper_match_evidence"("suspectId", "matchId");

-- CreateIndex
CREATE INDEX "sniper_transitions_targetId_at_idx" ON "sniper_transitions"("targetId", "at");

-- CreateIndex
CREATE INDEX "sniper_ingest_runs_targetId_startedAt_idx" ON "sniper_ingest_runs"("targetId", "startedAt");

-- CreateIndex
CREATE INDEX "KillEvent_killerId_matchId_idx" ON "KillEvent"("killerId", "matchId");

-- CreateIndex
CREATE INDEX "KillEvent_victimId_matchId_idx" ON "KillEvent"("victimId", "matchId");
