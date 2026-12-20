-- 2026-12-20：给 matches 加「默认剔除」标记（excluded / exclude_reason）
--
-- 数据天生不全的场次（非 BR 模式无 2D 回放：arcade / event / tutorialatoz；
-- 或缺对局数据、缺遥测）默认标 excluded=true 并写明原因：
-- 记录仍保留、可查、管理端会标注「已剔除」，只是不再计入「缺失」对账。
ALTER TABLE "matches" ADD COLUMN "excluded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "matches" ADD COLUMN "exclude_reason" TEXT;

UPDATE "matches"
SET
  "excluded" = 1,
  "exclude_reason" = CASE
    WHEN "match_type" IN ('arcade', 'event', 'tutorialatoz')
      THEN '模式 ' || "match_type" || ' 无 2D 回放（Bridge 不提供）'
    WHEN "data_status" IS NOT NULL AND "data_status" <> 'ok'
      THEN '缺对局数据'
    WHEN "telemetry_status" IS NOT NULL AND "telemetry_status" <> 'ok'
      THEN '缺遥测数据'
    WHEN "replay_status" = 'unavailable'
      THEN '无 2D 回放（Bridge 404）'
    ELSE "exclude_reason"
  END
WHERE "match_type" IN ('arcade', 'event', 'tutorialatoz')
   OR ("data_status" IS NOT NULL AND "data_status" <> 'ok')
   OR ("telemetry_status" IS NOT NULL AND "telemetry_status" <> 'ok')
   OR "replay_status" = 'unavailable';
