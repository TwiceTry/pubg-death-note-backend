# 客户端前端代码审计报告（Vue 3 / uni-app）

> 日期：2026-12-18  
> 范围：`client-core/`（平台无关业务层）+ `client-uni/`（H5 / 抖音小程序 / 微信小程序壳）+ 其 `scripts/` 与 `cloudfunctions/api-proxy/`；不含 `frontend/` 管理端与后端源码。  
> 性质：只读代码审计，**未修改业务代码**。  
> 审核视角：Vue 3 / Composition API / Pinia / uni-app 多端开发。

---

## 0. 结论摘要

客户端整体分层清晰：core 只依赖 `ClientPlatform`、Transport、API、store 与 i18n；uni 壳负责页面、平台适配、URL 与分享；类型检查与现有 smoke 测试通过。  
但存在几个会影响真实用户的高/中风险问题：

1. **切换玩家时死亡笔记 store 的日期/统计缓存未清空**：`reset()` 只清 `days/totals/error/date/range`，保留 `availableDates/winDates/dailyTotals/dailyRatios/nickname`；`ensureAvailableDates()` 只要已有日期就直接返回，导致打开第二个玩家时跳过日期请求，沿用上一个玩家的日期/吃鸡日/日历底色。这是本次最明确的数据串号问题。
2. **异步请求缺少取消/序号保护**：死亡笔记加载、狙击状态/榜单、按场详情、对手查询都可能在快速切换日期/区间/筛选/输入时被旧响应覆盖；`loading` 单布尔在多请求并发时会提前变 false。
3. **区服 `shard` 在新身份链路上传递不完整**：`resolvePubgId()` 的缓存 key 只含昵称，不含 shard；分享卡片与 `readNickFromQuery()` 不传递 shard，跨区同名玩家/切换区服时可能落到错误账号或旧缓存。
4. **全局事件监听未释放**：`sniping.vue` 在 `onShow` 里 `uni.$on('sniping:focus-match', ...)`，没有 `onUnload/onUnmounted` 的 `uni.$off`，而且全仓没有找到发送方（嫌疑人页用 `redirectTo`），属于泄漏 + 死代码。
5. **模块级缓存无上限/无清理**：`share-card.ts` 的 `statsCache` / `tempFiles`、`identity.ts` 的 `cache` / `byId`、`name-batch.ts` 的 `names` / `fetchedAt` 都没有容量上限或清理调用；`statsCache` 还会永久缓存 `null`（失败后不重试）。
6. **列表 key 使用数组下标**：`index.vue` 的 `MpDayCard` 用 `:key="idx"`，而 `MpDayCard` 有本地 `collapsed` 状态；切日期后同一位置的卡片会继承上一天的折叠状态。
7. **i18n 有绕过字典的硬编码中文**：`MpSignalBadges`、`MpMatchAnalysis.dayLabel`、核心 store 的错误兜底、`identity.ts` 错误、bootstrap 候选标签等；虽然三份词典 268 个 key 完全对齐，但模板/工具层仍有硬编码。

---

## 1. 架构与工程现状

### 1.1 分层

| 层 | 位置 | 现状 |
|---|---|---|
| 平台能力 | `client-core/src/platform.ts`、`client-uni/src/platform/uni-platform.ts` | 接口抽象合理：storage/timezone/clipboard/toast 注入；core 基本不直接依赖 `window/localStorage` |
| 请求中间层 | `client-core/src/transport/*` + `client.ts` + `runtime.ts` | 支持 `http`、`uni.request`、`cloud`、`http-then-cloud`、`cloud-then-http`，有熔断、超时、重试、错误收敛 |
| API 层 | `client-core/src/api/*` | 只写路径/参数；身份解析单独在 `identity.ts`；`death-note/sniping/plugins/name-batch` |
| 状态层 | `client-core/src/stores/*` | Pinia setup store：`death-note`、`calendar`、`i18n`、`session` |
| 页面/组件 | `client-uni/src/pages/*`、`components/*` | 6 个页面，最大组件 `MpMatchAnalysis.vue` 930 行；`ranking.vue` 808 行、`suspect.vue` 823 行 |
| 多端适配 | `bootstrap.ts`、`entry-path.ts`、`url-sync.ts`、`share.ts`、`platform/*` | H5 路径兼容层较复杂，但注释充分 |

### 1.2 构建与依赖

- `client-core/package.json:13-16` 声明 `peerDependencies.pinia: ^3.0.0`；`client-uni/package.json` 实际依赖 `pinia: 2.1.7`，锁文件也是 `2.1.7`。Vite 用 `dedupe: ['vue','pinia']` 勉强统一实例；类型/安装层面存在版本错配。
- `client-uni` 的 7 个 `@dcloudio/*` 包全部使用 alpha 版本 `3.0.0-alpha-5030820261124002`；Vue `3.4.21`、Vite `5.2.8`、TS `5.8.3`。alpha 依赖对微信/抖音平台升级是风险。
- `client-uni/scripts/smoke-api.ts:1-20` 的 smoke 依赖后端 `http://localhost:3000`；`check-runtime.mjs` 也依赖真实后端。
- 客户端没有 ESLint/Prettier 配置、没有 store/组件单测。

### 1.3 验证结果

| 检查 | 结果 |
|---|---|
| `npm --prefix client-uni run type-check` | **通过（exit 0）** |
| `npm --prefix client-uni run smoke` | **全部通过**：解包、client-tabs、Timezone、ApiError、cloud 协议、降级熔断 6 项 |
| `client-core` i18n key 对齐 | `zh-CN` / `en` / `zh-CN-mp` 各 **268** 个 key，完全一致 |
| `v-html` 扫描 | 客户端源码未发现 `v-html` |
| `client-uni` 源码硬编码中文 | 仍有多处非注释字符串（见 C8） |

