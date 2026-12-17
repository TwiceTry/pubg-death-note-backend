-- 物化「改名次数」（2026-12-17）
--
-- 为什么需要这一列：名册页要「只看改过名的」并显示每人昵称数。
-- 用 `COUNT(DISTINCT nickname) > 1` 子查询在 Prisma ORM 里表达不出来，
-- 而项目约定业务代码不写 raw SQL（docs/architecture.md §1.2）。
--
-- 语义：nickname_changes = 历史上观测到的昵称变化次数；
--       昵称种类数 = nickname_changes + 1（每个账号必然有一条基线历史）。
--
-- 回填：从 user_info_history 里不同昵称数 - 1；无历史的行保持 0。
ALTER TABLE "users" ADD COLUMN "nickname_changes" INTEGER NOT NULL DEFAULT 0;

UPDATE "users"
   SET "nickname_changes" = MAX(
         0,
         (SELECT COUNT(DISTINCT h."nickname") - 1
            FROM "user_info_history" h
           WHERE h."pubg_id" = "users"."pubg_id")
       );

CREATE INDEX "users_nickname_changes_idx" ON "users"("nickname_changes");
