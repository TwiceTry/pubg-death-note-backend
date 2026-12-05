/*
  Warnings:

  - You are about to drop the column `updatedAt` on the `sniper_detector_stats` table. All the data in the column will be lost.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_sniper_detector_stats" (
    "targetId" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "sessionId" INTEGER NOT NULL DEFAULT 0,
    "lastMatchAt" INTEGER,
    "clockAt" INTEGER
);
INSERT INTO "new_sniper_detector_stats" ("clockAt", "lastMatchAt", "processed", "sessionId", "targetId") SELECT "clockAt", "lastMatchAt", "processed", "sessionId", "targetId" FROM "sniper_detector_stats";
DROP TABLE "sniper_detector_stats";
ALTER TABLE "new_sniper_detector_stats" RENAME TO "sniper_detector_stats";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
