# Bun 运行时性能记录与 Node 对比（2026-12-15）

> 记录对象：`feat/bun-migration` 分支上的 Bun 1.4.5 运行时镜像，使用**当前 6.8GB `game-data`**（179 天、4890 场 match + 4890 个遥测文件）和**全新 SQLite 库**完成「添加玩家 → 本地同步 → 自动全量解析」全流程。
>
> 测试机：2 vCPU（Intel i5-8400T @1.70GHz）/ 5.8GiB 内存（容器统计上限 6.2GB），容器未设置 cgroup 内存上限。
>
> ⚠️ 当前开发库 `prisma/dev.db` 已先备份且**未被本次测试修改**；测试使用独立的 `./data/dev.db`，`game-data` 以只读方式挂载。备份文件：`prisma/dev.db.bak-20261215-085211`（667MB，在线 SQLite backup，`integrity_check=ok`）。

---

## 1. 本次 Bun 实测（直跑 TS 源码）

### 1.1 镜像与数据准备

| 项 | 值 |
|---|---|
| 镜像 | `localhost/pubg-death-note-bun:bench`（299MB，`oven/bun:1.4.5-slim`，Bun 直跑 `src/main.ts`） |
| 启动方式 | 容器 `pubg-bun-bench`，端口 3001，`NODE_ENV=production`，自动迁移 3 个迁移 |
| 启动后空闲基线 | RSS **148.7MB** / cgroup anon **96.7MB** |
| game-data | 挂载当前 `./game-data:/app/game-data:ro`（6.8GB） |
| 测试库 | 新建 `./data/dev.db`（652MB，最终与当前 dev 库表计数一致） |

### 1.2 添加玩家 andySOSOS

- 接口：`POST /api/v1/pubg/tasks/death-note/andySOSOS/init`
- 结果：HTTP 201，`source=api`，userId `account.0593fc928a4040e990806e03a898fc13`
- 耗时：**0.654s**

### 1.3 本地同步（`sync_local_matches`）

任务 `cmxogtynh000002mk7gdjheyx`（2026-12-15 08:54:47.219Z → 08:55:23.982Z）：

| 指标 | 结果 |
|---|---:|
| 创建任务 API 耗时 | 99ms |
| 任务总耗时 | **36.763s** |
| 进度 | 4890 / 4890（0 失败） |
| 吞吐 / 单场均摊 | **133 场/秒** / **7.52ms/场** |
| 入库结果 | 新增 Match **4890**，新增 UserMatch **4088**，更新 0 |
| 触发后续 | `newMatches>0` → 自动接力 `pipeline_analyze` |

内存变化（70 个采样点，约每 0.4s 一次；基线为空闲 RSS 148.7MB）：

| 指标 | 同步期间 |
|---|---:|
| RSS 最小 / 最大 / 平均 | 207 / **236.3** / 219.1 MB |
| cgroup anon 最小 / 最大 / 平均 | 152.4 / **181.5** / 164.5 MB |
| cgroup file（page cache） | 2.9 → **582.9 MB**（读取 match JSON 元数据产生的可回收缓存） |
| cgroup current 峰值 | 1047.8 MB |
| 峰值 RSS 时刻 | 开始后约 14.5s |

结论：同步阶段只读比赛元数据并 upsert `Match/UserMatch`，RSS 全程稳定在 207~236MB，无增长趋势。

### 1.4 自动接力解析（`pipeline_analyze`）

任务 `cmxogur0p000102mk2vsw2wc7`（2026-12-15 08:55:23.982Z → 09:22:42.426Z）：

| 指标 | 结果 |
|---|---:|
| 阶段 / 参数 | `scope=all`，`stages=[roster, kills, sniping, glossary]`，`rebuild=none`（新库等价全量） |
| 处理场次 | **4088 / 4088**（0 失败、0 跳过） |
| 总耗时 | **1638.444s = 27 分 18.4 秒** |
| 吞吐 / 单场均摊 | **2.50 场/秒** / **400.79ms/场** |

分阶段耗时（4088 场日志汇总，不含遥测 IO/解析和任务循环）：

| 阶段 | 平均 | P50 | P95 | 最大 | 说明 |
|---|---:|---:|---:|---:|---|
| sniping | 114.6ms | 91ms | 226ms | 359ms | 占比最大 |
| roster | 58.6ms | 25ms | 163ms | 237ms | 新库首次写 27.8 万用户，较历史库慢（见 §4） |
| kills | 7.0ms | 5ms | 9ms | 146ms | — |
| glossary | 0.3ms | 0ms | 1ms | 3ms | 新增阶段，极轻 |
| **阶段合计** | **180.5ms** | 202ms | 274ms | 414ms | 占墙钟约 45% |

