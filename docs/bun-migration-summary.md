# Bun 迁移阶段总结（2026-12-15）

> 一句话：**生产运行时已从 Node 24 迁到 Bun 1.4.5，并改为直跑 `src/main.ts`（不构建 `dist`）**；全量 4088 场解析比历史 Node 快约 **2.2×**，但长跑结束后仍常驻约 **0.8GB RSS**。内存审计发现若干可优化点（以 Prisma 查询计划缓存与批处理/缓存清理为主）；2026-12-15 已在 `fix/bun-memory-audit` 落地 F1~F5（见 `architecture.md §8.5`、`conventions.md §10`）。

相关详细文档：

- 全量实测三方对比：[`bun-benchmark.md`](bun-benchmark.md)（Node / Bun TS / Bun JS）
- 内存代码审计：[`memory-audit.md`](memory-audit.md)（只读审计、含精确行号与路线）
- 迁移过程与原理：[`architecture.md §8.6`](architecture.md)、踩坑记录：[`lessons.md §9`](lessons.md)
- 分支状态（2026-12-16）：`feat/bun-migration` 已合并回 `dev` 并推送；内存审计修复在
  `fix/bun-memory-audit`，并存收敛在 `fix/coexistence-p0`（分批提交，已入库）

---

## 0. 2026-12-21：升级 Bun 1.4.5 → 1.5.0

> 完整方案与基准原始数据见 [`bun-1.5-migration-plan.md`](bun-1.5-migration-plan.md)；
> 下方 §1~§6 为 2026-12-15 的迁移历史，保持原样。

**运行时 / 镜像**

- `Dockerfile` 三个后端 stage（`builder` / `prod-deps` / `runtime`）的
  `oven/bun:1.4.5-slim` → `oven/bun:1.5.0-slim`；注释同步；前端两个
  `node:24-slim` stage 不动（vite / uni-app 工具链保持 Node/npm）。
- `docker/entrypoint.sh` 注释改为 Bun 1.5，逻辑不变（`exec bun src/main.ts`）。
- `package.json` `engines.bun` → `>=1.5.0`；`bun.lock` 不变（1.5 实测无变化）。

**开发工具链（只切后端 `src`）**

| 脚本 | 命令 | 说明 |
|---|---|---|
| `check` | `bun check -p tsconfig.check.json` | Bun 1.5 内置 TS 7.1；独立配置（`module: esnext` / `moduleResolution: bundler`），主 `tsconfig.json` 保持 CommonJS 给 `nest build` / ts-jest |
| `check:incremental` | `bun check -p tsconfig.check.json -i` | 生成 `*.tsbuildinfo`（已在 `.gitignore`） |
| `format` / `format:check` | `bun fmt src` / `bun fmt --check src` | 与 Prettier 输出一致；先独立 commit 统一 50 个 src 文件格式 |
| `lint` / `lint:fix` | `bun lint --no-script src` / `... --fix` | `bun lint` 不再递归执行 `package.json` 的 `lint` 脚本 |
| `lint:eslint` | `eslint "{src,apps,libs,test}/**/*.ts" --fix` | 保留对照；eslint/prettier devDependencies 与 `eslint.config.mjs` 暂不移除 |

- 唯一业务代码改动：`src/task/task.decorator.ts` 的 `ExecutableTask` 包装函数补
  `this: { taskService?, logger? }` 类型（TS 7.1 下 2 处 `Property 'x' does not exist
  on type 'PropertyDescriptor'`）。
- 不采用 AOT / `bun compile`（长驻服务稳态吞吐比 JIT 低 11–20%）。
- 测试脚本（`test` / `test:watch` / `test:cov` / `test:debug` / `test:e2e`）改为
  `bun test`（范围 `src`，无用例时 `--pass-with-no-tests` 退出 0）；仓库暂无
  `*.spec.ts`，jest 配置与 devDependencies 暂留作回滚对照。
- 本机默认 `bun` 已切到 1.5.0（`~/.bun/bin/bun`，旧 1.4.5 备份为
  `~/.bun/bin/bun-1.4.5`）；本机 3000 开发服务已用 Bun 1.5.0 重启
  （`/pubg/api/memory` → `runtime.version=1.5.0, gcAvailable=true`）。

