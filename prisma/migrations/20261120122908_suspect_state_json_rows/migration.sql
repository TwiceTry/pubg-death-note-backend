/*
  Warnings:

  - The primary key for the `sniper_suspect_state` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - You are about to drop the column `contacts` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `damage` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dayStats` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `deaths` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dropHitCount` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dropHitList` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dropOverlaps` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dropPList` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dwellEpisodes` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `dwellSec` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `earlyDropHits` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `earlyDropSamples` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `farKills` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `firstSeenAt` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `id` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `jointCount` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `jointMatches` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `jointP` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `jointPList` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `kills` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `lagPassCount` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `lagRatioN` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `lagRatioSum` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `lastEvidenceAt` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `llrAt` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `logoutAfterTargets` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `matchTimes` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `nearOthersSec` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `nearTargetSec` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `nickname` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `outOfZoneKills` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `pList` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `peakLlr` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `proximitySeconds` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `specP` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `suicideAfterTargets` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - You are about to drop the column `top1Count` on the `sniper_suspect_state` table. All the data in the column will be lost.
  - Added the required column `state` to the `sniper_suspect_state` table without a default value. This is not possible if the table is not empty.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_sniper_suspect_state" (
    "targetId" INTEGER NOT NULL,
    "suspectUserId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "matches" INTEGER NOT NULL DEFAULT 0,
    "specMatches" INTEGER NOT NULL DEFAULT 0,
    "llr" REAL NOT NULL DEFAULT 0,
    "sessionMatches" INTEGER NOT NULL DEFAULT 0,
    "sessionContacts" INTEGER NOT NULL DEFAULT 0,
    "lastSeenAt" INTEGER NOT NULL,

    PRIMARY KEY ("targetId", "suspectUserId")
);
INSERT INTO "new_sniper_suspect_state" ("lastSeenAt", "llr", "matches", "sessionContacts", "sessionMatches", "specMatches", "suspectUserId", "targetId") SELECT "lastSeenAt", "llr", "matches", "sessionContacts", "sessionMatches", "specMatches", "suspectUserId", "targetId" FROM "sniper_suspect_state";
DROP TABLE "sniper_suspect_state";
ALTER TABLE "new_sniper_suspect_state" RENAME TO "sniper_suspect_state";
CREATE INDEX "sniper_suspect_state_targetId_idx" ON "sniper_suspect_state"("targetId");
CREATE INDEX "sniper_suspect_state_targetId_specMatches_idx" ON "sniper_suspect_state"("targetId", "specMatches");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