> 墙钟 400.8ms/场 − 阶段合计 180.5ms/场 ≈ **220ms/场** 花在遥测读取/解压/JSON.parse、数据库写入与任务循环。

内存变化（1466 个采样点，约每秒一次）：

| 指标 | 结果 |
|---|---:|
| RSS 首个采样 / 平均 / P95 / 峰值 | 475.4 / 1154 / 1403.7 / **1548 MB**（峰值约在开始后 11.3 分钟） |
| cgroup anon 平均 / 峰值 | 1117.2 / **1521.3 MB** |
| cgroup file 峰值 | 1271.3 MB |
| cgroup current 峰值 | **2710.9 MB**（RSS + 可回收 page cache） |
| `process.heapUsed` 平均 / 峰值 | 548.1 / 876.6 MB（Bun/JSC 口径，非 V8 分代） |
| 强制 GC | 204 次（每 20 场一次），204/204 日志均为 `GC 后` |
| GC 点 RSS（强制 GC 后立即） | 首点 314MB；进度分段均值：≤500 场 493MB、500~1500 场 935MB、1500~3000 场 1117MB、3000~4088 场 1110MB；末点 1076MB |
| GC 点 RSS 最小 / 最大 / 平均 | 314 / **1241** / 994.1 MB |
| GC 点 `heapUsed` 平均 / 峰值 | 457.6 / 558 MB |
| 任务结束后空闲 RSS | 约 **780~812MB**（anon ~753~785MB，file cache ~1.1GB） |

**结论与风险**：
- 全量处理过程中 JSC/进程存活内存会持续累积：GC 点 RSS 从 314MB 涨到约 1.1GB，任务结束后仍保留 ~0.8GB；峰值采样 1.55GB（anon 1.52GB）。
- 与 40 场小样本的 407MB 峰值/164MB GC 后稳态不同，**长时间全量重建不能按小样本估内存**。
- `mem_limit: 2g` 会比较贴近上限（anon 已到 1.52GB）；建议长时间全量任务给 **2.5~3G**，或另开任务排查 JSC/业务状态保留。

### 1.5 完成后校验

| 检查 | 结果 |
|---|---|
| `/n/andySOSOS` | HTTP 200，约 8.7ms |
| `/api/v1/death-note/nickname/andySOSOS/matches?page=1&pageSize=5` | HTTP 200，约 465ms；177 天数据 |
| 死亡笔记列表 | `andySOSOS`，`isGenerated=true` |
| 表计数 | `users=278305, matches=4890, user_matches=4088, kill_events=7030, sniper_match_evidence=186797, sniper_suspect_state=282612, sniper_suspects=158946, sniper_targets=1` |
| 定时任务 | 17:00 自动触发过一次 `daily_incremental_batch`，与长任务冲突后被取消，不影响本次解析结果（0 失败） |

### 1.6 追加对照：Bun 运行编译后的 JS（`dist`）

> 目的：验证「先 `nest build` 成 JS 再用 Bun 运行」是否比 Bun 直跑 TS 更省内存、更快。

- 方法：`npm run build` 生成 `dist/`（含 `main.js`、`game-data-i18n.json`、`parser.worker.js` 等 171 个 JS 文件及 sourcemap），使用**同一个** 299MB Bun 镜像，仅把 `dist/` 只读挂载进 `/app/dist`，入口改为 `bun tools/migrate-deploy.mjs && exec bun dist/main.js`。
- 隔离条件与 1.1 一致：全新独立库 `/tmp/pubg-bun-bench-js/data/dev.db`（自动迁移 3 个迁移）、当前 `game-data` 只读挂载（6.8GB）、端口 3002、同样的 env 与 `MALLOC_ARENA_MAX=2`。
- 启动基线：日志 RSS **159MB**（TS 为 169MB），空闲 API 采样 RSS **147.4MB**（TS 为 148.7MB，基本持平）。

**添加玩家**（`POST /death-note/andySOSOS/init`）：HTTP 201，**0.698s**（TS 0.654s，差异属网络/API 抖动）。

**本地同步**（任务 `cmxoi86vp000002qnc68jytr3`）：

