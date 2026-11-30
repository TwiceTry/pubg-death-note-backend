-- 首页推荐位：管理端可以把某个已生成的死亡笔记玩家勾到客户端落地页上。
-- 不加新表 —— 推荐与否本来就是「这条生成记录」的属性。
ALTER TABLE "death_note_generations" ADD COLUMN "featured" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "death_note_generations" ADD COLUMN "featuredOrder" INTEGER NOT NULL DEFAULT 0;
