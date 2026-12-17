-- 战队资料 + 成员历史（2026-12-16，P4）
--
-- 之前 `users` 上有 clan_name/clan_tag/clan_level/clan_member_count/clan_updated_at，
-- 同一战队会被每个玩家各存一份。现在拆成：
--   clans                 战队资料（权威，一份）
--   player_clan_history   玩家-战队 成员历史（追加式）
--   users.clan_id         当前战队（与 nickname 同构：当前值 + 历史）

CREATE TABLE "clans" (
  "clan_id" TEXT NOT NULL PRIMARY KEY,
  "shard_id" TEXT NOT NULL,
  "name" TEXT,
  "tag" TEXT,
  "level" INTEGER,
  "member_count" INTEGER,
  "last_checked_at" DATETIME,
  "next_check_at" DATETIME,
  "fail_count" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" DATETIME NOT NULL
);
CREATE INDEX "clans_next_check_at_idx" ON "clans"("next_check_at");
CREATE INDEX "clans_shard_id_idx" ON "clans"("shard_id");

CREATE TABLE "player_clan_history" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "pubg_id" TEXT NOT NULL,
  "clan_id" TEXT NOT NULL,
  "first_seen_at" DATETIME NOT NULL,
  "last_seen_at" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "player_clan_history_pubg_id_clan_id_key" ON "player_clan_history"("pubg_id", "clan_id");
CREATE INDEX "player_clan_history_pubg_id_last_seen_at_idx" ON "player_clan_history"("pubg_id", "last_seen_at");
CREATE INDEX "player_clan_history_clan_id_idx" ON "player_clan_history"("clan_id");

-- 回填：users 上已有的战队资料 → clans（同 clan_id 只留一份）
INSERT INTO "clans" ("clan_id", "shard_id", "name", "tag", "level", "member_count",
                     "last_checked_at", "next_check_at", "fail_count", "created_at", "updated_at")
SELECT "clan_id",
       COALESCE("shard_id", 'steam'),
       MAX("clan_name"), MAX("clan_tag"), MAX("clan_level"), MAX("clan_member_count"),
       MAX("clan_updated_at"), NULL, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "users"
WHERE "clan_id" IS NOT NULL AND "clan_id" <> ''
GROUP BY "clan_id";

-- 回填：每个玩家的当前战队补一条历史行（时间用档案刷新时间）
INSERT INTO "player_clan_history" ("pubg_id", "clan_id", "first_seen_at", "last_seen_at")
SELECT "pubg_id", "clan_id",
       COALESCE("profile_updated_at", CURRENT_TIMESTAMP),
       COALESCE("profile_updated_at", CURRENT_TIMESTAMP)
FROM "users"
WHERE "clan_id" IS NOT NULL AND "clan_id" <> '';

-- users 上不再保留战队资料副本
ALTER TABLE "users" DROP COLUMN "clan_name";
ALTER TABLE "users" DROP COLUMN "clan_tag";
ALTER TABLE "users" DROP COLUMN "clan_level";
ALTER TABLE "users" DROP COLUMN "clan_member_count";
ALTER TABLE "users" DROP COLUMN "clan_updated_at";
