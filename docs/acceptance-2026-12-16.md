# 2026-12-16 Bun 运行验收报告（只读/独立库）

> 角色：审计方验收。
> 目标：在主机上用已安装的 Bun 1.4.5，备份数据库后启动项目，新建玩家 `andySOSOS`，同步本地数据并由同步任务自动触发全量解析；全程跟踪日志、行为、内存与耗时。
> 本次**未修改业务代码**；测试使用独立全新库和 3100 端口，未触碰 3000 端口上原有的 `node dist/main` 服务。

---

## 1. 验收环境与隔离

| 项目 | 值 |
|---|---|
| 主机 | Ubuntu / Linux x86_64，5.8GiB RAM |
| 运行时 | 已安装 Bun `1.4.5`（`~/.bun/bin/bun`） |
| 代码分支 | `fix/coexistence-p0`，工作区干净 |
| 项目数据 | `game-data/` 6.8GB |
| 测试数据库 | `/tmp/pubg-acceptance/data/dev.db`（全新独立库） |
| 测试日志 | `/tmp/pubg-acceptance/app.log` |
| 测试端口 | `3100`（3000 端口旧 Node 服务保持运行） |
| 启动方式 | `bun --env-file=.env src/main.ts`，shell 显式覆盖 DB/端口/日志/game-data/token |
| `NODE_ENV` | `development`（主机无权限创建容器专用的 `/app/data`；生产模式路径留给容器环境） |

### 数据库备份

- 备份文件：`prisma/dev.db.bak-20261216-034344`
- 大小：668MB
- 方式：SQLite `backup()` API（一致性备份，不是直接 cp WAL）
- 校验：`integrity_check = ok`
- 备份时行数：`users=305923, matches=4897, user_matches=4095, tasks=681`

---

## 2. 静态验收（交接文档中的脚本）

全部通过：

| 检查 | 结果 |
|---|---|
| `bun tools/check-env-contract.mjs` | ✓ 环境变量契约通过，schema 27 键 / `.env.example` 19 键 / 代码裸读 17 键，告警 0 |
| `node tools/check-nickname-invariant.mjs` | ✓ 昵称不变量通过，告警 0 |
| `node tools/check-nickname-equivalence.mjs` | ✓ 批量/逐条、当前名、时间单调、旧名归档、并列排序全部通过 |
| `node tools/check-generation-queue.mjs` | ✓ 13 项队列/重试/续跑断言全部通过 |
| `node tools/gen-task-meta.mjs --check` | ✓ 8 个任务类型生成物一致 |
| `node tools/check-i18n-terms.mjs` | ✓ 任务/阶段/状态/档位词条一致，无硬编码 |
| `node tools/check-query-shape.mjs` | ✓ 25 处 `in/OR` 均固定长度或已放行 |
| `bun tools/check-telemetry-io.mjs` | ✓ 明文/压缩格式同步/异步读取一致 |
| `BASE=http://127.0.0.1:3100 node tools/check-api-shape.mjs` | ✓ 9 个代表端点全部 `{success,data}`，404 保持 Nest 异常格式 |
| `bun tools/healthcheck.mjs`（新变量名） | ✓ 服务探活 200，错误 0 |

---

## 3. 运行过程

### 3.1 启动

- 4 个迁移全部应用：baseline、game_glossary、game_term_seen、drop_death_note_progress（耗时 0.78s）。
- 启动日志关键行：
  - `运行时 Bun 1.4.5 · GC 可用 · NODE_ENV=development`
  - `DB=sqlite(file:) LOG_DIR=/tmp/pubg-acceptance/logs GAME_DATA_DIR=.../game-data · token 来源=env · 内存基线 RSS 84MB`
  - `worker 关闭 → 走主线程直读`
  - `Scheduled "daily_incremental" cron: 0 * * * *`；`nickname_refresh cron: 30 3 * * *`
- API 基线：RSS **143MB**，heapUsed 32.2MB，runtime `bun/1.4.5`。

### 3.2 新建玩家

- `POST /api/v1/pubg/tasks/death-note/andySOSOS/init`
- HTTP **201**，耗时 **0.5909s**
- 返回：`userId=account.0593fc928a4040e990806e03a898fc13`，`nickname=andySOSOS`，`source=api`

### 3.3 同步本地数据 + 自动接力