---

## 2. 高风险发现

### C1【高】切换玩家时 store 日期/统计缓存未清空，旧玩家数据串到新玩家

**证据：**

- `client-core/src/stores/death-note.ts:191-198` 的 `reset()` 只清空：
  - `days`
  - `lifetimeTotals`
  - `error`
  - `selectedDate` / `rangeFrom` / `rangeTo`
  - **没有清空** `availableDates`、`winDates`、`dailyTotals`、`dailyRatios`、`nickname`
- `client-core/src/stores/death-note.ts:174-177`：
  ```ts
  async function ensureAvailableDates(name: string) {
    if (availableDates.value.length) return;
    await loadAvailableDates(name);
  }
  ```
  只要上一个玩家留下了日期，第二个玩家的 `ensureAvailableDates(name)` 直接 return。
- `client-core/src/stores/death-note.ts:152-170` 的 `availableLoading` 也是**按模块/store 单例**保存 Promise，不带 name；若旧玩家的日期请求还在途，新玩家会复用旧 Promise。
- `client-core/src/stores/death-note.ts:110-118` 的 `load()` 又把新结果**合并**进已有 `availableDates/winDates`，旧日期不会被覆盖掉。
- `client-uni/src/pages/index/index.vue:133-141`：
  ```ts
  async function open(nick: string, date = '') {
    session.setNickname(name);
    store.reset();
    cal.clearSelection();
    await Promise.all([i18n.load(), store.ensureAvailableDates(name)]);
    const target = date && store.availableDates.includes(date) ? date : store.availableDates[0];
  ```
  `store.reset()` 后 `availableDates` 还在 → `ensureAvailableDates` 不请求 → `target` 用上一个玩家的最新日期；随后 `queryByDate(newName, oldDate)`，日期条/日历/吃鸡日还会混入旧玩家数据。

**影响：**

- H5 从落地页进入另一个玩家、或小程序页面栈切换玩家时，第二个玩家首屏日期、日历标记、吃鸡日、每日统计可能来自前一个玩家；可能出现空列表/错日期。
- 日历红色占比 `dailyRatios` 也没有在 `reset()` 中清理；狙击页/排行榜切换玩家会看到旧底色直到新请求返回。

**建议：**

- `reset()` 按“会话”清空全部玩家相关字段（`nickname`、`availableDates`、`winDates`、`dailyTotals`、`dailyRatios`）；`availableLoading` 改为按 `name` 存储或直接带请求 token。
- 在 `loadAvailableDates` 结果回来时校验 `name === 当前 store.nickname`，否则丢弃。
- 不要把“跨天合并”作为跨玩家缓存策略：日期列表只属于当前 nickname。

---

### C2【高】异步请求无取消/序号保护，快速操作会被旧响应覆盖

**证据：**

- `client-core/src/stores/death-note.ts:92-125`：`load()` 用单个 `loading` 布尔，无请求序号/AbortSignal；先发请求晚返回的会覆盖后发请求结果；先结束的请求会把 `loading` 置 false，后发请求仍在跑但 UI 认为已空闲。
- `client-uni/src/pages/index/index.vue:170-179`：`onSelectDate` / `onSelectRange` 直接 `await store.queryByDate(...)`；连续点日期/区间时并发无保护。
- `client-uni/src/pages/sniping/sniping.vue:121-143`：`loadStatus` 无序号，`watch(rangeKey)` 与 `onShow` 都可能触发；旧 range 的响应可覆盖新 range。
- `client-uni/src/pages/sniping/ranking.vue:371-413, 422-426`：`loadStatus` + `loadBoard` 连续请求，`watch(range)` / `onShow` / `changeLevel` 都可并发；旧榜单可覆盖新筛选。
- `client-uni/src/pages/sniping/suspect.vue:310+`：`onLoad` 中 `resolvePubgId`/`ensureNames` 与详情请求并行；页面重新进入/query 变化时有竞态。
- `client-uni/src/components/MpMatchAnalysis.vue:375-406, 413-427`：`load()` 无请求 token；`toggle()` 先设 `expanded = matchId` 再 await 详情，快速点 A→B 时 A 的响应可能覆盖 B 的 `detail`，且 A 的 `finally` 会提前清空 `detailLoading`。

**影响：**

- 用户看到的列表、KPI、日期底色、狙击榜、单场明细可能对应当前选中项之前的状态；`loading` 指示器提前消失。
- 特别在移动网络/小程序慢网下，旧响应很常见。

**建议：**

- 每个异步入口生成递增 `requestId`（或 `AbortController`）；响应回来先比对当前 `requestId`/`nickname/rangeKey/filterKey`，不匹配直接丢弃。
- 错误/`finally` 只在当前请求是当前序号时修改 `loading`；并发计数用 `pendingCount` 而不是布尔。
- `MpMatchAnalysis.toggle` 用 `requestId` 或把所有请求结果绑定到 `matchId`，不要无条件写共享 `detail`。

---

### C3【高】区服 `shard` 在身份缓存与分享链路中丢失

这条与当前分支 `feat/player-identity` 直接相关。

**证据：**

