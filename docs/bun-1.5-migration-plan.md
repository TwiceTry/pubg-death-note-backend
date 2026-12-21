# Bun 1.4.5 → 1.5.0 完整升级方案（含 bun check / lint / fmt 全量切换）

> 日期：2026-12-21  
> 当前分支/基线：`dev` @ `14d6a23`（执行前请自行 `git status` 确认；`bun` 本机版本 `1.4.5`，`node` `v24.18.0`）  
> 适用对象：接手执行迁移的另一个对话/代理  
> 目标：完整迁移到 Bun `1.5.0`（Docker 运行时 + 本地工具链），并把 `check` / `lint` / `format` 全部切换为 Bun 内置命令  
> 结论：**方案可行，预计 1.5–2 人日；不采用 AOT 编译**。已完成只读兼容验证与 12 分钟基准实测（见 §5）

---

## 0. 执行须知（先读）

- **不要碰生产服务与生产库**：本机 `3000` 端口有正在运行的 Bun 1.4.5 服务（`bun --env-file=.env src/main.ts`），`prisma/dev.db` 是当前数据；不要在仓库根直接 `bun run start`（会抢 3000 / 打开 dev.db），不要对数据库跑迁移/同步/清理。所有验证用**临时目录 + 临时端口（如 3101） + 临时 SQLite 库**。
- **不要运行 `bun upgrade` / 改系统全局 Bun**（本机 `bun` 需保持 1.4.5 以便对照/回滚）；本地验证用 `/tmp/bun15/bun-linux-x64/bun`（已下载 1.5.0；若不存在，重新下载见 §1.4）。Docker 内使用 `oven/bun:1.5.0-slim`。
- **不采用 `bun compile` / `bun build --compile --aot`**：项目是长驻任务型服务，AOT 稳态吞吐比 JIT 低 11–20%，且 NestJS/Prisma/worker 路径复杂；本次只升级运行时与开发工具链。
- **不要改 `tsconfig.json` 的 `module`/`moduleResolution`**：它同时服务 `nest build` 与 `ts-jest`（CommonJS）。`bun check` 用独立的 `tsconfig.check.json`（§2.3）。
- **不要改前端/客户端工具链**：`frontend`（`vue-tsc --noEmit` + Vite）与 `client-uni`（uni-app/Node 24）不在本次切换范围；`bun check` 无法检查 `.vue` SFC。Docker 里 `node:24-slim` 的两个 stage 保持不动。
- **不要改历史文档里的 1.4.5 记录**：`docs/lessons.md`、`docs/bun-benchmark.md`、`docs/memory-audit.md`、`docs/coexistence-audit.md`、`docs/acceptance-2026-12-16.md` 等是历史归档；只需要更新当前运行说明（`Dockerfile`、`docker/entrypoint.sh`、`docs/bun-migration-summary.md` 新增升级章节）。
- **先建分支再动手**：按仓库约定从 `dev` 切 `feat/bun-1.5-migration`（或等价 `git worktree`）；不要直接提交到 `dev`。**执行前先 `git status`**：工作区可能已有其他人的未提交改动（本轮交付时曾见到 `frontend/src/views/admin/DataSyncView.vue`、`src/analysis/plugin-overview.service.ts`、`src/analysis/stage-pref.service.ts`、`tools/check-api-shape.mjs` 等）；不要覆盖或顺手提交这些文件，建议用独立 worktree 从干净 `dev` 执行，或先与用户确认归属。若工作区已有未跟踪的审计文档（`docs/*audit*.md`、`docs/README.md` 改动等），同样不要顺手提交它们。
- **无测试文件**：仓库目前没有 `.spec.ts`/`.test.ts`，`jest` 配置存在但无测试；本次不做 Jest→bun test 迁移。
- **本机无 docker CLI**：Docker 构建验证需要在有 Docker 的环境或 CI 跑。

---

## 1. 总体改动清单（文件级）