- `POST /api/v1/pubg/tasks/sync-local-matches` → HTTP 201，创建任务 `cmxplbxdy0000sth0ypxm3cct`
- 同步结果：**4897/4897 场**，新增 Match 4897、UserMatch 4095、`awaitingParse=4897`
- 自动创建解析任务：`cmxplch030001sth0o4vxpq5n`（`pipeline_analyze`）
- 同步耗时：03:48:30.027Z → 03:48:55.449Z，**25.422s**，约 **5.19ms/场**
- 同步 RSS：193.6 / 203.7 / 226.8 MB（min / avg / max），末尾 219MB

### 3.4 自动解析

| 指标 | 数值 |
|---|---:|
| 任务 | `cmxplch030001sth0o4vxpq5n` |
| 起止 | 03:48:55.448Z → 04:13:58.414Z |
| 总耗时 | **1502.966s（25m02.97s）** |
| 处理 | **4095 / 4095** 场 |
| 跳过 / 失败 | **0 / 0** |
| 均摊 | **367.0ms/场** |
| 吞吐 | **2.725 场/s** |
| 阶段参数 | `scope=all, stages=[roster,kills,sniping,glossary], rebuild=none` |

自动解析过程中没有出现 `ERROR` / `WARN`，没有 OOM、未处理异常或进程退出。

### 3.5 过程中的定时任务

- 12:00（04:00Z）`daily_incremental` 自动触发，因 CPU 资源被解析任务占用，子任务排队等待。
- 解析完成后立即执行：`death_note_incremental_update` 完成，处理 **0 场**，`childDone=1`、`childFailed=0`。
- 该定时任务没有影响本次 4095 场解析的成功计数，也未产生错误。

---

## 4. 内存与耗时结果

### 4.1 采样内存（API 1s 采样，1369 点）

| 指标 | 数值 |
|---|---:|
| RSS 最小 | 307.6MB |
| RSS 平均 | **447.7MB** |
| RSS P50 / P95 | 442.3 / 548.6MB |
| RSS 峰值 | **661.5MB**（开始后约 423s，`pluginMB=311`） |
| 解析结束时 RSS | 307.6MB |
| 任务结束/空闲 RSS | **217.5MB**（API 实测） |
| GC 点 RSS（205 个，每 20 场） | 最小 324 / 平均 **376.5** / 最大 449 / 末尾 336MB |
| GC 点 heapUsed | 平均 98.4 / 最大 123MB |
| 全部 GC 状态 | **GC 后**（205/205） |
| 结束后插件缓存 | `sniping.detectors=0, rangeCache=0, matchCache=0, alarmCache=0`；cache entries=2 / 0.1MB |

峰值时 `heapUsed=374.3MB`、`pluginMB=311MB`；任务完成后插件缓存清零，RSS 回落到 217.5MB。

### 4.2 与上一轮 Bun 全量基准对比（趋势参考）

> 本轮是主机直跑、全新库、当前代码修复后；上一轮是容器内、旧代码/Bun 全量基准。环境不同，不能当作严格 A/B，只看趋势。

| 指标 | 上一轮 Bun TS（4088 场） | 本轮（4095 场） | 变化趋势 |
|---|---:|---:|---|
| 解析总耗时 | 1638.4s | **1503.0s** | 约 −8.3% |
| 均摊 | 400.79ms/场 | **367.0ms/场** | 约 −8.4% |
| 阶段合计 avg | 180.5ms | 182.7ms | 基本持平 |
| RSS avg | 1154MB | **447.7MB** | 大幅下降 |
| RSS max | 1548MB | **661.5MB** | 大幅下降 |
| GC 点 RSS avg | 994.1MB | **376.5MB** | 大幅下降 |
| 结束后空闲 RSS | 780~812MB | **217.5MB** | 大幅下降 |
| 同步 | 36.763s / 7.52ms/场 | 25.422s / 5.19ms/场 | 主机环境更快，参考性有限 |

分阶段耗时（本轮）：

| 阶段 | 平均 | P50 | P95 | 最大 |
|---|---:|---:|---:|---:|
| roster | 62.3ms | 30ms | 160ms | 272ms |
| kills | 6.2ms | 5ms | 8ms | 141ms |
| sniping | 113.9ms | 93ms | 218ms | 297ms |
| glossary | 0.3ms | 0ms | 1ms | 10ms |
| **阶段合计** | **182.7ms** | 205ms | 269ms | 443ms |

---

## 5. 数据与接口校验