- `client-core/src/api/identity.ts:87-105`：
  - 缓存 key 是 `raw.toLowerCase()`，只含昵称，不含 shard；
  - 但请求体/查询明确带 `shard`：
    ```ts
    const key = raw.toLowerCase();
    ...
    getApi().get('/players/resolve', { nickname: raw, ...(shard ? { shard } : {}) })
    ```
  - 同一昵称在 5 分钟 TTL 内从 steam 切到 kakao/psn 时，`resolvePubgId` 直接返回旧 shard 的缓存结果，不会重新解析。
- `client-core/src/api/identity.ts:119-121` / `139-141` 写 `cache` 与 `byId`，没有按 shard 分桶；`cache` TTL 过期项不删除，`byId` 永不清理。
- `client-uni/src/share.ts:28-35`：
  ```ts
  const raw = query?.n || query?.nickname;
  ...
  session.setNickname(nick);   // 没有读取/传入 query.shard
  ```
  通过分享卡片/内部 query 进入页面时不恢复 `shard`。
- `client-uni/src/share.ts:49-80` 的 `shareCard()` 只构造 `n` 与页面 query，不带 `shard`；而 `url-sync.ts:69-90` 的漂亮 URL 是带 `shard` 的，分享卡片和 H5 URL 的区服语义不一致。
- `client-uni/src/url-sync.ts:195-202` 的 `withOwner()` 能给内部路由带 shard，但页面间部分导航使用 `withNickQuery()`（只处理了 `n`，见 `share.ts`/index 使用方式）；刷新/转发内部 query 时 shard 可能丢。
- `client-core/src/api/shard-query.ts` 定义了按 shard 拼查询的工具，但全仓**无引用**，没有实际保护作用。

**影响：**

- 跨区同名玩家（steam/kakao/psn/xbox）：分享卡片或切换区服后可能打开错误区服账号，或继续使用旧的 `pubgId` 映射。
- 与 `docs/player-identity.md` 的“跨区同名”设计目标冲突。

**建议：**

- 身份缓存 key 使用 `${shard || ''}|${raw.toLowerCase()}`；或缓存值带 shard 并校验。
- `shareCard` 与 `readNickFromQuery` 统一传递 `shard`；`share.ts` 从 session 取 shard 加入 query，读取时 `session.setNickname(nick, query.shard)`。
- 页面间 `withNickQuery` 统一改为带 shard 的 `withOwner` 语义；刷新/冷启动都能从 URL 恢复到正确区服。
- 给 `cache/byId` 加容量上限（LRU）或 TTL 清扫；在切换区服/登录态变化时显式 `clearIdentityCache()`。

---

## 3. 中风险发现

### C4【中】`sniping.vue` 全局事件总线监听未释放，且发送方不存在

**证据：**

- `client-uni/src/pages/sniping/sniping.vue:182-195`：
  ```ts
  onShow(() => {
    ...
    if (!listening) {
      listening = true;
      uni.$on('sniping:focus-match', (matchId: string) => {
        focusMatchId.value = String(matchId || '');
      });
    }
  ```
- 全仓搜索 `sniping:focus-match`：只有这一处监听，**没有 `uni.$emit`**；`suspect.vue:286-292` 的 `focusMatch()` 实际使用 `uni.redirectTo({ url: '/pages/sniping/sniping?focus=...' })`。
- `sniping.vue` 没有 `onUnload` / `onUnmounted` 中 `uni.$off('sniping:focus-match', handler)`；`listening` 是页面实例局部变量，每个新页面实例都会再注册一个匿名函数。

**影响：**

- 全局事件总线保留旧页面实例的 closure（含 refs/组件作用域），页面栈反复进入/退出会累积监听器和内存；属于泄漏。
- 由于没有发送方，这段逻辑本身也是死代码，增加维护噪音。

**建议：**

- 删除事件监听（只用 `?focus=` query 已够），或保留时在 `onUnload` 中 `uni.$off` 具名 handler；不要把匿名函数注册到全局总线。

---

### C5【中】模块级缓存无容量上限/清理，长会话会持续增长

**分享卡 `client-uni/src/share-card.ts`：**

- `statsCache`（`90`）、`tempFiles`（`145`）、`inflight`（`146`）：`statsCache`/`tempFiles` 没有清除 API；`inflight` 失败才 delete，成功后写入 `tempFiles`，永久保留到 app 退出。
- `loadStats()` 在没有日期、接口失败、无匹配 day 时把 `null` 写入 `statsCache`（`112`、`120`、`137`）；后续同一 key `statsCache.has` 直接返回 `null`，**本次会话永不重试**，也不会生成新分享卡。
- 缺少 TTL/版本失效：玩家当天数据更新后，分享卡一直显示旧统计。
- `waitForShareCanvas()` 的超时 `wake` 注册到 `nodeWaiters` 后，超时未从数组移除（`client-uni/src/share-card.ts:80-85`）；未挂载 canvas 的页面会保留闭包。

**身份/名字缓存：**

- `identity.ts:52-62` 的 `cache/byId`：TTL 过期不删除；`byId` 永不清理；`clearIdentityCache()` 无调用方。
- `name-batch.ts:36-43` 的 `names/fetchedAt`：只在 `clearNameCache()` 清空，但全仓无调用方；曾访问过的 pubgId 永远留在 Map。
- 这些都是模块级单例，跨页面共享，用户浏览很多玩家/长会话时持续增长；单项小，但属于无界设计。

**建议：**

- 所有模块级缓存加 `maxEntries` LRU + TTL 清理（例如 identity 512、share-card 64、name-batch 1000），并在页面/会话切换可显式清理。
- `statsCache` 不要永久缓存 `null`；失败用短 TTL/不缓存，成功可短 TTL；分享卡过期后重新生成。
- 分享卡临时文件在替换/页面卸载时清理，至少限制 Map 大小。

