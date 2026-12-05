-- CreateTable
CREATE TABLE "matches" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "map_name" TEXT,
    "game_mode" TEXT,
    "match_type" TEXT,
    "played_at" DATETIME NOT NULL,
    "data_path" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "kill_events" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "match_id" TEXT NOT NULL,
    "killer_id" TEXT,
    "killer_name" TEXT,
    "victim_id" TEXT NOT NULL,
    "victim_name" TEXT NOT NULL,
    "weapon_id" TEXT NOT NULL,
    "distance" REAL NOT NULL,
    "is_headshot" BOOLEAN NOT NULL DEFAULT false,
    "timestamp" DATETIME NOT NULL,
    CONSTRAINT "kill_events_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "users" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pubg_id" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "updated_at" DATETIME NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "user_matches" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" TEXT NOT NULL,
    "match_id" TEXT NOT NULL,
    "ranking" INTEGER,
    "won" BOOLEAN NOT NULL DEFAULT false,
    "analyzed_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "user_matches_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("pubg_id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "user_matches_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "api_stats" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "endpoint" TEXT NOT NULL,
    "total_requests" INTEGER NOT NULL DEFAULT 0,
    "success_count" INTEGER NOT NULL DEFAULT 0,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "rate_limit_count" INTEGER NOT NULL DEFAULT 0,
    "total_response_time" REAL NOT NULL DEFAULT 0,
    "avg_response_time" REAL NOT NULL DEFAULT 0,
    "last_request_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "seasons" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "is_current" BOOLEAN NOT NULL DEFAULT false,
    "start_date" TEXT,
    "end_date" TEXT,
    "last_fetched_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "death_note_generations" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" TEXT NOT NULL,
    "is_generated" BOOLEAN NOT NULL DEFAULT false,
    "daily_incremental_enabled" BOOLEAN NOT NULL DEFAULT true,
    "disabled_stages" TEXT,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "featured_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "death_note_generations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("pubg_id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "death_note_progress" (
    "user_id" TEXT NOT NULL PRIMARY KEY,
    "task_id" TEXT NOT NULL,
    "total_matches" INTEGER NOT NULL,
    "processed_count" INTEGER NOT NULL DEFAULT 0,
    "processed_matches" TEXT NOT NULL,
    "failed_matches" TEXT NOT NULL DEFAULT '[]',
    "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "pipeline_default" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "enabled_stages" TEXT NOT NULL,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "scheduled_task_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "name" TEXT,
    "cron" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "scope_type" TEXT NOT NULL DEFAULT 'all',
    "scope_category" TEXT,
    "stage" TEXT,
    "recent_days" INTEGER,
    "last_run" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "tasks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "user_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "heartbeat" DATETIME,
    "params" TEXT,
    "result" TEXT,
    "error" TEXT,
    "started_at" DATETIME,
    "completed_at" DATETIME,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "parent_id" TEXT,
    "child_count" INTEGER NOT NULL DEFAULT 0,
    "child_done" INTEGER NOT NULL DEFAULT 0,
    "child_failed" INTEGER NOT NULL DEFAULT 0,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "tasks_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "tasks" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "tasks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("pubg_id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sniper_targets" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "state_blob" BLOB,
    "state_version" INTEGER NOT NULL DEFAULT 2,
    "processed_matches" INTEGER NOT NULL DEFAULT 0,
    "last_ingest_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "sniper_suspects" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "target_id" INTEGER NOT NULL,
    "suspect_user_id" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'normal',
    "llr" REAL NOT NULL DEFAULT 0,
    "llr_top1" REAL NOT NULL DEFAULT 0,
    "llr_joint" REAL NOT NULL DEFAULT 0,
    "llr_drop" REAL NOT NULL DEFAULT 0,
    "spec_matches" INTEGER NOT NULL DEFAULT 0,
    "top1_count" INTEGER NOT NULL DEFAULT 0,
    "joint_count" INTEGER NOT NULL DEFAULT 0,
    "drop_hits" INTEGER NOT NULL DEFAULT 0,
    "kills" INTEGER NOT NULL DEFAULT 0,
    "far_kills" INTEGER NOT NULL DEFAULT 0,
    "out_of_zone_kills" INTEGER NOT NULL DEFAULT 0,
    "suicide_after_targets" INTEGER NOT NULL DEFAULT 0,
    "logout_after_targets" INTEGER NOT NULL DEFAULT 0,
    "encounter3_matches" INTEGER NOT NULL DEFAULT 0,
    "follow_landings" INTEGER NOT NULL DEFAULT 0,
    "landing_samples" INTEGER NOT NULL DEFAULT 0,
    "deaths" INTEGER NOT NULL DEFAULT 0,
    "matches" INTEGER NOT NULL DEFAULT 0,
    "first_seen_at" DATETIME,
    "last_seen_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "sniper_suspects_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sniper_match_evidence" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "suspect_id" INTEGER NOT NULL,
    "target_id" INTEGER NOT NULL DEFAULT 0,
    "match_id" TEXT NOT NULL,
    "played_at" DATETIME NOT NULL,
    "target_sec" REAL NOT NULL,
    "median_dist" REAL,
    "encounters" INTEGER NOT NULL DEFAULT 0,
    "land_delay_s" INTEGER,
    "land_dist_m" REAL,
    "damage" REAL NOT NULL DEFAULT 0,
    "kill" BOOLEAN NOT NULL DEFAULT false,
    "drop_overlap" BOOLEAN NOT NULL DEFAULT false,
    "top1" BOOLEAN NOT NULL DEFAULT false,
    "joint" BOOLEAN NOT NULL DEFAULT false,
    "p0_top1" REAL NOT NULL,
    "drop_base_rate" REAL NOT NULL,
    CONSTRAINT "sniper_match_evidence_suspect_id_fkey" FOREIGN KEY ("suspect_id") REFERENCES "sniper_suspects" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "sniper_match_evidence_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "nickname_history" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "pubg_id" TEXT NOT NULL,
    "nickname" TEXT NOT NULL,
    "first_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "nickname_check_state" (
    "pubg_id" TEXT NOT NULL PRIMARY KEY,
    "nickname" TEXT NOT NULL,
    "last_checked_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changed_at" DATETIME,
    "change_count" INTEGER NOT NULL DEFAULT 0
);

-- CreateTable
CREATE TABLE "sniper_transitions" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "target_id" INTEGER NOT NULL,
    "nickname" TEXT NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "from" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "llr" REAL NOT NULL,
    "matches" INTEGER NOT NULL,
    CONSTRAINT "sniper_transitions_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sniper_ingest_runs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "target_id" INTEGER NOT NULL,
    "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'running',
    "matches_processed" INTEGER NOT NULL DEFAULT 0,
    "matches_skipped" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    CONSTRAINT "sniper_ingest_runs_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "sniper_targets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "token" TEXT NOT NULL,
    "label" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "sniper_suspect_state" (
    "target_id" INTEGER NOT NULL,
    "suspect_user_id" TEXT NOT NULL,
    "state" TEXT NOT NULL,

    PRIMARY KEY ("target_id", "suspect_user_id")
);

-- CreateTable
CREATE TABLE "sniper_detector_stats" (
    "target_id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "session_id" INTEGER NOT NULL DEFAULT 0,
    "last_match_at" BIGINT,
    "clock_at" BIGINT
);

-- CreateTable
CREATE TABLE "sniper_ingested" (
    "target_id" INTEGER NOT NULL,
    "match_id" TEXT NOT NULL,

    PRIMARY KEY ("target_id", "match_id")
);

-- CreateTable
CREATE TABLE "task_items" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "task_id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "started_at" DATETIME,
    "finished_at" DATETIME,
    CONSTRAINT "task_items_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL,
    "updated_at" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "kill_events_killer_id_timestamp_idx" ON "kill_events"("killer_id", "timestamp");

-- CreateIndex
CREATE INDEX "kill_events_victim_id_timestamp_idx" ON "kill_events"("victim_id", "timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "kill_events_match_id_victim_id_timestamp_key" ON "kill_events"("match_id", "victim_id", "timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "users_pubg_id_key" ON "users"("pubg_id");

-- CreateIndex
CREATE INDEX "user_matches_user_id_idx" ON "user_matches"("user_id");

-- CreateIndex
CREATE INDEX "user_matches_match_id_idx" ON "user_matches"("match_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_matches_user_id_match_id_key" ON "user_matches"("user_id", "match_id");

-- CreateIndex
CREATE UNIQUE INDEX "api_stats_endpoint_key" ON "api_stats"("endpoint");

-- CreateIndex
CREATE UNIQUE INDEX "death_note_generations_user_id_key" ON "death_note_generations"("user_id");

-- CreateIndex
CREATE INDEX "tasks_status_idx" ON "tasks"("status");

-- CreateIndex
CREATE INDEX "tasks_type_idx" ON "tasks"("type");

-- CreateIndex
CREATE INDEX "tasks_user_id_idx" ON "tasks"("user_id");

-- CreateIndex
CREATE INDEX "tasks_parent_id_idx" ON "tasks"("parent_id");

-- CreateIndex
CREATE INDEX "tasks_archived_idx" ON "tasks"("archived");

-- CreateIndex
CREATE UNIQUE INDEX "sniper_targets_user_id_key" ON "sniper_targets"("user_id");

-- CreateIndex
CREATE INDEX "sniper_suspects_target_id_level_idx" ON "sniper_suspects"("target_id", "level");

-- CreateIndex
CREATE INDEX "sniper_suspects_target_id_level_llr_idx" ON "sniper_suspects"("target_id", "level", "llr");

-- CreateIndex
CREATE UNIQUE INDEX "sniper_suspects_target_id_suspect_user_id_key" ON "sniper_suspects"("target_id", "suspect_user_id");

-- CreateIndex
CREATE INDEX "sniper_match_evidence_suspect_id_played_at_idx" ON "sniper_match_evidence"("suspect_id", "played_at");

-- CreateIndex
CREATE INDEX "sniper_match_evidence_target_id_played_at_idx" ON "sniper_match_evidence"("target_id", "played_at");

-- CreateIndex
CREATE INDEX "sniper_match_evidence_target_id_match_id_idx" ON "sniper_match_evidence"("target_id", "match_id");

-- CreateIndex
CREATE UNIQUE INDEX "sniper_match_evidence_suspect_id_match_id_key" ON "sniper_match_evidence"("suspect_id", "match_id");

-- CreateIndex
CREATE INDEX "nickname_history_pubg_id_idx" ON "nickname_history"("pubg_id");

-- CreateIndex
CREATE UNIQUE INDEX "nickname_history_pubg_id_nickname_key" ON "nickname_history"("pubg_id", "nickname");

-- CreateIndex
CREATE INDEX "nickname_check_state_last_checked_at_idx" ON "nickname_check_state"("last_checked_at");

-- CreateIndex
CREATE INDEX "sniper_transitions_target_id_at_idx" ON "sniper_transitions"("target_id", "at");

-- CreateIndex
CREATE INDEX "sniper_ingest_runs_target_id_started_at_idx" ON "sniper_ingest_runs"("target_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_token_key" ON "api_keys"("token");

-- CreateIndex
CREATE INDEX "api_keys_enabled_idx" ON "api_keys"("enabled");

-- CreateIndex
CREATE INDEX "task_items_task_id_status_seq_idx" ON "task_items"("task_id", "status", "seq");

