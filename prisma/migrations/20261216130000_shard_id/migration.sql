-- 区服（2026-12-16，P1：默认 steam，存量数据行为不变）
--
-- users.shard_id 已在 20261216120000_player_profile 中添加（可空）；
-- 这里只做回填 + 查询索引。
UPDATE "users" SET "shard_id" = 'steam' WHERE "shard_id" IS NULL;
CREATE INDEX IF NOT EXISTS "users_shard_id_nickname_idx" ON "users"("shard_id", "nickname");

-- matches.shard_id：比赛真实归属（来自 match 响应的 attributes.shardId）。
-- matchId 本身是全局的（任意 shard 都能取），这个字段只用于展示/筛选。
ALTER TABLE "matches" ADD COLUMN "shard_id" TEXT NOT NULL DEFAULT 'steam';
