-- lastMatchAt / clockAt 存的是毫秒时间戳（13 位，约 1.7e12），
-- 超出 Prisma Int 的 32 位范围（2.1e9）。
-- SQLite 本身是 64 位、存得下，但 Prisma 按列的**声明类型**校验，
-- 读 INTEGER 列时会报 "does not fit in an INT column"，
-- 走 raw query 时则表现为无从解释的 `Code: N/A / Message: N/A`。
--
-- SQLite 不支持 ALTER COLUMN TYPE，只能重建表。

PRAGMA foreign_keys=OFF;

CREATE TABLE "new_sniper_detector_stats" (
    "targetId" INTEGER NOT NULL PRIMARY KEY,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "sessionId" INTEGER NOT NULL DEFAULT 0,
    "lastMatchAt" BIGINT,
    "clockAt" BIGINT
);

INSERT INTO "new_sniper_detector_stats" ("targetId", "processed", "sessionId", "lastMatchAt", "clockAt")
SELECT "targetId", "processed", "sessionId", "lastMatchAt", "clockAt" FROM "sniper_detector_stats";

DROP TABLE "sniper_detector_stats";
ALTER TABLE "new_sniper_detector_stats" RENAME TO "sniper_detector_stats";

PRAGMA foreign_keys=ON;
