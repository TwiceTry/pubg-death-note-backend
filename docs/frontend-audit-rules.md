# 前端代码审计规则集

> 版本：**1.0.0**（2026-12-19）  
> 适用范围：本仓库管理端 `frontend/`、客户端 `client-core/` + `client-uni/`（以及未来新增前端子项目）。  
> 目的：让不同审计者用同一套可复现的规则、级别、证据和验收口径，避免靠个人风格/审美判案；规则本身可持续维护。  
> 维护：前端负责人；每次审计报告必须标注使用的规则版本（如 `rules v1.0.0`）。

---

## 1. 审计原则

1. **以用户影响和可复现证据定级**，不以“我觉得不好看/我会这样写”定级；纯风格问题最多 P3，除非违反已登记的项目约定。
2. **只读审计**：默认不改业务代码；修复另开任务/提交，修复后按原规则复跑验收。
3. **每个发现必须带**：规则 ID、级别、文件绝对/相对路径 + 行号、证据/复现方式、影响、建议验收标准。
4. **区分事实与建议**：动态验证/构建失败/类型错误是事实；命名、拆分、优化是建议，必须标为建议。
5. **禁止重复报旧问题**：先看已有审计报告与修复提交；已修复项只在“回归检查”里验证，不重复当新发现。
6. **豁免必须登记**：合理的平台限制、历史资产例外，登记在“项目约定/豁免”中并写到期复核时间；无登记例外按规则判。

---

## 2. 严重级别

| 级别 | 定义 | 处理要求 |
|---|---|---|
| **P0 阻断** | 数据丢失/越权/密钥泄露/构建不可用/生产不可启动 | 立即停止发布并修复 |
| **P1 高** | 用户可见的正确性错误、状态串号、鉴权/路由失效、可稳定复现的崩溃或数据污染 | 发布前修复，或书面豁免 |
| **P2 中** | 竞态/泄漏/性能/可访问性/关键测试缺口，可能造成慢性问题或维护风险 | 排期修复，通常一个迭代内 |
| **P3 低** | 命名/目录/注释/非阻塞优化/规范漂移 | 进入 backlog，可批量整理 |

**质量门槛建议**：合并/发布前 P0=0、P1=0（或签字豁免）；P2 有负责人和期限；P3 可登记为技术债。

---

## 3. 规则清单

### 3.1 架构与边界

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-ARCH-01 | P2 | 分层单向依赖：页面→composable/store→api→platform/transport；core 不反向依赖具体端壳 | 静态 import 图；core 无 `uni`/`window`/具体页面依赖 |
| FE-ARCH-02 | P2 | 不复制会漂移的业务层：跨端重复的 API/身份/缓存逻辑需共享包、生成或契约测试，不能无声明复制 | 对比同名/相似模块（如 admin/client 的 identity、name-batch）；有差异必须说明 |
| FE-ARCH-03 | P3 | 公共导出面明确：barrel/子路径二者择一并文档化；无引用的文件/模块应删除或标注 | `index.ts` 导出清单 vs 实际引用；搜索死引用 |
| FE-ARCH-04 | P2 | 一个模块一个职责；不把网关、缓存、表单、展示、类型全部堆在单文件 | 模块导出职责清点；超大 API/工具文件拆分 |

### 3.2 目录、文件名与文件规模

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-STRUCT-01 | P3 | 目录归属固定：组件/页面/composable/store/api/utils/平台适配各归其位；composable 命名 `useXxx` 放 `composables/` | 目录清单；`useXxx` 不在别处 |
| FE-STRUCT-02 | P3 | 文件名约定：Vue 组件 PascalCase（管理端 `Ad*`、客户端 `Mp*`）；页面按 `<域>/<页面>.vue`；TS 文件 kebab-case；locale 文件按 BCP47；脚本扩展名统一 | 文件名脚本扫描 + 既有例外表 |
| FE-STRUCT-03 | P2/P3 | 文件规模：>300 行提示、>500 行需有拆分计划、>800 行应拆分（locale/生成文件/纯数据除外） | `wc -l`；列出每文件行数；拆分项进入计划 |
| FE-STRUCT-04 | P3 | 定义风格：Vue 统一 `<script setup lang="ts">`；props/emits 类型化；`type/interface` PascalCase、函数/事件 camelCase/kebab-case、常量 UPPER_SNAKE_CASE；无运行时 props 混用 | SFC 词法扫描；命名正则；人工复核事件绑定 |
| FE-STRUCT-05 | P2 | 类型纪律：公共类型归宿明确（types.ts/按 API 模块）、无重名类型、新增 `any` 必须有理由（优先 `unknown` + 类型守卫） | 类型定义扫描；`:\s*any`/`as any` 统计；typecheck |
| FE-STRUCT-06 | P3 | 生成物/本地化数据与源码区分：生成文件带注释/脚本可重建；不进 `src` 的死代码/临时生成物 | git 跟踪清单；生成脚本与产物对照 |

