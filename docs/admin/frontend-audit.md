# 管理端前端代码审计报告（Vue 3 / Vite SPA）

> 日期：2026-12-19  
> 审计规则：`docs/frontend-audit-rules.md` **v1.0.0**（本报告所有级别/编号均引用该规则集）  
> 范围：管理端前端 `frontend/`（`frontend/src` 61 个 TS/Vue 源文件，15,142 行）；不含客户端、后端业务实现。  
> 性质：只读代码审计，**未修改业务代码**；未运行会改写 `public/` 的 `npm run build`。

---

## 0. 结论摘要

管理端整体可维护性中等偏上：34/34 SFC 使用 `<script setup lang="ts">`，33 个组件带 scoped 样式（`App.vue` 无样式块），props/emits 类型化，路由懒加载 + 404，已有 URL 筛选同步、请求序号工具 `useAsyncData`、全局任务轮询与 toast/confirm 基础设施；`vue-tsc --noEmit` **通过**。

但存在需要排期处理的 P1/P2 问题：

1. **`useQueryFilters` 的 debounce/路由同步定时器没有卸载清理**：离开页面后旧定时器仍可能用旧筛选条件调用 `router.replace`，污染新页面的 URL query（FE-ROUTE-04 / FE-LIFE-01）。
2. **`useAdminStore.loadTasks` / `loadDeathNoteRecords` 没有请求序号保护**：任务列表快速切页/筛选，或 5 秒轮询与新请求重叠时，旧响应可覆盖新列表；`loading` 提前结束（FE-ASYNC-01）。
3. **任务中心 `finals` Map 永不清理**：每个已完成任务对象永久留在内存（`recentlyFinished` 只保留 5 条且会 TTL 清理，`finals` 没有），管理端长时间运行会持续增长（FE-LIFE-01 / FE-PERF-01）。
4. **无 Token 时 `AdminLayout` 仍启动任务轮询**：`tasks.start()` 在空 Token 下请求 `/tasks/active`，401 被吞进 `tasks.lastError`，但模板没有任何地方展示该字段；会静默重复 401；同时所有受保护子页面在无 Token 时也会渲染并发起请求（FE-ROUTE-01 / FE-SEC-01）。
5. **管理端请求层没有超时/取消**：`api/admin.ts` 的 `apiFetch` 直接 `fetch`，无 `AbortController`/超时；慢请求会让页面 `loading` 永久挂着；`api/admin.ts` 已膨胀到 **1,387 行 / 62 个导出函数**（FE-ASYNC-03 / FE-ARCH-04 / FE-STRUCT-03）。
6. **大型页面/单个 API 模块集中**：`admin.ts` 1387、`TaskListView` 1062、`ScheduledTaskView` 1028、`PlayerDetailView` 946、`DataSyncView` 839、`DeathNoteManageView` 736 行；结构成本高（FE-STRUCT-03）。
7. **弹层缺焦点恢复/焦点陷阱**：`AdDrawer`/`AdConfirm` 有 Esc + 打开聚焦，但关闭后不把焦点还给触发按钮，也没有 trap（FE-A11Y-02 / FE-LIFE-03）。

---

## 1. 规模与规范统计

### 1.1 总览

| 指标 | 数值 |
|---|---:|
| TS/Vue 源文件 | **61**（34 `.vue` + 27 `.ts`） |
| 总行数 | **15,142** |
| 平均 / 最大 | 248.2 / **1,387**（`api/admin.ts`） |
| `.vue` | 34 |
| `<script setup lang="ts">` | **34/34** |
| `<style scoped>` | **33/34**（`App.vue` 无样式块，合理） |
| 使用 props / emits 的组件 | 14 / 6；**0** 个运行时 `defineProps({...})` |
| `defineStore` | 4（`admin`、`i18n`、`tasks`、`terms`） |
| 函数定义（`function`） | 252 |
| `interface/type` | 69 |
| `class` | 1 |
| `ref` / `shallowRef` / `reactive` | 88 / 0 / 4 |
| `: any` / `as any` | 9 / 9 |
| `api/admin.ts` 导出函数 | **62** |
| 测试/lint 配置 | **无**（无 ESLint/Prettier/单测文件） |