| 文件 | 改动 | 备注 |
|---|---|---|
| `Dockerfile` | 3 处 `FROM docker.io/oven/bun:1.4.5-slim` → `1.5.0-slim`；同步顶部注释里的「Bun 1.4.5」 | 前端两个 `FROM node:24-slim` 不动（§2.1） |
| `package.json` | `engines.bun` → `>=1.5.0`；改 `lint`/`format` 脚本；新增 `check`/`format:check`/`lint:fix`；保留 `lint:eslint` 对照 | §2.2 |
| `tsconfig.check.json` | **新增**，给 `bun check` 用（`module: esnext` / `moduleResolution: bundler` / `useUnknownInCatchVariables: false`） | §2.3 |
| `src/task/task.decorator.ts` | 修 2 处 TS 7.1 报错（`PropertyDescriptor` 上没有 `taskService` / `logger`） | §2.4（必须改代码，唯一代码修改点） |
| `.gitignore` | 增加 `tsconfig.bun-check.tsbuildinfo`（若用 `bun check -i`） | 可选但建议 |
| `docker/entrypoint.sh` | 注释 `Bun 1.4.5` → `Bun 1.5` | 仅注释 |
| `docs/bun-migration-summary.md` | 增加「2026-12-21 Bun 1.5 升级」章节 + 基准摘要；不改历史段 | §2.6 |
| `frontend/**`、`client-uni/**`、`client-core/**` | 不改 | 保持 npm/Node 工具链 |
| `bun.lock` | **不改**（1.5 实测 `bun install --lockfile-only` 无变化） | Docker `--frozen-lockfile` 安全 |

**不做的变更：**
- 不引入 AOT/`bun compile`、不引入 `bun build` 产物替代 `bun src/main.ts`；
- 不引入 `bunfig.toml` 规则迁移（第一阶段保留 `eslint.config.mjs` 及现有 devDependencies；后续如要移除 eslint/prettier 再另立任务）；
- 不迁移 `bun test`（无测试）；
- 不改 `frontend` / `client-uni` 的 `package.json` 脚本。

---

## 2. 逐项实施步骤

### 2.1 Docker 镜像与版本引用

1. 编辑 `Dockerfile`：
   - 第 59 行：`FROM docker.io/oven/bun:1.4.5-slim AS builder` → `FROM docker.io/oven/bun:1.5.0-slim AS builder`
   - 第 100 行：`FROM docker.io/oven/bun:1.4.5-slim AS prod-deps` → `1.5.0-slim`
   - 第 143 行：`FROM docker.io/oven/bun:1.4.5-slim AS runtime` → `1.5.0-slim`
   - 顶部注释第 9 行「运行时为 Bun 1.4.5」→「Bun 1.5.0」；第 211 行「Bun 1.4.5」注释同步。
2. 不要改 `FROM node:24-slim AS frontend` / `AS client` 与它们的 `npm ci` / `npm run build`。
3. 不要改 `bun install --frozen-lockfile` 参数（1.5 与当前 `bun.lock` 格式兼容，实测无改动）。
4. 编辑 `docker/entrypoint.sh` 第 5 行注释 `Bun 1.4.5` → `Bun 1.5`（逻辑不变）。
5. 若 Docker tag 不存在，先用 `docker.io/oven/bun:1.5-slim` / `1.5.0-slim` 确认（官方 1.5.0 于 2026-12-18 发布）。

### 2.2 `package.json` 脚本

将 `scripts` 中的 `lint` / `format` 修改/补充为：

```json
"check": "bun check -p tsconfig.check.json",
"check:incremental": "bun check -p tsconfig.check.json -i",
"format": "bun fmt src",
"format:check": "bun fmt --check src",
"lint": "bun lint --no-script src",
"lint:fix": "bun lint --no-script --fix src",
"lint:eslint": "eslint \"{src,apps,libs,test}/**/*.ts\" --fix",
```

