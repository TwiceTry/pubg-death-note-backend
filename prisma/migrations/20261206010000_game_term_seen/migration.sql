-- CreateTable
CREATE TABLE "game_term_seen" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "category" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "first_seen_at" DATETIME NOT NULL,
    "last_seen_at" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "game_term_seen_category_key_key" ON "game_term_seen"("category", "key");