| 指标 | Bun 跑 JS | 对应 TS 值 |
|---|---:|---:|
| 创建任务 API 耗时 | 109.4ms | 99ms |
| 同步总耗时（09:33:50.682Z → 09:34:24.343Z） | **33.661s** | 36.763s |
| 进度 / 结果 | 4890 / 4890，新增 Match 4890、UserMatch 4088 | 同 |
| 吞吐 / 单场均摊 | **145.3 场/秒** / **6.88ms/场** | 133 场/秒 / 7.52ms/场 |
| RSS 最小 / 最大 / 平均 | 207.1 / 235.5 / 220.4 MB | 207 / 236.3 / 219.1 MB |
| cgroup anon 最小 / 最大 / 平均 | 156.9 / 185.3 / 170.1 MB | 152.4 / 181.5 / 164.5 MB |
| cgroup file 峰值 / current 峰值 | 596.4 / 1046 MB | 582.9 / 1047.8 MB |

**自动接力解析**（任务 `cmxoi8wur000102qnqmmhgwlv`）：

| 指标 | Bun 跑 JS | 对应 TS 值 |
|---|---:|---:|
| 阶段 / 参数 | 同：`scope=all, stages=[roster,kills,sniping,glossary], rebuild=none` | 同 |
| 处理场次 | **4088 / 4088**（0 失败、0 跳过） | 同 |
| 总耗时（09:34:24.343Z → 10:00:56.875Z） | **1592.532s = 26 分 32.5 秒** | 1638.444s = 27 分 18.4 秒 |
| 吞吐 / 单场均摊 | **2.57 场/秒** / **389.56ms/场** | 2.50 场/秒 / 400.79ms/场 |

分阶段耗时（4088 场日志汇总）：

| 阶段 | 平均 | P50 | P95 | 最大 | 对应 TS 平均 |
|---|---:|---:|---:|---:|---:|
| sniping | 110.0ms | 88ms | 213ms | 338ms | 114.6ms |
| roster | 54.4ms | 23ms | 150ms | 243ms | 58.6ms |
| kills | 6.6ms | 5ms | 8ms | 155ms | 7.0ms |
| glossary | 0.3ms | 0ms | 1ms | 2ms | 0.3ms |
| **阶段合计** | **171.3ms** | 194ms | 255ms | 390ms | 180.5ms |

内存变化（1448 个采样点，约每秒一次）：

| 指标 | Bun 跑 JS | 对应 TS 值 |
|---|---:|---:|
| RSS 首个 / 最小 / 平均 / P95 / 峰值 | 360.9 / 360.9 / **1120.8** / 1382.9 / **1492.7 MB**（峰值约在开始后 13.5 分钟） | 475.4 / 404.7 / 1154 / 1403.7 / 1548 MB |
| cgroup anon 最小 / 平均 / 峰值 | 310.5 / 1084.4 / **1461.8 MB** | 349.8 / 1117.2 / 1521.3 MB |
| cgroup file 峰值 / current 峰值 | 1564.1 / **2980.5 MB** | 1271.3 / 2710.9 MB |
| `process.heapUsed` 平均 / 峰值 | 537.2 / 946.2 MB | 548.1 / 876.6 MB |
| 强制 GC | 204 次（每 20 场，204/204 `GC 后`） | 204 次 |
| GC 点 RSS 最小 / 最大 / 平均 / 末尾 | 314 / **1214** / **974.8** / 1063 MB | 314 / 1241 / 994.1 / 1076 MB |
| GC 点 `heapUsed` 平均 / 峰值 | 458 / 559 MB | 457.6 / 558 MB |
| 任务结束后空闲 RSS | 首个 ~830.6 → API 采样 **816 MB**（anon 784.4MB） | 780.8~812.2MB |

完成后校验：`/n/andySOSOS` 200（约 58ms），`/api/v1/death-note/nickname/andySOSOS/matches?page=1&pageSize=5` 200（约 664ms）；表计数与 TS 运行完全一致（`users=278305, matches=4890, user_matches=4088, kill_events=7030, sniper_match_evidence=186797, sniper_suspect_state=282612, sniper_suspects=158946, sniper_targets=1`）。

**JS 对照小结**：
- 比 Bun 直跑 TS：解析总耗时 **−2.8%**（均摊 400.79→389.56ms/场）；分析阶段合计 **−5.1%**；同步 **−8.4%**（36.763→33.661s）。
- 内存：采样平均 RSS **−2.9%**（1154→1120.8MB）、峰值 **−3.6%**（1548→1492.7MB）、anon 峰值 **−3.9%**；GC 点 RSS 平均 **−1.9%**（994.1→974.8MB）、末尾 1076→1063MB；任务结束后常驻仍在 ~0.8GB。
- 结论：**有一点（约 3% 速度、约 2~4% 内存），但不是质变**；JS/TS 的差异远小于 Node→Bun 的差异。且 cgroup page cache 峰值/current 反而更高（1564MB / 2980.5MB vs 1271MB / 2710.9MB，属文件缓存波动）。两者都是一次运行，~3% 的差异可能部分来自运行噪声，不能据此断言 JS 必然更优。

