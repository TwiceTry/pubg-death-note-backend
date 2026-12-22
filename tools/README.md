# tools/ 索引

> 项目 **0 个 jest 用例**（`find src -name '*.spec.ts'` 为空），可复跑的检查都在这儿：
> **退出码非 0 即失败**。改完代码想知道"有没有弄坏"，先看这张表。
>
> 2026-12-04 清理过一次：删掉 14 个一次性脚本（研究评估 / 已删接口的冒烟 / 一次性对照 /
> 已被任务系统取代的 CLI），研究类脚本统一留在 `research/sniping/tools/`。
>
> **运行时说明（2026-12 Bun 迁移）**：生产运行时、容器入口与 `npm run` 运维脚本
> （`migrate:deploy` / `health` / `stats`）均使用 **Bun 1.4.5**，且直接执行 `src/main.ts`
> （不依赖 `dist`）；`prune-prod-deps.mjs` 在 Docker 构建阶段由 Node 运行。
> `check-telemetry-io.mjs` 自 2026-12-16 起**直接 import `src/telemetry/*.ts`**，
> 用 `bun tools/check-telemetry-io.mjs` 跑（Node 无法执行 TS，会直接提示退出）。
> `tools/heap-*.js`、`tools/heap-sample.js` 是 V8 heap snapshot 工具，**仅适用于 Node/V8**，
> 不能直接连 Bun 进程（Bun inspector 没有 `HeapProfiler` 域）。
> **Bun 取堆快照**：`bun --inspect=0.0.0.0:9231 src/main.ts` 启动后，连它的 WS
> 地址发 `Runtime.evaluate`：
>
> ```js
> (async () => {
>   Bun.gc(true); Bun.gc(true);
>   const s = Bun.generateHeapSnapshot('v8');   // V8 格式，heap-top.js 可读
>   await Bun.write('/data/heap.heapsnapshot', s);
>   return s.length;
> })()
> ```
>
> 产物可直接用 `node tools/heap-top.js` 统计。示例结果见 `docs/bun-benchmark.md §5`。
> 日常排障仍看 `GET /api/v1/pubg/api/memory` 的 `runtime` / `rss` / `cgroup`
> 与 `tools/mem-monitor.js` 的 RSS 采样（`mem-monitor.js` 的 heap 字段在 Bun 下无意义）。

---

## 一、检查类（改代码后跑）

| 脚本 | 查什么 | 什么时候跑 |
|---|---|---|
| `check-telemetry-io.mjs` | 遥测三态可读（zst/gz/明文）× 同步与异步一致、写入→读回、校验和、截断与多帧必须抛错 | 动 `src/telemetry/**` 之后 |
| `check-i18n-terms.mjs` | 后端术语表与前端兜底的**键集合**是否一致；`--strict` 另查视图里的硬编码术语 | 加任务类型 / 插件 / 改文案之后 |
| `check-timestamps.mjs` | 时间戳列的类型审计（整数 vs 日期串、时区口径） | 加表 / 改时间字段之后 |
| `test-api-contract.mjs` | 接口契约：分页夹紧、非法参数、返回结构（含 `limit=99999`、`page=0` 这类边界） | 改 controller / 分页逻辑之后 |
| `check-generation-queue.mjs` | 生成队列：失败→重试成功后 TaskItem 终态、永久失败、`retryFailed` 不重置 skipped、续跑跨任务聚合 | 改 `generation.service.ts` / `task-runner` 之后（需先 `npm run build`） |
| `check-env-contract.mjs` | 环境变量契约：Joi schema / `.env.example` / 代码裸读三方键集合与关键默认值 | 加变量 / 改 `.env.example` 之后 |
| `check-query-shape.mjs` | Prisma 查询形状：变长 `in`/`OR` 必须分块/补齐，或有 `// qs-allow:` 理由 | 加查询 / 改分页逻辑之后 |
| `check-algo-fork.mjs` | 研究/生产算法副本：`interfaces.ts`/`types.ts` 必须一致、生产侧不能多出未登记算法文件（`/research` 不在时自动跳过） | 改 `core/` 算法 / 移植研究结论之后 |
| `check-p0.mjs` | 零假设表 v3 冻结值快照（`P0_MODEL_VERSION`、`p0GroupOf`、`p0Top1`/`p0Joint` 桶命中/组均值/全局兜底，按 `research/sniping/ALGO-p0-v3.md §6`） | 改 `core/p0.ts` 或看到 LLR/档位漂移时（需 `bun` 运行） |
| `check-api-shape.mjs` | 响应信封：代表端点必须是 `{success,data}`，404 走 Nest 异常格式（需服务已启动 + `.admin-token`） | 改 controller / 响应包装之后 |
| `check-shard-consistency.mjs` | 区服一致性：取值合法、已生成玩家必须有区服、NULL 存量统计 | 改区服/玩家档案相关逻辑之后 |
| `client-uni/scripts/check-runtime.mjs` | 用户端真实逻辑：URL⇄内部路由、resolve 真请求、**改名后 session 纠正** | 改客户端 api/url-sync 之后（`cd client-uni && bun scripts/check-runtime.mjs`，需服务） |
| `check-route-parity.mjs` | 新旧控制器路由对照：`/id/:pubgId/*` 必须覆盖 `/nickname/:nickname/*` 的每个子路径（静态，不需服务） | 新增/改动 id 控制器之后 |
| `check-frontend-paths.mjs` | 前端产物核对：index.html 引用的 js 里真的有 `players/resolve` / `/id/`，且没有旧昵称路径（构建通过≠改对了） | 改前端请求路径之后（需先构建两端） |
| `check-client-api.mjs` | 客户端全接口冒烟：49 条用例（含换参数 / 非法参数 / 边界），模拟浏览器头并要求响应信封；打印慢接口 | 改客户端接口或参数校验之后（需服务） |
| `check-identity-contract.mjs` | 昵称 ↔ pubgId 契约：当前名/曾用名解析、404 文案用昵称、批量换名与上限、**新旧路由返回一致** | 改玩家标识/URL 解析之后（需服务 + `.admin-token`） |
| `check-no-raw-sql.mjs` | 业务代码不得新增 raw SQL（白名单登记存量 7 处） | 改了数据访问层之后（纯静态扫描，不需服务） |
| `check-info-history.mjs` | 玩家/战队快照历史：当前值 == 最新快照（按 source 观测集合）、未观测字段为 NULL、无孤儿 + 内核纯函数 10 项 | 改昵称/档案/战队写入之后（需先 build） |
| `check-kill-team.mjs` | 同队击杀：`isTeamKill()` 纯函数边界 + `kill_events` 队伍字段落库 + 老数据不得误判 | 改击杀解析/统计之后（需先 build） |
| `gen-task-meta.mjs` | 由后端 `TASK_META` 生成前端 `task-meta.generated.ts`；`--check` 只校验不写 | 改任务名 / 加任务类型之后 |
| `healthcheck.mjs` | 服务健康：进程、DB、缓存、任务积压 | 部署后 / 排查"服务是不是活着" |

