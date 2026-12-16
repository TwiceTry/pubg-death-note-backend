# 旧/新实现与约定并存代码审计报告（2026-12-15）

> 审计角度：多次工具切换、多轮修改、多次版本迭代后，**同一功能/约定同时存在旧实现与新实现、旧用法与新用法**的情况。
> 范围：`src/`、`frontend/`、`client-core/`、`client-uni/`、`tools/`、`prisma/`、根目录脚本、Docker 配置，以及代码与相关文档约定的一致性。
> 方式：只读静态审计（符号引用/路由/字段/模型实际读写统计 + 对照注释与文档）。**未修改任何业务代码**；本次不重复前次内存审计中已经修复落地的 F1~F5（见 `docs/architecture.md:1592`）。

---

## 0. 结论摘要

代码库中确实存在较多“历史层与现行层叠加”的痕迹，但可分三类：

1. **高风险：两套都在真正执行，且数据/状态可能对不上**
   - 昵称约定：`NicknameService` 声称唯一入口，实际还有批处理 writer、定时巡检事务、`UserService` 直接更新三套写入逻辑；文档与代码对“谁是权威”说法相反。
   - 生成任务：`TaskRunner` 新队列（`TaskItem`）与旧 `DeathNoteProgress` 进度、旧 `processMatchesWithRetry/retryFailedMatches` 重试同时运行；旧重试不会更新 `TaskItem` 状态，新队列的 `retryFailed()` 无调用方。
   - 强制生成：`death_note_force_generate` 的任务名、提示文案、类型注释仍宣称“全部重新下载重算”，实现已改为“只刷新 API 返回的场次，保留旧场次”。
   - 根目录旧脚本 `clean.sh` 仍可删除 `game-data/`、数据库、日志；与当前 Bun/Docker/tools 工具链并存，误执行后果大。
2. **中风险：多份实现/映射需人工同步，属维护与行为漂移源**
   - 任务类型/中文标签至少在 5 处有独立映射/枚举/旧类型兜底。
   - 遥测文件读取/解压/JSON 解析有同步、异步、worker、流式四套路径，且 gzip/zstd/plain 魔数嗅探有多份实现；旧 `dist` 工具与直跑 TS 运行时并存。
   - Prisma 同时保留旧 model getter 与 `.client.*` 两种访问约定；PostgreSQL 占位符适配/raw 兼容层与实际硬编码的 SQLite adapter 矛盾；查询形状固定工具只覆盖热点写入路径。
   - API 响应包装同时存在“全局 res.json 兼容层 + 4 份 successResponse 私有实现 + 多个旧格式返回值”。
   - **环境变量/.env 同时存在 Node/Nest 与 Bun 两套加载规则、本地/测试/Docker/工具多阶段入口和多个配置来源**（详见 H13）。
   - `research/sniping` 与生产 `src/.../core` 是已分叉的两份算法实现（单文件差异 442 行等）。
3. **受控兼容/文档漂移：可短期保留，但需清单和退场期**
   - 旧任务类型展示兜底、旧 `/m/` 跳转、`pageSize` 旧参数、旧响应格式、`.env` 旧变量警告、worker `.ts/.js` 回退、旧 gzip/明文读取、GameGlossary 的 DB+JSON 种子双源。
   - `docs/memory-audit.md` / `docs/bun-migration-summary.md` 仍把已修复项写成未解决，`docs/conventions.md` 的昵称规则与当前代码冲突。

**优先处理顺序建议**：H1 昵称 → H2 生成队列/进度/重试 → H3 强制生成契约 → H13 环境加载/路径一致性 → H10 `clean.sh` 危险脚本 → H4/H5 任务类型与定时兼容 → H6/H7/H8/H11 实现收敛与死代码清理 → H12 文档口径统一。

### 收敛状态（2026-12-16 收尾，全部已处理）

> 本审计 13 项已全部落地，按 7 个批次提交在 `fix/coexistence-p0`。
> 每项都有一条**可复跑**的验收命令（静态检查；标「需 Bun」的用 `bun` 执行，
> 标「需服务」的先启动服务；生成物相关的先 `npm run build`）。

| 项 | 结论 | 提交 | 验收 |
|---|---|---|---|
| **H1** 昵称三套写入 → 唯一内核 | 共享 `nickname-write.util.ts`；删死方法；不变量/等价脚本 | `318ff1a` | `node tools/check-nickname-invariant.mjs`、`node tools/check-nickname-equivalence.mjs` |
| **H2** 生成队列/进度/重试 | `task_items` 唯一状态；重试走 `TaskRunner.retryFailed`；删 `DeathNoteProgress` + 迁移删表 | `eeecfce` | `node tools/check-generation-queue.mjs`（10 项断言） |
| **H3** `death_note_force_generate` 改名/文案/路由 | `death_note_refresh_latest` + `POST /api/v1/pubg/tasks/death-note/refresh-latest/:nickname`（旧 `force-generate` 路由带 `Deprecation` 兼容） | `d50f7f5` | `node tools/check-i18n-terms.mjs` + 接口冒烟 |
| **H4** 任务类型/标签多副本 | 由后端 `TASK_META` 生成前端 `task-meta.generated.ts`；删 `sniping_rebuild` 死分支 | `f16da81` | `node tools/gen-task-meta.mjs --check`、`node tools/check-i18n-terms.mjs` |
| **H5** 定时任务旧 type 寻址/旧路由 | `SCHEDULED_TYPE_META` 元信息单表 + `dispatchConfig()` + `resolveConfigRef()`；旧路由加 `Deprecation` 头 | `f16da81` | `node tools/check-api-shape.mjs`（需服务）+ `curl -i -X POST .../daily-incremental/run` 看响应头 |
| **H6** 遥测四套读取/嗅探 | `codec.ts` 唯一嗅探（含 `sniffFileCodec`）+ `parseTelemetryJson` 唯一解析；删流式死分支 | `da8fa84` | `bun tools/check-telemetry-io.mjs`（需 Bun） |
| **H7** Prisma 双接口/伪 PG/查询形状 | 统一 `.client`（删 16 个旧 getter）；删 PG 适配层；`padIdsIn/padIntsIn` + 读侧分块 | `e424d61` | `node tools/check-query-shape.mjs` + `tsc --noEmit` |
| **H8** 响应信封多副本 | 单一 `successResponse()`；迁移手写旧格式；兼容层清单与退场条件 | `72d5980` | `node tools/check-api-shape.mjs`（需服务） |
| **H9** 死文件/孤立注释 | 删 4 个死文件 + 死方法；清 91 行孤立 JSDoc；旧状态清理写退场期 | `72d5980` | `grep -rn "AppController\|error\.utils\|logging\.utils" src`（应为空）+ `node tools/check-api-shape.mjs` |
| **H10** `build.sh` / `clean.sh` 危险脚本 | 两个脚本已删除（用户决策：不需要） | `d50f7f5` | `ls build.sh clean.sh`（应不存在） |
| **H11** 研究/生产算法分叉 | 明确「研究=前沿、生产=稳定子集」；契约文件断言 + 研究侧 `FORK.md` | `da8fa84` | `node tools/check-algo-fork.mjs` |
| **H12** 文档口径漂移 | 昵称权威、词表双源、迁移状态、响应样例全部对齐 | `72d5980` | `node tools/check-i18n-terms.mjs` + 文档检索 `isCurrent`（仅剩「不要用」的规则） |
| **H13** 环境变量/.env 多套加载 | Bun `--env-file=.env` + `envFilePath` + `.env.example`/`deploy/.env.docker.example` 分离 + Joi 补键 | `d50f7f5` | `node tools/check-env-contract.mjs` |