### 3.3 Vue 组件与响应式/状态

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-SFC-01 | P2 | Props 单向、事件向上；类型化 `defineProps`/`defineEmits`，组件内部不直接改 props | SFC 检查；`defineProps`/`emit` 声明与父级监听对照 |
| FE-SFC-02 | P2 | 列表使用稳定 key（业务 id），不得用数组下标承载有本地状态的子组件 | 搜索 `v-for` + `:key`，逐一核对子组件是否有本地状态 |
| FE-SFC-03 | P2 | 不使用不受控 `v-html`；必须用时内容可信且经净化 | 搜索 `v-html`；确认来源/净化 |
| FE-SFC-04 | P3 | 样式 scoped（仅全局入口/主题文件例外）；全局样式不越界影响另一端 | 搜索 `<style scoped>`；检查全局 CSS 选择器作用域 |
| FE-STATE-01 | P1 | 状态归属清晰：玩家/会话/页面局部状态不能跨上下文残留；切换上下文必须清空/重建 | store reset 逻辑；切换用户/路由/筛选测试；state 字段逐项核对 |
| FE-STATE-02 | P2 | Pinia setup store 解构需 `storeToRefs`；不直接解构丢失响应式；store 方法用 action/暴露 | 搜索解构/赋值；Pinia 约定复核 |
| FE-STATE-03 | P2 | 可分享筛选/分页进入 URL query；URL 反向同步不产生循环；默认值不污染 URL | `useQueryFilters` 类实现和页面调用；前进后退测试 |
| FE-REACT-01 | P3 | 选择合适响应式原语：原始值/不可变大对象优先 `shallowRef`（或明确团队统一使用 `ref` 并在规范中登记）；避免无必要深响应大对象 | `ref`/`shallowRef`/`reactive` 统计；review |

### 3.4 路由

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-ROUTE-01 | P1/P2 | 受保护页面有明确鉴权入口（路由守卫/登录门禁）；无 token 不应静默渲染受保护视图并反复触发 401 | router beforeEach/meta；无 token 启动测试；网络面板 |
| FE-ROUTE-02 | P1 | 同一路由组件在 params/query 变化时会重新取数或更新状态，不能显示旧实体 | `watch(route.params/query)`；浏览器前进后退/直接改 URL 测试 |
| FE-ROUTE-03 | P2 | 路由懒加载 + 404 兜底；重定向路径存在且不形成环 | router 配置检查；访问不存在路径测试 |
| FE-ROUTE-04 | P2 | URL query 写入/清理的 debounce 定时器卸载时清掉；组件销毁后不修改路由 | `setTimeout`/`onUnmounted` 对照；离页后观察 URL |

### 3.5 异步、请求与错误

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-ASYNC-01 | P1/P2 | 同一数据的并发加载有请求序号/AbortController/当前 key 校验；旧响应不覆盖新状态，旧请求不提前关 loading | 检查 load/reload/轮询实现；慢网/快速切换复现 |
| FE-ASYNC-02 | P2 | 每个异步视图都有 loading/error/empty 三态；失败可重试，不静默吞错 | 逐页 review；接口失败注入 |
| FE-ASYNC-03 | P2 | 请求层统一处理超时/取消/错误/401；错误有用户可读提示，不能永久挂 loading | `api/http`、`api/admin`、`client.ts`；network offline 测试 |
| FE-ASYNC-04 | P2 | 路径参数/query 必须 `encodeURIComponent`；响应信封解包一致；未知字段类型安全 | 搜索模板字符串路径；API 契约检查 |
| FE-ASYNC-05 | P2 | 轮询/刷新有 in-flight 去重、可见性暂停、退避；隐藏页不空转 | 检查 setInterval/setTimeout/visibilitychange；性能面板 |