## 二、性能与延迟（改性能相关的东西前后各跑一次）

| 脚本 | 测什么 | 备注 |
|---|---|---|
| `bench-telemetry-io.mjs` | 单场解析耗时、主线程阻塞、GC、克隆开销；`--variant` 可对比 worker 开/关、分片、zstd 与 gzip | 基线：主线程 zstd ≈250ms/场、RSS ≈440MB（24 场 / 2 核） |
| `bench-client-api.mjs` | 客户端接口冷启动 / 命中缓存 / 并发三种状态 | 改缓存或查询之后 |
| `latency-probe.mjs` | 接口 p50/p90/p99（可多路径轮转），回答"重活跑着的时候接口多慢" | 与 `heavy-probe` 配合做对照组 |
| `heavy-probe.mjs` | 重任务期间**接口 + 页面**同时采样（同进程） | 全量重建期间量前端响应 |
| `user-sim.mjs` | 页面级结果：能否拿到 HTML、能否渲染、有没有 4xx/5xx/超时 | 比 `latency-probe` 更接近"用户能不能进" |
| `cold-start.sh` | 客户端接口冷态 vs 热态（需先重启，缓存全在内存） | 改缓存策略之后 |
| `mem-monitor.js` | 每 5 秒采 RSS / heap / external / 缓存 / 进度，写 `mem.log` | 跑重任务时开着 |
| `stats.mjs` | 代码规模（文件数 / 行数，按目录） | 写文档要报数字时 |

## 三、浏览器（截图 / 视觉验证）

`probe-calendar.mjs` 检查客户端日历四个导航键"是否切日期 + 是否真拉数据"。

跑之前要装 chromium 依赖（解包在 `~/.cache/chrome-libs`，原因见 `docs/architecture.md`）：

```bash
LD_LIBRARY_PATH=~/.cache/chrome-libs/root/usr/lib/x86_64-linux-gnu \
  node tools/probe-calendar.mjs
```

## 四、算法回归