> 收尾时顺带发现并修掉一处 H7 遗漏：`sniping-query` / `sniping-match-view` 两处
> `loadCurrentNicknames(this.prisma, …)` 未取 `.client`，删 getter 后 `/sniping/.../board`
> 报 500。已在 `72d5980` 修复并冒烟验证。

---

## 1. 高风险发现（两套都在执行，可能产生不一致）

### H1【高】昵称约定与写入路径：声称唯一入口，实际并存 4 套写入/口径

**现行/新约定（代码注释宣称）**

- `src/user/nickname.service.ts:5-28`：`users.nickname` 是当前昵称**权威**，`nickname_history` 只追加历史；`record()` 做 upsert 历史、min/max 推进时间、取 history 最新写 `users`；`src/user/nickname-history.util.ts:4-22` 重复强调“current 只在 users，写入统一走 `NicknameService.record()`”。
- `src/user/user.service.ts:206-218` 的 `createOrUpdateUser` 标注 `@deprecated`、称仓库内无调用方；`docs/conventions.md:241-244` 却写：
  - “`nickname_history` 不许再有 `isCurrent`；当前昵称只在 `users.nickname`”
  - 紧接着“**不要把 `users.nickname` 当数据源（它是过渡期副本，且和 `nickname_history` 会不一致）**，昵称只经 `NicknameService`”
  - 两句话与代码注释互相矛盾；`docs/conventions.md:205-212` 的 schema 示例还保留已删除的 `NicknameHistory.isCurrent`。

**实际并存的旧/旁路实现**

| 路径 | 位置 | 实际行为 |
|---|---|---|
| 单条统一入口 | `src/user/nickname.service.ts:60-102` | `history.upsert` + 条件 `updateMany` + 查最新 history + `user.upsert` |
| 批处理 writer | `src/analysis/plugins/roster/roster-writer.service.ts:100-111, 238-265` | 直接用事务批量写 `nicknameHistory.createMany/updateMany`、`user.createMany/updateMany`，**不调用 `NicknameService.record`**，重新实现同一套“firstSeen 只前移 / lastSeen 只后移 / 当前名取 lastSeenAt 最大”规则 |
| 定时昵称巡检 | `src/scheduled-task/scheduled-task.service.ts:446-500` | 直接在交互事务里 `nicknameHistory.upsert`、更新时间戳、`user` 更新，**第三套实现**（注释还记录旧名时间戳规则修复） |
| 旧用户服务方法 | `src/user/user.service.ts:65, 156, 174, 257-262` | 注释仍写“history 为准，users 双写”“isCurrent”旧口径；`updateUserNickname` 直接 `prisma.user.update`，完全不写 history（无调用方但保留可调） |

另外 `user.service.ts:33-74` 的 `getUserByNickname` 继续直接 `prisma.user.findFirst({ nickname })`，与新路径 `loadCurrentNicknames()` 的“读 users、缺失回退 history”并非同一套读取逻辑。

**影响**：昵称写入规则一旦变更（时间戳单调、旧名归档、批处理补漏）极易只改一处；历史曾因 `isCurrent`/双写出现“新建玩家 Unknown”“接口与页面昵称不一致”。当前三套写入加旧方法，复发风险仍在。

**建议**：确定唯一权威（代码注释与文档二选一，推荐以 `nickname_history` 的 lastSeenAt 为事实、`users.nickname` 为派生缓存，或明确相反）；提供批量 `recordMany` 或共享底层 writer；`RosterWriter` 与定时巡检改调统一 writer；删除/隔离 `updateUserNickname`、`createOrUpdateUser`、旧注释；更新 `docs/conventions.md` 的冲突段落。

---

### H2【高】生成任务：TaskRunner 新队列与 DeathNoteProgress/旧重试并存且状态不同步

**新实现**：`src/death-note/generation/generation.service.ts:679-712` 使用 `TaskRunner.enqueue/drain`；`prisma/schema.prisma:673+` 的 `TaskItem` 保存每个工作项状态；`TaskRunner` 负责暂停/取消/进度/僵尸回收。

**旧实现仍在运行**：

- 进度：`generation.service.ts:729-737` 在每 10 场调用 `progressService.saveProgress()` 写旧 `DeathNoteProgress`（`prisma/schema.prisma:177+`）；`resumeGeneration`（`generation.service.ts:400-430`）读取旧 progress 恢复；`finalizeGeneration` 里再 `cleanupProgress`。
- 重试：`processMatchesWithRetry()`（`generation.service.ts:600-638`）在 `TaskRunner.drain` 结束后调用私有 `retryFailedMatches()`（`886-950`）**直接** `processSingleMatch` 重试 `failedMatches` 内存数组。
- 新队列自己的重试方法 `TaskRunner.retryFailed()`（`src/task/task-runner.service.ts:252`）**全仓库无调用方**；`reapZombies` 仅用于 `match-task.service.ts:669` 的 sync 路径，不覆盖生成任务。
- 失败语义冲突：`generation.service.ts:740-...` 的 handler 捕获异常后返回 `{ status: 'failed' }`，`TaskItem` 被标 failed；随后旧 `retryFailedMatches` 成功时不会把该 `TaskItem` 改回 done/skipped；`failedMatches`/progress JSON 与 `task_items` 两套状态从此不一致（任务列表/统计/续跑依据不同）。