- `/n/andySOSOS`：HTTP **200**，约 **9.1ms**
- `/api/v1/death-note/nickname/andySOSOS/matches?page=1&pageSize=5`：HTTP **200**，约 **285ms**，41,813 bytes
  - `totalDays=178`、`total=178`、`totalPages=36`，接口返回 5 天数据
- 任务列表：所有任务均 `completed`，活动任务数 0
  - sync：`done/total=4897/4897`
  - pipeline：`done/total=4095/4095`，queue failed/skipped/pending/running 均为 0
  - daily_incremental_batch：`childDone=1`、`childFailed=0`
- `task_items`：**8992 行，状态全部 done**
- 数据库计数（独立库）：
  - `users=278789, matches=4897, user_matches=4095, kill_events=7045`
  - `sniper_match_evidence=187148, sniper_suspect_state=283118, sniper_suspects=159238, sniper_targets=1`
- `integrity_check=ok`；`death_note_progress` 表已不存在（迁移删除）。
- 健康检查：错误 0 条，结论健康。

---

## 6. 发现项/异常记录

### 6.1 监控脚本请求 `/tasks/latest` 得到 404（非服务故障）

- 首次用旧监控思路请求 `GET /api/v1/pubg/tasks/latest`，返回 **404 `TASK_NOT_FOUND`**。
- 核对 `docs/admin/api.md:1490`：该接口已于 2026-12-05 明确删除，属于监控脚本使用了已删除接口，**不是本次回归**。
- 但 `src/admin/task.controller.ts:31-34` 的路由顺序注释仍提到 `latest`，是清理 H8/H9 后遗留的过时注释；建议后续随文档清理一起删除这半句，避免误导。

### 6.2 主机验收使用 `development` 模式

- 生产模式在 `main.ts` 中把 token 文件写到容器专用的 `/app/data/.admin-token`，主机无该目录权限；因此本次主机验收使用 `NODE_ENV=development`。
- 容器生产模式的启动/路径/迁移此前已由镜像验证覆盖；本次重点是 Bun 运行、同步/自动解析与内存，不受影响。

### 6.3 定时任务与解析的资源抢占

- `daily_incremental` 在 12:00 触发后等待 CPU 资源，解析结束后才完成（0 场）；没有失败，但说明长任务期间定时任务会排队，测试窗口内出现额外任务属预期行为。

---

## 7. 结论

**验收通过，未发现阻断性回归。**

- 备份、迁移、Bun 启动、新建玩家、同步本地数据、自动解析、数据落库、客户端/管理 API 全链路正常。
- 4095 场解析 0 失败、0 跳过；没有 `ERROR/WARN`、OOM 或未处理异常。
- 内存明显优于上一轮基准：GC 点 RSS 平均约 **376.5MB**（上一轮 994.1MB），峰值 **661.5MB**（上一轮 1548MB），结束后空闲 **217.5MB**（上一轮约 0.8GB）；插件缓存在任务结束后清零。
- 静态验收脚本与运行时健康/信封检查全部通过。

**待清理小项**：`src/admin/task.controller.ts:31-34` 注释仍提到已删除的 `tasks/latest`。这是注释残留，不影响运行。

---

## 8. 可复核产物

- 备份：`prisma/dev.db.bak-20261216-034344`（668MB，integrity ok）
- 独立测试库：`/tmp/pubg-acceptance/data/dev.db`
- 启动日志：`/tmp/pubg-acceptance/app.log`
- 迁移日志：`/tmp/pubg-acceptance/migrate.log`
- 同步采样：`/tmp/pubg-acceptance/sync-samples.json`
- 解析采样：`/tmp/pubg-acceptance/pipeline-samples.json`
- 玩家接口响应：`/tmp/pubg-acceptance/andy-note.json`
- 测试 Bun 实例：已停止（3100 端口已释放）；3000 端口原有 Node 服务未被触碰。

---

## 9. 审计前/后对比（耗时 + 内存）

> 四列不是严格 A/B：Node 是历史已有库 `rebuild=all`，审计前 Bun 是容器 + 全新库，审计后是主机 + 全新库 + 当前修复代码。