| 脚本 | 用途 |
|---|---|
| `golden-sniping.cjs` | **黄金样本**：锁定一批场次的证据 / 档位，重建前后逐项对比。`sniping` 是累积算法（档位由 LLR 跨场累积），状态被切散或累加顺序变了会**静默漂移** —— `tsc` 过、接口 200、数字已经不对。改分析器 / 拆分服务必跑 |
| `backfill-telemetry-zstd.mjs` | 一次性：gz → zst 回填（自带解压回读 + sha256 校验，`--keep-source` 只转不删） |
| `rewrite-telemetry-checksum.mjs` | 一次性：历史文件补 XXH64（`--dry-run` / `--limit N`，sha 不一致就不覆盖） |
| `migrate-archive-date-to-utc.mjs` | 一次性：把 `game-data` 下的文件按 UTC 日期重新归档 |
| `backfill-data-status.mjs` | 一次性：按磁盘三个目录（match-data / telemetry-data / replay-data）补齐 `matches` 的 `data_path` / `data_status` / `telemetry_status` / `replay_*`（2026-12-19 把 `match_replays` 并入 `matches` 后回填历史行；幂等，`--dry-run` 只看统计） |
| `backfill-replays.mjs` | 历史场次回填 2D 回放（`replay-data/{日期}/{uuid}.json.zst` + `matches.replay_*` 列）。默认跳过已 ok、自动重试 error；`--dry-run` / `--limit=N` / `--concurrency=2` / `--force` / `--retry-unavailable` / `--only=uuid`。**新对局入库会自动抓，不用跑这个** |

> 后三个都**已经执行完**（2026-12-04），脚本留着是为了留证据与可复现，
> **不要在生产数据上重跑**。口径见 `docs/telemetry-io.md`。

## 五、内存排查（四个脚本分工不同）

| 脚本 | 产出 | 何时用 |
|---|---|---|
| `heap-live.js` | 每 30 秒强制 GC，记录存活堆与进度的**斜率** | 先确认"是否真泄漏"（+1MB/场 那种） |
| `mem-monitor.js` | 时间序列（RSS / heap / external / 缓存 / 任务） | 长时间跑任务时看趋势 |
| `heap-sample.js` | 采样剖析：**分配点 → 存活字节**，几 MB，带调用栈 | 知道泄漏后找"谁分配的" |
| `heap-snapshot.js` + `heap-top.js` | 完整堆转储 + 按构造名聚合 Top N（可对比两份） | 采样看不出结构、要知道"是什么对象" |

## 六、已删除（别再加回来）

| 曾有的脚本 | 为什么删 |
|---|---|
| `tmp-{confound-phase,fix-eval,overdispersion,phase-encounters,ranked-pool,recalibrate-p0}.js` | 零假设表 v2 的**评估**脚本，结论已固化进 `p0.ts`（`p0v2-2026-12` 冻结）。研究侧口径在 `research/sniping/NOTES.md` §50–§55，重生成表用 `research/sniping/tools/gen-p0-table.js` |
| `api-smoke.mjs` | 用例里还写着 `reparse/all`、`rebuild-sniping` 等**已删除的接口**，跑起来必然一片红；接口检查交给 `test-api-contract.mjs` |
| `check-api-docs.mjs` | 校验 `docs/api.md`，而该文件已拆成 `docs/client/api.md` + `docs/admin/api.md` |
| `verify-user-match.mjs` | 一次性对照"改造前的动态 SQL 实现"，旧实现已删 |
| `daily-report.js` / `refresh-nicknames.js` / `sync-game-data.js` | 功能已被任务系统取代：`nickname_refresh` 任务 / `sync_local_matches` 任务 / 管理端按钮 |
| `shot-timeline.js` / `shot-sort.js` | 一次性 UI 截图（滚动条那次），产物是 `/tmp/*.png` |

## 七、构建 / 打包

| 脚本 | 用途 |
|---|---|
| `migrate-deploy.mjs` | 容器启动时跑的迁移（= `prisma migrate deploy` 的等价物，**不需要 prisma CLI**；碰到「有表没迁移记录」的老库会自动基线化后重试）：把迁移目录读成结构体，走 stdio JSON-RPC 发给 `@prisma/engines` 里的 schema-engine 二进制。`npm run migrate:deploy`。⚠️ 升级 Prisma 大版本后拿库副本跑一次，输出应与真 CLI 一致，见 `docs/architecture.md` §4.7 |
| `baseline-migrations.mjs` | 给「表结构已是最新、但没有 `_prisma_migrations` 记录」的老库做基线化。**正常不用跑** —— `migrate-deploy` 启动时会自动做（关掉用 `AUTO_BASELINE=0`）。手动跑是 dry-run，`--apply` 才写；会先校验 schema 的表名+列名都在库里，否则拒绝。见 `docs/database.md §6.1` |
| `prune-prod-deps.mjs` | 遍历**已安装目录树**（不依赖锁文件）算「运行期可达」的包，删掉 `node_modules` 其余部分（Dockerfile 的 `prod-deps` 层用 `--apply`）。起因是 `@prisma/client` 对 prisma CLI 有 optional peer，`npm prune` / `bun install --production` 都拦不住，整棵 CLI 树（Bun 实测 131 包 / 243.2MB）会被当成生产依赖。默认 dry-run，`--apply` 才删（**开发机上跑完要重新 `bun install`**）。详见 `docs/architecture.md` §4.7 |