**影响**：任务状态不一致、重复/遗漏重试、重复写进度表；未来任何队列行为修改会被旧循环绕过。

**建议**：把重试全部收回 `TaskRunner`（失败项留在队列，由统一 retry/续跑逻辑处理，或明确用 `retryFailed`），删除/迁移 `processMatchesWithRetry` + `retryFailedMatches`；`DeathNoteProgress` 只保留旧数据读取兼容期，写路径收敛到 `TaskItem`（或说明二者各自用途，避免双写）；补一条“失败 → 重试成功 → TaskItem 终态正确”的回归测试。

---

### H3【高】`death_note_force_generate`：旧名称/旧提示仍在，实现语义已改变

- 任务提示/类型：
  - `src/task/task.meta.ts:74-77`：label「重新生成」，hint **「重新下载全部对局遥测再重算（最慢，慎用）」**
  - `frontend/src/i18n/terms-fallback.ts:31`：`death_note_force_generate: '强制重新生成（重新下载全部对局遥测再重算，最慢，慎用）'`
  - `src/task/task.types.ts:47-48`：注释「强制重新生成死亡笔记（忽略缓存与增量）」
- 实际实现：`src/death-note/generation/generation.service.ts:192-196` 注释明确：
  - 「**语义已变更：不再“推倒重建”**，改为只刷新 API 返回的那些比赛」
  - 216 行附近保留 API 不再返回的旧场次；不会全量重新下载遥测。
- 路由/任务名仍是 `death_note_force_generate`、`force-generate`。

**影响**：管理端/运维按提示以为会全量重下载重算（耗时/流量/数据变化预期完全不符）；旧任务名和 `force` 语义与实现相反。

**建议**：要么恢复“全量重建”行为，要么更名/改提示为“刷新 API 最新场次（保留旧场次，不全量重算）”；同步 `task.meta.ts`、前端 fallback、i18n、`task.types.ts`、文档与路由说明；旧类型历史记录保留展示兜底即可。

---

### H10【高（数据安全）/中】根目录旧 `build.sh` / `clean.sh` 与现行工具链并存，`clean.sh` 可删唯一遥测数据

> 虽不是本次“实现共存”分类里的内存/逻辑 bug，但属于多轮迭代残留的**旧工具/旧用法仍在仓库**，且破坏性最强，建议置于高优先级。

- `build.sh:5-45`：仍走 `npm install` → `npx prisma generate` → `npm run build` → 前端/客户端构建；与当前 Bun 直跑 TS、Docker 构建、`package.json` scripts 并存；虽然构建本身还能工作，但已不是生产必需（`npm run build` 仅类型检查/旧工具用）。
- `clean.sh:11-52`：删除 `dist/`、`public/`、`node_modules/`、`*.db`、`data/*.db`、`logs/`、**`game-data/`**，并提示 `./build.sh` + `npx prisma migrate deploy`。`game-data` 是 PUBG 官方不再保留的唯一遥测 DB/文件库，误执行不可恢复（备份只在 `prisma/dev.db.bak-*`，遥测无备份）；且与现行“容器卷/CDN/不可随意清”约定冲突。
- 相关旧工具仍保留：`tools/heap-*.js` / `tools/heap-sample.js`（仅 Node/V8，对 Bun/JSC 无效）、`tools/check-telemetry-io.mjs`（仍导入 `dist/telemetry/*`，而运行镜像已无 `dist`）、`tools/backfill-telemetry-zstd.mjs`（上一代 gzip→zstd 迁移工具）；`tools/README.md` 仅提醒依赖 dist，易误用。

**建议**：把 `build.sh`/`clean.sh` 标记 deprecated 或移入 `tools/legacy/`，`clean.sh` 删除 `game-data`/数据库前加明确确认/默认拒绝；V8 堆工具与 dist 依赖的检查脚本统一改名或改为直接导入 `src`；在 README 明确现行唯一构建/启动/清理方式。


### H13【高】环境变量与 `.env` 加载：Node/Nest 与 Bun 两套规则、多个阶段入口和多来源覆盖

> 这一节是上一轮审计遗漏的维度：**同一份 `.env` 在 `npm run start:dev`、`npm test`、`npm run start:prod`、`docker compose`、`bun tools/*`、`npx prisma`、Vite 构建中并不是同一套解析规则**；部分旧实现/新实现同时在读 env。

#### 13.1 两套加载器：Nest 只读 `.env`，Bun 还会读 `.env.local` / `.env.<NODE_ENV>`

- `src/app.module.ts:19-25` 的 `ConfigModule.forRoot({ isGlobal, validationSchema, validationOptions })` **没有传 `envFilePath`/`ignoreEnvFile`**，即 `@nestjs/config` 默认只加载项目根目录的 `.env`；`src/config/env.validation.ts:20-30` 说明校验默认值会**回写 `process.env`**（`NODE_ENV` 默认 `development`）。
- 生产运行时是 Bun 1.4.5。**Bun 自身会自动加载多层 env**（不只 `.env`）。在 `oven/bun:1.4.5-slim` 中用同一组测试文件实测（只读实验，未改仓库）：

| 启动方式 | 实际读到的文件/覆盖结果 |
|---|---|
| `NODE_ENV=production`, 存在 `.env`, `.env.local`, `.env.production`, `.env.production.local` | 读到全部；`A` 最终为 `.env.production.local`（`A=prodlocal`），`.env.local` 的 `D=local` 也在；说明 `.env.<mode>.local` 优先级最高 |
| `NODE_ENV=development`, 有 `.env.local` / `.env.development` / `.env.development.local` | 读到 `.env` + `.env.local` + `.env.development` + `.env.development.local`（`A=devlocal`, `F=dev`, `I=devlocal`） |
| `NODE_ENV=test` | 读 `.env.test` / `.env.test.local`（`A=testlocal`, `J=testlocal`）；**没有加载 `.env.local`**（`D=null`） |
| **未导出 `NODE_ENV`**，但 `.env` 里写 `NODE_ENV=production`，且存在 `.env.development`/`.env.production` | 最终 `process.env.NODE_ENV=production`，但实际读到 `.env.development`（`F=dev`）而**没有读 `.env.production`**（`E=null`）——选文件的 mode 与 `.env` 写入后的 mode 存在时序错位 |
| 显式 shell `A=shell` | shell 值覆盖 `.env` 文件值（`A=shell`） |
| `bun --env-file /app/.env.production` | 只加载显式文件；自动 `.env` 不再参与（`B=null`, `A=prod`） |
| Node 直接运行（无 dotenv） | 全部为 `null`；Nest `ConfigModule` 仅加载 `.env`，不会加载 `.env.local`/`.env.production` |