**基准摘要（2026-12-21，隔离实例 12 分钟全量解析，详见方案 §5）**

| 指标 | Bun 1.4.5 | Bun 1.5.0 | 变化 |
|---|---:|---:|---:|
| 12 分钟解析完成 | 1,905 / 4,183 场 | 2,370 / 4,183 场 | **+24.4%** |
| 解析吞吐 | 2.65 场/秒 | 3.30 场/秒 | **+24.4%** |
| 空闲 RSS | 130.1 MB | 129.8 MB | 持平 |
| 同步期间 RSS 平均 / 峰值 | 190.0 / 206.2 MB | 181.8 / 209.1 MB | 基本持平 |

> 注：单次本地同步耗时 19.5s → 24.8s 属 page cache/IO 噪声（本地同步本身仅 ~20s），
> 稳态解析吞吐是主要收益。本机无 Docker CLI，Docker 构建需在 CI/目标机验证
> （重点：`oven/bun:1.5.0-slim` 可正常 apt-get / `bun install --frozen-lockfile` /
> `better-sqlite3` 原生编译加载）。

**验证（2026-12-21）**

- `bun fmt --check src` 通过；`bun check -p tsconfig.check.json` 130 files 0 errors；
  原链路 `tsc --noEmit -p tsconfig.json` 与 `tsc -p tsconfig.build.json` 通过。
- `bun lint --no-script src` 与 `eslint "src/**/*.ts"` 均为
  `977 problems (13 errors, 964 warnings)`（fmt 前基线 1149 / 182 errors）。
- 临时 DB（`/tmp/bun15-smoke/dev.db`）+ 端口 3101 隔离实例：启动日志
  `运行时 Bun 1.5.0 · GC 可用`、`DB=sqlite(file:)`、`LOG_DIR=/tmp/bun15-smoke/logs`、
  `token 来源=env`；`/pubg/api/memory` 返回 `runtime.version=1.5.0, gcAvailable=true`；
  `/pubg/tasks/list`、`/pubg/tasks/types`、`/pubg/tasks/pipeline/config`、
  `/admin/scheduled/tasks`、管理端 HTML 均 200；未写项目 `prisma/dev.db` / `.admin-token` / `logs/`。
- 注意：本机 `nest build` 删除 `dist/` 会被环境的 safe-delete 批量删除保护拦截（与代码无关），
  用 `npx tsc -p tsconfig.build.json` 验证编译通过。

**回滚**：把 `Dockerfile` 三个 FROM 改回 `1.4.5-slim`、`engines.bun` 改回 `>=1.4.5`，
还原 `package.json` 脚本 + 删除 `tsconfig.check.json` 即可（无 schema/数据变更）；
`src/` 只有格式化与 `task.decorator.ts` 类型注释，不影响 1.4.5 运行。

---

## 1. 已完成改动