### 1.2 文件规模 Top

| 行数 | 文件 | 主要问题 |
|---:|---|---|
| 1,387 | `frontend/src/api/admin.ts` | 单文件覆盖任务/词表/插件/API Key/玩家/定时/日志等全部域，62 个导出函数 |
| 1,062 | `frontend/src/views/admin/TaskListView.vue` | 列表、筛选、子任务展开、轮询、映射逻辑集中 |
| 1,028 | `frontend/src/views/admin/ScheduledTaskView.vue` | 表单、配置列表、编辑、轮询、插件信息集中 |
| 946 | `frontend/src/views/admin/PlayerDetailView.vue` | 详情、筛选、分页、流水线、分享/管道操作集中 |
| 839 | `frontend/src/views/admin/DataSyncView.vue` | 本地同步、导入、详情、操作全部集中 |
| 736 | `frontend/src/views/admin/DeathNoteManageView.vue` | 玩家管理/插件阶段/批量操作集中 |
| 649 | `frontend/src/i18n/zh-CN.ts` | 词典数据，代码规范可豁免 |
| 561 | `frontend/src/views/admin/ApiMonitorView.vue` | API Key/统计/请求列表、轮询 |
| 517 | `frontend/src/views/admin/PluginsView.vue` | 插件开关/概览 |
| 469 | `frontend/src/views/admin/RosterView.vue` | 名册查询/分页/轮询 |

**结构成本提示**：3 个 >800 行 View + 1 个 >1,300 行 API 模块，超过规则 `FE-STRUCT-03` 的“>800 行应拆分”阈值；建议按域拆 `api/admin.ts`，把 View 内的数据加载/轮询/表单抽成 composable 与子组件。

### 1.3 目录与命名

```text
frontend/src/
├── api/                    9 files   （admin.ts 1387 行最大）
├── stores/                 4 files   （admin / i18n / tasks / terms）
├── composables/            6 files   （useAsyncData / useQueryFilters / useTaskPolling / useFormat / useConfirm / useAdminToast）
├── router/                 1 file
├── views/admin/           13 files   （AdminLayout + 12 个 *View.vue）
├── views/                  1 file    （NotFoundView.vue）
├── components/admin/       3 files   （AdPluginOverview、AdRuntimeSettings、ClanTab）
├── components/admin/ui/   16 files   （Ad* 基础组件）
├── i18n/                   4 files
├── styles/                 3 files
├── utils/                  2 files
└── root                   2 files   （App.vue、main.ts）
```

| 类别 | 规范检查 |
|---|---|
| 页面文件 | 12 个 `*View.vue` + `AdminLayout.vue` | 命名统一；`NotFoundView.vue` 放 `views/` 根合理 |
| UI 组件 | 16 个 `components/admin/ui/Ad*.vue` | 全部 `Ad` 前缀，合格 |
| 业务组件 | `AdPluginOverview` / `AdRuntimeSettings` / `ClanTab` | **`ClanTab.vue` 无 `Ad` 前缀**（FE-STRUCT-02 例外待统一） |
| API 文件 | 9 个 `.ts` | kebab-case 合格；`admin.ts` 职责过宽 |
| Store | setup store；`admin/i18n/tasks/terms` | 命名合格；admin 任务状态与全局 `tasks` store 有部分重叠职责 |
| Composable | `useXxx.ts` | 6/6 合格 |

---

## 2. 验证结果

| 检查 | 结果 |
|---|---|
| `cd frontend && npx vue-tsc --noEmit -p tsconfig.json` | **通过（exit 0）** |
| `npm run build` / `vite build` | 未执行（会 `rm -rf ../public/assets ../public/index.html` 并改写 `public/`，本次只读审计不触碰；建议 CI 里执行） |
| ESLint / Prettier | 未配置（FE-TEST-02 缺口） |
| 单元/组件测试 | 无测试文件（FE-TEST-03 缺口） |

---

## 3. 发现（规则 ID → 级别 → 证据）