### 3.6 生命周期、资源与内存

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-LIFE-01 | P1/P2 | 定时器、`setTimeout`、事件监听、`uni.$on`、观察者在组件/页面卸载时清理；匿名全局监听必须可 off | 全量搜索 `setTimeout/setInterval/$on/addEventListener/watch`；onUnmounted/onUnload 对照 |
| FE-LIFE-02 | P2 | 全局（App/Layout 级）单例启动/停止成对；每次挂载不重复注册 | 检查 layout start/stop、visibilitychange、单例 guard |
| FE-LIFE-03 | P3 | 弹层/抽屉：Esc 关闭、打开聚焦、关闭恢复触发元素焦点、焦点不逃逸；toast 定时器清理 | 组件代码 + 键盘/读屏手测 |
| FE-PERF-01 | P2 | 模块级缓存（Map/Set/数组）有 maxEntries/LRU/TTL 或显式清空；不得永久缓存失败结果 | 搜索 `new Map/new Set` 及其 clear/size 控制；长会话测试 |
| FE-PERF-02 | P2 | 列表有分页/虚拟化/上限；大数据不一次性渲染/排序全部 | 页面分页参数、`limit`、`v-for` 数据来源 |
| FE-PERF-03 | P3 | 避免重复请求/重复计算；同一数据在页面/组件间共享或缓存；computed 不产生副作用 | 请求计数、computed/watch 审查 |

### 3.7 安全与可访问性

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-SEC-01 | P2 | 管理 Token/密钥不进入源码/日志/URL；存储和 401 失效处理明确（建议 sessionStorage/短时内存 + 可清除）；页面默认无敏感数据泄露 | 搜索 token/localStorage/console；401 路径测试 |
| FE-SEC-02 | P2 | 云函数/代理只允许明确路径前缀 + 安全 HTTP 方法，拒绝路径穿越/管理端接口；不转发敏感头 | 检查白名单/方法/URL 规范化；安全用例 |
| FE-SEC-03 | P2 | 不把未信任内容注入 DOM/模板；`v-html`/`innerHTML`/eval 禁止或净化 | 静态搜索；输入注入测试 |
| FE-A11Y-01 | P3 | 交互控件用语义按钮/链接，输入有 label；键盘可操作，状态有 aria-current/aria-pressed 等 | 模板审查 + Tab/读屏检查 |
| FE-A11Y-02 | P2/P3 | 颜色对比、焦点可见、禁用态可辨；错误提示不只靠颜色 | 主题 token 审查；视觉/键盘检查 |

### 3.8 国际化

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-I18N-01 | P2/P3 | 用户可见文案走 `t()`（若产品只有单语言，硬编码必须登记为单语言决定；同一项目不得混用） | 搜索模板/脚本中文字符串；locale 入口 |
| FE-I18N-02 | P3 | 各 locale key 集合一致；动态 key 有 fallback；数字/日期格式显式 | 脚本比对 key；缺 key 检查 |
| FE-I18N-03 | P3 | 动态语言切换后 labels/选项也要更新（computed 而非 setup 固化） | `setLocale` 后页面检查；`ref([...t()])` 扫描 |

### 3.9 构建、依赖与测试

| ID | 级别 | 规则 | 检查方法 / 合格标准 |
|---|---|---|---|
| FE-BUILD-01 | P2 | 依赖 pin/peer 一致；关键包版本可解释；禁止未声明传递依赖 | `package.json`/lock 比对；`npm ls` |
| FE-BUILD-02 | P2 | 构建脚本与产物边界明确；生成物/静态资源不被误删；环境变量不泄露密钥 | 构建脚本审查；`.dockerignore/.gitignore`；build 产物检查 |
| FE-TEST-01 | P2 | `type-check`/`build` 在审计时实际执行并记录结果；失败阻断 | 在干净环境执行命令并保存输出 |
| FE-TEST-02 | P2 | lint 配置存在并可在 CI 执行；关键规则（no-unused、hooks、no-explicit-any 等）启用 | 检查 eslint 配置与 CI |
| FE-TEST-03 | P2 | store/composable/关键交互有单测/组件测试或离线 smoke；测试不依赖真实后端 | 测试文件与运行脚本；检查 mock/网络依赖 |
| FE-TEST-04 | P3 | 报告包含可复跑命令、环境/版本、已知限制 | 审计报告模板检查 |

---

## 4. 项目约定（v1，随规则维护）

这些是本仓库当前已形成的约定，作为规则在本项目的落地解释；修改约定需同步版本：

