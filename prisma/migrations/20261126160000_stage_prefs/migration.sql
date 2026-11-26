-- 插件开关：全局默认 + 按玩家关闭（减法模型）。

-- 全局默认（单行）。没有记录 = 全部启用。
CREATE TABLE "pipeline_default" (
    "id"            TEXT     NOT NULL PRIMARY KEY DEFAULT 'default',
    "enabledStages" TEXT     NOT NULL,
    "updatedAt"     DATETIME NOT NULL
);

-- 每个玩家关掉的插件。NULL = 跟随全局。
ALTER TABLE "death_note_generations" ADD COLUMN "disabledStages" TEXT;
