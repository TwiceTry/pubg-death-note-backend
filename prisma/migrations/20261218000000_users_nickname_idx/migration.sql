-- users.nickname 单列索引（2026-12-18）
--
-- 之前只有 (shard_id, nickname) 复合索引：`WHERE nickname = ?`（不带 shard）
-- 用不上最左前缀 → SCAN users（30 万行，实测 46ms/次）。
-- resolve 是每个客户端接口的前置（昵称 → pubgId），慢一次就是整页都慢。
CREATE INDEX "users_nickname_idx" ON "users"("nickname");
