-- 玩家/战队信息历史统一为「快照式历史表」（2026-12-17）
--
-- users / clans 只存当前值；任何一项变化写一行历史快照。
--   user_info_history    玩家：nickname / clan_id / ban_type / shard_id
--   clan_info_history    战队：name / tag / level / member_count
--   player_check_state   巡检游标（替代 nickname_check_state，去掉冗余列）
--
-- 旧的 nickname_history / player_clan_history 删除：
--   它们的「区间」语义本身是错的（A→B→A 会合并成 [A: 最早..最晚]），
--   且「何时变」无法表达。下面按 first_seen_at 升序**近似还原**成变化序列。

CREATE TABLE "user_info_history" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "pubg_id" TEXT NOT NULL,
  "nickname" TEXT NOT NULL,
  "clan_id" TEXT,
  "ban_type" TEXT,
  "shard_id" TEXT,
  "changes" TEXT NOT NULL,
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
  "changes" TEXT NOT NULL,
  "observed_at" DATETIME NOT NULL,
  "source" TEXT NOT NULL
);
CREATE INDEX "clan_info_history_clan_id_observed_at_idx" ON "clan_info_history"("clan_id", "observed_at");
CREATE INDEX "clan_info_history_observed_at_idx" ON "clan_info_history"("observed_at");

-- ① 昵称序列（近似还原）
--
-- ⚠️ 排序键必须是 **last_seen_at**（不是 first_seen_at）：
--    「最后一次用这个名字」才决定它在时间线上的先后；按 first_seen_at 排会把
--    「晚出现但已经换掉」的旧名排到最后，导致最后一行 ≠ users.nickname
--    （2026-12-17 实测 6 个账号因此不一致）。
INSERT INTO "user_info_history"
  ("pubg_id", "nickname", "clan_id", "ban_type", "shard_id", "changes", "observed_at", "source")
SELECT
  "pubg_id",
  "nickname",
  NULL,
  NULL,
  NULL,
  CASE
    WHEN "prev_nickname" IS NULL THEN '{}'
    ELSE json_object(
      'nickname',
      json_object('from', "prev_nickname", 'to', "nickname")
    )
  END,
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

-- ② 当前快照：把 users 上的 clan_id / ban_type / shard_id 补到「最新一行」
--    只在该玩家还没有完全一致的行时插入（避免与序列最后一行重复）
INSERT INTO "user_info_history"
  ("pubg_id", "nickname", "clan_id", "ban_type", "shard_id", "changes", "observed_at", "source")
SELECT
  u."pubg_id",
  u."nickname",
  u."clan_id",
  u."ban_type",
  u."shard_id",
  '{}',
  CURRENT_TIMESTAMP,
  'migrated'
FROM "users" u
WHERE NOT EXISTS (
  SELECT 1 FROM "user_info_history" h
  WHERE h."pubg_id" = u."pubg_id"
    AND h."nickname" = u."nickname"
    AND IFNULL(h."clan_id", '') = IFNULL(u."clan_id", '')
    AND IFNULL(h."ban_type", '') = IFNULL(u."ban_type", '')
);

-- ③ 巡检游标：只保留 pubg_id + last_checked_at（换表名，去掉冗余列）
CREATE TABLE "player_check_state" (
  "pubg_id" TEXT NOT NULL PRIMARY KEY,
  "last_checked_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_source" TEXT
);
INSERT INTO "player_check_state" ("pubg_id", "last_checked_at", "last_source")
SELECT "pubg_id", "last_checked_at", 'scan' FROM "nickname_check_state";
CREATE INDEX "player_check_state_last_checked_at_idx" ON "player_check_state"("last_checked_at");

-- ④ 旧表退场
--    player_clan_history 不迁移：它的 first_seen_at 是 profile_updated_at 近似值，
--    且「玩家当前属于哪个战队」已写入 ② 的当前快照行。
DROP TABLE "nickname_history";
DROP TABLE "player_clan_history";
DROP TABLE "nickname_check_state";