### A1【P1/P2｜FE-ROUTE-04 / FE-LIFE-01】`useQueryFilters` 定时器卸载不清理，离页后可能改写新路由 URL

**证据：**

- `frontend/src/composables/useQueryFilters.ts:48-50` 定义 `writing`、`timer`；
- `:51-77` 的 `watch(state, ...)` 用 `setTimeout(..., 200)`（`WRITE_DEBOUNCE_MS = 200`）写 `router.replace`；
- `:80-96` 监听 `route.query` 并 `setTimeout(..., 0)` 重建 `writing`；
- 文件只有 `import { reactive, watch } from 'vue'`，**没有 `onUnmounted`/`onBeforeUnmount`** 清理 `timer` 和 `setTimeout`。
- `useQueryFilters` 被 `TaskListView`、`DeathNoteManageView`、`LogViewerView`、`PlayerDetailView`、`RosterView` 使用。

**影响：** 用户在搜索框输入后 200ms 内离开页面，回调仍在旧页面闭包里执行；`:73` 取当前 `route.path` 会写到**新页面**的 URL 上（例如把 `?search=xxx` 拼到另一页），造成 URL 污染/刷新异常。

**建议：** `onBeforeUnmount` 清 `timer` 与 reset timer；写入前校验 `router.currentRoute.value.path` 仍等于发起时路径；不要用旧闭包写新路由。

**验收：** 输入后立即切页，URL query 不被污染；卸载后无 pending timer（可用 fake timers 单测）。

---

### A2【P2｜FE-ASYNC-01 / FE-ASYNC-05】任务列表加载无请求序号保护，筛选/翻页/5 秒轮询可能互相覆盖

**证据：**

- `frontend/src/stores/admin.ts:18-41` 的 `loadTasks()` 只有单布尔 `loading`，直接 `tasks.value = data.items`、`taskTotal.value = data.total`，无请求序号/取消；
- `frontend/src/views/admin/TaskListView.vue:388-394` 的 `reload()` 直接 `return store.loadTasks(...)`；
- `:421-432` `setStatus`/`setType` 调用 `void reload(1, ...)`；
- `:713-729` `hasRunning` 为真时每 5 秒 `setInterval(() => { void reload(store.taskPage); loadScheduler(); }, 5000)`，没有 in-flight guard；
- `stores/admin.ts:43-52` 的 `loadDeathNoteRecords()` 同样没有请求序号，甚至没有 `loading`/`error` 重置。

**影响：** 快速切换状态/类型/页码或后端响应 >5s 时，先发后到的旧响应会覆盖新筛选结果；`loading=false` 提前结束；用户看到与页签不符的列表。

**建议：** `loadTasks` 采用 `useAsyncData` 的 `seq` 模式（或在 store 内维护 requestId）；轮询只在 `!loading` 且当前页/筛选仍匹配时发；`loadDeathNoteRecords` 做同样处理。

**验收：** 并发/慢响应 mock 测试：先发请求晚返回不覆盖；interval 不重叠。

---

### A3【P2｜FE-ASYNC-05】部分轮询页没有 in-flight 去重/撤销保护

**证据：**

- `frontend/src/views/admin/ApiMonitorView.vue:291-336` 的 `loadKeys` / `loadStats` / `loadRequests` 各自独立 async，无 in-flight 标记；`:359-369` 每 5 秒 `setInterval` 直接调用；
- `frontend/src/views/admin/ScheduledTaskView.vue:775` 使用 `setTimeout(load, 1500)`，**:791-792 只清 `setInterval`，没清这个 timeout**；配置运行中每 5 秒 `load()` 也无 in-flight 保护（`:782-790`）；
- `frontend/src/views/admin/AdminLayout.vue:94-98` `saveToken` 的 1600ms `setTimeout` 无卸载清理。

**建议：** 轮询用 `inFlight`/序号；定时器统一存句柄并在 `onUnmounted` 清；`ScheduledTaskView` 的延时刷新改为可取消。

---

### A4【P2｜FE-LIFE-01 / FE-PERF-01】任务中心 `finals` Map 只增不减

**证据：**