---

## 2. 之前 Node 时代的记录

### 2.1 仓库文档里的记录

| 来源 | 记录 |
|---|---|
| `docs/admin/api.md` §1.8 耗时参考 | 全量 **3753 场约 68 分钟**，单场 **1.06 秒**：读取 595ms + 入库分析 339ms（Node 时代） |
| `docs/admin/backend.md` 任务耗时 | 全量重建 **3900 场约 55~60 分钟**；一般只在深夜跑，可用 `continue` 断点续跑 |
| `docs/architecture.md` §4.5 / §8.5 | Node 120 场内存对照：无参数 GC 点 heapUsed 83→133MB、RSS 460→550MB、峰值 588MB；带 `--expose-gc --max-old-space-size=1024` 时 heapUsed 36→40MB、RSS 440→511MB、峰值 562MB；单场重解析峰值曾到 1.3~1.4GB |
| `docs/architecture.md` §4.5 | Node 下 glibc arena 问题：跑完解析后 heapUsed 27MB、RSS 810MB；`MALLOC_*` 参数组实测 90 秒后 1349MB → 428MB |
| `docs/telemetry-io.md` | Node 基线（24 场 / 2 核）：主线程 zstd 约 **250ms/场**、峰值 RSS 约 **440MB**（更早口径） |
| `docs/client/backend.md` | Node 下 worker 对比：主线程读+解压+parse **273ms/场**，worker 630ms/场；旧 worker 内存主进程 RSS 549MB→约 800MB |

### 2.2 历史任务数据库记录（备份库 `prisma/dev.db.bak-20261215-085211`）

历史 Node 服务写入数据库的任务记录：

| 任务 | 时间（UTC） | 类型 / 参数 | 场次 | 耗时 | 均摊 |
|---|---|---|---:|---:|---:|
| `cmx7pdyom00000lh0sxg49544` | 2026-12-03 15:22:12 | `sync_local_matches`（全局） | 4695 新增 Match / 3893 UserMatch | **32.1s** | **6.84ms/场** |
| `cmx7vmnmk000005h0hpietozs` | 2026-12-03 18:16:55 | `pipeline_analyze`，scope=all，rebuild=all | 3893 | **3352.7s = 55.9min** | **861.2ms/场** |
| `cmx8zdr9s00018hh0gghq5z82` | 2026-12-04 12:49:45 | `pipeline_analyze`，scope=all，rebuild=all | 3911 | **3429.5s = 57.2min** | **876.9ms/场** |
| `cmx7r522v0000teh06s2yjoo3` | 2026-12-03 16:11:16 | `pipeline_analyze`，scope=all，rebuild=none（跳过已分析） | 915（跳过 2978） | 968.4s | 1058.3ms/场 |
| `cmx98zkpc0001hwh0u2mtulyg` | 2026-12-04 17:19:36 | `pipeline_analyze`，scope=match，续跑 | 350 | 167.3s | 478.1ms/场 |

> 历史 `pipeline_analyze` 的 `result.stages` 为空（旧版未记录 stages），但日志可见当时实际跑的是 roster/kills/sniping（glossary 尚未上线）。

### 2.3 历史 Node 日志中的同口径实测（2026-12-04 全量任务）

日志 `logs/app-2026-12-04.log` 中与 `cmx8zdr9s...`（12:49:45→13:46:54 UTC = 本地 20:49→21:46）对应的完整运行段（本地时间 20:50–21:46）：

| 指标 | Node 实测 |
|---|---:|
| 日志统计场次 | 3911 |
| 分析阶段合计（avg） | **220.1ms**（p50 200ms，p95 339ms） |
| sniping | 202.9ms（p95 323ms，max 509ms） |
| roster | 9.1ms（p95 46ms） |
| kills | 8.1ms（p95 10ms） |
| GC 点数量 | 195（每 20 场，全部 `GC 后`） |
| GC 点 RSS 首个 / 平均 / 最大 / 末尾 | 775 / **1066.5** / **1206** / 1082 MB |
| GC 点 heapUsed 平均 / 最大 | 66.1 / 67 MB |

其他历史日志窗口（含不同任务/跳过）参考：12-03 日志 pipeline 阶段总平均 178ms（roster 106.1ms / kills 7.3ms / sniping 169.9ms）；12-05 日志 1069 场总平均 185.7ms（sniping 150.8ms / roster 29.7ms / kills 10.3ms）。

