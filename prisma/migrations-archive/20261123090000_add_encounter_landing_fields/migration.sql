-- 新增两个「局内行为」证据字段 + 对应的嫌疑人级计数（NOTES §39）。
--
-- 为什么现在加：
--   ① 单局遭遇 ≥3 次：250 场实测，控制贴近时长后仍有 8.9x 富集
--      （标注 6/11 vs 未标注 4/65）；不需要新遥测，positions 已有。
--   ② 跟跳（晚目标 5~120s 落地且 ≤200m）：标注组跟跳率中位 5.4%，未标注 0%。
--
-- 都是**证据展示字段**，不参与 LLR 排序、不改变档位。
-- 现有行一律默认值（encounters=0，landDelayS/landDistM 为 NULL），
-- 要拿到真实值必须重建一次（与 §37 的档位变更一起做）。

ALTER TABLE "sniper_match_evidence" ADD COLUMN "encounters" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sniper_match_evidence" ADD COLUMN "landDelayS" INTEGER;
ALTER TABLE "sniper_match_evidence" ADD COLUMN "landDistM" REAL;

ALTER TABLE "sniper_suspects" ADD COLUMN "encounter3Matches" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sniper_suspects" ADD COLUMN "followLandings" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "sniper_suspects" ADD COLUMN "landingSamples" INTEGER NOT NULL DEFAULT 0;