| 指标 | Node 24（审计前历史） | Bun TS（审计前·容器） | Bun JS（审计前·容器） | Bun TS（审计后·主机） |
|---|---:|---:|---:|---:|
| 解析均摊 | 876.9ms/场 | 400.8ms/场 | 389.6ms/场 | **367.0ms/场** |
| 解析总耗时 | 57m09s / 3911 场 | 27m18s / 4088 场 | 26m32s / 4088 场 | **25m03s / 4095 场** |
| 同步均摊 | 6.84ms/场 | 7.52ms/场 | 6.88ms/场 | **5.19ms/场** |
| RSS 平均 | 未采同口径 | 1154MB | 1121MB | **447.7MB** |
| RSS 峰值 | 未采（GC 点最大 1206MB） | 1548MB | 1493MB | **661.5MB** |
| 结束空闲 RSS | 未采同口径 | 780~812MB | ~816MB | **217.5MB** |
| 失败 / 跳过 | 0 / — | 0 / 0 | 0 / 0 | **0 / 0** |
| **变化：审计后 vs Bun 前** |  |  |  | 解析 **−8.4%**；总耗时 **−2m15s（−8.3%）**；同步 **−31.0%**；RSS 平均 **−61.2%**；峰值 **−57.3%**；空闲 **约 −73%** |
| **变化：审计后 vs Node** |  |  |  | 解析 **−58.1%（约 2.39×）**；同步 **−24.1%**；GC 点 RSS 平均 **−64.7%** |
| **变化：审计后 vs Bun JS** |  |  |  | 解析 **−5.8%**；RSS 平均 **−60%**；峰值 **−55.7%** |

**结论**：Node → Bun 主要提升耗时；审计前 → 审计后主要是内存量级下降，算法阶段耗时基本持平。Node 与审计后口径不同，倍数只作趋势参考。

---

## 10. 审计后代码容器复测（2026-12-16）

> 目的：把当前审计修复后的工作区真正构建成镜像，在容器内复测同一流程，验证内存/耗时收益不是主机直跑造成的假象。

### 10.1 环境与镜像

- 镜像：`localhost/pubg-death-note-bun:acceptance-2026-12-16`（299MB，当前工作区代码）
- 运行时：Bun 1.4.5，`NODE_ENV=production`
- 数据库：全新独立库 `/tmp/pubg-acceptance-container/data/dev.db`
- 数据：`game-data/` 6.8GB 只读挂载
- 资源限制：未设置 `--memory`（与上一轮容器基准一致）；cgroup v2 指标可读
- 启动：4 个迁移全部自动应用，`Server is running`，启动基线 RSS 85MB（API 143MB）

### 10.2 流程结果

| 阶段 | 结果 |
|---|---:|
| 新建 `andySOSOS` | HTTP 201，0.497s |
| 同步本地数据 | **4897/4897，24.400s**，4.98ms/场 |
| 自动解析 | **4095/4095，1552.059s（25m52.06s）** |
| 解析均摊 | **379.0ms/场**（2.638 场/s） |
| 失败 / 跳过 | **0 / 0** |
| `/n/andySOSOS` | HTTP 200，约 3.2ms |
| 死亡笔记 API | HTTP 200，约 267ms |
| 健康检查 / API shape | 通过（错误 0；9 个端点信封一致） |
| 数据库 | counts 与主机验收一致；`integrity_check=ok` |

### 10.3 容器内存

| 指标 | 数值 |
|---|---:|
| 进程 RSS 最小 / 平均 / 峰值 | 309.8 / **447.4** / **732.4MB** |
| 进程 RSS P95 | 540.6MB |
| cgroup anon 最小 / 平均 / 峰值 | 254.6 / 392.4 / **677.2MB** |
| cgroup current 峰值 | **2268.4MB**（其中 file 峰值 1786.2MB，page cache） |
| GC 点 RSS 平均 / 最大 / 末尾 | **377.4 / 485 / 367MB** |
| GC 点 heapUsed 平均 / 最大 | 98.2 / 123MB |
| GC 状态 | 205/205 `GC 后` |
| 任务结束后空闲进程 RSS | **220.1MB** |
| 任务结束后 cgroup | current 1784.5MB（anon 165MB / file 1600.7MB）；插件缓存全 0 |

### 10.4 容器 vs 主机 vs 审计前

| 指标 | Bun 审计前·容器 | Bun 审计后·主机 | Bun 审计后·容器 |
|---|---:|---:|---:|
| 解析均摊 | 400.8ms/场 | 367.0ms/场 | **379.0ms/场** |
| 解析总耗时（4095/4088 场） | 27m18s | 25m03s | **25m52s** |
| 同步均摊 | 7.52ms/场 | 5.19ms/场 | **4.98ms/场** |
| RSS 平均 | 1154MB | 447.7MB | **447.4MB** |
| RSS 峰值 | 1548MB | 661.5MB | **732.4MB** |
| GC 点 RSS 平均 | 994.1MB | 376.5MB | **377.4MB** |
| 结束空闲 RSS | 780~812MB | 217.5MB | **220.1MB** |
| 失败 / 跳过 | 0 / 0 | 0 / 0 | **0 / 0** |