- `frontend/src/stores/tasks.ts:47`：`const finals = reactive(new Map<string, Task>())`；
- `:77-96`：`settle()` 里 `finals.set(id, final)`；
- `:129-131` 只清理 `recentlyFinished`（60s TTL、最多 5 条），**没有清理 `finals`**；
- `:168-175` `awaitTask` 直接查 `finals`。

**影响：** 每个进入终态的任务对象永久占用内存；管理端长时间运行（多页面/多任务）会持续增长；虽然单任务对象不大，但这是明确的无界 Map。

**建议：** `finals` 加 TTL（如页面回调后/60s 删除）或 LRU 上限（如 100）；若需长期查看终态，改从列表/接口取，不要用永远增长的 Map。

---

### A5【P2｜FE-ROUTE-01 / FE-SEC-01 / FE-LIFE-02】无 Token 也启动受保护视图与任务轮询，401 被静默吞掉

**证据：**

- `frontend/src/router/index.ts:1-124` 没有 `beforeEach`/路由 `meta.requiresAuth`；所有 `/admin/*` 路由直接可进入；
- `frontend/src/views/admin/AdminLayout.vue:103-110` `onMounted` 无论是否有 Token 都调用 `tasks.start()`；`:174-179` 无 Token 时只显示横幅，仍然渲染 `<router-view />`；
- `frontend/src/stores/tasks.ts:98-137` `poll()` 用 `fetchActiveTasks()`，401 时把错误写入 `lastError`（`:133`）；
- 全仓搜索 `tasks.lastError` 只有 store 内定义/赋值，**没有模板展示**；
- Token 存在 `localStorage`（`frontend/src/api/admin.ts:14-23`），无 401 时清除机制。

**影响：**

- 首次打开/无 Token 时，`/tasks/active` 每 15s 静默 401，各子页也会并发请求；用户只看到“未配置 Token”提示，但无法知道轮询也在失败；
- 受保护页面的结构/文案在无鉴权时仍可见（后端不会返回数据，不构成数据泄露）；
- localStorage Token 对 XSS 暴露面大（内部后台可接受，但建议至少明确 401 处理与清理）。

**建议：** `router.beforeEach` 检查 Token 或 AdminLayout 在无 Token 时不挂载子视图/不启动轮询；`tasks.lastError` 在活动条或连接状态中展示；401 清 Token 并提示重新输入；可评估 `sessionStorage`/内存存储 + CSP。

---

### A6【P2｜FE-ASYNC-03】管理端请求层无超时/取消，`admin.ts` 职责过宽

**证据：**

- `frontend/src/api/http.ts:41-49` 的 `apiFetch` 只是给 `fetch` 加 `X-Timezone`，没有 `AbortController`/超时；
- `frontend/src/api/admin.ts:47-84` 的本地 `apiFetch` 直接 `await baseFetch(...)`，同样没有 timeout/abort；401/非 2xx 才抛错，网络挂起时 Promise 永不 settle；
- `frontend/src/api/admin.ts` 共 **1,387 行 / 62 个导出函数**（任务/词表/插件/API Key/玩家/定时/日志等全在一个文件）。

**影响：** 后端或网络异常时页面 `loading` 永远不结束，用户无法重试/离开；单个 1.3k 行 API 文件让评审、拆分、按域类型检查成本高。

**建议：** `admin` 请求层加 `timeoutMs` + `AbortController`（如 15s/30s，长任务创建接口可单独设）；把 `api/admin.ts` 按域拆为 `api/tasks.ts`、`api/players.ts`、`api/plugins.ts`、`api/scheduled.ts`、`api/api-monitor.ts` 等，并共享 `api/http.ts`。

---

### A7【P2/P3｜FE-ARCH-02 / FE-STRUCT-03】跨端重复实现已出现漂移，且大文件集中