### 2.4 迁移前同机调研对话记录（2026-12-15 同一对话）

仓库里没有保存其它聊天记录原文；当前可查到的对话数据是本次迁移前做的 **Node v24.18.0 vs Bun 1.4.5** 同机对照（真实遥测 `.zst` 单场约 27MB 原始 JSON / 4~4.8 万事件；真实 667MB 库）。

**遥测解析（10 场中位数，同步）**

| 阶段 | Node 24 | Bun 1.4.5 | 变化 |
|---|---:|---:|---:|
| zstd 解压 | 68ms | 43ms | 快约 1.6× |
| toString | 23ms | 22ms | 持平 |
| JSON.parse | 286ms | 88ms | 快约 3.2× |
| 合计/场 | 344ms | 152ms | 快约 2.26×（−56%） |

**生产式异步流程（40 场，每 20 场 GC）**

| 指标 | Node 24 | Bun 1.4.5 |
|---|---:|---:|
| 平均单场 | 295ms | 150ms |
| 峰值 RSS | 545MB | 407MB |
| GC 后稳态 RSS | 544MB | 164MB |

> 同组测试还发现：不做显式 GC 的 30 场紧循环 Bun 峰值反而 608MB vs Node 483MB；强制 GC 后 Bun 123MB vs Node 472MB。JSC 偏延迟回收，显式 GC 必须保留。

**数据库读取（真实 667MB 库）**

| 查询 | Node | Bun |
|---|---:|---:|
| 连接+首查询 | 235ms | 200ms |
| `match.count()` | 0.72ms | 0.50ms |
| `userMatch.findMany(4088)` | 44.69ms | 25.04ms |
| `killEvent.groupBy` | 15.81ms | 12.43ms |
| 原生聚合 186k 证据行 | 18.36ms | 14.68ms |
| `user.findMany(1000)` | 5.82ms | 3.74ms |
| `$transaction` 混合读 | 46.28ms | 23.91ms |
| 基准结束 RSS | 302MB | 158MB |

**数据库写入（临时库，真实 schema）**

| 写入方式 | Node | Bun | 变化 |
|---|---:|---:|---:|
| Prisma `createMany` 5×1000 | 1092ms / 4579 行/秒 | 957ms / 5226 行/秒 | 约 1.14× |
| 交互事务 300 次 upsert/create | 132.5ms | 116.5ms | 约 1.14× |
| 数组事务 300 条 raw insert | 38.1ms | 31.3ms | 约 1.22× |
| 原生驱动直写 20000 行（事务） | 130.8ms | 91.6ms | 约 1.43× |
| 原生驱动扫描 25350 行 | 28.8ms | 17.4ms | 约 1.65× |
| 写基准结束/峰值 RSS | 283MB | 239MB | 约 −16% |

**完整 Nest 应用启动（临时库/空数据目录/worker 关闭）**

| 指标 | Node（生产参数） | Bun 1.4.5 |
|---|---:|---:|
| 启动到监听 | 1.2~1.5s | 0.86s |
| 启动后 RSS | 209~211MB | 149MB |
| 启动峰值 RSS | 211~214MB | 171MB |
| 线程数 | 7 | 较少 |

---

## 3. 对比结果

### 3.1 全量解析 / 同步（Node / Bun TS / Bun JS 三方对比）

