-- 删掉 sniper_suspect_state 的 6 个冗余列。
--
-- 它们是双份存储：值同时在 state JSON 里。实测没有任何读取路径用它们
-- （loadSuspectStates 只 SELECT suspectUserId, state），唯一用到的
-- resetAllSessions 在改成惰性会话重置后已废弃并删除。
--
-- 其中 lastSeenAt 还是 INTEGER 存毫秒时间戳，超 Prisma Int 的 32 位上限，
-- 导致整表 SELECT 报 `Code: N/A`（与 detector_stats 那次同一个坑）。
--
-- ⚠️ 顺序不能反：DROP COLUMN 会检查索引，索引还引用该列时报
--    "error in index ... after drop column: no such column"。
--    必须先删索引再删列。
--
-- SQLite 3.45 支持 DROP COLUMN；主键的自动索引（sqlite_autoindex_*）不能删。

DROP INDEX IF EXISTS "sniper_suspect_state_targetId_specMatches_idx";
DROP INDEX IF EXISTS "sniper_suspect_state_targetId_idx";

ALTER TABLE "sniper_suspect_state" DROP COLUMN "matches";
ALTER TABLE "sniper_suspect_state" DROP COLUMN "specMatches";
ALTER TABLE "sniper_suspect_state" DROP COLUMN "llr";
ALTER TABLE "sniper_suspect_state" DROP COLUMN "sessionMatches";
ALTER TABLE "sniper_suspect_state" DROP COLUMN "sessionContacts";
ALTER TABLE "sniper_suspect_state" DROP COLUMN "lastSeenAt";
