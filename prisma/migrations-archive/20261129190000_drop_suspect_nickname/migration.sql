-- 删掉 `sniper_suspects.nickname` 这份昵称副本。
--
-- 理由：昵称只有一个权威源 —— `nickname_history` 里 `isCurrent=1` 的那行。
-- 存副本就会过时：实测 159,375 行里有 143 行显示的是改名前的旧名
-- （例：Xiaoxiang-1016 实际已叫 Jelly_Pikachu）。
--
-- 现在读取时按 `suspectUserId` 批量查当前名（一次 IN 查询）。
-- 顺带的好处：搜旧名也能搜到（以前是两段逻辑，先查副本再补查历史）。
ALTER TABLE "sniper_suspects" DROP COLUMN "nickname";