---

### C6【中】列表 key 使用数组下标，切日期后本地折叠状态串到新一天

**证据：**

- `client-uni/src/pages/index/index.vue:68-69`：
  ```html
  <MpDayCard v-for="(day, idx) in store.days" :key="idx" :day="day" ... />
  ```
- `client-uni/src/components/MpDayCard.vue:3,11,34`：组件内部有本地 `const collapsed = ref(false)`，点击 header 切换折叠。
- 当用户从一个日期切到另一个日期，`store.days` 数组替换，但第 0 个 `MpDayCard` 因 key=0 被复用，`collapsed` 保持旧值；新的一天会莫名折叠。
- 同类风险：`victim.vue:97,111-112` 的 `MpKillItem` 使用 `'my-' + idx` / `'their-' + idx`（组件当前无本地状态，风险低但应改稳定 key）。

**建议：**

- `MpDayCard` 使用 `:key="day.date"`；`MpKillItem` 用 `kill.matchId + victimId` 等稳定 key；有本地状态的子组件在 prop 变化时 `watch` 重置或随 key 重建。

---

### C7【中】按场分析详情请求竞态，快速展开会显示错场次明细

**证据：**

- `client-uni/src/components/MpMatchAnalysis.vue:413-427`：
  ```ts
  async function toggle(matchId: string) {
    if (expanded.value === matchId) { ... return; }
    expanded.value = matchId;
    detail.value = null;
    detailLoading.value = matchId;
    try {
      detail.value = await fetchSnipingMatchDetail(props.nickname, matchId);
    } ...
    finally { detailLoading.value = ''; }
  }
  ```
- 没有 `if (detailLoading.value)` 或 request token；快速点击 A→B 时两个请求并发，A 晚返回会覆盖 B 的 `detail`，且 A 的 finally 清空 `detailLoading`，UI 可能显示 A 的证据却展开 B。
- 同样，`load()` 没有检查 `loading`/请求序号；`focusId` watch 与初始加载可能并发（`MpMatchAnalysis.vue:375-406` 与 `430+`）。

**建议：**

- 在 `toggle` 中用请求序号（自增 id）或 `activeMatchId` 校验响应；非当前 matchId 的响应丢弃；`detailLoading` 仅当前请求可清。
- 父页 `sniping.vue:50` 的 `:key="rangeKey"` 建议包含 `nickname`，或组件内 watch `props.nickname/from/to` 重置 rows，避免实例复用后旧玩家数据残留。

---

### C8【中】对手查询防抖定时器未清理，错误后同关键词不再重试

**证据：**

- `client-uni/src/pages/victim/victim.vue:176-207`：
  - `debounce` 是页面 setup 局部变量；页面没有 `onUnload/onUnmounted` 清理定时器。
  - 输入为空时（`188-191`）只清空 `suggestions`，**没有 `clearTimeout(debounce)`**，之前排队的请求仍会回来写入。
  - `lastQueryKey` 在发起前就赋值（`193-195`）；请求失败时（`202-203`）没有重置 `lastQueryKey`，同一输入再次输入/聚焦时 `key === lastQueryKey` 直接 return，永远不再重试，且无错误提示。
  - 输入连续变化时多个 300ms 请求可能乱序返回，后发先至/先发后至都可能覆盖 `suggestions`（无请求 token）。
  - `query()`（`216-245`）本身没有 `if (loading.value) return`；虽然按钮 loading 时拦截点击，但 input 的 `@confirm="query"` 可绕过按钮重复触发。

**建议：**

- `onUnload` 清 `debounce`；空输入也 `clearTimeout`；请求结果校验最新 key；失败时 `lastQueryKey = ''` 或给错误态；`query` 加请求序号/loading guard。

---

### C9【中】i18n 存在绕过字典的硬编码，英文/小程序版会显示中文

词典本身对齐（268/268/268），但以下位置不走 `t()`：

- `client-uni/src/components/MpSignalBadges.vue:3-6`：硬编码 `跟随 / 同跳点 / 击败你 / 伤害`（英文环境仍中文；小程序过审版也不受文案替换控制）。
- `client-uni/src/components/MpMatchAnalysis.vue:343-350`：硬编码 `${month} 月 ${day} 日 ${wd}`；已有 `fmtDayCn()`（走 `date.dayFull`）未被使用。
- `client-uni/src/components/MpMatchAnalysis.vue:295-300`：`levelFilters` 在 setup 时调用 `levelLabel()`/`t()` 固化 label；`t()` 是响应式的，但数组初始化一次，后续 `setLocale()` 不会更新 label，应改成 `computed`。
- `client-core/src/stores/death-note.ts:89,98,121`：`全部历史`、`请求失败`、`网络错误` 硬编码；`i18n.ts:50-60` 的 `未知`、`81` 的 `'战术竞技'` 也有中文/数据值耦合。
- `client-core/src/client.ts:60`、`identity.ts:85,126,131`、`bootstrap.ts:128`（`（曾用名）`/`（当前）`）等错误/候选文案是中文硬编码。
- `victim.vue:248-252` 文案键 `victim.backToNote`（返回 xxx 的笔记）与实际 `redirectTo('/pages/landing/landing')`（换人回落地页）语义不一致。

**建议：**

- 所有用户可见字符串进入 locale 字典；`MpSignalBadges`、`MpMatchAnalysis.dayLabel` 改 `t()`/`fmtDayCn`；`levelFilters` 改 computed；核心层错误码用 key 映射，不直接写中文。
- 修正或改文案 key 与 `goHome` 行为，避免按钮文案与跳转不一致。