| 指标 | Node 24（历史真实任务/日志） | Bun 1.4.5 直跑 TS | Bun 1.4.5 跑 JS（dist） | 对比结论 |
|---|---:|---:|---:|---|
| 同步任务 | 32.1s / 4695 场 | 36.763s / 4890 场 | **33.661s / 4890 场** | JS 比 TS 快 8.4%，接近历史 Node（6.88 vs 6.84ms/场） |
| 同步均摊 | 6.84ms/场 | 7.52ms/场 | **6.88ms/场** | TS +9.9%；JS +0.6%，同量级 |
| 全量解析总耗时 | 3429.5s（3911 场，2026-12-04） | 1638.4s（4088 场） | **1592.5s（4088 场）** | JS 比 TS 少 45.9s（−2.8%）；比 Node 历史总耗时 −53.6% |
| 解析均摊 | **876.9ms/场** | **400.79ms/场** | **389.56ms/场** | TS 相对 Node −54.3%（2.19×）；JS 相对 Node −55.6%（2.25×）；JS 比 TS −2.8% |
| 对照文档旧记录 | 1.06s/场（`docs/admin/api.md`，3753 场约 68min） | 400.79ms/场 | 389.56ms/场 | TS −62.2%（2.65×）；JS −63.2%（2.72×） |
| 分析阶段合计 avg | 220.1ms | 180.5ms | **171.3ms** | TS −18.0%；JS −22.2%；JS 比 TS −5.1% |
| sniping avg | 202.9ms | 114.6ms | **110.0ms** | TS −43.5%（1.77×）；JS −45.8%（1.84×）；JS 比 TS −4.0% |
| roster avg | 9.1ms | 58.6ms | **54.4ms** | 新库首次写 27.8 万 users 偏高；JS 比 TS −7.2% |
| kills avg | 8.1ms | 7.0ms | **6.6ms** | JS 比 TS −5.7% |
| 非阶段开销 avg | 656.8ms | 220.3ms | **218.3ms** | TS 比 Node −66.5%（~3×）；JS 比 Node −66.8%（3.01×）；JS/TS 基本一致 |
| RSS 平均（1s 采样） | —（未采同口径） | 1154MB | **1120.8MB** | JS 比 TS −2.9% |
| RSS 峰值（1s 采样） | —（GC 点最大 1206MB） | 1548MB | **1492.7MB** | JS 比 TS −3.6% |
| cgroup anon 峰值 | — | 1521.3MB | **1461.8MB** | JS 比 TS −3.9% |
| GC 点 RSS 平均 / 最大 / 末尾 | 1066.5 / 1206 / 1082MB | 994.1 / 1241 / 1076MB | **974.8 / 1214 / 1063MB** | JS 比 TS 平均 −1.9%、最大 −2.2%；三者末尾都约 1.06~1.08GB |
| 任务结束后空闲 RSS | — | 780~812MB | **~816MB** | JS/TS 都仍有约 0.8GB 常驻 |

**解读**：
- **Node → Bun 的主要收益来自遥测读取/解压/解析与 JS/DB 调用开销**：非阶段开销从 ~657ms/场降到 ~218~220ms/场，约 3×；分析阶段只降 18~22%（其中 sniping 降 44~46%，但 roster 在全新库首次写 27.8 万 users 时偏高）。
- **编译成 JS 的收益是“有一点，但不是质变”**：Bun 跑 dist JS 相比直跑 TS，解析均摊快 **2.8%**、阶段耗时快 **5.1%**、同步快 **8.4%**；内存平均 RSS 低 **2.9%**、峰值低 **3.6%**、GC 点 RSS 平均低 **1.9%**。同一次机器上环境因素（CPU 状态、文件缓存波动）本身就可能贡献 ~1~3% 差异，且 JS 这次 cgroup page cache 峰值反而略高（1564MB vs 1271MB），因此**不能把 ~3% 当作稳定大收益**。
- **内存不是“换 Bun 或编译 JS 就大幅降低”**：4088 场长跑后，Node / Bun TS / Bun JS 的 GC 点 RSS 都在 ~1.0~1.2GB，任务结束后 Bun 都仍有 ~0.8GB 常驻；JS 只在峰值/平均上略低 ~3%。Bun 的 `heapUsed` 是 JSC 口径，不要按 V8 分代去比 Node 的 66MB。
- **短样本 vs 长跑差异**：之前 40 场调研 Bun 峰值 407MB、GC 后 164MB，明显优于 Node 545/544MB；放到 4088 场全量后三者 GC 点 RSS 趋于一致。**短样本只能看 CPU/解析收益，内存结论必须看长跑**；`mem_limit: 2g` 对 Bun 全量任务偏紧（anon 峰值 1.46~1.52GB），建议 2.5~3G。
- **工程取舍**：Bun 直跑 TS 已获得几乎全部收益，且省掉 `nest build`、镜像不需要 `dist`（299MB）、堆栈直接指向 `src`；为 ~2.8% 速度/3% 内存重新引入构建产物和 `dist` 同步维护不划算，**继续保留直跑 TS**。若未来确实需要榨这 2~3%，可改为构建 JS 再跑，但收益应通过多次重复基准确认。

### 3.2 对比口径与局限