- **重复实现风险**：
  - 管理端 `frontend/src/api/identity.ts`（150 行）、`api/name-batch.ts`（97 行）、`api/errors.ts`、`api/http.ts`、`composables/useFormat.ts` 与 `client-core` 对应模块为平行实现；
  - 当前 `frontend/src/api/identity.ts:76-77` 与 `client-core/src/api/identity.ts:95` 的缓存 key 都包含 shard（说明客户端审计 C3 在 `dev` 分支已有修复），但两份实现仍需分别维护，后续很容易再次漂移；
  - 建议把身份/名称/HTTP 基础约定抽到共享包，或至少用契约测试锁住两个端的语义。
- **大文件集中**：`api/admin.ts` 1387、`TaskListView.vue` 1062、`ScheduledTaskView.vue` 1028、`PlayerDetailView.vue` 946、`DataSyncView.vue` 839、`DeathNoteManageView.vue` 736 行（规则 `FE-STRUCT-03`：>800 应拆分）。

**建议：** 把身份/名称/HTTP 基础约定抽到共享包（或至少契约测试/生成），管理端和客户端共用语义；按域拆 API 与视图，表单/轮询/列表逻辑抽 composable。

---

### A8【P3｜FE-STRUCT-02 / FE-STRUCT-04 / FE-STRUCT-05】结构与类型规范的小项

| 项 | 证据 | 建议 |
|---|---|---|
| 组件前缀例外 | `frontend/src/components/admin/ClanTab.vue` 无 `Ad` 前缀；其余 18 个业务/UI 组件均 `Ad*` | 重命名为 `AdClanTab.vue` 或登记豁免 |
| 目录归属 | `AdPluginOverview.vue`、`AdRuntimeSettings.vue` 在 `components/admin/` 而基础组件在 `ui/`；`ClanTab.vue` 同目录 | 在 `docs/admin/frontend.md` 明确 `ui/` vs 业务组件规则 |
| 类型与 any | 69 个 interface/type；`: any` 9 处、`as any` 9 处 | 新代码优先 `unknown` + 类型守卫；`api/admin.ts` 拆分后按域定义 DTO |
| 注释/样式 | `App.vue` 无 scoped 样式（全局预期）；其余 33 个都 scoped | 保持；全局 CSS 选择器继续限定作用域 |

---

### A9【P3｜FE-I18N-01 / FE-I18N-02】管理端目前仅 zh-CN，但部分 UI 绕过 `t()`；弹层焦点恢复缺失

- 管理端 `frontend/src/i18n/index.ts:20-26` 只有 `zh-CN`；`AdminLayout.vue:45-83` 的导航/分组/连接状态（`主流程`、`已连接`、`未连接`）和 `useConfirm.ts:45-46` 的默认确定/取消均为硬编码中文；若未来加语言会漏翻（当前单语言可接受，但应与 `t()` 统一）。
- `AdDrawer.vue:1-12,57-70` / `AdConfirm.vue:11-12,77` 有 Esc 和打开时聚焦 panel，但没有关闭后把焦点还给触发元素、也没有焦点陷阱；键盘用户关闭后可能迷失焦点（FE-A11Y-02 / FE-LIFE-03）。
- `useAdminToast.ts:44` 的 `setTimeout(() => dismiss(id))` 未在手动 `dismiss` 时清理（到期后空跑一次，低风险）。

---

### A10【P2/P3｜FE-TEST-01/02/03】无 lint、无单测、关键逻辑无回归保护

- `frontend/package.json` scripts 只有 `dev/prebuild/build/build:no-check/preview`，无 `test`/`lint`；
- 无 ESLint/Prettier 配置、无 `.spec`/`.test` 文件；
- 本次实际执行 `vue-tsc --noEmit -p tsconfig.json` 通过，但轮询、URL filter、`tasks.finals`、Token 无 token 等行为没有自动化测试。

**建议：** 增加 ESLint（含 `vue`/`@typescript-eslint`、`vue-hooks` 规则）与 Vitest + `@vue/test-utils`；至少覆盖 `useQueryFilters`、`useAsyncData`、`tasks` store（poll/finals/TTL）、`AdConfirm/AdDrawer`。

---

## 4. 做得好的部分