---

### C10【低/中】落地页加载无错误处理；部分页面 onShow 重复拉取

- `client-uni/src/pages/landing/landing.vue:93-100`：`load()` 只有 `try/finally` 没有 catch；`onShow` 里 `void load()` 若接口失败会成为未处理 Promise rejection，UI 只显示空列表，无错误/重试入口。
- `sniping.vue:182-206`、`ranking.vue` 的 `onShow` 与 `watch(range)` 都会触发状态加载；从子页返回时可能重复请求，且无请求去重。
- `MpMatchAnalysis` 模板/`MpMatchCard` 的异步展开/分页没有显式取消；小程序的 `onHide` 期间请求仍在跑。

**建议：** 给落地页增加 error 状态/重试；页面 `onShow` 根据“数据是否已加载/是否过期”决定是否刷新，避免重复请求；页面隐藏时可用请求 token 忽略旧结果。

---

## 4. 工程与测试问题

### C11【低/中】`check-runtime.mjs` 的 transport mock 实际未生效

- `client-uni/scripts/check-runtime.mjs:70-85` 调用 `installClientRuntime({ platform, mode:'http', transport: { label:'http', send: ... } })`，但 `ClientRuntimeOptions`（`client-core/src/runtime.ts:30-48`）没有 `transport` 字段，`installClientRuntime`（`94-140`）也不会读它，实际创建的是真实 HTTP transport（打 `http://127.0.0.1:3000`）。
- 结果：该回归脚本依赖真实后端运行，不能作为独立的离线单测；若后端未启动/接口变化，脚本失败原因会被误读为客户端问题。
- `client-uni/scripts/smoke-api.ts` 同样以真实后端作为默认目标（`http://localhost:3000`），虽有 `SMOKE_BASE` 覆盖，但不是纯 mock 测试。

**建议：** 让 runtime 正式支持注入 `transport`（供测试/特殊端使用），或给 `check-runtime.mjs` 注入 fake fetch/uni.request；补 store、URL、身份解析的离线单测。

### C12【低】依赖版本/死代码/可维护性

- `client-core/package.json` peer `pinia ^3.0.0` vs `client-uni` 实际 `2.1.7`：建议统一到实际主版本（`client-core` 的 peer 改为 `^2.1.7` 或升级 uni 到 Pinia 3 并验证兼容性）；避免安装/类型在未来变红。
- `client-core/src/api/shard-query.ts` 无引用，属于死文件；要么接入身份/查询层，要么删除避免误以为已覆盖 shard。
- `client-uni/package.json` 的 smoke 脚本直接调用 `esbuild`，但 `esbuild` 不在 devDependencies（靠 Vite 传递依赖），建议显式声明。
- `MpMatchAnalysis.vue` 930 行、`ranking.vue` 808 行、`suspect.vue` 823 行：逻辑/模板/样式集中，建议拆出筛选器、证据行、榜单行与数据 composable；否则后续修复竞态/状态同步容易回归。
- `format.ts:11-23` 用 `toLocaleString('sv-SE')` 后按固定下标切片；小程序 JSCore 对 Intl/locale 支持不完整时可能输出异常，建议手动 pad 或平台能力兜底（已有 `timezone` 抽象，可统一）。

---

## 5. 做得好的部分

1. `client-core` 平台能力、Transport、API、store 边界清楚；core 不 import `@dcloudio/*`，方便多端扩展。
2. `ClientRuntime` 有超时、网络错误与业务错误收敛、重试、通路降级和熔断；smoke 覆盖了这些路径。
3. `request` 的统一 `{success,data}` 解包和 `X-Timezone` 注入集中在 `ApiClient`，业务 API 很薄。
4. i18n 三份词典 key 完全对齐（268×3），并提供了 `zh-CN-mp` 过审版生成脚本。
5. 模板未发现 `v-html`；组件普遍 `scoped` 样式；`MpShareCanvas` 有 `onUnmounted` 释放 canvas。
6. `name-batch` 做了同 tick 合并请求与 200 个/批分块；`share-card` 将纯绘制与端上运行分离，便于浏览器像素验收。
7. `type-check` 通过，当前 smoke 6 项全部通过。

---

## 6. 建议修复顺序

| 优先级 | 项 | 验收 |
|---|---|---|
| P0 | C1 玩家切换清空日期/统计缓存；修复 `ensureAvailableDates` / `availableLoading` | 单测：A 玩家有日期 → reset/open B → B 的日期来自 B；切换不混旧日期 |
| P0 | C3 shard 进入 identity cache key、分享/query/读回链路 | 跨区同名测试：同一昵称 steam/kakao 分别解析；分享卡片带 shard |
| P1 | C2/C7 请求序号/取消，覆盖 death-note、sniping/ranking、victim、MpMatchAnalysis | 慢网/快速切换 mock 测试：旧响应不覆盖当前状态；loading 不错 |
| P1 | C4 移除或释放 `uni.$on`；C8 清理 debounce/修复重试 | 页面重复进入无监听器累积；输入失败后同词可重试 |
| P1 | C5 缓存上限/TTL/null 不永久缓存；C6 稳定 key | 长会话缓存 Map 有上限；切换日期默认不折叠；分享卡失败后可恢复 |
| P2 | C9/C10 i18n 与错误态；C11 测试隔离；C12 依赖/死代码/大组件拆分 | 英文/小程序版无硬编码中文；`check-runtime` 离线可复现；lint/单测 |

---

## 7. 复跑命令

