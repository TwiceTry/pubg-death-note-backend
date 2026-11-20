-- CreateTable
CREATE TABLE "analysis_jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "matchId" TEXT NOT NULL,
    "analyzer" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payload" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "startedAt" DATETIME,
    "finishedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "analysis_jobs_status_createdAt_idx" ON "analysis_jobs"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "analysis_jobs_matchId_analyzer_key" ON "analysis_jobs"("matchId", "analyzer");