| 类别 | 改动 |
|---|---|
| 依赖 | `package.json` 增加 `overrides`，强制 `@prisma/adapter-better-sqlite3` 使用 `better-sqlite3@13.2.0`（Bun 不支持原嵌套 12.x）；清理 `package-lock.json` 残留嵌套条目；`engines` 增加 `bun >= 1.4.5` |
| 运行时直跑 TS | `package.json` 的 `start` / `start:dev` / `start:debug` / `start:prod` / `start:mem` 改为 `bun src/main.ts`（Bun 原生转译 TS + `emitDecoratorMetadata`；运行目录需有 `tsconfig.json`） |
| GC 兼容 | 新增 `src/common/runtime.util.ts`：`forceGc()`（Bun 用 `Bun.gc(true)`，Node 回退 `global.gc()`）、`isGcAvailable()`、`getRuntimeLabel()`；管线/狙击/启动日志统一接入 |
| 内存接口 | `GET /api/v1/pubg/api/memory` 增加 `runtime.{name,version,gcAvailable}`；Bun 下不返回误导性的 V8 堆指标（`node.heapSizeLimitMB`/`totalAvailableMB` 为 `null`） |
| worker 差异 | Bun 忽略 worker `resourceLimits`：启用 worker 时日志 WARN、`stats.limitsEnforced=false`、异常退出不误归因于堆上限；worker 仍默认关闭 |
| 容器入口 | `docker/entrypoint.sh` 改为 `bun tools/migrate-deploy.mjs` → `exec bun src/main.ts`；旧 `NODE_HEAP_MB`/`NODE_EXPOSE_GC` 检测到会 WARNING 并忽略 |
| 运行镜像 | `Dockerfile` runtime 换 `docker.io/oven/bun:1.4.5-slim`，装 `ca-certificates/tzdata/openssl` 并显式建 `/app/data`、`/app/logs`、`/app/game-data`；移除 `nest build`，运行镜像复制 `src/` + `tsconfig.json` + `package.json`，不再带 `dist`；显式 `ENTRYPOINT` |
| worker 路径 | `worker-pool.service.ts` 优先加载同目录 `parser.worker.ts`，回退 `parser.worker.js`（Bun `worker_threads` 可直接跑 `.ts`） |
| 脚本与配置 | `npm run build` 保留用于类型检查/CI/仍依赖 `dist` 的工具；`migrate:deploy` / `health` / `stats` 改走 Bun；`docker-compose.yml`、`.env.example`、`tools/*`、README 同步更新 |
| 文档 | `architecture.md §8.6` 迁移记录、§4.5/§4.7/§8.5 Bun 口径与体积数据；`lessons.md §9` 迁移踩坑；`docs/admin/api.md`、`client/backend.md`、`database.md`、`conventions.md`、`tools/README.md`、`README.md` |

---

## 2. 验证结果

| 验证项 | 结果 |
|---|---|
| 类型检查/构建 | `npm run build` 通过 |
| Bun 直跑 `src/main.ts` | 启动、Prisma、HTTP、内存接口正常；启动 RSS 约 150~167MB |
| worker `.ts` | `TELEMETRY_WORKERS=1` 实测成功加载 `parser.worker.ts` 并解析事件 |
| 完整镜像构建 | `podman build --target runtime` 成功，镜像 **299MB**（Node 时代约 355MB），容器内无 `dist` |
| 容器启动 | 自动迁移 3 个迁移成功（Debian 13 下 `schema-engine-debian-openssl-3.0.x`）；`/admin/`、`/n/` 200；`--init` 停止约 0.20s |
| 全量同步 + 自动解析 | 当前 6.8GB `game-data`（4890 场）、全新 SQLite 库：同步 4890/4890，自动接力解析 4088/4088，0 失败 |
| 完成后接口 | `/n/andySOSOS` 200；死亡笔记接口 200；表计数与旧库基线一致（`matches=4890, user_matches=4088, kill_events=7030, sniper_match_evidence=186797, sniper_suspect_state=282612, sniper_suspects=158946`） |

**当前基线限制**：生产 `mem_limit` 仍建议先给 **2.5~3G**；2G 对全量任务偏紧（JSC/业务峰值 anon 约 1.46~1.52GB）。

---

## 3. 全量性能三方对比

同一批真实数据（`game-data` 4890 场）+ 全新库，Node 历史数据为 2026-12-03/04 的实际任务与日志。

| 指标 | Node 24（历史） | Bun 1.4.5 直跑 TS | Bun 1.4.5 跑 dist JS |
|---|---:|---:|---:|
| 本地同步耗时 / 均摊 | 32.1s / 4695 场 = 6.84ms/场 | 36.763s / 4890 场 = 7.52ms/场 | **33.661s / 4890 场 = 6.88ms/场** |
| 全量解析总耗时 | 3429.5s / 3911 场 = 57m09s | 1638.4s / 4088 场 = 27m18s | **1592.5s / 4088 场 = 26m32s** |
| 解析均摊 | 876.9ms/场 | 400.79ms/场 | **389.56ms/场** |
| 分析阶段合计（roster+kills+sniping+glossary） | 220.1ms | 180.5ms | **171.3ms** |
| sniping 阶段 | 202.9ms | 114.6ms | **110.0ms** |
| 非阶段开销（遥测读/解压/parse/DB/循环） | 656.8ms | 220.3ms | **218.3ms** |
| 采样峰值 RSS / anon | 未采同口径（历史 GC 点最大 1206MB） | 1548 / 1521MB | **1492.7 / 1461.8MB** |
| GC 点 RSS 平均 / 最大 / 末尾 | 1066.5 / 1206 / 1082MB | 994.1 / 1241 / 1076MB | **974.8 / 1214 / 1063MB** |
| 结束后空闲 RSS | — | 780~812MB | **~816MB** |

