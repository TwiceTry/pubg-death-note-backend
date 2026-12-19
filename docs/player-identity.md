# 玩家标识：昵称与 pubgId 的分工

> 一句话：**凡是人能看到的（URL、页面、日志、报错）用昵称；凡是机器之间传的（请求参数、存储、关联键）用 pubgId。**
>
> 两者之间只有**一个**翻译点：`GET /players/resolve` 与 `POST /players/names`。

---

## 1. 为什么必须分开

昵称是**可变、不唯一**的；`accountId`（`account.xxx`）是**稳定、唯一**的。

历史上把昵称当主键用，导致四个持续存在的问题：

| 症状 | 根因 |
|---|---|
| 玩家改名后，`/n/旧名` 直接 404 | 昵称被当成标识 |
| 跨区同名（steam 的 A 与 kakao 的 A）查询有歧义 | 昵称不唯一 |
| 每改一次名，引用昵称的地方都要跟着改 | 可变值当标识 |
| 20+ 个接口各自 `findFirst({ nickname })`，行为不一致 | 没有单一翻译点 |

## 2. 边界表（改代码前先查这张表）

| 位置 | 用哪个 | 说明 |
|---|---|---|
| 客户端 URL `/n/:nickname` | **昵称** | 分享链接必须可读、可传播 |
| 管理端 URL `/admin/players/:nickname` | **昵称** | 同上 |
| 页面文案 / 表格 / 图表 | **昵称** | 接口响应必须带 `nickname` |
| 任务消息 / 日志 / 报错文案 | **昵称** | 「没有昵称为「X」的玩家」，不要漏 accountId |
| **XHR / fetch 的请求参数** | **pubgId** | 内部传输一律 ID |
| **接口路由参数** | **pubgId** | 昵称路由只做入口别名（见 §4） |
| 接口响应 | **pubgId + nickname 都带** | 前端不用为每行再调换名接口 |
| 数据库关联键（`user_id` / `killer_id` / `victim_id`） | **pubgId** | 已经正确，不要动 |
| 事件表里的 `killer_name` / `victim_name` | 昵称（**快照**） | 语义 = 事件发生时的名字；展示默认取当前名 |
| 分享链接 | **昵称** | 永久保留 |

> 昵称**可以冗余**（事件表、分析结果），但**不能当关联键**。

## 3. 请求链路

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant FE as 前端（web / uni-app）
    participant API as 后端
    participant DB as SQLite

    U->>FE: 打开 /n/TGLTN
    FE->>API: GET /players/resolve?nickname=TGLTN
    API->>DB: users.nickname（当前名）
    alt 当前名未命中
        API->>DB: user_info_history.nickname（曾用名）
    end
    API-->>FE: { pubgId, nickname, shardId, matchedBy }
    opt matchedBy = 'history'（改名了）
        FE->>FE: router.replace('/n/新名') 不刷新
    end
    FE->>FE: 会话缓存 { pubgId, nickname, shardId }

    loop 之后所有业务请求
        FE->>API: GET /.../id/{pubgId}/...
        API-->>FE: 数据 + nickname（展示用）
    end
    FE-->>U: URL 仍是昵称，屏幕也是昵称
