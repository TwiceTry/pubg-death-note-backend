-- 官方战绩快照（player_stats 插件）：赛季 / 生涯各一张，按玩家缓存
--
-- 2027-01-02：客户端「官方战绩」页与生涯总览只读这两张表；数据来自
-- PUBG 官方 players/{id}/seasons/{seasonId} 与 players/{id}/seasons/lifetime。
-- 刷新策略：成功 TTL 6h（赛季）/ 24h（生涯），失败 1h 后重试；详情见
-- docs/plugins.md 的 player_stats 段落。

CREATE TABLE "player_season_stats" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pubg_id" TEXT NOT NULL,
    "shard_id" TEXT NOT NULL,
    "season_id" TEXT NOT NULL,
    "game_mode_stats" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "error" TEXT,
    "fetched_at" DATETIME,
    "checked_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "player_season_stats_pubg_id_key" ON "player_season_stats"("pubg_id");
CREATE INDEX "player_season_stats_expires_at_idx" ON "player_season_stats"("expires_at");
CREATE INDEX "player_season_stats_season_id_idx" ON "player_season_stats"("season_id");
CREATE INDEX "player_season_stats_checked_at_idx" ON "player_season_stats"("checked_at");

CREATE TABLE "player_lifetime_stats" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pubg_id" TEXT NOT NULL,
    "shard_id" TEXT NOT NULL,
    "game_mode_stats" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "error" TEXT,
    "fetched_at" DATETIME,
    "checked_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "player_lifetime_stats_pubg_id_key" ON "player_lifetime_stats"("pubg_id");
CREATE INDEX "player_lifetime_stats_expires_at_idx" ON "player_lifetime_stats"("expires_at");
CREATE INDEX "player_lifetime_stats_checked_at_idx" ON "player_lifetime_stats"("checked_at");