**结论**：容器复测与主机结果基本一致；解析只慢约 **3.3%**，RSS 平均几乎相同，GC 点平均值几乎相同；容器峰值高约 70MB（732 vs 661），属于容器/文件缓存与采样差异。审计后的内存收益在容器内成立。

### 10.5 容器复测中的行为问题

1. **每小时定时增量被 20 分钟超时取消**
   - 13:00 的 `daily_incremental` 在解析期间等待 CPU，13:20:02 触发：
     `Task ... exceeded 20min, cancelling`
   - 父任务 `daily_incremental_batch` 和子任务 `death_note_incremental_update` 均变为 `cancelled`；解析任务本身仍是 4095/4095、0 失败。
   - 取消后在 `task_items` 留下 **1 个 pending** 队列项（子任务未开始处理）。这说明长全量解析与每小时定时增量会冲突，且取消清理未把队列项收尾；这是本次复测发现的非阻断遗留行为，建议后续决定“长任务期间暂停定时任务”或“取消时清理 pending 项”。
2. **cgroup current 峰值 2268MB，但进程 anon 峰值 677MB**
   - 峰值主要来自 `game-data` 的 file page cache（1786MB），不是 JS 堆；无内存限制时可用。
   - 若按 compose 注释设置 `mem_limit: 2g`，虽然 page cache 可回收，但 current 会超过 2GB，建议仍给 2.5~3G 或验证 2G 下内核回收行为。
3. **生产模式路径验证通过**
   - 容器内 `NODE_ENV=production` 下 token 落到 `/app/data`，日志确认 `token 来源=env`；没有触发主机模式下的路径问题。

### 10.6 容器复测产物

- 镜像：`localhost/pubg-death-note-bun:acceptance-2026-12-16`
- 测试库：`/tmp/pubg-acceptance-container/data/dev.db`
- 日志：`/tmp/pubg-acceptance-container/app.log`（从容器导出）
- 同步采样：`/tmp/pubg-acceptance-container/sync-samples.json`
- 解析采样：`/tmp/pubg-acceptance-container/pipeline-samples.json`
- 容器：已停止，3101 端口已释放；3000 端口原服务未触碰。

---

## 11. 内存会不会随项目数据扩展而持续变多？

### 11.1 结论先行

**不会出现“项目历史数据越多，进程 RSS 就线性越大”的情况；但有三类会随数据/工作集增长：**

1. **管理端“全部玩家”概览/列表**：`getAllOverviews()` 会一次性取所有死亡笔记记录，再为所有 userId 分批查任务并汇总数组；`/pubg/tasks/death-note/list` 直接返回全部结果，没有分页。玩家数量从几千涨到几万时，这里是 **O(玩家数)** 的请求级内存/响应增长。
2. **容器 cgroup 的 file/page cache**：读取的 `game-data` 遥测和 SQLite 页会进入 page cache。本次容器 `cgroup current` 峰值 **2268MB**，其中 file 峰值 **1786MB**，而进程 anon 峰值只有 **677MB**。这不是 JS 泄漏，但会随“访问过的数据量”增长，直到内核按内存压力回收。
3. **请求级/一次性数组**：`getLocalMatchStats` 会把所有 Match 的 `playedAt` 拉回内存（当前 4897 行很小，但随场次线性增长），并扫描全部日期目录；全量同步的路径/文件数组也随文件数增长。它们不常驻，任务/请求结束即释放。

**不随历史数据线性增长的部分**（审计后已确认）：

- **Pipeline 单场处理**：每场读取一份遥测，峰值取决于**最大单场事件数/参与人数**，不取决于总场次数；每 20 场走 `createBatchMemoryCleanup`（flush → release → GC）。
- **狙击 detector**：`DETECTORS_MAX=8`，且审计后 `suspects` **故意不保存全历史**；每场只装入本场同场者，`processed` 只是计数器，状态落库后 `suspects` 清空。单个玩家 4095 场不会把 4095 场的嫌疑对象一直挂在内存里。
- **Roster**：按块处理当前场参与者，`chunkIdsIn` 固定 200，不把 27.8 万 users 一次读入。
- **任务/请求缓存**：`TaskProgressRegistry`（500）、API 请求明细（500 环形）、SimpleCache（16 条/32MB）、Prisma query plan cache（200）都有固定上限。
- **任务队列**：`task_items` 在 SQLite，不在内存；任务列表分页。

