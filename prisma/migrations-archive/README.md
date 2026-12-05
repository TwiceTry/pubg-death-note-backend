# 归档的历史迁移（2026-12-05 squash）

这里是被压掉的 48 个历史迁移，**Prisma 不再执行**（`prisma/migrations/` 下现在只有
一个基线 `20261205000000_baseline`）。

## 为什么压掉

原链条**不能在空库上重放**：全仓没有任何迁移 `CREATE` 过 `task_items`（只有
`20261202180000_naming_snake_case` 里 `ALTER` 它）—— 这张表是老库里 `db push`
塞进去的。所以：

- 空库跑迁移 → `20261202180000_naming_snake_case` 报 `no such table: task_items`
- 有表但没 `_prisma_migrations` 的老库 → `P3005 The database schema is not empty`

基线 `20261205000000_baseline` 的 `migration.sql` 就是
`prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script` 的输出
（24 张表 + 30 个索引），所以**新环境一次就能建好**。

## 老库怎么办

一次性基线化（不动数据）：

```bash
node tools/baseline-migrations.mjs --apply
```

之后启动迁移是 no-op，新加的迁移正常增量应用。

## 这里的文件还有用吗

- 想看某张表的演化过程 / 找回某次数据回填的 SQL（比如
  `20261202191000_backfill_users_from_history`）→ 翻这里
- **不要再挪回 `prisma/migrations/`**：会和基线重复建表，直接报错
