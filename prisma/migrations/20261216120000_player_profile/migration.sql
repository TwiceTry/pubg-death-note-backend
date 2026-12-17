-- 玩家档案：players 接口的 clanId/banType/shardId/titleId + clans 接口的名称/等级
-- 2026-12-16（feat/player-profile-enrichment）
ALTER TABLE "users" ADD COLUMN "clan_id" TEXT;
ALTER TABLE "users" ADD COLUMN "clan_name" TEXT;
ALTER TABLE "users" ADD COLUMN "clan_tag" TEXT;
ALTER TABLE "users" ADD COLUMN "clan_level" INTEGER;
ALTER TABLE "users" ADD COLUMN "clan_member_count" INTEGER;
ALTER TABLE "users" ADD COLUMN "ban_type" TEXT;
ALTER TABLE "users" ADD COLUMN "shard_id" TEXT;
ALTER TABLE "users" ADD COLUMN "title_id" TEXT;
ALTER TABLE "users" ADD COLUMN "profile_updated_at" DATETIME;
ALTER TABLE "users" ADD COLUMN "clan_updated_at" DATETIME;

CREATE INDEX "users_clan_id_idx" ON "users"("clan_id");