| 项目 | 约定 | 当前例外/备注 |
|---|---|---|
| 管理端组件 | `components/admin/ui/Ad*.vue`；业务组件 `components/admin/Ad*.vue` | `ClanTab.vue` 无 `Ad` 前缀（待统一）；`AdPluginOverview/AdRuntimeSettings` 在 `components/admin` 而非 `ui` |
| 管理端页面 | `views/admin/*View.vue`，布局 `AdminLayout.vue` | `NotFoundView.vue` 放 `views/` 根 |
| 客户端组件 | `client-uni/src/components/Mp*.vue` | 全量 20/20 符合；`App.vue` 例外 |
| 客户端页面 | `pages/<域>/<lower>.vue` | 同域子页短名 `ranking.vue`/`suspect.vue`；目录重名页面 `sniping/sniping.vue` 等 |
| 客户端组合式 | `composables/useXxx.ts` | `page-title.ts` 的 `usePageTitle()` 尚未归位（S1） |
| 共享 core 文件 | kebab-case `.ts` | locale `zh-CN.ts`/`zh-CN-mp.ts`、`env.d.ts` |
| store | setup store，id kebab-case（`death-note`、`calendar-sniping`、`tasks`、`terms`） | admin/client 各自独立 store |
| API/函数 | 导出函数 camelCase，API `fetchXxx`；类型/接口 PascalCase；错误用 `ApiError` | 无 `enum`，不使用实体 class |
| 组件契约 | `<script setup lang="ts">`、类型化 props/emits、scoped 样式 | App/全局样式例外 |
| 文件规模 | >300 提示、>500 计划拆、>800 必须拆 | locale/生成文件/纯数据除外；目前客户端 3 个 >800，管理端 3 个 >800 |
| 测试 | 至少 type-check + 离线 smoke；关键 store/composable 有单测 | 目前两端均无 lint/单测配置（规则缺口） |

---

## 5. 审计流程（每次复用）

1. **定范围/版本**：列出目录、排除 `node_modules/dist/生成物`，记录分支与规则版本。
2. **量化盘点**：文件数、行数、文件规模 Top、目录分布、SFC/TS 统计、命名扫描（脚本化）。
3. **静态规则扫描**：按第 3 节逐条搜索（timer/listener/cache/v-html/any/route guard/async seq/keys/i18n）。
4. **运行验证**：执行 `type-check`、`build`（若会改产物则输出到临时目录或先确认）、lint、smoke/单测（如有）；记录命令与退出码。
5. **人工复核**：每个规则命中必须读上下文，排除注释/字符串/合理例外，确认是否真实影响。
6. **定级与证据**：映射 `规则 ID + P0-P3 + 路径:行 + 复现/影响 + 验收标准`。
7. **出报告**：结论摘要、按级别发现、做得好的部分、验证命令、规则/项目约定偏差、建议修复顺序。
8. **修复回检**：修复提交按原规则复跑；未修复项登记 waive/backlog。
9. **更新规则**：发现新类型问题时，先补规则再谈一致性；不要用未文档化的个人偏好判 P1。

**报告模板**：

```md
# X 端前端审计报告（rules vX.Y.Z）
## 范围/版本/验证环境
## 结论摘要
## 指标与规范统计
## 发现（规则ID / 级别 / 证据 / 影响 / 验收）
## 做得好的部分
## 修复顺序与复跑命令
## 豁免/待确认
```

---

## 6. 规则维护机制

- **版本号**：语义化版本。新增/删除规则或改变级别为 minor/major；仅措辞澄清为 patch。
- **稳定 ID**：`FE-<类别>-<序号>` 一旦发布不复用；废弃规则保留并标 `deprecated`，避免旧报告引用失效。
- **变更流程**：规则修改需在前端相关 PR 中更新本文件 + 受影响审计报告；说明“为什么改、影响哪些历史结论、是否需要重跑”。
- **复核节奏**：每次大版本发布/每季度复核一次；项目约定变更（改名/新端接入）必须同步更新第 4 节。
- **豁免登记**：例外需写“规则 ID、原因、负责人、到期日、复检方式”；到期未续即恢复规则判定。
- **当前规则版本历史**：

| 版本 | 日期 | 变更 |
|---|---|---|
| 1.0.0 | 2026-12-19 | 首版：44 条规则 + 项目约定 + 流程/维护机制 |

---

## 7. 本仓库常用审计命令

```bash
# 规模与命名盘点（示例）
find client-core/src client-uni/src -type f -print0 | xargs -0 wc -l | sort -n
find frontend/src -type f \( -name '*.ts' -o -name '*.vue' \) -print0 | xargs -0 wc -l | sort -n

# 类型检查
npm --prefix client-uni run type-check
(cd frontend && npx vue-tsc --noEmit -p tsconfig.json)

# 现有 smoke（依赖在线后端，不是纯 mock）
npm --prefix client-uni run smoke
```

> 注：目前两端都没有 `lint` / 单元测试配置，属于规则 `FE-TEST-02/03` 的已知缺口；新增测试后把命令补进本节。