- 历史 Node 全量任务（2026-12-04 `rebuild=all`，3911 场）与本次 Bun（新鲜库自动接力 `rebuild=none`，4088 场）**不是严格同一份代码/同一份库状态**：本次多了 `glossary` 阶段（仅 0.3ms），但 Node 历史库已有 30 万 users，roster 均摊 9.1ms；本次全新库首次写 27.8 万 users，roster 均摊 58.6ms，偏高；分析算法版本可能也有演进（单目标 andySOSOS）。
- Node 阶段耗时取自 2026-12-04 日志窗口（本地时间 20:50–21:46，对应任务 `cmx8zdr9s...`），与任务表耗时对得上（3429.5s）；Bun 阶段耗时从本次容器日志 `[分析管线] ... 完成` 4088 行统计。
- Bun 的内存为 1s 采样 API `/pubg/api/memory`（RSS/cgroup）+ 日志 GC 点；Node 历史只留下了 GC 点 RSS（没有 1s 级采样），因此“Node 过程峰值”不可直接比较，表里只比较 GC 点与已知文档记录。
- 本次为单次运行，容器 `game-data` 使用只读 bind mount；同步时间可能受容器文件系统层影响。Bun JS 对照是在同一镜像里只读挂载本机构建出的 `dist/`，入口为 `bun dist/main.js`，没有为 JS 单独重建镜像。
- Bun JS 与 Bun TS 的差异（约 2.8~5% 速度、约 2~4% 内存）仅来自各一次运行，可能包含运行噪声；需要更严谨结论时应重复 2~3 次取中位数。
- 测试期间 17:00 触发过一次定时任务 `daily_incremental_batch`（与长任务冲突后被取消），未影响 4088 场解析的成功计数。
- 其他聊天记录：仓库内未找到其他对话存档；本 doc 中的“对话记录”仅指本次迁移前在当前对话里做的 2026-12-15 Node/Bun 调研对照。

---

## 4. 原始数据与复现位置

- 当前库备份：`prisma/dev.db.bak-20261215-085211`
- Bun TS 测试数据目录：`./data`（`dev.db` 652MB，容器 `pubg-bun-bench` 已停止）
- Bun JS 测试数据目录：`/tmp/pubg-bun-bench-js/data`（`dev.db` 652MB，容器 `pubg-bun-bench-js` 已停止）
- Bun TS 同步采样：`/tmp/pubg-bun-bench/sync-samples.json`
- Bun TS 解析采样：`/tmp/pubg-bun-bench/pipeline-samples.json`
- Bun TS 容器日志：`/tmp/pubg-bun-bench/logs/app-2026-12-15.log`、`task-2026-12-15.log`
- Bun JS 同步采样：`/tmp/pubg-bun-bench-js/sync-samples.json`
- Bun JS 解析采样：`/tmp/pubg-bun-bench-js/pipeline-samples.json`
- Bun JS 容器日志：`/tmp/pubg-bun-bench-js/logs/app-2026-12-15.log`、`task-2026-12-15.log`
- 历史 Node 日志：`logs/app-2026-12-03.log`、`logs/app-2026-12-04.log`
- 历史任务记录：备份库 `tasks` 表
- 历史 Node 文档记录：`docs/admin/api.md`、`docs/admin/backend.md`、`docs/architecture.md`、`docs/telemetry-io.md`

> `/tmp/pubg-bun-bench/`、`/tmp/pubg-bun-bench-js/` 为临时目录，系统清理前如需长期保留请另存；核心指标已记录在本文件。

---

## 5. 内存审计修复后的复测（2026-12-15，F1 查询计划缓存）

**目的**：`docs/memory-audit.md` F1 的猜测是「Prisma query plan cache 仍保留约 0.5GB 堆」。
在 F1~F5 修复（`58a00b9`，分支 `fix/bun-memory-audit`）之后，用同一镜像做全量复测并用堆快照定量。

### 5.1 环境与流程

| 项 | 值 |
|---|---|
| 运行时 | `localhost/pubg-death-note-bun:bench`（`oven/bun:1.4.5-slim`），`bun src/main.ts`（未构建 dist） |
| 数据库 | **全新库**（`tools/migrate-deploy.mjs` 应用 3 个迁移），仅 1 个已生成死亡笔记的玩家 `andySOSOS` |
| 数据 | 当前 `game-data`（只读挂载，4892 个 match/telemetry 文件） |
| 流程 | `POST /pubg/tasks/sync-local-matches` → 同步完成后自动接力 `pipeline_analyze`（`rebuild=none`） |
| 结果 | 同步 4892 场；解析 4083 场处理 + 10 场跳过；**16:00:07 → 16:27:06 ≈ 27 分钟**，与 27 分 18 秒基线一致 |
| 数据量 | `matches` 4895 / `kill_events` 7040 / `sniper_ingested` 4086 / `sniper_suspects` 159,136 / `sniper_evidence` 187,040 |

### 5.2 GC 点内存曲线（205 个采样点，全部取在 `forceGc()` 之后）

| 指标 | RSS | heapUsed |
|---|---:|---:|
| 平均 | 382MB | 94MB |
| 最大 | 465MB | 118MB |
| 最小 | 308MB | 44MB |
| 前 10 点平均 | 352MB | 90MB |
| 后 10 点平均 | 367MB | **91MB** |