**结论**：同一目录下放 `.env.local`、`.env.production`/`.env.development` 时，**Bun 直跑和 Node/Jest/Nest 的行为不同**；本地开发（`bun --watch`）与测试（Jest Node）可能连接不同数据库、使用不同 key、不同 feature flag。仓库 `.gitignore:40-45` 只忽略 `.env`、`.env.*.local`，**没有忽略 `.env.development`/`.env.production`/`.env.test`**，这些文件还会被 Bun 自动读取，存在误提交/环境串扰风险。

#### 13.2 模块顶层读 env：`.env` 已被同步加载，但 Bun 额外文件仍会改变路径/token/日志

先纠正一个容易误判的细节：`src/app.module.ts:19-25` 的 `ConfigModule.forRoot` 虽然返回 Promise，但 `loadEnvFile` + schema 校验 + `assignVariablesToProcess()` 都在第一个 `await` 之前**同步完成**；`main.ts` import `AppModule` 时会执行它，所以 **Node/Nest 在 `main.ts` 模块体（`ADMIN_TOKEN_FILE`/logger/token loader）之前通常已经看到 `.env`**。实测（临时目录，`ConfigModule.forRoot` 前后）：

```
before undefined undefined
after forRoot sync production from-dotenv
```

因此差异不在“.env 到底加载没加载”，而在**Bun 还会在 `.env` 之外加载 `.env.local` / `.env.<NODE_ENV>` / `.env.<NODE_ENV>.local`**，而 Nest/Node 的 ConfigModule 只加载 `.env`。具体影响：

- `src/main.ts:21-24` 在模块顶层用 `NODE_ENV` 决定 `ADMIN_TOKEN_FILE`（production `/app/data/.admin-token`，否则 cwd `.admin-token`）。若本地有 `.env.production`/`.env.local` 把 `NODE_ENV=production` 暴露给 Bun，Node/Jest 不会看到这个值，于是 **Bun 直跑走 `/app/data`，Node 走 cwd**；反之也可能相反。
- `src/main.ts:61-63` 的 bootstrap logger 与 `loadOrGenerateAdminToken()` 在 NestFactory 之前执行；`.env` 本身两边都已被 ConfigModule 同步加载，但 **Bun 的额外层可以让 `LOG_DIR`/`ADMIN_API_TOKEN` 在 Bun 下取到不同值**；Node 工具/测试没有这些层。
- `README.md:47` 的本地开发 `cp .env.example .env`（其中 `NODE_ENV=production`、`DATABASE_URL=file:/app/data/dev.db`）在**两种运行时下都可能**让本地启动走 `/app/data` 路径（这是模板本身的问题）；Bun 额外加载 `.env.local`/mode 文件会让本地与 Node 测试进一步分叉。`start:dev` 没有显式覆盖 `NODE_ENV`，完全依赖 shell/`.env`。
- `main.ts:60-68` logger 的 `LOG_DIR` 在 Node 下也来自已加载的 `.env`；但若 `.env.local` 只想给 Bun dev 用，Node/Jest 不会读取，最终日志目录/数据库/key 仍可能不同。

#### 13.3 compose 的“容器身份覆盖”与 `.env` 实际值互相矛盾（路径漂移）

- `docs/conventions.md:313-323` 声称“唯一取值来源是 `.env`”“优先级 compose environment > env_file(.env) > 镜像 ENV”，并且 `:329` 说 `DATABASE_URL`/`LOG_DIR`/`GAME_DATA_DIR` 是必须 `/app/*` 的容器路径、与宿主机无关。
- `docker-compose.yml` 的 environment 确实固定 `NODE_ENV=production`/`TZ`，但路径项写成：
  ```
  DATABASE_URL=${DATABASE_URL:-file:/app/data/dev.db}
  LOG_DIR=${LOG_DIR:-/app/logs}
  GAME_DATA_DIR=${GAME_DATA_DIR:-/app/game-data}
  ```
  Compose 会先用 **项目目录的 `.env`/shell** 做 `${VAR:-...}` 替换；服务器 `.env` 若按本地开发写了 `DATABASE_URL=file:./dev.db`（当前仓库 `.env` 就是这种值），容器 `environment` 会把 `file:./dev.db` 传进去，**覆盖**默认 `/app/data/dev.db`，结果 SQLite 落在容器 `/app/dev.db`，不在 `/app/data` 卷里；同时 `env_file: .env` 也把同一值传入，造成两个来源叠加。
- `.env.example:79` 使用 `/app/data/dev.db`，但 `README.md:47` 的本地开发又让人 `cp .env.example .env`；同一模板同时服务“本地开发”和“容器部署”，路径/NODE_ENV 不可能同时正确。`docker-compose.yml` 的注释说“environment 里的容器身份不该被 .env 覆盖”，但其插值写法恰好允许 `.env` 覆盖，属于文档/实现不一致。

#### 13.4 阶段矩阵（当前实际情况）