1. **组件契约统一**：34/34 `<script setup lang="ts">`，33 个 scoped 样式，14 个 props 组件全部类型化、无运行时代 `defineProps({})`，6 个 emits 类型化。
2. **请求序号骨架**：`useAsyncData.ts:43-53` 有明确的 `seq` 竞争保护，被 5 个核心页面复用（但未覆盖所有页面，见 A2/A3）。
3. **URL 状态设计方向正确**：`useQueryFilters` 将筛选/分页同步到 URL，保留默认值不写、保留非筛选参数、replace 不堆历史（仅缺卸载清理，见 A1）。
4. **全局任务中心**：任务轮询集中到 `stores/tasks.ts`，有 active/idle 4s/15s、可见性暂停、终态通知、`AdminLayout` unmount `stop()`；比每页各自 `setInterval` 大幅改善（仍需处理 `finals` 清理与无 Token 启动）。
5. **部分页面已有良好清理**：`TaskListView.vue:765-766`、`ApiMonitorView.vue:368-369`、`ScheduledTaskView.vue:791-792` 均清理 interval；`ClanTab` 有请求 token 防旧响应。
6. **路由**：全部懒加载 + `/:pathMatch(.*)*` 404；`PlayerDetailView.vue:740-754` 对 `route.params.nickname` 与筛选 query 有 watch 重新加载（避免“同路由参数变化不刷新”的经典问题）。
7. **安全基础**：管理端 API 统一 `x-admin-token` 头、401/非 2xx 抛 `ApiError`；无 `v-html`（本次扫描未发现）；确认框对并发调用会 resolve `false` 避免悬挂（`useConfirm.ts:53-56`）。
8. **类型检查通过**：`npx vue-tsc --noEmit -p tsconfig.json` exit 0。

---

## 5. 建议修复顺序

| 优先级 | 项 | 规则 | 验收 |
|---|---|---|---|
| 1 | `useQueryFilters` 卸载清理 + 写前路径校验 | FE-ROUTE-04 / FE-LIFE-01 | 输入后立即切页 URL 不被污染；单测 fake timers |
| 2 | `admin` store 加载加请求序号；轮询去重 | FE-ASYNC-01/05 | 慢响应/并发切换旧数据不覆盖；interval 不重叠 |
| 3 | `tasks.finals` 加 TTL/上限；无 Token 不启动轮询并显示 `lastError`/401 提示 | FE-LIFE-01 / FE-ROUTE-01 | 长会话 Map 有界；无 Token 无重复静默 401 |
| 4 | `api/admin.ts` 超时/取消 + 拆分；共享 identity/http 语义 | FE-ASYNC-03 / FE-ARCH-02 / FE-STRUCT-03 | 请求超时能结束 loading；模块按域拆分；交叉契约测试 |
| 5 | 大 View 拆分；弹层焦点恢复；lint/单测 | FE-STRUCT-03 / FE-A11Y-02 / FE-TEST | 文件可维护；键盘焦点回触发元素；CI 有 lint/test |

---

## 6. 复跑与豁免

```bash
cd /home/twist/items/pubg-death-note-backend

# 管理端类型检查（本次已通过）
cd frontend && npx vue-tsc --noEmit -p tsconfig.json

# 若允许改写 public/ 或先切到临时输出目录，再跑完整构建
# cd frontend && npm run build
```

**豁免/待确认：**

- `App.vue` 无 scoped 样式、`zh-CN.ts` 649 行为词典数据：属合理例外，不按 FE-STRUCT-03 扣分；
- 管理端当前仅 `zh-CN` 单语言：硬编码中文暂不判为功能缺陷，列为未来 i18n 技术债（A9）；
- 管理端 `ClanTab.vue` 无 `Ad` 前缀：建议改名或登记为正式例外；
- `ClanTab.vue` 有请求 token（良好）；如后续继续保留单独请求逻辑，建议迁移到共享 request composable。

---

**审计结论：** 管理端当前可类型检查通过、核心交互设计较完整；**优先修复 A1（URL filter 定时器）、A2（任务列表请求竞态）、A3（轮询重叠/定时器）、A4（`finals` 无界 Map）、A5（无 Token 轮询/401 静默）**，再按 A6→A10 清理 API 单体、共享化与测试缺口。
