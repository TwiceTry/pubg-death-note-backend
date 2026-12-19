-- 2D 回放（PUBG Bridge web-replay）元数据表（2026-12-19）
--
-- 原始文件落盘：game-data/replay-data/{UTC 日期}/{match_id}.json.zst
-- 本表只存元数据（canonical id / 状态 / 摘要），不放回放 JSON 本体。
-- 抓取状态记录在这里，避免对 404/不可用的场次反复打非官方接口。
CREATE TABLE "match_replays" (
  "match_id" TEXT NOT NULL PRIMARY KEY,
  "canonical_id" TEXT,
  "status" TEXT NOT NULL DEFAULT 'ok',
  "data_path" TEXT,
  "size_bytes" INTEGER,
  "players" INTEGER,
  "kills" INTEGER,
  "match_seconds" INTEGER,
  "fetched_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_error" TEXT
);
CREATE INDEX "match_replays_status_idx" ON "match_replays"("status");
CREATE INDEX "match_replays_fetched_at_idx" ON "match_replays"("fetched_at");