### 11.2 组件级判断

| 组件 | 增长维度 | 是否常驻 | 风险判断 |
|---|---|---|---|
| 单场遥测解析 | 单场事件数/参与人数 | 否，单场后释放 | 峰值由最大单场决定，不由总场次决定 |
| 狙击 detector（≤8） | 当前场参与者 + 当前 target 状态 | 是，LRU 8 | 每场清 suspects；不按 target 全历史增长；8 个 target 同时活跃是上限 |
| Roster 批处理 | 单批用户数 | 否 | 固定块大小，随场次不累积 |
| 管理端全部玩家概览 | 玩家数 × 每玩家任务数 | 请求级 | **O(P)，当前无分页，玩家多会明显增长** |
| 本地数据统计 | 总 Match 数 + 日期目录数 | 60s 缓存 | O(M) 一次性数组，随场次增长但很短命 |
| 游戏术语字典 | game_glossary 词条数 | 是 | 全量载入，随词表增长；当前仅数百条，量级小 |
| Prisma plan cache | 查询形状数量 | 是 | 固定上限 200，不随数据行数增长 |
| cgroup file/page cache | 访问过的遥测/DB 文件量 | 是（内核缓存） | 随工作集增长，可回收；2GB 限制下需关注 current 峰值 |

### 11.3 当前实测能说明什么

本次容器：4095 场、4897 Match、27.8 万 users、18.7 万 evidence、28.3 万 suspect-state 行：

- 进程 RSS：平均 **447.4MB**、峰值 **732.4MB**、结束空闲 **220.1MB**
- GC 点 RSS：平均 **377.4MB**、末尾 **367MB**
- 完成后插件缓存 **0**、cache 约 1 条/0MB
- cgroup：anon 峰值 **677MB**，file 峰值 **1786MB**，current 峰值 **2268MB**

这说明：**数据量已经足够大（6.8GB 遥测/4897 场），进程本身仍能回落到 220MB；涨上去的主要是 cgroup page cache 和解析过程中的瞬态对象。** 上一轮审计前同类容器的 RSS 平均约 1154MB，审计后降到 447MB，说明审计修复确实减少了累积/重复对象，而不是单纯把数据缩小。

### 11.4 是否会“越跑越多”？

- **同一批数据重复同步/解析**：没有发现会按运行次数累积的无界容器；结束后 detector、range/match/alarm 缓存、插件缓存都归零，RSS 回落。
- **单向长跑**：每 20 场 GC/释放，RSS 在 ~300~730MB 波动，没有随进度单调上升；GC 点末尾 367MB。
- **数据扩展**：历史数据增加主要增加 **运行时长、DB/page cache、管理端 O(P) 列表**；不会把全部历史事件/全部嫌疑人常驻到 JS 堆。
- **真正的持续增长风险**在两类：
  1. 管理端一次加载全部玩家/任务（玩家数增长）；
  2. 容器内存限制低于实际 page cache 工作集，导致频繁回收或 OOM 边缘。
- 本次只做了一次长跑，不能据此排除“极小斜率泄漏”；但代码上没有发现无界 Map/Array 累积路径，且结束状态已归零。

### 11.5 建议的扩展验证

1. **数据量翻倍**：复制一份更大 game-data（如 2×/4× 场次），同流程跑 1~2 次，分别记录 RSS、cgroup anon/file/current、GC 点末尾和空闲值；区分“数据增长”和“运行次数增长”。
2. **管理端规模压测**：构造 1k/1w 个死亡笔记玩家，调用 `/pubg/tasks/death-note/list` 与概览接口，观察 O(P) 内存和响应大小；若明显，增加分页/服务端字段裁剪（这是目前最明确的数据扩展风险）。
3. **多 target 狙击**：构造多个各有数千场历史的 target，观察 detector LRU=8 下的峰值；验证每场 `suspects` 清空和 task 结束释放。
4. **容器 2G vs 3G**：分别在 `--memory=2g`/`3g` 下跑全量，观察 page cache 回收、OOM 和耗时；当前 current 峰值 2268MB，2G 限制需要实测确认。