```bash
cd /home/twist/items/pubg-death-note-backend

# 类型检查（已通过）
npm --prefix client-uni run type-check

# 冒烟（需要后端在 localhost:3000 或设置 SMOKE_BASE；当前已通过）
npm --prefix client-uni run smoke

# 运行时检查（需要后端运行；注意当前脚本 transport mock 未生效，见 C11）
cd client-uni && bun scripts/check-runtime.mjs
```

---

**审计结论：** 当前客户端可以正常构建/类型检查，基础请求链路 smoke 通过；但在**多玩家/多区服切换、快速交互、长会话、英文/小程序过审文案**几方面存在明确的代码缺陷。建议先修 C1/C3/C2/C7 四个影响功能正确性的项，再做缓存上限与 i18n 清理。

---

## 8. 代码规模、目录结构、文件名与定义规范审计（2026-12-19 追加）

> 统计对象：当前 `dev` 分支的 `client-core/src` + `client-uni/src`，不含 `node_modules/`、`dist/`、`.smoke.mjs` 生成物与文档。行数为 `wc -l`（含注释与空行）。

### 8.1 总览指标

| 指标 | 数值 |
|---|---:|
| 源文件总数 | 74 |
| 代码文件（`.vue` + `.ts`） | 70（27 `.vue` + 43 `.ts`） |
| 其他资源文件 | 4（`manifest.json`、`pages.json`、`uni.scss`、`styles/tokens.scss`） |
| 总行数 | **12,363** |
| `client-core/src` | 30 文件 / **4,330 行** |
| `client-uni/src` | 44 文件 / **8,033 行** |
| 平均行数 | 167.1 |
| 中位数 / P90 / 最大 | 113 / 328 / **935**（`MpMatchAnalysis.vue`） |
| >300 行文件 | 9 个 |
| >500 行文件 | 3 个（`MpMatchAnalysis`、`suspect`、`ranking`） |
| >800 行文件 | 3 个 |
| SFC（组件/页面/App） | 27（20 components + 6 pages + App） |
| Pinia store 定义 | 5 个（4 个文件；`calendar.ts` 提供 2 个 store） |
| 导出函数（`export function` / `export async function`） | 115 |
| `interface` / `type` 定义 | 60（无重名） |
| `class` 定义 | 2（`ApiError`、`TransportError`） |
| `enum` 定义 | 0 |
| 导出 API 文件 | 6（`client-core/src/api/`） |
| `ref` / `shallowRef` / `reactive` | 41 / 0 / 1 |
| `: any` / `as any` | 32 / 12 |
| `@ts-ignore` / `eslint-disable` | 0 / 3 |

### 8.2 目录结构

```text
client-core/src/               30 files / 4,330 lines
├── api/                       6 files /   704 lines
├── stores/                    4 files /   650 lines
├── transport/                 5 files /   555 lines
├── utils/                     3 files /   399 lines
├── i18n/                      5 files / 1,098 lines  (index/types + locales×3)
└── root                       7 files /   924 lines
    client.ts, errors.ts, index.ts, platform.ts,
    runtime.ts, share-card-paint.ts, types.ts

client-uni/src/                44 files / 8,033 lines
├── components/               20 files / 3,226 lines  (全部 Mp*.vue)
├── pages/                     6 files / 2,969 lines
│   ├── index/index.vue                     335
│   ├── landing/landing.vue                 298
│   ├── victim/victim.vue                   467
│   └── sniping/                           1,869
│       ├── sniping.vue                     238
│       ├── ranking.vue                     808
│       └── suspect.vue                     823
├── composables/               2 files /    73 lines
├── platform/                  2 files /   223 lines
├── styles/                    1 file  /    94 lines
└── root                      13 files / 1,448 lines
    App.vue, main.ts, bootstrap.ts, entry-path.ts, env.d.ts,
    fonts.ts, page-title.ts, share.ts, share-card.ts,
    url-sync.ts, pages.json, manifest.json, uni.scss

client-uni/scripts/            4 files / 1,095 lines
  build-mp-locale.mjs 229, check-runtime.mjs 553,
  render-share-card.mjs 152, smoke-api.ts 161

client-uni/cloudfunctions/api-proxy/
  index.js 129 (CommonJS), package.json
```

**结构评价：**

- **优点**：core 的 `api/stores/transport/utils/i18n` 分层清晰；uni 壳的 `components/pages/composables/platform` 边界明确；组件统一 `Mp*` 前缀，页面按业务域分目录，文件归属容易定位。
- **不足**：`client-uni/src` 根目录堆了 13 个文件，功能横跨启动、URL、分享、字体、标题、页面元数据；`page-title.ts` 实际导出的是 composable `usePageTitle()`，却不在 `composables/`；`share.ts` 与 `share-card.ts` 命名相近，职责一个是分享卡片/query，一个是 canvas 数据与渲染编排，需要目录或命名区分。
- **大文件集中在页面/组件**：`components/` 3,226 行中 `MpMatchAnalysis.vue` 935 行（占约 29%）、`MpCalendar.vue` 500 行；`pages/sniping` 三个页面合计 1,869 行。`client-uni/scripts/check-runtime.mjs` 553 行也偏大。

### 8.3 全文件行数清单

**client-core/src**