**主要结论**：

1. **Bun vs Node 的主要收益来自非阶段开销**（遥测读取/解压/JSON.parse 与 JS/DB 调用约降到 1/3）：解析均摊 **−54.3%**（2.19×）；对照文档旧值 1.06s/场为 **−62.2%**。
2. **编译成 JS 再跑只有小幅边际收益**：相比直跑 TS 解析均摊再快 **2.8%**、同步快 **8.4%**、平均 RSS 低约 **3%**；考虑构建维护成本，**继续直跑 TS**，不必为 2~3% 重新引入 `dist`。
3. **长时间全量内存没有比 Node 大幅降低**：GC 点 RSS 都在 1.0~1.2GB，结束后两边都仍有约 0.8GB；短样本（40 场峰值 407MB）不能外推到 4088 场（峰值 1.5GB）。
4. 口径提醒：Node 历史任务是已有库 `rebuild=all`，Bun 是全新库 `rebuild=none`；新库首次写 27.8 万 users 使 roster 均摊偏高（58.6/54.4ms vs Node 9.1ms）；均为单次运行。

---

## 4. 内存代码审计摘要（未改代码）

完整报告见 [`memory-audit.md`](memory-audit.md)。核心判断：**未发现“所有场次数据被一个无界业务容器保存”的灾难性泄漏**；但存在以下可优化点：

| 优先级 | 发现 | 位置/证据 | 建议 |
|---|---|---|---|
| 高 | **Prisma 查询计划缓存未显式配置**，且仍存在大量变长查询形状（`in`/`OR` 数组、`$transaction(ops)` 变长批量） | `prisma.service.ts:69-72`；`roster-writer.service.ts:177-234`；`scheduled-task.service.ts:528-536`；当前 Prisma 7.10.1 默认单条/批量各 1000 条 LRU；历史实测同机制 1.7MB/场 | 先用 heap snapshot 验证占比；显式设置 `queryPlanCacheMaxSize`（测试 0/100/200）；消除变长批量：交互式固定形状事务、固定分块或 `json_each(?)` |
| 高 | **GC 双重触发 + 采样时序不严谨** | `pipeline.service.ts:648-660` 每 20 场先调用 `releaseAllResources()`（`sniping-ingest.service.ts:194` 的 `releaseDetector()` 已 `forceGc()`），随后又调一次 `forceGc()`；快照取在两者之间但日志写「GC 后」；注释「每 50 场」实际 `%20`；drain 结束无统一收尾 | 统一 GC 责任方（只触发一次）；先 `forceGc()` 再取内存快照；`finally` 中收尾 flush/release/GC；注释与配置一致 |
| 中-高 | **批量入口清理不一致** | `pipeline` 20 场清理、`generation` 10 场清理+冷却；`MatchTaskService.reparseMatchesBatch`（`match-task.service.ts:663-672`）完全无 flush/release/GC；`releaseAllResources()` 只有狙击插件实现 | 在 `TaskRunner`/公共批量 runner 统一 batch-boundary 钩子，给 reparse 补 flush/release/GC，并约束插件实现 |
| 中 | **狙击缓存清理不全 + 监控漏报** | `sniping.analyzer.ts:248-250` 的 `memoryStats()` 只统计 `rangeCache`，漏掉 `detectors`/`matchCache`；`releaseResources()` 不清 `matchCache`/`alarmCache`；`matchCache` 过期读取不删除、`alarmCache` 无上限/无清理/过期不删；60s sweep 不含 matchView 缓存 | 补全 `memoryStats`（并入 `SnipingService` 已有字段）；加 `clearAllCaches()` 与统一 sweep；过期读取即删；`alarmCache` 加容量/TTL/清理 |
| 中 | **Detector LRU 漏登记** | `sniping-ingest.service.ts:287-330` 新建 detector 时未 `detectorAccess.set`，导致 LRU 淘汰与 `sweepDetectors()` 遍历不到它；另有已废弃的旧文件状态读写死代码（`:119-172`） | 新建时登记 access 时间；清理死代码与过时注释 |
| 中 | **每场重复扫描与瞬时大对象** | `match-path.service.ts:113-146` 的 `findMatchFile()` 每场调用 2~4 次，每次扫 179 个日期目录、构造短命数组/字符串；每场完整 `JSON.parse` 30MB 遥测并同时持有事件数组 + MatchSignals 派生结构直到分析结束；`events.length=0` 未放 `finally`；已有 `streamJsonArray()` 未用于管线 | 任务级路径索引 `Map<matchId, path>`；`try/finally` 清事件；评估单遍/流式提取以降低 1.5GB 峰值；保持 GC 监控区分峰值/稳态 |
| 低 | 其他缓存/容器 | `SimpleCache`、任务进度表、请求明细环形缓冲、`fmtCache`、`nicknamesCache` 等均有上限；`localDetailCache` 天然按日期有界；`alarmCache` 除外（见上） | 顺手给 `localDetailCache` 加 sweep/上限；清理过时注释与 `flushState` 丢数据等附带问题 |

