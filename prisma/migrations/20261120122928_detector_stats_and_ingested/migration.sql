-- CreateTable
CREATE TABLE "sniper_detector_stats" (
    "targetId" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "sessionId" INTEGER NOT NULL DEFAULT 0,
    "lastMatchAt" INTEGER,
    "clockAt" INTEGER,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "sniper_ingested" (
    "targetId" INTEGER NOT NULL,
    "matchId" TEXT NOT NULL,

    PRIMARY KEY ("targetId", "matchId")
);
