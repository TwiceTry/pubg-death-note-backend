-- 删掉 KillEvent 上两个冗余索引。
--
-- 审计方法：对 7 个真实查询跑 EXPLAIN QUERY PLAN + 30 次计时，
-- 分别在 5 索引 / 3 索引的副本上对比。
--
-- ① (victimId, matchId) —— 与 UNIQUE(matchId, victimId, timestamp) 前缀重复
--    查「某场里谁杀了某人」改用 UNIQUE 前缀：0.23ms → 0.20ms
--
-- ② (killerId, matchId) —— 只在「击杀 + JOIN Match 过滤时间」时被选中
--    删掉后改走 (killerId, timestamp)：21.09ms → 20.25ms（不变）
--
-- 附带收益：OR(killerId, victimId) + ORDER BY timestamp DESC 从
-- 15.31ms 降到 11.38ms（-26%），因为 victimId 分支改用 (victimId, timestamp)，
-- 与排序方向一致，省掉了临时 b-tree 排序。
--
-- 合计省 87.5MB：KillEvent 索引 163MB → 76MB，表本体 68MB 不变。

DROP INDEX IF EXISTS "KillEvent_killerId_matchId_idx";
DROP INDEX IF EXISTS "KillEvent_victimId_matchId_idx";