| 行数 | 文件 | 行数 | 文件 |
|---:|---|---:|---|
| 131 | `api/death-note.ts` | 167 | `api/identity.ts` |
| 118 | `api/name-batch.ts` | 24 | `api/plugins.ts` |
| 22 | `api/shard-query.ts` | 242 | `api/sniping.ts` |
| 177 | `client.ts` | 50 | `errors.ts` |
| 122 | `i18n/index.ts` | 329 | `i18n/locales/en.ts` |
| 285 | `i18n/locales/zh-CN-mp.ts` | 328 | `i18n/locales/zh-CN.ts` |
| 34 | `i18n/types.ts` | 52 | `index.ts` |
| 106 | `platform.ts` | 173 | `runtime.ts` |
| 250 | `share-card-paint.ts` | 166 | `stores/calendar.ts` |
| 267 | `stores/death-note.ts` | 143 | `stores/i18n.ts` |
| 74 | `stores/session.ts` | 114 | `transport/cloud.ts` |
| 146 | `transport/fallback.ts` | 91 | `transport/http.ts` |
| 113 | `transport/types.ts` | 91 | `transport/uni.ts` |
| 116 | `types.ts` | 84 | `utils/format.ts` |
| 77 | `utils/mode.ts` | 238 | `utils/sniping.ts` |

**client-uni/src**

| 行数 | 文件 | 行数 | 文件 |
|---:|---|---:|---|
| 177 | `App.vue` | 143 | `bootstrap.ts` |
| 153 | `components/MpButton.vue` | 500 | `components/MpCalendar.vue` |
| 132 | `components/MpDateBar.vue` | 91 | `components/MpDayCard.vue` |
| 45 | `components/MpEmpty.vue` | 65 | `components/MpEntryBanner.vue` |
| 110 | `components/MpKillItem.vue` | 44 | `components/MpLevelTag.vue` |
| 935 | `components/MpMatchAnalysis.vue` | 252 | `components/MpMatchCard.vue` |
| 55 | `components/MpPageHead.vue` | 93 | `components/MpSegmented.vue` |
| 49 | `components/MpShareButton.vue` | 101 | `components/MpShareCanvas.vue` |
| 196 | `components/MpShell.vue` | 70 | `components/MpSignalBadges.vue` |
| 82 | `components/MpSignalCard.vue` | 102 | `components/MpStatsPanel.vue` |
| 51 | `components/MpStat.vue` | 100 | `components/MpTag.vue` |
| 21 | `composables/useShareClipboard.ts` | 52 | `composables/useSnipingDateRange.ts` |
| 86 | `entry-path.ts` | 37 | `env.d.ts` |
| 113 | `fonts.ts` | 27 | `main.ts` |
| 51 | `manifest.json` | 335 | `pages/index/index.vue` |
| 52 | `pages.json` | 298 | `pages/landing/landing.vue` |
| 808 | `pages/sniping/ranking.vue` | 238 | `pages/sniping/sniping.vue` |
| 823 | `pages/sniping/suspect.vue` | 467 | `pages/victim/victim.vue` |
| 55 | `page-title.ts` | 70 | `platform/cloud.ts` |
| 153 | `platform/uni-platform.ts` | 259 | `share-card.ts` |
| 89 | `share.ts` | 94 | `styles/tokens.scss` |
| 51 | `uni.scss` | 308 | `url-sync.ts` |

### 8.4 文件名规范检查

| 类别 | 约定 | 实际 | 结果 |
|---|---|---|---:|
| 组件 | `components/MpPascalCase.vue` | 20/20 `Mp*` | ✅ |
| 页面 | `pages/<域>/<lower>.vue` | 6/6 小写；`index/landing/victim/sniping` 使用目录重名页面 | ✅（风格不统一，见 S5） |
| core/uni TS | kebab-case `.ts` | 除 `zh-CN.ts`、`zh-CN-mp.ts`、`env.d.ts` 外全部符合 | ✅（合理例外） |
| composable | `useXxx.ts` camelCase | `useShareClipboard.ts`、`useSnipingDateRange.ts` | ✅（Vue 生态惯例） |
| 本地化文件 | BCP47：`zh-CN.ts` / `zh-CN-mp.ts` | 2/2 | ✅ |
| store id | kebab-case | `death-note`、`i18n`、`session`、`calendar`、`calendar-sniping` | ✅ |
| 常量 | `UPPER_SNAKE_CASE` | `CACHE_TTL_MS`、`MAX_PER_REQUEST`、`SHARE_CARD_W`、`PAGE_SIZE`、`TABS` 等 | ✅ |
| 脚本 | 预计统一 kebab-case | `.mjs` 3 个 + `.ts` 1 个（`smoke-api.ts`）混合 | ⚠️ 见 S6 |
| 云函数 | 平台约定 | `cloudfunctions/api-proxy/index.js`（CommonJS） | ✅（平台例外，需文档说明） |
| 非代码资产 | 英文 kebab | `client-core/i18n/文案替换对照表.csv`（中文文件名，已跟踪） | ⚠️ 例外 |

### 8.5 组件/函数/对象/类型定义规范

**Vue SFC 规范：**

| 检查 | 结果 |
|---|---:|
| `<script setup lang="ts">` | **27/27** |
| `<style scoped>` | **26/27**（唯一例外 `App.vue` 为全局样式，合理） |
| 类型化 `defineProps<{...}>()` | **18** 个使用 props，**0** 个运行时 `defineProps({...})` |
| 类型化 `defineEmits<{...}>()` | **7** 个使用 emits，事件名为 kebab-case（如 `select-date`、`open-suspect`） |
| `withDefaults` | 10 个组件用于默认值 |
| Options API / mixins | **0**（全部 Composition API） |
| `v-model` 约定 | `MpSegmented` 使用 `update:modelValue` 标准事件；其余 props 单向 |

**函数与命名：**