同时：

```json
"engines": {
  "node": ">=24.0.0",
  "bun": ">=1.5.0"
}
```

注意：

- **不要把 `lint` 保持为 `eslint ...`**：Bun 1.5 的 `bun lint` 检测到 `package.json` 有 `lint` 脚本时会先执行该脚本；旧脚本带 `--fix` 且把参数拼在 `{src,...}` 模式后，会报 `No files matching`。所以 `lint` 必须是 `bun lint --no-script ...`。
- `format` 只格式化 `src`（原脚本还含不存在的 `test/**/*.ts`，保持 `src` 即可；若未来有 `test/` 再补）。
- `test` / `test:watch` 等 Jest 脚本保持不动。
- `postinstall: prisma generate` 保持不动（Docker 仍需要）。

### 2.3 新增 `tsconfig.check.json`

原因：Bun 1.5 的 `bun check` 基于 TypeScript 7.1，直接使用现有 `tsconfig.json` 会报：

- `TS5108: Option 'moduleResolution=node10' has been removed.`
- `TS5102: Option 'baseUrl' has been removed.`

且现有 `tsconfig.json` 的 `module: commonjs` 被 `nest build` / `ts-jest` 依赖；项目代码里**没有使用任何 `baseUrl`/`paths` 别名导入**（已核对全是相对路径与 `@nestjs/*` 包名）。所以新增独立检查配置：

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "esnext",
    "moduleResolution": "bundler",
    "esModuleInterop": true,
    "allowSyntheticDefaultImports": true,
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "strictNullChecks": true,
    "noImplicitAny": false,
    "strictBindCallApply": false,
    "noFallthroughCasesInSwitch": false,
    "useUnknownInCatchVariables": false,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts"],
  "exclude": ["node_modules", "dist", "frontend", "client-uni", "client-core", "research"]
}
```

说明：

- `useUnknownInCatchVariables: false` 是消除 TS 7.1 下 24 个报错中的 22 个（`error is of type 'unknown'` 等）的手段，对齐当前 `tsconfig.json` 未开启 `strict` 的历史行为；若希望更严格可后续单独治理 `unknown`。
- 保留 `experimentalDecorators` + `emitDecoratorMetadata`，因为 NestJS 依赖元数据（实际 `bun check` 只检查；运行时 Bun 仍读主 `tsconfig.json` 的装饰器配置）。
- 新增后本地验证：`bun check -p tsconfig.check.json` 应只剩 **2 处** `task.decorator.ts` 报错（见 §2.4），修完后为 0。
- 若启用 `check:incremental`，把生成的 `tsconfig.bun-check.tsbuildinfo` 加入 `.gitignore`（放在根 `.gitignore` 末尾即可）。
- 不要改 `tsconfig.json`（`nest build` / ts-jest 仍用原配置）。

### 2.4 修复 `src/task/task.decorator.ts` 2 处 TS 7.1 类型错误（唯一业务代码改动）

当前 `bun check` 报错：

```
src/task/task.decorator.ts(258,32): error TS2339: Property 'taskService' does not exist on type 'PropertyDescriptor'.
src/task/task.decorator.ts(280,16): error TS2339: Property 'logger' does not exist on type 'PropertyDescriptor'.
```

根因：`descriptor.value = async function (...args) { this.taskService ...; this.logger?.log?.(...) }` 中，TS 7.1 对 function 表达式的 `this` 推断为 `PropertyDescriptor`（外层参数上下文），且当前文件未声明 `this` 类型。

**推荐修复（最小改动、类型安全）：** 给 `descriptor.value = async function` 显式加 `this` 参数类型：

```ts
descriptor.value = async function (
  this: {
    taskService?: TaskService;
    logger?: { log?: (message: string) => void };
  },
  ...args: unknown[]
): Promise<unknown> {
  const taskService = this.taskService as TaskService | undefined;
  ...
  this.logger?.log?.(
    `Cancelled ${cancelledCount} running task(s) for user ${userId}`,
  );
  ...
}
```

核对：

- `TaskService` 已在文件顶部 import（保持）；
- 行 258 的 `const taskService = this.taskService as TaskService | undefined;` 保留即可；
- 行 280 的 `this.logger?.log?.(...)` 保持；
- 修改后 `bun check -p tsconfig.check.json` 应为 0 errors；同时 `tsc --noEmit` 也通过。

### 2.5 一次性格式化基线

当前仓库有 **50 个 src TS 文件**不符合 Prettier 格式（用 Prettier `--check` 与 `bun fmt --check` 报的是同一批 50 个文件；在 `/tmp` 副本上两者输出逐字节一致）。

执行顺序建议（拆成两个 commit，方便 review）：

1. **Commit 1（纯格式化）**：运行 `bun fmt src`（可用 `/tmp/bun15/bun-linux-x64/bun fmt src`）；检查 `git diff --stat`（约 50 个文件、纯空白/换行/引号格式变化）；确认 `bun fmt --check src` 通过；不混任何逻辑修改。
2. **Commit 2（迁移）**：`Dockerfile`、`package.json`、`tsconfig.check.json`、`task.decorator.ts`、`docker/entrypoint.sh`、文档更新。

### 2.6 文档与版本引用

只更新“当前运行状态”相关处：

- `docs/bun-migration-summary.md`：新增一节「2026-12-21：升级 Bun 1.5.0」，记录：
  - 运行时镜像 3 个 stage 升 `1.5.0-slim`；`engines.bun >= 1.5.0`；
  - 工具链：`bun check`（读 `tsconfig.check.json`）、`bun lint --no-script`、`bun fmt`；
  - 关键注意：AOT 不采用；`bun check` 需 TS 7.1 配置；`bun lint` 脚本名冲突；`bun fmt` 先统一 50 个文件；
  - 基准摘要（见 §5）；
  - **保留历史 1.4.5 段落**，不要覆写。
- `Dockerfile` / `docker/entrypoint.sh` 注释中的 1.4.5 → 1.5.0；
- `docs/lessons.md` / `docs/bun-benchmark.md` / `docs/memory-audit.md` / `docs/coexistence-audit.md` / `docs/acceptance-2026-12-16.md` / `docs/admin/api.md` 示例中的 1.4.5 **不改**（历史记录/示例；如要更新 API 示例等升级稳定后单独做）。
- 如果仓库有 `docs/README.md` 索引，可加一行本方案文件；无要求可不加。

---

## 3. 已知坑与必须保留的兼容行为

| 项 | 结论（实测） | 迁移动作 |
|---|---|---|
| `bun check` TS 7.1 | 拒绝 `moduleResolution: node` 与 `baseUrl`；修改后的独立 config 下剩 2 个 `task.decorator.ts` 错误 | 新增 `tsconfig.check.json` + 修 2 处 `this` 类型；不要改主 `tsconfig.json` |
| `bun lint` 与 package.json 脚本 | 若 `package.json` 有 `lint` 脚本，`bun lint` 会执行该脚本；旧脚本被传参会报 `No files matching` | `lint` 改成 `bun lint --no-script src`；保留 `lint:eslint` 作为对照；`--fix` 用 `lint:fix` |
| `bun lint` 规则/版本 | `--doctor`：读取 `eslint.config.mjs`，105 条规则原生运行 / 0 条 JS；仍需要配置引用的包；内置规则匹配 typescript-eslint 8.71，项目装的是 8.65（TS 5.9 vs 内置 TS 7.1） | 第一阶段**保留** eslint/prettier devDependencies 与 `eslint.config.mjs`；逐条对照 ESLint 结果；不要立刻删依赖 |
| `bun lint` 基线 | 实测 ESLint 与内置 `bun lint` 均报 `1149 problems (182 errors, 967 warnings)`（175 fixable，主要是 prettier） | 先执行 `bun fmt src` 后，再对比 `bun lint --no-script src` 与 `eslint src` 的剩余差异 |
| `bun fmt` | `/tmp` 副本上与 `prettier --write src` 输出完全一致；当前仓库 50 个文件未格式化 | 先独立 commit 统一格式；早期保留 `prettier` 包（eslint 配置仍引用）；后续可另立任务移除 |
| `bun fmt` 范围 | 本次只切后端 `src`；`frontend`/`client-uni` 不在范围内 | 不要改动前端/客户端格式化 |
| `bun.lock` | 1.5 执行 `bun install --lockfile-only --ignore-scripts` 结果无变化（`Checked 872 packages (no changes)`） | Docker `bun install --frozen-lockfile` 保持不变；CI 验证 Docker build |
| `better-sqlite3` + Prisma | 1.5 下原生模块加载/临时 DB 读写正常；`@prisma/client` 可加载；1.5 修复了 better-sqlite3 13 相关 bug | 无需改依赖/override（保持 better-sqlite3 `^13.2.0`） |
| 环境变量加载 | `--env-file=.env` 行为与 1.4.5 一致（仍屏蔽 `.env.local`；shell env 优先于 env-file）；`NODE_ENV=production` 保留 | 不改 `main.ts` / 启动脚本；不要用 `NODE_ENV=development` 作为开关依赖 |
| `worker_threads.resourceLimits` | Bun 1.5 仍忽略（实测 32MB 限制下仍分配 400MB 且退出 0） | 保留 `src/telemetry/worker-pool.service.ts` 的 `limitsEnforced: !isBunRuntime()`、WARN 和 `worker` 默认关闭逻辑；不要误删 |
| `Bun.serve` / `bun build` 破坏性变更 | 官方 1.5 breaking changes 涉及 `Bun.serve` 默认生产/`reusePort`/`bun build` 默认生产/`bun test` 异步断言等；本项目使用 NestJS+Express `app.listen`，不使用 `Bun.serve` / `bun build`，无测试 | 无需适配；不要在本次引入 `Bun.serve` 改造 |
| `process.versions.node` | Bun 1.5 报告 26.12.1（1.4.5 为 26.3.0） | 代码中无 Node 版本分支；启动冒烟确认无依赖库异常 |
| `Intl` / `sv-SE` | 1.5 与 1.4.5 对项目使用的 `sv-SE` 日期格式输出一致（`2026-12-19 11:00:00`） | 无需改 `time.util.ts` / `plugin-overview.service.ts` |
| AOT | 不采用 | 不要在 Dockerfile 加 `bun compile`；不要改启动入口 |
| AOT `bun check --aot` | 实测会有 NestJS 可选包警告（`class-validator`、`class-transformer`、`@nestjs/microservices` 等 `Could not resolve`），仅作记录 | 不纳入本次范围 |

---

## 4. 验证步骤（按顺序执行并记录结果）

> 所有命令在仓库根目录执行；本地 1.5 二进制路径：`B5=/tmp/bun15/bun-linux-x64/bun`（若缺失，见 §1.4/§6）。

1. **版本与环境**
   ```bash
   bun --version                 # 本地默认应仍为 1.4.5（不要 upgrade）
   $B5 --version                 # 1.5.0
   git branch --show-current     # feat/bun-1.5-migration
   ```
2. **格式化检查**
   ```bash
   $B5 fmt --check src           # 0 退出；若失败先执行 $B5 fmt src 并单独 commit
   ```
3. **类型检查**
   ```bash
   $B5 check -p tsconfig.check.json            # 期望 0 errors，约 0.5-1s
   npx tsc --noEmit -p tsconfig.json --incremental false  # 原链路仍通过（约 10s）
   ```
4. **Lint**
   ```bash
   $B5 lint --no-script src      # 记录问题数；应先跑过 bun fmt，剩余问题需与 ESLint 对照
   npx eslint "src/**/*.ts"      # 旧链路基线对照（或 npx eslint ... --format json 统计）
   ```
   - 通过标准：内置 lint 不新增 ESLint 没有的 error；typographical prettier 类错误应为 0（已 fmt）；警告数量与 ESLint 一致或更少。
   - 如需类型感知规则，额外试 `$B5 lint --no-script --type-aware src` 并与 ESLint 对照后决定是否写进脚本。
5. **构建**
   ```bash
   npm run build                 # nest build，必须通过
   npm --prefix frontend run build   # frontend 未改，作为基线确认（耗时较长）
   ```
   - `bun run check` / `bun run lint` / `bun run format:check` 通过 `package.json` 脚本方式再验证一次（确认脚本名冲突已解决）。
6. **临时实例冒烟（禁止用 dev.db / 3000）**
   - 参考做法（之前实测可用）：
     ```bash
     # 1) 新建临时目录与临时 DB，跑迁移
     mkdir -p /tmp/bun15-smoke/logs
     DATABASE_URL=file:/tmp/bun15-smoke/dev.db bun tools/migrate-deploy.mjs

     # 2) 用 1.5 在 3101 端口启动（注意 --env-file=.env 的变量会被 shell env 覆盖）
     TOKEN=$(tr -d '\n' < .admin-token)
     env NODE_ENV=production TZ=Asia/Shanghai PORT=3101 \
       DATABASE_URL=file:/tmp/bun15-smoke/dev.db \
       GAME_DATA_DIR=$PWD/game-data LOG_DIR=/tmp/bun15-smoke/logs \
       ADMIN_API_TOKEN="$TOKEN" ADMIN_TOKEN_FILE=/tmp/bun15-smoke/.admin-token \
       nohup $B5 --env-file=.env src/main.ts > /tmp/bun15-smoke/server.out 2>&1 &
     # 3) 健康检查
     curl -s -H "x-admin-token: $TOKEN" http://127.0.0.1:3101/api/v1/pubg/api/memory
     ```
   - 断言：
     - 返回 `runtime.name="bun"`、`runtime.version="1.5.0"`、`gcAvailable=true`；
     - 日志显示 `DB=sqlite(file:)`、`LOG_DIR=/tmp/...`、`token 来源=env`；
     - 不会写项目 `prisma/dev.db`、`.admin-token`、`logs/`；
     - 冒烟后 `kill` 进程并清理 `/tmp/bun15-smoke` 临时目录。
   - 可选：调用 `tools/healthcheck.mjs`（注意它会读当前配置，沿用临时端口/库；先看其参数/环境变量再运行）。
7. **Docker 构建/运行（需在有 Docker 的机器或 CI）**
   ```bash
   docker build -t pubg-death-note:bun15 .
   # 用临时卷/数据目录启动，确认 /api/v1/pubg/api/memory 的 runtime.version=1.5.0
   ```
   - 本机无 `docker` CLI，无法本地验证，必须在 CI 或目标机完成；重点确认 `oven/bun:1.5.0-slim` 能正常 `apt-get`（基于 Debian slim 而非 Alpine）、`bun install --frozen-lockfile` 与 `bunx prisma generate` 正常、原生 `better-sqlite3` 编译/加载正常、镜像体积无明显异常。
8. **回归项（参考之前冒烟/验收）**
   - 启动日志：`Bun 1.5.0 · GC 可用`、worker 默认关闭、无 `NODE_HEAP_MB` 错误；
   - 不需要跑全量同步；若已在升级前用 1.4.5 留过基准（见 §5），升级后可按同方法复测 10–12 分钟对比吞吐和内存；
   - 管理端核心接口/页面（`/admin`、`/api/v1/pubg/tasks/list`、`/api/v1/pubg/api/memory` 等）200 且 `runtime.version` 正确。

---

## 5. 参考基准（2026-12-21 实测，供对比验收）

> 环境：同一台 2 vCPU（i5-8400T）/ 5.8GiB 内存；Bun 1.4.5 vs 1.5.0 各起一个隔离实例（临时全新 DB + 独立日志/端口 3101/3102，禁用 3 个定时任务，避免 04:00 cron 干扰）；使用同一 `game-data`（7.4GB：4,985 场 match / 4,882 遥测 / 185 天）、同一基线 DB（迁移 15 个 migration + 预置测试玩家 `andySOSOS`/generation/target/词表）；生产模式、`TELEMETRY_WORKERS=0`；触发 `POST /pubg/tasks/sync-local-matches`，同步后自动接力 `pipeline_analyze`；**每版各跑 12 分钟**（按要求 >10 分钟，覆盖峰值；数据未跑完）。原始结果：`/tmp/bun15-bench/out-145`、`/tmp/bun15-bench/out-150`。

| 指标 | Bun 1.4.5 | Bun 1.5.0 | 变化 |
|---|---:|---:|---:|
| 空闲 RSS（3 次采样均值） | 130.1 MB | 129.8 MB | 持平 |
| 本地同步耗时（4,985 场） | 19.5s | 24.8s | 单次 +27%（可能 page cache/IO 噪声，本地同步本身仅 ~20s） |
| 同步期间 RSS 平均 / 峰值 | 190.0 / 206.2 MB | 181.8 / 209.1 MB | 基本持平 |
| **12 分钟解析完成** | **1,905 / 4,183（45.5%）** | **2,370 / 4,183（56.7%）** | **+24.4%** |
| **解析吞吐** | **2.65 场/秒** | **3.29 场/秒** | **+24.1%** |
| 完成 1,000 场所需 | 364.2s | 288.8s | 快 20.7% |
| 进程 RSS 平均 | 448.4 MB | 366.3 MB | **-18.3%** |
| 进程 RSS P95 | 549.4 MB | 449.3 MB | **-18.2%** |
| 进程 RSS 采样峰值 | 804.1 MB（344s） | 636.5 MB（275s） | **-20.8%** |
| VmHWM 高水位 | 865.4 MB | 636.5 MB | **-26.4%** |
| API 采样 RSS 平均 / 峰值 | 429.9 / 677.6 MB | 349.4 / 558.6 MB | -18.7% / -17.6% |
| 12 分钟末 RSS（proc） | 438.4 MB | 397.7 MB | -9.3% |

两版均新入库 `Match 4,985`、`UserMatch 4,183`；12 分钟时 pipeline 均仍为 `running`；两版峰值均出现在解析后约 4.6–5.7 分钟，12 分钟窗口已覆盖峰值并观察回落。

**基准复测注意**（若升级后需要复测）：
- 严禁用 `prisma/dev.db` 或生产 3000 服务；必须重建临时 DB（`DATABASE_URL=file:/tmp/...`）、独立 `LOG_DIR`/`PORT`，并确保 `scheduled_task_configs` 的 3 条记录 `enabled=0`（否则 `onModuleInit` 会注册 `daily_incremental`/`clan_refresh` 等 cron 在整点触发）；
- 预置测试玩家可直接从当前 `prisma/dev.db` 只读复制 `clans`/`users`/`death_note_generations`（`is_generated=1`）/`sniper_targets`（`state_blob=null, processed_matches=0`）与 `game_glossary`；不要走 `death-note/:nickname/init`（会请求外部 PUBG API）；
- 不要用 `/dev/shm` 放 DB（会算进 RAM 污染内存测量）；本机磁盘余量紧（约 1.3G），单次跑完要立刻删除临时 DB/WAL 再跑下一轮；
- 顺序执行未清 page cache、单次采样，注意结论置信度；本机无 Docker，基准为主机直跑。

---

## 6. 回滚方案

- 本方案不涉及数据库结构、不涉及 `bun.lock` 变更、不涉及前端产物；
- 回滚只需：
  1. Dockerfile 三个 `FROM` 改回 `oven/bun:1.4.5-slim`（及注释）；
  2. 如需恢复旧脚本：`lint`/`format` 改回 ESLint/Prettier（或保留 `lint:eslint`）；移除 `tsconfig.check.json`（可选保留不影响运行）；
  3. 代码层面 `task.decorator.ts` 的 `this` 类型标注可保留（兼容 TS 5.x），无需回退；
  4. 依赖不用重装，`bun.lock` 不变。
- 运行回滚后启动/健康检查与旧版一致。

---

## 7. 完成标准（Definition of Done）

- [ ] 分支 `feat/bun-1.5-migration` 上提交：1 个纯格式化 commit + 1 个迁移 commit（或等价拆分）；未触碰生产 DB/服务；未提交无关的未跟踪文档。
- [ ] `Dockerfile` 三个 Bun stage 为 `1.5.0-slim`，前端/客户端仍为 `node:24-slim`；本地镜像/CI 构建通过（无 Docker 本机则 CI 通过，并在交付说明里注明）。
- [ ] `package.json`：`engines.bun >= 1.5.0`；`check`/`lint`/`format` 命令均由 Bun 执行；`lint:eslint` 保留用于对照。
- [ ] `tsconfig.check.json` 存在，`bun check -p tsconfig.check.json` 0 errors；原 `tsc --noEmit` 仍通过；`npm run build` 通过。
- [ ] `bun fmt --check src` 0 退出；`bun lint --no-script src` 相对 ESLint 无新增 error（prettier 类错误为 0）。
- [ ] 临时库 + 3101 端口冒烟通过：`/pubg/api/memory` 返回 `runtime.version=1.5.0`、`gcAvailable=true`；`worker_threads` 兼容逻辑保留（`limitsEnforced=false` 语义不变）；`--env-file=.env` 仍屏蔽 `.env.local`（如需可写临时 `.env.local` 验证）。
- [ ] `docker/entrypoint.sh` 注释与 `docs/bun-migration-summary.md` 新增升级记录完成；历史文档未被改写。
- [ ] 未采用 AOT/`bun compile`；未改 `frontend`/`client-uni`、`bun.lock`、`tsconfig.json`。
- [ ] 基准参考已记录（或升级后复测结果）；回滚步骤可执行。

---

## 8. 快速命令清单（复制用）

```bash
# 准备（先切分支；不要动 3000 / dev.db）
git checkout dev && git pull --ff-only
git checkout -b feat/bun-1.5-migration

# 本地 1.5 二进制（已存在可跳过；不存在则下载）
# /tmp/bun15/bun-linux-x64/bun --version   # 应为 1.5.0
# 若缺失：
# mkdir -p /tmp/bun15 && cd /tmp/bun15 && \
#   curl -fsSL -o bun.zip https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/bun-linux-x64.zip && \
#   python3 -c "import zipfile; zipfile.ZipFile('bun.zip').extractall('.')" && chmod +x bun-linux-x64/bun

# 编辑后验证
B5=/tmp/bun15/bun-linux-x64/bun
$B5 fmt src                                  # 一次性基线格式化（单独 commit）
$B5 fmt --check src
$B5 check -p tsconfig.check.json --timing
npx tsc --noEmit -p tsconfig.json --incremental false
$B5 lint --no-script src
npx eslint "src/**/*.ts"
npm run build
npm run check && npm run lint && npm run format:check

# 冒烟（临时库 / 3101；详见 §4.6）
DATABASE_URL=file:/tmp/bun15-smoke/dev.db bun tools/migrate-deploy.mjs
# ... 启动临时实例并 curl /api/v1/pubg/api/memory 验证 runtime.version=1.5.0
# 结束后 kill 进程、rm -rf /tmp/bun15-smoke
```