| 阶段/入口 | 读哪些文件/来源 | 关键差异 |
|---|---|---|
| `npm run start:dev`（Bun `--watch`） | Bun 自动 `.env` + `.env.local` + `.env.<NODE_ENV>` + `.env.<NODE_ENV>.local`；shell 优先；然后 Nest `ConfigModule` 再读 `.env`/校验回写 | 与 Jest/Node 不同；`.env.example` 的 production 路径/`NODE_ENV` 可能直接用于本地 |
| `npm run start:prod`（Bun） | 同上；脚本本身**没有设置 `NODE_ENV=production`** | 若 shell/`.env` 没显式 production，按本地模式跑；路径/日志/token 都变 |
| Jest / Node 工具（`test`、`node tools/*`） | 无 Bun 自动加载；Nest e2e 仅 `ConfigModule` 读 `.env`（无 `.env.local`/mode 文件） | 测试不会看到 Bun 层的 `.env.local`/`.env.production`，行为可能不同 |
| `npm run start:prod` 在 Docker | compose `environment` 显式 `NODE_ENV=production`、`TZ`、路径；`env_file(.env)` 提供其余；image ENV 底部 | 覆盖顺序按 Docker：environment > env_file > image ENV；但路径项被 `${...}` 从 `.env` 插值（见 13.3） |
| 镜像构建（`npm run build`/`prisma generate`/Vite） | `.dockerignore` 排除 `.env`/`.env.*`（保留 `.env.example`）；构建阶段没有运行时 env；后端构建不依赖 env；前端 Vite 另按自身目录/mode 读 `VITE_*` | 不要把服务器 `.env` 当构建参数；`npm run build` 无后端 env 校验 |
| 容器启动入口 | `entrypoint.sh` 不 source `.env`；使用容器环境（compose/Docker）；先 `bun tools/migrate-deploy.mjs` 再 `bun src/main.ts` | 迁移先于 app，但 migration 的 DATABASE_URL 与 app 相同来源；镜像中没有 `.env` |
| `bun tools/migrate-deploy.mjs` / `stats` / `health` | Bun 自动加载 `.env` 多层文件；Node 旧工具没有自动加载；工具本身没有 `dotenv` import | 同一条 `npm run migrate:deploy` 在 Node→Bun 迁移后目标数据库可能从 shell/`.env` 改变；`ADMIN_TOKEN` 与 app 的 `ADMIN_API_TOKEN` 是两套变量名 |
| `npx prisma migrate deploy` | Prisma CLI 自身加载项目 `.env`（通常只 `.env`）；`prisma.config.ts` 直接读 `process.env.DATABASE_URL` | 与 `bun` 自动 `env.local`/mode 文件的解析结果可能不同 |
| 前端 Vite（`frontend/`、`client-uni/`） | 各自的 `.env`/`.env.local`/`.env.[mode]` + `VITE_*` 前缀；根目录后端 `.env` 不会自动变成前端变量 | 不要依赖根 `.env`；客户端 README 另有 `client-uni/.env.example`，与后端模板独立 |

#### 13.5 变量命名与配置来源分裂

- **Admin token 两种名字**：应用与 compose 使用 `ADMIN_API_TOKEN`（`.env.example:131`），工具 `tools/healthcheck.mjs:98`、`tools/latency-probe.mjs:40` 使用 `ADMIN_TOKEN`/`PROBE_TOKEN`；`.env.example` 没有 `ADMIN_TOKEN`/`PROBE_TOKEN`，直接 `npm run health` 可能拿空 token。`API_BASE`（contract/latency 工具）与 `BASE_URL`（healthcheck）也是两个名字。
- **`TELEMETRY_WORKERS` 的实际语义已变**：`worker-pool.service.ts:91-98` 只把它当“并发度”；开关是数据库 `RuntimeSettingService.getBool('telemetry.worker.enabled', false)`（`:149-157`）；`.env.example:106` 注释仍写 `0 = 关闭`，但真正“关/开”在管理端 DB 设置。`0` + DB enabled 的最终池大小取决于 `applyEnabled`（`envWorkers || 默认`），**两个配置源需要同时理解**。
- **Joi schema 与代码裸读/工具专用变量不同步**：`env.validation.ts` 包含 worker 四项、诊断开关等；`PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` 只在 `.env.example:142-144` 注释和 `prisma.service.ts:306-315` 裸读，不在 Joi schema；工具专用的 `ADMIN_TOKEN`/`PROBE_TOKEN`/`API_BASE`/`BASE_URL`/`AUTO_BASELINE`/`KEEP_TMP`/`MIGRATE_DEBUG` 也不在 schema/模板。`env.validation.ts:20-21` 明确说“Joi 默认值会回写 process.env”，这意味着**默认值来源（Joi vs 代码 fallback）必须逐键一致**，目前没有自动校验。
- **`.env` 忽略规则不完整**：`.gitignore:40-45` 只列 `.env` 与 `.env.*.local`；Bun 会加载的 `.env.development`、`.env.production`、`.env.test` 可能被提交，造成环境串扰或 secret 泄露；`.dockerignore` 则排除 `.env.*`，两个阶段的边界相反。

#### 13.6 建议（不改代码的收敛方案）