- 115 个导出函数全部 camelCase（词法扫描 0 个命名违规）；API 统一 `fetchXxx`，工具/组合函数多为动词/名词短语；内部 helper camelCase。
- 2 个 class 仅错误类 `ApiError` / `TransportError`（`client-core/src/errors.ts`），均继承 `Error`；没有实体类/枚举，整体是函数式 + Pinia setup store 风格，定义方式统一。
- 60 个 `interface/type` 全部 PascalCase，**无重名**；但放置规则不统一：通用领域类型在 `client-core/src/types.ts`（12 个），狙击接口类型在 `client-core/src/api/sniping.ts`（`SnipingStatus/SnipingSuspect/...`），传输契约在 `transport/types.ts`，i18n 类型在 `i18n/types.ts`。需要固定“公共类型/领域类型/API 局部类型”的边界。
- 5 个 `defineStore` 都是 setup store + 返回对象；`calendar.ts` 用 `calendarSetup()` 工厂生成 `calendar` 与 `calendar-sniping` 两个实例，避免页面间状态串扰，定义风格统一。
- 2 个 composable（`useShareClipboard`、`useSnipingDateRange`）都返回对象，命名/职责清晰。

**发现的结构/定义问题：**

| 编号 | 级别 | 问题 | 证据/建议 |
|---|---|---|---|
| S1 | 中 | `page-title.ts` 导出 `usePageTitle()` 却不在 `composables/`；`share.ts` 与 `share-card.ts` 命名相近、职责边界不够明显 | `client-uni/src/page-title.ts:51-55`；建议移到 `composables/usePageTitle.ts`，分享逻辑按 `share/` 或 `useShareCard` 命名 |
| S2 | 中 | 页面/组件过大，模板+脚本+样式集中 | `MpMatchAnalysis.vue 935`、`suspect.vue 823`、`ranking.vue 808`、`MpCalendar.vue 500`；建议按概览/筛选/列表行/样式拆分，逻辑抽 composable |
| S3 | 中 | core/uni 公共导出边界不一致：`identity.ts` 被 `@core/api/identity` 子路径引用但 `client-core/src/index.ts` 未导出；`shard-query.ts` 完全无引用；`api/sniping.ts` 混入展示/标定 helper | `client-core/src/index.ts:35-38` 只导出 4 个 API；`api/shard-query.ts:14` 无调用；`api/sniping.ts:225-242` 的 `calibBand/levelMeta` 与 `utils/sniping.ts` 的 `levelLabel/levelTone` 混放；建议明确 barrel API/子路径 API，移除死文件，把展示 helper 移到 `utils` |
| S4 | 低/中 | 类型定义 60 个但分散；`any` 使用 32 处、`as any` 12 处 | 类型检查虽通过，但传输/响应解析处仍有 `any`；建议新代码用 `unknown`+类型守卫，并规定公共类型放 `types.ts` / API 类型随 API 文件 |
| S5 | 低 | 页面目录与页面文件重名（`sniping/sniping.vue`、`victim/victim.vue`、`landing/landing.vue`、`index/index.vue`），但同目录又有 `ranking.vue`/`suspect.vue` 短名；`share.ts`/`share-card.ts` 同名族 | 建议在客户端规范中写明“页面默认 `<域>/<页面>.vue`，同域子页可短名”，避免下一位维护者猜命名规则 |
| S6 | 低 | 测试/脚本文件规范缺失：`client-uni` 无 ESLint/单测；`scripts/` 混合 `.mjs` 与 `.ts`；`check-runtime.mjs` 553 行过大；`format.ts` 注释称“不依赖 i18n”但实际 import `t` | 建议：统一脚本扩展名/入口；拆 `check-runtime`；修正 `client-core/src/utils/format.ts:1-5` 注释；补 store/组件测试与 lint |
| S7 | 低 | 全量 `ref` 41 次、`shallowRef` 0 次、`reactive` 1 次；原始值/只读对象都走 `ref` | 不影响功能；若按 Vue 3.5 性能规范，可对字符串/布尔/不可变大对象统一用 `shallowRef`，至少先在规范中写明取舍 |

### 8.6 规范评分（主观，供整改参考）

| 维度 | 评分 | 说明 |
|---|---:|---|
| 目录分层 | 8.5/10 | core/uni/pages/components/composables 清晰；uni 根目录散落 13 个文件 |
| 文件名规范 | 9/10 | `Mp*`、页面小写、store id kebab 全部通过；脚本扩展名/非 ASCII 资产例外 |
| SFC 约定 | 9.5/10 | 27/27 setup TS、26/27 scoped、props/emits 类型化、0 Options API |
| 函数/类型命名 | 9/10 | camelCase/PascalCase 扫描 0 违规、0 重名；类型放置规则需文档化 |
| 职责与文件大小 | 6.5/10 | 3 个 >800 行大文件；大页面/组件内联大量逻辑与样式 |
| 工程保障 | 5.5/10 | 有 type-check/smoke，但无 lint、无单测、runtime 脚本依赖真实后端 |

**建议下一步**：先把本节的命名/职责规则写进 `docs/client/frontend.md`（或新增 `docs/client/conventions.md`），再按 S1→S3→S2 的顺序做低风险整理；大组件拆分与缓存/竞态修复可以合并成同一个 PR 验收。

**统计方法**：`wc -l` 统计源文件；`defineStore`/`defineProps`/`defineEmits`/`export function`/`interface`/`type`/`class`/`ref` 等为词法扫描计数（注释/字符串中的字面量已按行规则排除，未做 AST 精确去重）；目录行数为递归统计。