```

关键点：**昵称只在「进 URL」和「上屏幕」两个边界出现**；中间全部是 pubgId。

## 4. 接口

### 4.1 昵称 → 玩家

```
GET /api/v1/players/resolve?nickname=TGLTN&shard=steam
```

| 参数 | 说明 |
|---|---|
| `nickname` | 必填。当前名或**曾用名**都能命中 |
| `shard` | 可选。跨区同名时用来消歧（`steam` / `kakao` / `psn` / `xbox`） |

**唯一命中**

```json
{
  "success": true,
  "data": {
    "message": "「TGLTN_old」是曾用名，现在叫「TGLTN」",
    "pubgId": "account.82bad007...",
    "nickname": "TGLTN",
    "shardId": "steam",
    "matchedBy": "history"
  }
}
```

**同名多人**（前端弹一次选择，或加上 `shard` 再来一次）

```json
{
  "success": true,
  "data": {
    "ambiguous": true,
    "candidates": [
      { "pubgId": "account.aaa", "nickname": "TGLTN", "shardId": "steam" },
      { "pubgId": "account.bbb", "nickname": "TGLTN", "shardId": "kakao" }
    ]
  }
}
```

**未找到** → `404`，`message` 里是**昵称**（不是 accountId）。

### 4.2 批量 ID → 昵称

```
POST /api/v1/players/names
{ "ids": ["account.aaa", "account.bbb"] }
```

```json
{
  "success": true,
  "data": {
    "message": "已解析 2 / 3 个",
    "items": {
      "account.aaa": { "nickname": "A", "shardId": "steam" },
      "account.bbb": { "nickname": "B", "shardId": "kakao" }
    },
    "missing": ["account.ccc"]
  }
}
```

- 单次最多 **200** 个（超过会明确提示，不静默截断）
- `missing` 里的 id = 库里真的没有这个账号，前端自行降级（显示截断的 accountId）
- 只查本地库，不发外部请求

## 5. 实现约束

1. **解析只查本地库**：`PlayerIdentityService.resolve()` 不调 PUBG API。
   写入路径（新建玩家）仍是 `UserService.resolveFreshByNickname()`。
2. **业务接口不接收昵称**：P2 之后所有 `:nickname` 路由降级为入口别名
   （内部 `resolve` 一次后转发到 `:pubgId` 版本），业务 service 的签名只有 pubgId。
3. **响应带 `nickname`**：列表/详情接口一次查出来，避免前端为每一行发起 N 次换名。
4. **报错用昵称**：`NotFoundException` 的 message 里不要出现 `account.xxx`。

## 6. 校验

```bash
node tools/check-identity-contract.mjs    # 接口契约（需要服务已启动）
node tools/check-frontend-paths.mjs       # 前端产物真的走了 ID（需要先构建两端）
node tools/check-route-parity.mjs         # /id 路由覆盖 /nickname 的每个子路径
node tools/check-client-api.mjs           # 客户端全接口 49 条用例（含非法参数）+ 耗时
cd client-uni && bun scripts/check-runtime.mjs   # 用户端真实逻辑（需服务已启动）
```

**用户端脚本为什么必须在 repo 里**：2026-12-17 客户端 `resolvePubgId` 请求的路径
少了前缀（`/api/v1/players/...` vs 后端 `/api/v1/pubg/players/...`），
类型检查、构建、产物 grep **全部通过**，只有真跑一次才 404。

**为什么需要第二个**：`vue-tsc` / `vite build` 通过不能证明前端改对了 ——
2026-12-17 就踩过：`frontend/src/api/death-note.ts` 里 7 个函数早已没有调用方
（`/n/` 迁到了 client-uni），改它们产物里自然 0 处 `/id/`。只有从 `index.html`
找到真正被加载的 js 再 grep 才算验证。

5 项：当前名解析、**曾用名解析（改名后老链接不 404）**、未知昵称 404 且文案用昵称、
批量换名命中与 `missing`、超过 200 个明确拒绝。脚本自己造数据并在 `finally` 里还原。

## 6.1 已迁移的 ID 路由

| 模块 | 新路径 | 旧路径（保留兜底） |
|---|---|---|
| 死亡笔记 | `/death-note/id/:pubgId/{available-dates,matches,snipers,opponents,victim/:victimPubgId,killed-by/:killerPubgId,match/:matchId/kill-details}` | `/death-note/nickname/:nickname/...` |
| 狙击 | `/sniping/id/:pubgId/{status,daily-ratio,find,flagged-ids,match-badges,match/:matchId,board,suspect/:suspect,suspect/:suspect/evidence,transitions}` | `/sniping/nickname/:nickname/...` |
| 管理端对局/开关 | `GET/PUT /pubg/tasks/players/:pubgId/{matches,stages}` | `/pubg/tasks/player/:nickname/...` |

两个模块都是「两个 controller + 一个 service」：

| 模块 | 单点识别 | 说明 |
|---|---|---|
| 死亡笔记 | `DeathNoteService.loadUser()` | `account.` 前缀走 `findUserById`，否则按昵称 |
| 狙击 | `SnipingService.resolveTarget()` | 同上；`sniper_targets.user_id` 就是 accountId |

新旧返回已用 `check-identity-contract` 断言一致（死亡笔记比较日期数、狙击比较 `matches` 与 `ready`）。

### 6.2 写操作为什么仍是昵称

`init` / `generate` / `incremental` / `delete` 这类**写操作保留昵称入参**，原因：

1. `init` 是「新建玩家」，此时库里还没有 pubgId —— 只能用昵称让官方接口解析；
2. 它们是管理端按钮，参数直接来自列表行（列表已返回 `pubgId` + `nickname`），
   不存在「URL 分享 / 改名后链接失效」的问题；
3. 真正的痛点在**读接口与 URL**，那部分已全部提供 ID 版本。

若将来要统一，`generate/delete` 可以再补 `_by_id` 变体，但优先级低。

### 6.3 前端 / 客户端怎么接（已落地）

两个端都在 **api 层**做一次翻译，**视图不用改**（继续传昵称）：

| 端 | 文件 | 行为 |
|---|---|---|
| web | `frontend/src/api/identity.ts` | `resolvePubgId()` 5 分钟缓存（小写 key + 当前名双写），`death-note.ts` 的 8 个函数改走 `/death-note/id/:pubgId` |
| 小程序/H5 | `client-core/src/api/identity.ts` | 同上，`death-note.ts` / `sniping.ts` 的 `base()` 改成 async，内部 `resolvePubgId()` |

要点：
- 客户端 `resolvePubgId` 会带上 `session.shard`，跨区同名时服务端直接命中，不返回 `candidates`；
  缓存 key 是 `昵称|shard`（不同区服不共用缓存），`shareCard` / `readNickFromQuery` /
  `withNickQuery` 也都会带 `shard`（否则跨区同名的小程序分享卡片会落错账号）
- `/players/resolve` 与 `/names` 是**公开只读**（不挂 admin 鉴权），否则客户端分享链接没法自己解析
- `withShard()` 在 ID 路径上不再需要（shard 只用于昵称消歧），已从这两处去掉

### 6.3.1 URL 里凡是「人」都用昵称（含子路径）

| URL | 昵称段 | ID 段 |
|---|---|---|
| `/n/<昵称>` | 玩家 | — |
| `/n/<昵称>/sniping` | 玩家 | — |
| `/n/<昵称>/sniping/ranking` | 玩家 | — |
| `/n/<昵称>/sniping/<嫌疑人昵称>` | 玩家 + 嫌疑人 | — |
| `/admin/players/<昵称>` | 玩家 | — |

嫌疑人 ID **不进 URL**：跳转时带 `?suspect=<id>&name=<昵称>`，页面把它转成
`/n/<昵称>/sniping/<嫌疑人昵称>`；解析回来时 `suspect` 直接传昵称（后端
`findSuspect` 先按 `suspectUserId` 查、查不到再按昵称/曾用名查，两种都认）。
缓存里拿不到昵称时降级显示 ID（不阻塞渲染）。

### 6.3.2 内部路由也带主体（`n=` / `shard`）与页面间跳转

uni-app H5 的路由是静态路径：启动时 `entry-path.ts` 会把地址栏临时写成内部路由
（`/n/pages/sniping/suspect?suspect=x`），随后页面 `syncPrettyUrl` 再改回漂亮 URL。

- `internalFromPath()` 返回的**每条**内部路由都带 `n=<玩家>` + `shard`（`withOwner()`）：
  直接打开 / 刷新 / 复制内部路由也能恢复「是谁的页面」（不再只靠 localStorage 的 session）
- 页面间跳转用 `withNickQuery('/pages/...')` 自动补 `n=<当前玩家>`
  （`index → victim`、`sniping → ranking`、`landing → index`、`MpShell` 切 tab）
- 嫌疑人内部路由只带 `?suspect=<一个值>`（不再同时塞 `name=` 重复一遍）：
  新链接里它是昵称、老链接里它是 accountId（页面自动换名）；从榜单/证据点进嫌疑人时
  仍带 `&name=<昵称>`（那时 `suspect` 是 ID，两者不同，不是重复）
- `?focus=<matchId>` 双向映射：`/n/<昵称>/sniping?focus=<matchId>` ↔ 内部路由
- 直接打开内部路由但 `n` 与 session 都为空 → 回落地页 `/n/`（不再显示「无主页面」）

### 6.4 改名后自动更正 URL

`resolve()` 返回 `matchedBy: 'history'` 时就地更正地址栏（不刷新、不进历史）：

| 端 | 位置 | 做法 |
|---|---|---|
| web 管理端 | `views/admin/PlayerDetailView.vue` 的 `canonicalizeNickname()` | `router.replace({ name, params: { nickname: 当前名 }, query })` |
| 小程序/H5 | `client-uni/src/url-sync.ts` 的 `canonicalizeNickname()` | 更新 `session.nickname`，下一次 `syncPrettyUrl` 写回新名；带竞态保护（只在会话仍是该旧名时改） |

解析失败时**不覆盖 URL** —— 让页面正常显示「找不到该玩家」，便于排查而不是静默跳到别处。

⚠️ **缓存 TTL 语义**：`resolvePubgId` 缓存 5 分钟。同一次会话里刚解析过旧名的话，
改名后 5 分钟内仍返回旧结果（不会误改 URL，只是不纠正）。老链接被纠正发生在
**新会话 / 缓存过期后** —— `client-uni/scripts/check-runtime.mjs` 里的改名用例
会先 `clearIdentityCache()` 还原这个前提。

### 6.5 旧昵称路由的下线条件

`/death-note/nickname/*`、`/sniping/nickname/*`、`/pubg/tasks/player/*` 现在只做
「入口兜底」（`loadUser()` / `resolveTarget()` / `getUserIdByNickname()` 内部识别）。
它们**不是死代码**：直接打开老分享链接、书签、外部引用都会打到这里。

下线需要同时满足：

1. 前端 / 客户端 / 管理端的所有 XHR 都已走 ID 路径（已经是）；
2. 线上访问日志里 `/nickname/` 的量降到 0（至少观察一个完整版本周期）；
3. `docs/admin/api.md` / `docs/client/api.md` 的旧路径章节删除。

在此之前**不要删**。删了老链接会 404，而客户端分享链接 `n/<昵称>` 是永久承诺。

### 6.6 报错文案口径

用户可见的 message 里**不出现 `account.xxx` 当人名**：

| 场景 | 文案 |
|---|---|
| 昵称解析不到 | `没有昵称或曾用名为「X」的玩家` |
| 按 ID 找不到（库里没有） | `库里没有这个玩家（account.ab…），请先在「死亡笔记」页新建` |
| 同名多个 | `「X」对应 N 个玩家，请带上 shard 或从候选里选` |

ID 只作为**定位提示**（截断显示），不承担"这是谁"的表达。

### 6.7 昵称被复用（当前名 / 曾用名重名）

真实会发生：

```
A 2026-05 用名 X        2026-10 改名成 A2
B                       2026-11 改名成 X
```

同一个 `/n/X` 有两种解释：**现在的 X（B）** 和 **当时叫 X 的 A（老分享链接）**。

`resolve()` 的处理：

```mermaid
flowchart TD
    N["/players/resolve?nickname=X&scene="] --> C["当前名命中<br/>users.nickname = X"]
    N --> H["曾用名命中<br/>user_info_history.nickname = X"]
    C --> M["合并候选（去重）<br/>current / history"]
    H --> M
    M --> K{"候选数"}
    K -- 1 --> P["返回 player"]
    K -- ">1 且有 scene" --> S["按场景过滤<br/>death-note: death_note_generations<br/>sniping: sniper_targets"]
    S -- "剩 1 个" --> P
    S -- "仍多个 / 都没数据" --> A["返回 candidates<br/>交给用户选"]
    K -- ">1 且无 scene" --> A
```

- **曾用名查询无论当前名是否命中都会执行**（原来只有「当前名未命中」才回退历史，
  会把老链接直接判给复用了名字的 B）
- 候选带 `matchedBy`：`current`（现在的名字）/ `history`（曾用名）
- `scene` 由调用方传：客户端 `death-note.ts` → `death-note`、`sniping.ts` → `sniping`；
  管理端 `admin.ts` → `death-note`
- 场景过滤**只在恰好剩 1 个时采用**；都（或都没）有数据就返回 `candidates`
- `candidates` 响应形如 `{ ambiguous: true, candidates: [{pubgId,nickname,shardId,matchedBy}] }`

**「交给用户选」的落点**

| 端 | 怎么做 |
|---|---|
| 客户端 | `bootstrap.ts` 注入 `setCandidateChooser`（`uni.showActionSheet`，最多 6 项）；`resolvePubgId` 遇到 ambiguous → 弹选择 → 选定后缓存并返回该候选；取消 → 抛错（错误带 `candidates`） |
| 管理端 | `PlayerDetailView.vue` 捕获 `err.candidates` → 页面顶部显示候选条（昵称 + 当前名/曾用名 + shard）→ 点击后 `router.replace` 到该候选的当前名；跨区同名则带 `?shard=`（`identity.ts` 的 resolve 会读地址栏 shard） |

### 6.8 批量换名（渲染时收集）

接口响应里**只有 pubgId、没有 nickname** 的字段（如管理端任务列表的子任务行
`c.userId`）—— 不要逐条请求昵称，用 `name-batch`：

| 端 | 文件 | 导出 |
|---|---|---|
| 客户端 | `client-core/src/api/name-batch.ts`（经 `@core` 导出） | `playerName(id)` / `lookupName(id)` / `ensureNames(ids)` / `clearNameCache()` |
| 管理端 | `frontend/src/api/name-batch.ts` | 同上 |

流程：

```
渲染 playerName(id)
  ├─ 缓存命中（TTL 5 分钟）→ 立即返回昵称
  └─ 未命中 → 返回占位（截断 ID）、把 id 放进 pending
      └─ 下一 tick（setTimeout 0）：合并本 tick 收集到的所有 id
         → POST /players/names（≤200/次，分块）
         → 写入响应式 Map → 模板自动更新
```

- **不要**在响应已带 `nickname` 的地方用它（直接渲染字段：零请求、零闪烁）
- 占位会先出现（截断 ID），几百毫秒后变昵称；要减少闪烁可在数据到手后
  `void ensureNames(ids)` 预热（管理端 `TaskListView` 展开子任务就是这么做的）
- 返回的是**当前昵称**；历史事件要「事件当时叫什么」不能用它（要读事件里的 name 快照）
- 单次请求上限 200，超过分块

### 6.9 性能：`users_nickname_idx` 与 in-flight 去重

- `users.nickname` 原来只有复合索引 `(shard_id, nickname)`，`resolve` 的
  `WHERE nickname = ?`（不带 shard）用不上最左前缀 → **全表扫 30 万行**（46ms/次）。
  每个客户端接口前都要 `resolvePubgId`，整页都被拖慢。
  迁移 `20261218000000_users_nickname_idx` 补上单列 `users_nickname_idx`：46ms → 3.5ms。
- 两端 `identity.ts` 的 `resolvePubgId` 加 in-flight 去重：同 nickname 的并发调用
  共用同一个 Promise（一页并发 8 个接口只发 1 次 `/players/resolve`）。
- `api/name-batch.ts`（见 §6.8）同理：同一 tick 收集到的 id 合并成一次 `/players/names`。

## 7. 分期

| 期 | 内容 | 状态 |
|---|---|---|
| P1 | `resolve` + `names` + 本文档 | ✅ 已完成 |
| P2 | 后端 20+ 路由加 `/id/:pubgId/*`，`:nickname` 降级为入口别名，service 去昵称依赖 | ✅ 死亡笔记 / 狙击 / 管理端读接口 |
| P3 | 前端 / 客户端改为 ID 请求；URL 入口 resolve + `router.replace` 更正 | ✅ |
| P4 | 收尾：报错文案、响应补齐 `pubgId`、前端全量切 ID | ✅ |