-- 地图死亡记录（map_deaths 可选分析插件）
-- 每场对局 × 每个最终死亡事件一行，位置来自遥测 LogPlayerKillV2/LogPlayerKill
-- 或 2D 回放 f 事件 + 玩家轨迹；x_norm/y_norm 已按地图世界尺寸归一化。
CREATE TABLE "map_death_events" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "match_id" TEXT NOT NULL,
  "map_name" TEXT NOT NULL,
  "victim_id" TEXT NOT NULL,
  "victim_name" TEXT NOT NULL,
  "killer_id" TEXT,
  "killer_name" TEXT,
  "victim_team_id" INTEGER,
  "killer_team_id" INTEGER,
  "weapon_id" TEXT,
  "damage_reason" TEXT,
  "distance" REAL,
  "x" REAL NOT NULL,
  "y" REAL NOT NULL,
  "z" REAL,
  "x_norm" REAL NOT NULL,
  "y_norm" REAL NOT NULL,
  "is_suicide" BOOLEAN NOT NULL DEFAULT false,
  "is_team_kill" BOOLEAN NOT NULL DEFAULT false,
  "is_headshot" BOOLEAN NOT NULL DEFAULT false,
  "timestamp" DATETIME NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'telemetry',
  "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "map_death_events_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "map_death_events_match_id_victim_id_timestamp_key" ON "map_death_events"("match_id", "victim_id", "timestamp");
CREATE INDEX "map_death_events_map_name_timestamp_idx" ON "map_death_events"("map_name", "timestamp");
CREATE INDEX "map_death_events_victim_id_timestamp_idx" ON "map_death_events"("victim_id", "timestamp");