1. **固定每个阶段的加载规则**：为 `ConfigModule` 显式指定 `envFilePath`（例如仅 `.env` 或按 `NODE_ENV` 加 `.env.<mode>`），并明确是否 `ignoreEnvFile`；不要让 Bun 的隐式加载与 Nest 的 dotenv 各读一套。若保留 Bun 自动加载，需要在启动入口用 `--env-file`/显式 env 或 `bunfig.toml` 约束。
2. **消除模块顶层 env 读取**：`ADMIN_TOKEN_FILE`、bootstrap logger、token loader 必须在 `ConfigModule` 初始化后/或一个统一的 `loadRuntimeConfig()` 中执行；不要在 import/main 顶层依赖 `NODE_ENV`/`ADMIN_API_TOKEN`/`LOG_DIR`。
3. **每个启动方式显式设置 `NODE_ENV`**：`start:prod` 增加 production；dev/test 明确 development/test；本地不要直接复用 `.env.example` 的容器路径；将本地 `.env`、服务器 `.env`、Docker compose 变量分成三套示例（或至少注释清楚差异）。
4. **compose 路径项不要用 `${...}` 接本地 `.env`**：`DATABASE_URL`/`LOG_DIR`/`GAME_DATA_DIR` 在 compose 内固定 `/app/*`（或仅允许容器专用 env_file）；避免当前 `.env` 的 `file:./dev.db` 把容器数据库带出卷。
5. **统一工具变量与配置校验**：`ADMIN_TOKEN`/`PROBE_TOKEN`/`BASE_URL` 等工具专用变量进入 `.env.example` 或工具 README；把 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` 纳入 Joi/启动诊断；worker 的 env 与 DB 开关做明确优先级表；CI 加 env key 一致性检查（schema vs example vs 裸读）。
6. **加启动诊断（脱敏）**：启动日志打印“运行时、NODE_ENV、加载文件列表、DATABASE_URL 类型/目录、worker 开关/并发、token 来源（env/file/generated）”，不打印密钥；这样阶段差异一眼可见。

---

## 2. 中风险发现（多份镜像/部分迁移/维护漂移）

### H4【中】任务类型与标签：唯一权威声明与实际多份镜像、旧类型残留

- 后端声明唯一清单：`src/task/task.types.ts:1-58`（`TASK_TYPES` 8 个现行类型；注释明确旧 5 个 `reparse_* / sniping_rebuild` 已由 `pipeline_analyze` 取代）。
- 但其他位置仍有独立旧/新清单：
  - 未使用旧枚举：`src/api-client/constants.ts:47-56` 的 `PubgTaskType` 仍定义 `reparse_match/reparse_user/reparse_all` 等，全仓无引用。
  - 前端镜像：`frontend/src/api/task-types.ts:26-35` 手工复制 8 个当前 label（注释自己写「改名字时两处都要改：这里 + 后端 task.meta.ts」）；`:43-49` 维护 5 个历史旧类型 label；`frontend/src/stores/terms.ts:104`、`frontend/src/composables/useFormat.ts` 使用这份映射。
  - 另两份来源：`frontend/src/i18n/terms-fallback.ts:24-33` 再抄一份任务 label/hint；后端 `src/i18n/i18n-terms.service.ts` 也维护任务词条；`frontend/src/composables/useTaskPolling.ts:128` 仍有 `case 'sniping_rebuild'` 旧分支。
  - 已知漂移检测：`tools/check-i18n-terms.mjs:9` 注释记「同一个任务三个名字，其中一个还是已废弃类型」。
- 历史旧类型展示兜底（旧 12 类任务数据仍在库）是合理的，但**横向多副本**造成改一个名字需要改 2~4 处；且新增的 `PubgTaskType`/`sniping_rebuild` 分支实际已无产生者。

**建议**：当前类型只保留 `src/task/task.meta.ts` 为源，前端用 `/tasks/types` 返回或由脚本生成 `task-types.ts`；历史 `LEGACY_TASK_TYPE_LABELS` 集中到唯一兼容模块；删除死 `PubgTaskType` 和不可达 `sniping_rebuild` 轮询分支；扩充 `check-i18n-terms` 也校验 task meta 与前端 label 键集合。

---

### H5【中】定时任务：旧 type 寻址/旧路由/默认配置兼容与新配置 id 调度共存

- `src/scheduled-task/scheduled-task.controller.ts:100-133`：`POST tasks/:id/run` 的 `:id` 既接受新配置 id，也接受**旧 type**；`:150-151` 保留旧路由 `POST daily-incremental/run`（`docs/admin/api.md:1000-1006` 明确写「立即执行日增量（旧接口）…保留兼容」）。
- `src/scheduled-task/scheduled-task.service.ts:864`：不传 id 时回退到第一条 `daily_incremental` 配置；`1330-1395`：按旧 type 找第一条配置。
- 命名同时存在多套：定时配置 type（`daily_incremental`、按 scope 的 `stage_run` 等）、任务类型（`daily_incremental_batch`、`pipeline_analyze`、`nickname_refresh`）、旧任务历史类型（`reparse_all` 等），跨层手工映射。
- 旧接口和新 `tasks/:id/run` 同时有效，权限/返回/错误语义历史不同（旧接口返回 HTTP 200 `{success:false}` 等曾导致前端误判，注释里有记录）。

**建议**：明确唯一入口（配置 id），旧 type 兼容集中到一个 `resolveLegacyType()` 映射并记录 sunset 时间；旧 route 用 308/Deprecation header 或仅内部 cron 使用；命名映射集中表驱动，避免 controller/service/UI/文档各写一份。

---

### H6【中】遥测：四套读取/解析实现 + 三种格式魔数嗅探重复 + 旧 dist 工具依赖

- 四套“读文件 → 解压 → JSON.parse/流式解析”：
  1. 同步旧读取：`src/telemetry/io.ts:148-153` `readTelemetryFile()`（仅 `tools/check-telemetry-io.mjs` 等工具使用）。
  2. 异步主路径：`src/telemetry/io.ts:201+` `readTelemetryFileAsync()`，`src/telemetry/reader.service.ts:119,132` 调用。
  3. Worker 独立实现：`src/telemetry/parser.worker.ts:1+` 自己 `readFile`/解压/`JSON.parse`（不调用 io 共享函数），与主线程异步实现是两份代码。
  4. 流式解析：`src/analysis/plugins/sniping/core/telemetry-stream.ts:48+` `streamJsonArray()` 自带 `sniffFile()`（`:34-46`）与状态机 JSON 切分；`extractMatchSignalsFromEvents` 的 `opts.filePath` 分支（`:197`）在生产管线无调用方（管线传 events）；`docs/telemetry-io.md:63` 也记录该分支「当前无调用方」。
- 重复/死接口：
  - 格式嗅探至少三处：`codec.ts` 的 `sniff`、`io.ts` 的 `sniffTelemetryCodec`（`:60-61` 旧别名）、`telemetry-stream.ts` 的 `sniffFile`。
  - `io.ts:85 isZstdFile()`、`:100 isGzipFile()` 无调用方；`reader.service.ts:168+ readStream()` 无调用方（仅注释/文档）。
  - `writeTelemetryFile`（`io.ts:121`，zstd）写入；读取同时支持 zstd/gzip/明文（历史兼容有意保留），但“写入只有 zstd、旧格式读取散落 4 处”。
- 旧用法/新运行时冲突：`tools/check-telemetry-io.mjs` 仍 `require`/导入 `dist/telemetry/*`，而生产镜像已改为直跑 `src/main.ts`、不再构建/携带 `dist`；`tools/README.md` 需手动 `npm run build` 才能跑。旧 `tests`/工具与新运行时目录约定并存。

**建议**：`codec.ts` 成为唯一格式识别+解压入口；主线程/worker/流式都复用它，禁止各写魔数；给 worker 与 async 路径共用 `readTelemetryFileAsync` 的解析纯函数；流式 `filePath` 分支要么接入主流程（降峰值）要么删除；废弃 `readTelemetryFile` 旧同步实现或仅供明确单测；把 `check-telemetry-io` 改为直接通过 Bun 导入 `src/telemetry/io.ts`，消除对 `dist` 的依赖。

---

### H7【中】Prisma：旧 getter/新 `.client` 双接口、无效 PostgreSQL 兼容层、查询形状固定只部分落地

**两套数据访问约定**

- `PrismaService` 仍维护大量旧 model getter（`src/prisma/prisma.service.ts:231-289` 等：`killEvent/season/userMatch/deathNoteGeneration/task/deathNoteProgress/scheduledTaskConfig/apiStats/sniperTarget/sniperSuspect/sniperMatchEvidence/sniperTransition/nicknameHistory/nicknameCheckState/sniperIngestRun`），业务层仍在大量使用：`task` 36 处、`deathNoteGeneration` 18 处、`scheduledTaskConfig` 18 处、`user` 14 处等。
- 新代码用 `this.prisma.client.<model>`（`user.service.ts:39` 旧 getter vs `suspect-state.store.ts:50` 新 client；大量新模型如 `gameGlossary/gameTermSeen/taskItem/apiKey` 没有旧 getter）。两套 API 长期并存，且旧 getter 覆盖不全导致新增模型只能走 client，团队难以判断推荐写法。

**PostgreSQL 兼容层已不可达**

- `src/prisma/prisma.service.ts:164-183` 的 `isPostgres/adaptPlaceholders` + `:185-216` 的 `rawQuery/rawExecute` 包装仍按 `DATABASE_URL` 判断 PostgreSQL 并转换 `? → $n`；但构造函数 `:64-67` **硬编码** `new PrismaBetterSqlite3({ url }, ...)`，URL 为 postgres 时在连接前就按 SQLite 处理，该 PostgreSQL 分支实际不可用。
- 调用现状：`.rawQuery(` 全源码 **0 调用**；`.rawExecute(` 仅 `glossary.analyzer.ts:114,129,184` 3 处（SQLite raw SQL）。注释仍宣称“换到 PG 时所有调用点零改动”，属于旧多数据库时代的假兼容层。

**查询形状固定工具只覆盖部分路径**

- 新工具 `src/common/query-shape.util.ts`（`chunkIdsIn/chunkIntsIn/chunkOrPairs`）只在 `suspect-state.store.ts:52,99`、`sniping-ingest.service.ts:553,771,872,898,902`、`roster-writer.service.ts`（`chunkIdsIn/chunkOrPairs`）使用；
- 仍然存在大量未使用固定分块/补齐的变长 Prisma 查询：`src/user/nickname-history.util.ts:43`、`src/death-note/query/death-note.service.ts:55,60`、`generation/record.service.ts:244,249,281,287`、`admin/task.controller.ts:243,253`、`sniping-query.service.ts:197,302,772`、`sniping-match-view.service.ts:322,335,339`、`match-task.service.ts:462`、`match-query.service.ts:145`、`match-ingest`/`user-match.service.ts:511` 等。
- 新配置 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE`（`prisma.service.ts:306-315`，默认 200）缓解了 plan cache 上限，但 `.env.example` 没有该变量；且 `prisma.service.ts:76` 注释“现在形状已固定”表述过度，admin/query 路径并未遵守。

**建议**：统一访问层（保留 `prisma.client` 或封装 repository，淘汰旧 getter；至少生成明确规则并补全缺失 getter）；删除/隔离 PostgreSQL 适配死层，或在类型/注释中明确仅 SQLite；将 query-shape 规则扩展到读侧或明确哪些路径允许动态形状；补 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` 到 `.env.example`/README，并增加 lint/扫描防止新增长度不固定的 `in/OR/批量事务`。

---

### H8【中】响应包装：全局兼容层 + 多份 `successResponse` + 旧返回格式并存

- 全局中间件劫持 `res.json` 兼容四种情况（已经包装、Nest 异常、老接口手写 `success` 剥出重包、普通对象整体包 data）：`src/main.ts:101-137`，注释明确“老接口手写了 success：剥出来当外层，其余作为 data”。
- 各 controller 既重复实现私有包装器，又有直接旧格式返回：
  - 4 份重复 `private successResponse`：`src/death-note/query/death-note.controller.ts:32`、`src/admin/task-action.controller.ts:65`、`src/admin/task.controller.ts:55`、`src/admin/task-data.controller.ts:58`。
  - 直接返回旧 `{ success: true, ... }`：`src/admin/log-viewer.controller.ts:67`、`src/admin/plugin-admin.controller.ts:38`、`src/analysis/plugins.controller.ts:44`、`src/scheduled-task/scheduled-task.controller.ts:61,83,94,133`、`src/match/match-task.service.ts:377` 等。
- 旧 API 兼容壳：
  - `GET death-note/.../matches` 同时接收旧 `pageSize` 参数（`death-note.controller.ts:245-246`，注释“旧参数名保留兼容（前端传了两年）”）。
  - `/m` 及 `/m/*` 301 → `/n/`（`main.ts:173-174`），与当前 `/n/` 路由并存（有意保留外链兼容）。
  - `src/api-client/pubg-api.service.ts:806-812` `getPlayerByNickname()` 注释“兼容旧接口”，底层转新查询接口。

**建议**：新代码禁止再定义 `private successResponse` 或直接写 `success` 字段，统一用全局包装或一个公共函数；旧兼容层限定在明确 middleware 列表并加注释/退场计划；`pageSize`、`/m`、旧昵称 API 列出覆盖与删除条件；增加响应结构快照测试（新旧端点各一组）。

---

### H11【中】算法双副本：`research/sniping` 与生产 `core` 已明显分叉

两份同名文件并存，且差异已不小（`diff -U0` 增删行数）：

| 文件 | research/sniping/src | src/analysis/plugins/sniping/core | 差异行（+/- 合计） |
|---|---:|---:|---:|
| `online.ts` | 1326 行 | 1401 行 | 442 |
| `coalive.ts` | 460 行 | 541 行 | 144 |
| `telemetry-stream.ts` | 406 行 | 424 行 | 46 |
| `constants.ts` | 128 行 | 123 行 | 17 |
| `maxstat.ts` | 143 行 | 170 行 | 43 |
| `interfaces.ts` / `types.ts` | 86 / 284 | 86 / 284 | 0（仅这两个同步） |

生产 `core/maxstat.ts` 无任何引用（死文件）；`research` 侧是另一套可在实验/回放中使用的副本。

**影响**：研究实验与生产阈值/逻辑可能不一致（同一数据结果不复现）；后续算法微调在两份代码里反复拷贝，产生第三种版本。

**建议**：明确 research 副本是冻结快照还是共享包；若长期保留，至少记录分叉版本/生成日期，并将算法核心抽成可共享纯函数包或用构建脚本同步；把不再使用的死文件（含 `core/maxstat.ts`）从生产源码移除。

---

## 3. 低风险/受控兼容与文档漂移

### H9【低-中】死文件、孤立的旧注释与旧状态清理代码

- 无引用死文件（符号引用核对为 0）：
  - `src/app.controller.ts:1-12` + `src/app.service.ts:1-8`（Nest 脚手架残留；`app.module.ts` 未注册）
  - `src/common/error.utils.ts`（旧 `AppError`/`throwBadRequestError` 等）
  - `src/common/logging.utils.ts`
  - `src/analysis/plugins/sniping/core/maxstat.ts`（旧 max-statistic 算法，143/170 行）
- `src/analysis/plugins/sniping/sniping.service.ts:85-205`：`SnipingService` 拆分为 `SnipingQueryService`/`SnipingIngestService`/`SnipingMatchViewService` 后，旧方法的 JSDoc 大段留在原位置（如“按时间段重新分析”注释 131-143 等），直到 207 行才出现第一个方法；文件里还保留大量同名转发方法（`setBatchMode/flushAllStates/releaseDetector/releaseCaches/...`），与迁移后的新服务 API 并存，读者难以分辨哪些是当前实现。
- 旧状态文件路径保留：`src/analysis/plugins/sniping/sniping-ingest.service.ts:116-143` 的 `stateDir/stateFilePath/removeStateFile` 只用于清掉旧版 `<targetId>.state.gz`（`resetTargetState` 时调用）；属于**必要的迁移清理代码**，但应有明确退场计划与时间点，否则看起来像仍在使用的旧实现。
- 废弃/无调用方法：`src/user/user.service.ts:206-218` `createOrUpdateUser`（注释已无调用方）、`:257-262 updateUserNickname`（绕过昵称统一规则）、`src/api-client/constants.ts:50-56 PubgTaskType`（旧任务类型枚举，0 引用）。
- 其他旧注释/旧名称：`src/sniping/...` 注释路径、`src/telemetry/worker-pool.service.ts:121-133` 仍以旧 `reparse_all/reparse_kill_events` 说明 worker 必要性；`src/bootstrap/app-bootstrap.service.ts:48` 注释旧事故；可归为历史说明但会干扰新读者。

**建议**：一次性清理无引用文件/类/枚举；`SnipingService` 只保留 facade 转发并删除孤立注解；旧 `.state.gz` 清理逻辑加版本注释和移除计划；清理 `@deprecated` 无调用方方法（或移出公开服务）。

### H12【低/受控】有意双源与文档口径漂移

1. **游戏词表双源（有意）**：`src/game-data-i18n/game-data-i18n.service.ts:46-49,65-96,315-320` 采用「DB `game_glossary` 优先 + 镜像内置 `game-data-i18n.json` 种子/兜底」；当前运行仍读取 src 内 JSON 文件作为兜底（Docker 镜像也需带该文件）。文档同时宣称“词表是数据不是代码”，需把“JSON 仅种子/紧急兜底、DB 为准”作为明确约定并保持；`GlossaryAnalyzer` 写 `game_term_seen` 统计（`glossary.analyzer.ts:114-184`）与之独立。
2. **词条/任务标签多副本**：后端 `src/i18n/i18n-terms.service.ts` 与前端 `frontend/src/i18n/terms-fallback.ts`、`task-types.ts`、`stores/terms.ts` 是镜像关系（前端需首帧/同步 sync 场景不依赖接口）；`tools/check-i18n-terms.mjs` 检测漂移。属受控双源，但建议脚本生成或 CI 强校验键集合。
3. **文档与现状漂移（旧约定未同步清理）**：
   - 前次内存审计 F1~F5 已在 `fix/bun-memory-audit` 落地并在 `docs/memory-audit.md:7-14`、`docs/architecture.md:1592-1607` 更新（当前代码 `batch-memory-cleanup.ts`、`query-shape.util.ts`、`prisma.service.ts:80-88` 已改）；本次审计已排除这些已修复项。
   - `docs/conventions.md:205-212,241-244` 存在已删 `isCurrent` 示例与昵称权威自相矛盾（见 H1）。
   - 任务 `death_note_force_generate` 旧提示/类型注释与实现冲突（见 H3）。
   - `.env.example:142-144` 已给出 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` 的注释示例，但它未进入 `env.validation.ts` 的 Joi schema，仍只靠代码默认值 200（`prisma.service.ts:306-315`）；新旧配置命名/工具变量仍多（详见 H13）。
   - `docs/bun-migration-summary.md:10` 仍写“当前分支改动尚未提交”，与本次分批提交后的实际状态不一致（低优先级文档元信息）。

---


---

## 4. 建议的收敛顺序（**已执行，见 §0 收敛状态表**）

> 下表是**当时的计划**，保留用于对照「原计划 vs 实际落地」。
> 实际执行按 7 个批次完成，每项的提交号与验收命令见 §0。

| 优先级 | 动作 | 验证/验收方式 |
|---|---|---|
| P0 | H1 统一昵称权威+唯一写入口，改掉 docs/code 矛盾；批量 writer/定时巡检改调共享实现；删旧直接更新方法 | 单元/性能测试：批处理与单条 `record` 结果逐字段等价；全库 `users.nickname` 与历史最新名一致性巡检 |
| P0 | H2 任务队列/进度/重试收敛到 TaskRunner；旧 progress 只读兼容；删除旧重试循环与无调用 `retryFailed` 冲突 | 模拟失败→重试成功，断言 `task_items.status`/Task/进度统计与断点续跑一致 |
| P0 | H3 更新 `death_note_force_generate` 名称/提示/注释或恢复语义 | 管理端提示与接口真实行为对照；旧任务历史仍可展示 |
| P0 | H10 停用/保护 `clean.sh`，删除 `game-data` 前需确认；标记 legacy 工具 | 工具文档与脚本审计；默认无破坏性执行 |
| P0/P1 | H13 固定各阶段 env 加载规则：显式 `NODE_ENV`/`envFilePath`/`--env-file`，拆分本地/容器 `.env`，compose 路径项不接本地 `.env`；统一工具变量名与 Joi/裸读键 | 启动诊断打印脱敏来源；dev/test/docker/tools 四种入口对同一配置解析一致；`.env.example`/schema/裸读 key 一致性 CI |
| P1 | H4/H5 单一任务类型/标签来源，旧映射集中在单一兼容层并定 sunset；定时旧路由/旧 type 收口 | `check-i18n-terms` 校验通过；新增/修改任务类型只改一处；旧接口 deprecation 日志 |
| P1 | H6/H7 格式/解码/解析合并，Prisma 访问层/双库死层清理/形状规则扩面或文档限定；修复工具对 dist 的依赖 | 三格式读取回归；worker 开关回归；`.env` 配置文档；`rg` 扫描无新增未分块 `in/OR` |
| P2 | H8 响应包装收敛、H9 死代码/孤立注释清理、H11 research 副本定版/共享、H12 更新旧审计/约定文档 | 全仓无引用扫描 0 死文件；api 快照测试通过；research 与生产算法版本号一致 |

---

## 附：审计限制

- 本次为静态审计，未执行运行时 A/B、未读取浏览器端所有页面；路由/组件层只做了接口与命名对照。
- “无引用”基于全仓 `.ts/.vue/.mjs/.js` 文本符号搜索与 import 搜索；动态 require/字符串拼接调用如有会漏报。
- 本次**未修改任何代码或既有文档**；新文档仅记录发现。
