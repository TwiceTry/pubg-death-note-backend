-- 玩家/战队信息历史统一为「快照式历史表」（2026-12-17）
--
-- users / clans 只存当前值；任何一项**被观测到**的变化写一行历史快照。
--   user_info_history    玩家：nickname / clan_id / ban_type / shard_id
--   clan_info_history    战队：name / tag / level / member_count
--   player_check_state   巡检游标（替代 nickname_check_state，去掉冗余列）
--
-- 三条口径（详见 docs/player-profile.md §1）：
-- 1. **未观测字段写 NULL**，不继承当前值 —— 否则重放旧比赛写出的行会声称
--    「那时他属于现在的战队」。
-- 2. **不存 changes**：变化明细在读取时用「上一行 vs 这一行」重算（省空间）。
-- 3. `source` 决定这次观测了哪些字段（match=昵称 / scan=昵称+战队+封禁 /
--    manual=区服 / migrated=昵称）。
--
-- 旧的 nickname_history / player_clan_history 删除：它们的「区间」语义本身是错的
-- （A→B→A 会合并成 [A: 最早..最晚]），且「何时变」无法表达。

CREATE TABLE "user_info_history" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "pubg_id" TEXT NOT NULL,
  "nickname" TEXT NOT NULL,
  "clan_id" TEXT,
  "ban_type" TEXT,
  "shard_id" TEXT,
  "observed_at" DATETIME NOT NULL,
  "source" TEXT NOT NULL
);
CREATE INDEX "user_info_history_pubg_id_observed_at_idx" ON "user_info_history"("pubg_id", "observed_at");
CREATE INDEX "user_info_history_nickname_idx" ON "user_info_history"("nickname");
CREATE INDEX "user_info_history_clan_id_observed_at_idx" ON "user_info_history"("clan_id", "observed_at");
CREATE INDEX "user_info_history_observed_at_idx" ON "user_info_history"("observed_at");

CREATE TABLE "clan_info_history" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "clan_id" TEXT NOT NULL,
  "shard_id" TEXT,
  "name" TEXT,
  "tag" TEXT,
  "level" INTEGER,
  "member_count" INTEGER,
  "observed_at" DATETIME NOT NULL,
  "source" TEXT NOT NULL
);
CREATE INDEX "clan_info_history_clan_id_observed_at_idx" ON "clan_info_history"("clan_id", "observed_at");
CREATE INDEX "clan_info_history_observed_at_idx" ON "clan_info_history"("observed_at");

-- ① 昵称序列（近似还原）
--
-- 排序键必须是 **last_seen_at**（不是 first_seen_at）：「最后一次用这个名字」
-- 才决定它在时间线上的先后。按 first_seen_at 排会把「晚出现但已换掉」的旧名
-- 排到最后，导致最后一行 ≠ users.nickname（2026-12-17 实测 6 个账号因此不一致）。
--
-- clan/ban/shard 一律 NULL：这些历史**从未落库**，不能拿当前值冒充当时的观测。
INSERT INTO "user_info_history"
  ("pubg_id", "nickname", "clan_id", "ban_type", "shard_id", "observed_at", "source")
SELECT
  "pubg_id",
  "nickname",
  NULL,
  NULL,
  NULL,
  "last_seen_at",
  'migrated'
FROM (
  SELECT
    "pubg_id",
    "nickname",
    "last_seen_at",
    LAG("nickname") OVER (
      PARTITION BY "pubg_id"
      ORDER BY "last_seen_at" ASC, "id" ASC
    ) AS "prev_nickname"
  FROM "nickname_history"
)
ORDER BY "pubg_id" ASC, "last_seen_at" ASC;

-- ② 巡检游标：只保留 pubg_id + last_checked_at（换表名，去掉冗余列）
CREATE TABLE "player_check_state" (
  "pubg_id" TEXT NOT NULL PRIMARY KEY,
  -- 时间戳统一存「秒 * 1000」的整数（Prisma DateTime 在 SQLite 的存法）。
  -- ⚠️ 不能写 CURRENT_TIMESTAMP：那是文本，与整数混在同一列时
  --    SQLite 排序会把文本排到数字前 → 「最新快照」取错行（2026-12-18 实测 68 行）。
  "last_checked_at" DATETIME NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
  "last_source" TEXT
);
INSERT INTO "player_check_state" ("pubg_id", "last_checked_at", "last_source")
SELECT "pubg_id", "last_checked_at", 'scan' FROM "nickname_check_state";
CREATE INDEX "player_check_state_last_checked_at_idx" ON "player_check_state"("last_checked_at");

-- ③ 旧表退场
--    player_clan_history 不迁移：它的 first_seen_at 是 profile_updated_at 近似值。
--    users 上现有的 clan_id / ban_type 保持不动（作为「当前值」），
--    下一次 players 巡检会写出第一条 source='scan' 的历史行。
DROP TABLE "nickname_history";
DROP TABLE "player_clan_history";
DROP TABLE "nickname_check_state";