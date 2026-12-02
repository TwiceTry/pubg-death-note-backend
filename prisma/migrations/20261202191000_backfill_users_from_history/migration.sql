-- 把 `nickname_history` 里见过的账号补进 `users`（一次性）。
--
-- 背景：`users` 原来只在「官方 API 查过这个人」时才写，于是库里只有个位数行，
-- 而历史表有 16 万+ 个账号 —— 「当前昵称权威表」名不副实，名册页/按昵称找人
-- 只能退回扫历史表。
--
-- 现在写入路径已经补齐（`NicknameService.record()`、名册插件 `RosterWriterService`
-- 都会写 users），这条迁移把存量补上：每个账号取 `lastSeenAt` 最新的那个昵称。
--
-- - `INSERT OR IGNORE`：已经有 users 行的账号不动（那边的昵称可能更新，比如刚被
--   官方接口确认过）
-- - 跳过 AI 怪物（`Monster.*`）：它们也在遥测里，但不是玩家
INSERT OR IGNORE INTO "users" ("pubg_id", "nickname", "created_at", "updated_at")
SELECT "pubg_id", "nickname", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (
  SELECT
    "pubg_id",
    "nickname",
    ROW_NUMBER() OVER (
      PARTITION BY "pubg_id" ORDER BY "last_seen_at" DESC, "id" DESC
    ) AS rn
  FROM "nickname_history"
  WHERE "pubg_id" NOT LIKE 'Monster.%'
)
WHERE rn = 1;