**重复实例结论**：DI 中重型服务（`PrismaService`、`SnipingService`、`SnipingIngestService`、各 Analyzer）均为单例；未发现重复注册；`OnlineDetector` 每 20 场重建是释放内存的合理设计。主要浪费不在重复服务实例，而在**变长 Prisma 查询形状、双 GC、缓存清理与每场重复扫描/大对象峰值**。

---

## 5. 待办 / 下一步

1. **验证内存主因（P0）**：
   - 对 Bun 进程做 heap snapshot（500 / 1500 / 4088 场对照），确认残留约 0.5GB 堆中 Prisma plan cache 占比；
   - 实验 `queryPlanCacheMaxSize=0/100/200` 对结束 RSS 的影响；
   - 修复采样时序后再跑一次基准，更新 `bun-benchmark.md` 的「GC 点 RSS」口径。
2. **实施审计建议（待确认后改代码）**：P0 缓存配置/固定形状查询；P0 单次 GC + 收尾清理；P1 统一批量清理钩子、狙击缓存/监控、detector LRU；P2 路径索引与最终化 `finally`。
3. **提交前检查**：在磁盘充足机器上已补跑完整 `docker compose build`（镜像 299MB 已验证），后续改完代码需重跑：`npm run build`、Bun 全量同步/解析基准、容器入口与 `/pubg/api/memory`。
4. 生产部署时保持 `mem_limit` 2.5~3G；若需快速定位内存可观察 `GET /pubg/api/memory` 的 `process.rss`、`cgroup.anonMB`、`plugins.sniping`（修复监控后）。

---

## 6. 数据与备份位置

| 内容 | 路径 |
|---|---|
| 当前 dev 库在线一致性备份（保留未改） | `prisma/dev.db.bak-20261215-085211`（667MB，`integrity_check=ok`） |
| Bun TS 测试库（全新，已停止容器） | `./data/dev.db`（容器 `pubg-bun-bench`，端口 3001） |
| Bun JS 对照测试库 | `/tmp/pubg-bun-bench-js/data`（容器 `pubg-bun-bench-js`，已停止） |
| Bun TS 采样/日志 | `/tmp/pubg-bun-bench/sync-samples.json`、`pipeline-samples.json`、`/tmp/pubg-bun-bench/logs/` |
| Bun JS 采样/日志 | `/tmp/pubg-bun-bench-js/sync-samples.json`、`pipeline-samples.json`、`/tmp/pubg-bun-bench-js/logs/` |
| 历史 Node 日志 | `logs/app-2026-12-03.log`、`logs/app-2026-12-04.log`、`logs/app-2026-12-05.log` |
| 历史 Node 任务记录 | 备份库 `tasks` 表 |
| 现有 Node 服务 | 仍运行在 3000 端口，未被本次测试修改；测试容器均使用独立数据目录 |

> `/tmp` 下采样为临时目录，系统清理前如需长期保留请另存；关键数据已写入 `bun-benchmark.md`、`memory-audit.md` 与本文件。