**结论**：GC 后堆从 90MB 到 91MB，**没有每场线性增长**（对比 2026-12-03 的 1003KB/场、
2026-12-15 修复前的 ~0.5GB 残留）。修复前的基准里「GC 点 RSS 平均 994MB / 最大 1241MB」，
本次是 382MB / 465MB；注意口径已改为「GC 后采样」，这个差值同时包含口径修正与泄漏修复。

### 5.3 堆快照与 plan cache 占比

任务结束后在进程内执行 `Bun.gc(true)` ×2，然后：

```js
// Bun 没有 HeapProfiler 域，用 --inspect + Runtime.evaluate 在进程内取
const s = Bun.generateHeapSnapshot('v8');
await Bun.write('/data/heap.heapsnapshot', s);   // V8 格式，38.2MB
```

`tools/heap-top.js` + 按字符串特征聚合（`self_size`，38.2MB = 快照可见的存活对象）：

| 分类 | 大小 | 占总堆 |
|---|---:|---:|
| `plan:paramParts`（`stringChunk`/`parameter`/`param` 等） | 1.26MB | 3.3% |
| `plan:batchPayload`（`{"modelName":…}` 批处理载荷） | 1.17MB | 3.1% |
| `plan:sqlFragment`（`` `main`.`xxx` `` 片段） | 0.75MB | 2.0% |
| `plan:sqlText`（`SELECT/INSERT/UPDATE` 全文） | 0.09MB | 0.2% |
| **合计（上限）** | **3.27MB** | **8.6%** |

其他热点只是运行时代码本身：`Object` 7.0MB、`FunctionCodeBlock` 6.3MB、
WASM 字符串 4.2MB、`ModuleRecord` 3.9MB、`ArrayBuffer` 3.2MB。

**判定**：修复后 plan cache 相关的存活内存约 **3.3MB（≤8.6%）**，**不再是 0.5GB 级的残留源**；
固定查询形状（`chunkIdsIn/chunkOrPairs` + 交互式事务）与 `queryPlanCacheMaxSize=200`
的上限共同把 cache 限制在可控范围。

### 5.4 局限（引用这些数字时请一起看）

- **单次运行**；快照取在任务结束、连续两次 full GC 之后，代表「静置存活堆」，
  不是运行峰值（峰值发生阶段见 1.4 的 1s 采样）。
- `plan:paramParts` 是字符串名匹配（如 `stringChunk`），可能包含非 plan 用途的实例，
  因此 8.6% 是**上限**，真实占比只会更低。
- plan cache 上限 200（单条/批量各一个 LRU）。`0 vs 200` 的对照见 §5.5（500 场）。

### 5.5 计划缓存 0 vs 200 的 A/B（500 场）

同一份库（4890 场）+ 同一批 500 场（本地有 match/telemetry 文件），先删掉这 500 场的
`sniper_ingested` 标记强制重算，再跑默认阶段（roster/kills/sniping/glossary）：

| 轮次 | `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` | 库状态 | 耗时 |
|---|---|---:|---:|
| A | 0 | 冷（30 分钟内未跑） | 198s |
| A' | 0 | 热（紧接着） | 173s |
| B | 200 | 热 | 147s |
| B' | 200 | 热 | **142s** |

热态下 **173s → 142~147s（约 −16%~18%）**，说明缓存确实省掉重复编译；
A（198s）与 A'（173s）的差主要是文件/DB page cache 冷热，不是缓存。

结束后各取一份快照（`Bun.gc(true)` ×2）：

| 轮次 | 快照总存活 | plan 相关字符串 | 占比 |
|---|---:|---:|---:|
| A（cache=0） | 28.1MB | 0.06MB | 0.2% |
| B（cache=200） | 35.8MB | 1.23MB | 3.4% |

**结论**：允许缓存时只多驻留约 **1.2MB/500 场**（且被 200 条 LRU 封顶），换来约 16%
的 CPU 时间；把默认值设 200 是合理折中。若内存吃紧仍可设 0，代价是重算期间约 15~20% 的耗时。

> 局限：每档只有 1~2 次运行，DB 状态在 A/B 间略有差异（B 重跑时证据行已存在、去重后写入更少）；
> 结论看数量级与一致方向，不做精确百分比承诺。
- 复现路径：全新库 + `game-data` 只读挂载 + `sync-local-matches`；快照通过
  `podman run --inspect=0.0.0.0:9231` + `Runtime.evaluate` 写盘（脚本见本节 5.3）。
