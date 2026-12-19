-- 2026-12-19：把 2D 回放元数据（match_replays）并入 matches，并给三种原始数据各加状态列
--
-- 原 match_replays 只存「抓过哪场 / 状态 / 摘要」这类每场一行的小数据，
-- 单开一张表不值当；并入 matches 后，一行对局就带齐三种原始数据（对局 JSON /
-- 遥测 / 2D 回放）的状态与路径。

ALTER TABLE "matches" ADD COLUMN "data_status" TEXT;
ALTER TABLE "matches" ADD COLUMN "telemetry_status" TEXT;
ALTER TABLE "matches" ADD COLUMN "replay_status" TEXT;
ALTER TABLE "matches" ADD COLUMN "replay_canonical_id" TEXT;
ALTER TABLE "matches" ADD COLUMN "replay_data_path" TEXT;
ALTER TABLE "matches" ADD COLUMN "replay_size_bytes" INTEGER;
ALTER TABLE "matches" ADD COLUMN "replay_players" INTEGER;
ALTER TABLE "matches" ADD COLUMN "replay_kills" INTEGER;
ALTER TABLE "matches" ADD COLUMN "replay_seconds" INTEGER;
ALTER TABLE "matches" ADD COLUMN "replay_fetched_at" DATETIME;
ALTER TABLE "matches" ADD COLUMN "replay_last_error" TEXT;

-- 迁移已有回放行（6 行）
UPDATE "matches"
SET
  "replay_status" = (SELECT r."status" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_canonical_id" = (SELECT r."canonical_id" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_data_path" = (SELECT r."data_path" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_size_bytes" = (SELECT r."size_bytes" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_players" = (SELECT r."players" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_kills" = (SELECT r."kills" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_seconds" = (SELECT r."match_seconds" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_fetched_at" = (SELECT r."fetched_at" FROM "match_replays" r WHERE r."match_id" = "matches"."id"),
  "replay_last_error" = (SELECT r."last_error" FROM "match_replays" r WHERE r."match_id" = "matches"."id")
WHERE EXISTS (SELECT 1 FROM "match_replays" r WHERE r."match_id" = "matches"."id");

DROP TABLE "match_replays";
