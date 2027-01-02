# 管理端接口

> 前缀 `/api/v1`，全部需要 `x-admin-token`（🔒）。
> 通用规则（鉴权、响应格式、分页、错误码、时区）见 `../conventions.md`。
> 管理端的页面设计与后端业务逻辑见 `frontend.md` / `backend.md`。

---

## 1. 任务与玩家 🔒

前缀 `/pubg/tasks`。**这一组是管理端主力接口**，共 25 个。

### 1.1 概览统计

```
GET /pubg/tasks/overview
```

管理端首页的 4 个 KPI。

**响应**

```json
{
  "success": true,
  "data": {
    "players": 3,
    "matches": 4106,
    "targets": 3,
    "levels": {
      "alarm":  { "rows": 34,  "accounts": 33  },
      "watch":  { "rows": 150, "accounts": 150 },
      "prelim": { "rows": 375, "accounts": 368 }
    },
    "runningTasks": 0
  }
}
```

> **每个档位为什么有两个数**
>
> `sniper_suspects` 的唯一键是 `(targetId, suspectUserId)` —— 同一个账号在
> 不同 target 下是两条独立记录。所以：
>
> - `rows` = **判定记录数**（同一人在多个 target 下算多条）
> - `accounts` = **不同账号数**（去重后的真实人数）
>
> 界面上人数是主数字，条数放副标题。只显示一个数会让管理员误解
> （alarm 34 条其实是 33 个人）。

### 1.1.1 嫌疑人下钻（跨 target · 按账号聚合）

```
GET /pubg/tasks/suspects?level=alarm&page=1&limit=50&search=andy
```

`level` 省略或 `all` 时返回三个档位的全部，可选 `alarm` / `watch` / `prelim`（其它值 → 400 `BAD_LEVEL`）。

- 查询参数 `search=<关键词>`：按**嫌疑人当前昵称 / 账号 ID（suspectUserId）/ 在盯的 target 昵称**
  不区分大小写过滤（与服务端聚合后的账号行匹配）；可与 `level` / `target` 叠加，`total` / `totalPairs` 为过滤后的数量。

**一个狙击仔可能同时盯多个死亡笔记玩家**（`sniper_suspects` 唯一键是
`(targetId, suspectUserId)`，同一账号在不同 target 下会有多行）。列表**按账号
（`suspectUserId`）合并为一行**：

- `level` = 该账号所有关系中最严重的档位（`alarm > watch > prelim`）；`level` 过滤按
  「最严重档位」分桶，同一个账号只会出现在一个档位里；
- `llr` = 最严重关系中的最高 LLR；`matches` / `kills` / `farKills` = 各关系合计
  （同一场同时遇到多个 target 会按关系重复计）；
- `lastSeenAt` = 各关系中最近出现时间；
- `targets[]` = 该账号的全部 target 关系明细（`suspectId` / `targetId` /
  `targetNickname` / `level` / `llr` / `matches` / `kills` / `farKills` / `lastSeenAt`），
  按档位严重度 → LLR 降序；`targetCount` = `targets.length`；
- 排序：最严重档位（alarm → watch → prelim）→ `llr` 降序 → 涉及对象数降序；
- `total` / `totalAccounts` 均为聚合后的账号数；`totalPairs` 是这些账号的关系总数
  （`> totalAccounts` 说明有人盯多个对象）；
- 查询参数 `target=<昵称>` 仍只返回该对象名下的关系（每个账号最多一条）；
- 兼容字段 `id` / `targetId` / `targetNickname` 取最严重的那条关系。

**响应**

```json
{
  "success": true,
  "data": {
    "items": [
      {
        "suspectUserId": "account.b1a0753c...",
        "nickname": "I-m_twist",
        "level": "alarm",
        "llr": 188.01,
        "matches": 206,
        "kills": 35,
        "farKills": 12,
        "lastSeenAt": "2026-12-19T16:16:21.000Z",
        "targetCount": 2,
        "targets": [
          {
            "suspectId": 807035,
            "targetId": 1,
            "targetNickname": "andySOSOS",
            "level": "alarm",
            "llr": 188.01,
            "matches": 166,
            "kills": 34,
            "farKills": 12,
            "lastSeenAt": "2026-12-19T16:16:21.000Z"
          },
          {
            "suspectId": 881203,
            "targetId": 2,
            "targetNickname": "TargetTwo",
            "level": "watch",
            "llr": 25.4,
            "matches": 40,
            "kills": 1,
            "farKills": 0,
            "lastSeenAt": "2026-12-18T10:00:00.000Z"
          }
        ],
        "id": 807035,
        "targetId": 1,
        "targetNickname": "andySOSOS"
      }
    ],
    "page": 1,
    "pageSize": 50,
    "total": 34,
    "totalPages": 1,
    "totalAccounts": 34,
    "totalPairs": 37
  }
}
```

### 1.1.2 单个嫌疑人（账号）详情：全部 target + 逐场证据

```
GET /pubg/tasks/suspects/account/:suspectUserId?targetId=1&limit=200
```

| 参数 | 说明 |
|---|---|
| `suspectUserId` | 账号 id（如 `account.b1a0753c...`；前端会 URL 编码） |
| `targetId` | 可选：返回哪个死亡笔记玩家的逐场证据；不传取最严重档位里 LLR 最高的那条关系 |
| `limit` | 逐场证据条数上限，默认 200、最大 500；按 `playedAt` 倒序 |
| 错误 | `targetId` 非法 → 400 `BAD_TARGET_ID`；账号查不到 → 404 `SUSPECT_NOT_FOUND`；该账号没有这个对象的关系 → 404 `TARGET_NOT_FOUND` |

**响应**

```json
{
  "success": true,
  "data": {
    "suspect": {
      "id": 807035,
      "targetId": 1,
      "targetNickname": "andySOSOS",
      "targetPubgId": "account.0593fc928a4040e990806e03a898fc13",
      "suspectUserId": "account.b1a0753c8b3a464da64279e4f594379f",
      "nickname": "I-m_twist",
      "formerNames": [],
      "targetCount": 2,
      "level": "alarm",
      "llr": 188.01,
      "llrTop1": 30.63,
      "llrJoint": 57.72,
      "llrDrop": 130.3,
      "specMatches": 146,
      "top1Count": 36,
      "jointCount": 23,
      "dropHits": 95,
      "kills": 34,
      "farKills": 12,
      "outOfZoneKills": 0,
      "suicideAfterTargets": 0,
      "logoutAfterTargets": 0,
      "encounter3Matches": 0,
      "followLandings": 0,
      "landingSamples": 0,
      "deaths": 7,
      "matches": 166,
      "firstSeenAt": "2026-06-24T15:33:04.000Z",
      "lastSeenAt": "2026-12-19T16:16:21.000Z"
    },
    "summary": {
      "targetCount": 2,
      "worstLevel": "alarm",
      "maxLlr": 188.01,
      "totalMatches": 206,
      "totalKills": 35,
      "totalFarKills": 12,
      "firstSeenAt": "2026-06-24T15:33:04.000Z",
      "lastSeenAt": "2026-12-19T16:16:21.000Z"
    },
    "targets": [
      {
        "id": 807035,
        "targetId": 1,
        "targetNickname": "andySOSOS",
        "targetPubgId": "account.0593fc928a4040e990806e03a898fc13",
        "level": "alarm",
        "llr": 188.01,
        "llrTop1": 30.63,
        "llrJoint": 57.72,
        "llrDrop": 130.3,
        "specMatches": 146,
        "top1Count": 36,
        "jointCount": 23,
        "dropHits": 95,
        "kills": 34,
        "farKills": 12,
        "outOfZoneKills": 0,
        "suicideAfterTargets": 0,
        "logoutAfterTargets": 0,
        "encounter3Matches": 0,
        "followLandings": 0,
        "landingSamples": 0,
        "deaths": 7,
        "matches": 166,
        "firstSeenAt": "2026-06-24T15:33:04.000Z",
        "lastSeenAt": "2026-12-19T16:16:21.000Z"
      }
    ],
    "selectedTargetId": 1,
    "evidence": [
      {
        "id": 933507,
        "suspectId": 807035,
        "targetId": 1,
        "matchId": "b55c4e4e-ecec-4049-a6a2-6efe00a3a8f6",
        "playedAt": "2026-12-19T16:16:21.000Z",
        "targetSec": 10.001,
        "medianDist": 5185.27,
        "encounters": 0,
        "landDelayS": null,
        "landDistM": null,
        "damage": 0,
        "kill": false,
        "dropOverlap": false,
        "top1": false,
        "joint": false,
        "p0Top1": 0.039245,
        "dropBaseRate": 0.0943,
        "mapName": "Tiger_Main",
        "gameMode": "solo",
        "matchType": "official"
      }
    ],
    "evidenceTotal": 146
  }
}
```

- 顶层 `suspect` = **当前选中 target 的完整字段** + 账号身份（`suspectUserId` / `nickname` /
  `formerNames` / `targetCount`）；`targets[]` 给该账号的全部关系（结构同上），供切换。
- `summary` 是跨 target 汇总：`worstLevel`（最严重档位）/ `maxLlr` / 合计
  `totalMatches` / `totalKills` / `totalFarKills`（按关系求和，同场同遇多人按关系重复计）/
  `firstSeenAt` / `lastSeenAt`。
- `selectedTargetId` 对应当前返回证据的关系；切换对象时带 `?targetId=` 重查即可，
  `limit` 可保持一致。
- 管理端专用（与列表同鉴权）；公开只读接口按玩家视角提供：`/api/v1/sniping/nickname/:nickname/suspect/:suspect`
  与 `/evidence`。
- `specMatches` 是 LLR 的分母（n），`evidenceTotal` 是该对象下全部证据条数；`evidence` 只返回最近 `limit` 条。
- 证据行带 `mapName` / `gameMode` / `matchType`（来自 `matches` 表，供管理端逐场表展示/筛选）；
  `p0Top1` / `dropBaseRate` 是逐场零假设值，保留用于离线复算。

### 1.2 死亡笔记列表

```
GET /pubg/tasks/death-note/list
```

**响应**

```json
{
  "success": true,
  "total": 2,
  "items": [
    {
      "nickname": "andySOSOS",
      "userId": "account.0593fc...",
      "isGenerated": true,
      "createdAt": "...",
      "matchCount": 1495,
      "lastSyncedAt": "..."
    }
  ]
}
```

### 1.3 新建玩家（不拉数据）

> **失败会返回 400**（不是 200 + `success:false`）。`code = INIT_FAILED`，
> `message` 是具体原因（昵称在本地库解析不到 / 已存在）。
> 前端因此不需要同时判断 `res.ok` 和 `body.success`。


```
POST /pubg/tasks/death-note/:nickname/init
```

**只建 generation 记录，不消耗比赛 API**。

昵称解析三级降级：

```
① users 表（已生成过的玩家）
      ↓ 未命中
② nickname_history（所有同场过的账号）
      ↓ 未命中
③ PUBG API 反查 1 次，成功则写入 users 表
```

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `nickname` | path | string | 是 |

**响应**

```json
{ "success": true, "userId": "account.0593fc...", "nickname": "andySOSOS", "source": "api" }
```

`source` 为 `local` 或 `api`。

**错误**

| 情况 | 返回 |
|---|---|
| 昵称已存在且已生成 | 400 `「xxx」已生成死亡笔记，请直接做增量更新` |
| 本地无、API 也查不到 | 400 `「xxx」在本地的玩家记录里没有，PUBG API 也查不到...` |

### 1.4 生成死亡笔记（走 API 全量拉取）

```
POST /pubg/tasks/death-note/generate/:nickname
```

从 PUBG API 拉取该玩家的全部对局。**消耗大量 API 配额**（每场约 2 次请求）。

### 1.5 增量更新

```
POST /pubg/tasks/death-note/incremental/:nickname
```

只拉最近的对局（约 100 场）。

### 1.6 刷新最新场次

```
POST /pubg/tasks/death-note/refresh-latest/:nickname
```

只对 **PUBG API 当前返回的场次**强制作一次重新下载 + 重解析；本地已有但 API
不再返回的旧场次**保留不动**（不会全量重下载）。

任务类型 `death_note_refresh_latest`（2026-12-16 由 `death_note_force_generate` 更名）。

> **兼容**：旧路径 `POST /pubg/tasks/death-note/force-generate/:nickname` 仍可用，
> 响应带 `Deprecation: true` 头 + `Link: rel="successor-version"`。
> 退场条件：管理端与外部调用方全部切到新路径后删除（历史任务行里的旧 type
> 仅作展示兜底，不需要数据迁移）。

### 1.7 删除玩家

```
DELETE /pubg/tasks/death-note/:nickname
```

**响应**

```json
{ "success": true, "deleted": { "generation": 1, "userMatches": 1495, "targets": 1 } }
```

### 1.8 同步本地数据

```
POST /pubg/tasks/sync-local-matches
```

读取 `game-data` 目录下的本地文件，**只入库，不解析**。零 API 消耗。

**请求体**（可选）

```json
{
  "userIds": ["account.0593fc..."],
  "rerun": { "stages": ["kills", "sniping"], "rebuild": "all" }
}
```

- 传 `userIds`：只给这些玩家建 `userMatch`（参赛者里没有他们的场次照样入库）
- 不传：处理全部本地文件，只写 `Match` 和 `UserMatch`
- `rerun`：同步完成后的解析接力方式（页面「同步并重跑」用它一次提交）
  - 省略：旧行为 —— 有新增/变更场次时自动接力一次 `rebuild: "none"` 的默认启用插件；
  - `false`：只同步，不接力；
  - `{ stages?, rebuild? }`：无论有没有新增场次，同步完成后都按指定插件/重跑方式启动管线任务
    （`stages` 省略 = 全部启用且 autoRun 的插件；未知插件名会在创建任务前返回 400）。
    任务结果会带 `relayTaskId / relayStages / relayRebuild / relayError`，同步任务
    `result.code = "sync.done"`（+ `params.total/processed/newMatches/...`）供任务列表统一展示。

**写什么 / 不写什么**

| | 同步 | 之后要做的 |
|---|:-:|---|
| `Match` / `UserMatch` | ✓ | — |
| `KillEvent` | ✗ | `POST /tasks/pipeline`（`stages:["kills"]`） |
| 狙击证据 | ✗ | `POST /tasks/pipeline`（`stages:["sniping"]`） |

**跳过已入库的场次** —— 判据是「Match 存在」（全局）或「这些玩家有 userMatch」
（限定玩家）。所以第二次执行通常只要 1 秒。

> 早期同步会顺带调 `finalizeMatchProcessing`（击杀 + 分析），
> 3796 场要 2h44m；拆开后同步只入库，快得多也更容易理解。

**响应**

```json
{ "success": true, "taskId": "cmwk4ixj...", "message": "同步任务已创建" }
```

### 1.9 解析管线

```
POST /pubg/tasks/pipeline
```

统一的「重解析」入口。取代了原来的 `reparse/all`、`reparse/user/:id`、
`telemetry/reparse/match/:id`、`kill-events/reparse`、`rebuild-sniping` 五个接口
—— 那五个只是「范围 × 阶段 × 重建档位」的不同组合。

**请求体**

| 字段 | 类型 | 必填 | 说明 |
|---|---|:-:|---|
| `scope` | `all` / `user` / `match` | ✓ | 跑哪些场次 |
| `targetId` | number | scope=user 时 | target id |
| `matchIds` | string[] | scope=match 时 | 对局 id 列表 |
| `stages` | string[] | | 只跑这些阶段，省略 = 全部启用的；未知/内部虚拟条目名 → 400；传 `sniping` 时依赖 `kills` 自动补齐 |
| `skip` | string[] | | 跳过这些（与 `stages` 互斥，`stages` 优先） |
| `rebuild` | `none` / `all` | | 默认 `none`；`all` = 清空本次参与且实现了 `resetState` 的插件旧结果（证据 / 嫌疑人 / 算法状态 / ingested / 档位变更历史）；旧值 `analysis` 仍兼容但等同 `all` |
| `plugin` | string | | 来源插件名（仅任务展示：单个插件重跑时标出「重跑分析 · 狙击分析」）；不参与执行选择 |

**`rebuild` 两档（统一重跑，不再保留旧算法档位历史）**

| 值 | 清什么 | 用途 |
|---|---|---|
| `none` | 不清 | 增量。已分析过的场次会被 `sniper_ingested` 跳过 |
| `all` | 证据 / 嫌疑人 / 算法状态 / ingested / 档位变更历史 | 重跑：全部从零重算 |

> 旧参数 `analysis`（曾用于保留 transitions）已合并进 `all`，仍接受但按 `all` 执行；任务参数落库时归一化为 `rebuild: "all"`。

**依赖自动补齐**

只传 `stages: ["sniping"]` 时，后端会按插件声明的 `requires` 递归补齐依赖（如 `kills`），
按管线 `order` 排好写入 `Task.params.effectiveStages` 与任务结果 `stages` ——「只跑分析」的
本意是「别跑我不关心的」，而不是「在没击杀数据的情况下硬跑分析」。预览接口返回的
`stages` 也是补齐依赖后的列表。

**常用组合**

| 场景 | 参数 |
|---|---|
| 只重算击杀 | `{ "scope": "all", "stages": ["kills"] }` |
| 改算法后重跑分析 | `{ "scope": "all", "stages": ["sniping"], "rebuild": "all" }` |
| 单个玩家的全部对局 | `{ "scope": "user", "targetId": 1 }` |
| 单场重解析 | `{ "scope": "match", "matchIds": ["34173c62-..."] }` |

**响应**

```json
{ "success": true, "taskId": "cmwufxn19...", "message": "管线任务已创建（scope=match）" }
```

任务参数会落到 `Task.params`，任务详情里能看到「这次到底跑了什么」。

> ⚠️ 耗时参考：全量 3,753 场约 **68 分钟**（单场 1.06 秒：读取 595ms + 入库分析 339ms）。
> 只跑 `kills` 会快很多（不跑分析），但仍要解压每场遥测。

### 1.9.1 可用的阶段

```
GET /pubg/tasks/pipeline/stages
```

前端据此渲染多选框 —— 新增一个分析插件后这里会自动多一项，**前端不用发版**。

```json
{
  "stages": [
    { "name": "kills", "order": 1, "enabled": true },
    { "name": "sniping", "order": 10, "enabled": true, "requires": ["kills"] }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `name` | 唯一标识，传给 `POST /pipeline` 的 `stages` |
| `order` | 执行顺序（小的先跑） |
| `enabled` | 是否启用（false 的不会跑） |
| `requires` | 依赖的前置阶段（只传子集时会被自动补齐） |

> 这里只列真实 analyzer（`runner.list()`），**不含内部虚拟条目 `match_ingest`**（比赛拉取）。
> 要拿「含基础能力」的完整插件清单，用 `GET /tasks/pipeline/config` 的 `stages`。

### 1.9.2 插件管线：全局开关 / 预览 / 清空

插件是可开关的（插件体系见 [`../plugins.md`](../plugins.md)）。这组接口让管理端
**不需要知道有哪些插件** —— 清单由后端给，前端照着渲染。

**读全局开关**

```
GET /pubg/tasks/pipeline/config
```

```json
{
  "enabledStages": ["match_ingest", "player_profile", "kills", "sniping"],
  "stages": [
    {
      "name": "match_ingest", "label": "比赛拉取", "order": -10,
      "core": true, "internal": true, "autoRun": false,
      "outputScope": "target", "summary": "none",
      "tables": ["matches", "user_matches"]
    },
    {
      "name": "player_profile", "label": "玩家档案", "order": 0,
      "core": true, "summary": "none", "tables": ["nickname_history"]
    }
  ]
}
```

`core: true` 的插件**不可关闭**（`player_profile` / `kills` / `glossary`，以及
`StagePrefService.INTERNAL_PLUGINS` 的内部虚拟条目 `match_ingest`）—— 关掉等于
「采集停摆」。所以它们不进 `enabledStages`（存的时候就被过滤掉），读取时再由
`globalEnabled()` 补回来。

`match_ingest`（比赛拉取）不是 `MATCH_ANALYZERS` 里的分析插件：
`autoRun: false` 不进每场管线、`schedulable: false` 不能建定时任务、
`internal: true` 不支持 `POST /pubg/plugins/match_ingest/reanalyze`（400）；
但它出现在插件清单（插件页「基础能力」）和 `overview` 里（见附录 E），
且 `outputScope: 'target'` —— 总览返回汇总 + 每位死亡笔记用户的指标。

> 这个「存的过滤掉、读的补回来」不对称，曾经让新加的 core 插件静默不执行：
> 库里存的是旧白名单，`roster` 不在里面 → 被过滤 → 日志里连一行都没有。

**写全局开关**

```
PUT /pubg/tasks/pipeline/config
{ "enabledStages": ["roster", "kills"] }     // 没列的 = 关闭
```

> ⚠️ **只影响「以后跑哪些」，不删已有数据。** 关掉 `sniping` 之后
> `sniper_match_evidence` 一条不少，只是不再新增。

**预览影响范围（不建任务、不写库）**

```
POST /pubg/tasks/pipeline/preview
{ "scope": "all", "mode": "rebuild" }
```

`rebuild` 不可逆，确认框必须说清「要清掉多少条」—— 只写「该模式会先清空已有
分析结果」不够：实测一次误操作把 139,015 条证据清成 307 条，跑了 40 分钟才恢复。

**单个玩家的插件开关**

```
GET /pubg/tasks/player/:nickname/stages
PUT /pubg/tasks/player/:nickname/stages   { "disabledStages": ["sniping"] }
```

`stages` 只列**全局启用**的插件（全局关掉的不该出现在玩家选项里），
其中 `core: true` 的（`player_profile` / `kills` / `glossary` / 内部虚拟条目 `match_ingest`）
不可关闭，`PUT` 里传了也会被过滤掉。
**只能减不能加** —— 传一个全局没开的插件会被忽略。

**清空某个插件的数据（破坏性）**

```
POST /pubg/tasks/pipeline/plugins/:name/purge
→ { "plugin": "kills", "deleted": 7659 }
```

删除该插件 `tables` 声明的所有行。前端是**二次确认框**：弹窗里列出将被清空的表名
（由 `GET /tasks/pipeline/plugins` 的 `tables` 提供），**并且要求手打插件中文名**
（`confirmDialog({ requireInput: st.label })`）才能提交 —— `kills` 的表有几十万行，
误点一下就是不可逆的。

> 2026-12-05 更正：这里曾写成「没有输入框」，是错的 —— 代码里明确用了 `requireInput`。
>
> 内部虚拟条目 `match_ingest` 没有 `purge()`（它写的是基础表 `matches` / `user_matches`），
> 调用返回 400 `PURGE_FAILED`；前端本来也不会显示清空按钮（`canPurge: false`）。

### 1.12 首页推荐位（打星）

```
POST /pubg/tasks/death-note/:nickname/featured
{ "featured": true, "order": 0 }
→ { "userId": "...", "featured": true, "featuredOrder": 0 }
```

把某个玩家挂到客户端落地页（`/n/`）或取消。**只改 `death_note_generations`
上的标记** —— 推荐位不是独立概念，它是「这个玩家的死亡笔记」的一个展示属性。

客户端读取走 `GET /death-note/featured?limit=8`（见 [`../client/api.md`](../client/api.md)），
按 `featuredOrder` 升序、只返回**已生成**笔记的玩家。

### 1.13 本地数据总览

```
GET /pubg/tasks/local-matches
```

数据页的主题数据。

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `userId` | query | string | | 死亡笔记用户的 pubgId（`account.xxx`）：只看 `user_matches` 里他参与的对局，`items` / 所有 totals / missing 天数都按该用户口径（前端「数据 → 比赛」页顶部 tab） |

**响应**

```json
{
  "success": true,
  "items": [ {
    "date": "2026-12-02",
    "matchFiles": 19, "telemetryFiles": 19, "replayFiles": 16,
    "inDb": 19, "excluded": 3,
    "matchBytes": 2159976, "telemetryBytes": 24706626, "replayBytes": 1800637
  } ],
  "totalDates": 185,
  "totalFiles": 4985,
  "totalInDb": 4985,
  "totalTelemetry": 4985,
  "totalReplay": 4882,
  "totalExcluded": 103,
  "totalBytes": 7864579228,
  "missingDb": 0,
  "missingTelemetry": 0,
  "missingReplay": 0,
  "range": { "from": "2026-06-16", "to": "2026-12-20" }
}
```

- `items[]` 三种原始数据的文件数/字节数：`matchFiles`（`match-data`）、
  `telemetryFiles`（`telemetry-data`，`.json.zst` / `.json.gz` / `.json`）、
  `replayFiles`（`replay-data`，2D 回放）；`excluded` 是该日默认剔除的场次数（非 BR 模式
  无 2D 回放 / 缺对局数据 / 缺遥测，2026-12-20 加）；
- `totalReplay` / `totalExcluded` / `missingReplay`：有回放场次数、默认剔除总数、
  「缺回放的天数」（缺失判断已扣掉 `excluded` 场次）；
- 三种数据是否齐全看 `totalTelemetry` / `totalReplay` / `totalInDb` vs `totalFiles`。

### 1.14 某天本地数据明细

```
GET /pubg/tasks/local-matches/:date
```

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `date` | path | string | 是（`YYYY-MM-DD`） |
| `userId` | query | string | 只保留该死亡笔记用户（pubgId）参与的对局（可选） |

- 每项含 `matchId` / `playedAt` / `mapName` / `gameMode` / `matchType` / `playerCount` /
  `inDb`（已入库）/ `hasData` / `hasTelemetry` / `hasReplay`（三种原始数据是否落盘）/
  `excluded` / `excludeReason`（默认剔除标记与原因）；`hasReplay` 是 2026-12-19 加的，
  其余三项 + 剔除字段 2026-12-20 加。

### 1.14.9 玩家标识：昵称 ↔ pubgId

```
GET  /players/resolve?nickname=TGLTN&shard=steam
POST /players/names   { "ids": ["account.aaa", ...] }   // ≤200
```

- `resolve`：当前名或**曾用名**都能命中；命中曾用名时返回 `matchedBy:"history"`
  与**当前**昵称（前端据此把 URL 换掉，老分享链接不会 404）；同名多人返回 `candidates[]`
- `names`：批量 ID → 昵称，只查本地库；未知 id 进 `missing`
- 完整语义与边界见 `docs/player-identity.md`

### 1.15 名册分页

```
GET /pubg/tasks/nicknames
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | 50 | 每页条数 |
| `search` | query | string | — | 昵称模糊搜索 |
| `changedOnly` | query | `true` | — | 只看改过名的 |

**响应**

```json
{
  "success": true,
  "items": [
    {
      "pubgId": "account.003620e3...",
      "nickname": "Toujours-Cheng",
      "namesCount": 1,
      "lastSeenAt": "2026-11-17T13:05:35.000Z",
      "lastCheckedAt": null,
      "changeCount": 0
    }
  ],
  "total": 2410,
  "page": 1,
  "pageSize": 50,
  "totalPages": 49,
  "ms": 3
}
```

### 1.16 某人昵称历史

```
GET /pubg/tasks/nicknames/:pubgId/history
```

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `pubgId` | path | string | 是 |

### 1.15.1 名册返回的档案字段

`GET /pubg/tasks/nicknames` 的每条记录在 2026-12-16 之后多了档案字段
（由昵称巡检写入，不额外请求）：

| 字段 | 说明 |
|---|---|
| `shardId` | 所在区服（`steam` / `kakao` / `psn` / `xbox`） |
| `clanId` / `clanTag` / `clanName` | 当前战队；tag/名称来自 `clans` join（还没同步则为 `null`） |
| `clanLevel` / `clanMemberCount` | 战队等级 / 官方成员数 |
| `banType` | `Innocent` / `TemporaryBan` / `PermanentBan`；`null` = 还没巡检到 |
| `profileUpdatedAt` | 上次从 players 接口取到档案的时间 |

### 1.15.2 战队列表

```
GET /pubg/tasks/clans?page=1&limit=20&search=&filter=all|synced|pending|failed
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | 20 | 每页条数（≤200） |
| `search` | query | string | — | 匹配 clanId / 名称 / tag |
| `filter` | query | string | `all` | `synced`（已同步）/ `pending`（未查过）/ `failed`（`fail_count>0`） |

**响应**

```json
{
  "success": true,
  "items": [
    {
      "clanId": "clan.09b592136b984e53bea62e41bdf2f3fc",
      "name": "77iio",
      "tag": "0312",
      "level": 16,
      "memberCount": 98,
      "shardId": "steam",
      "players": 1,
      "lastCheckedAt": "2026-12-17T00:59:38.000Z",
      "nextCheckAt": "2026-12-24T00:59:38.000Z",
      "failCount": 0,
      "lastError": null
    }
  ],
  "total": 62,
  "page": 1,
  "pageSize": 20,
  "totalPages": 4,
  "counts": { "all": 62, "synced": 61, "pending": 1, "failed": 1 }
}
```

> `players` 是**库里**属于该战队的账号数（`users.clan_id` 分组），
> 与官方 `memberCount`（全战队人数）不是一回事。

### 1.15.3 某战队的库内玩家

```
GET /pubg/tasks/clans/:clanId/players?limit=50
```

返回 `items[]`：`pubgId` / `nickname` / `shardId` / `banType` / `profileUpdatedAt`，外加 `total`。

### 1.15.4 重新识别玩家区服

```
POST /pubg/tasks/players/:pubgId/shard/redetect
{ "shard": "kakao" }        // 可选：作为优先候选
```

同族两个 shard 各查一次，取「最近对局更多」的那个。

```json
{
  "success": true,
  "message": "区服保持 steam（最近对局 243 场）",
  "shard": "steam",
  "matches": 243,
  "changed": false
}
```

### 1.15.5 新建/生成时的区服参数

```
POST /pubg/tasks/death-note/:nickname/init?shard=kakao
POST /pubg/tasks/death-note/generate/:nickname?shard=kakao
```

- 不传 → 用 `PUBG_DEFAULT_SHARD`（默认 `steam`）
- 所选 shard 查得到人但**最近对局为 0** → 自动试同族另一个（`steam↔kakao` / `psn↔xbox`），
  那边有对局就以那边为准，`init` 响应里 `corrected=true` 且 message 写「已按对局纠正区服为 xxx」
- 非法值直接 400，不会静默回退

### 1.17 任务列表

```
GET /pubg/tasks/list
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | 20 | 每页条数 |
| `status` | query | string | — | `pending` / `running` / `completed` / `failed` / `cancelled` |
| `type` | query | string | — | 任务类型，**逗号分隔多个**（`pipeline_analyze,death_note_*`） |
| `archived` | query | `1` | — | 是否包含已归档任务。归档 = 超出按类型保留量的历史任务，30 天后真删 |
| `trigger` | query | string | `all` | 触发来源：`manual` / `scheduled` / `auto` / `resume` / `all`（非法值 400 `BAD_TRIGGER`） |
| `configId` | query | string | — | 定时配置 id（只返回该配置触发的任务；任务页从定时页 `?config=<id>` 跳转时传） |

**响应**

```json
{
  "success": true,
  "items": [
    {
      "id": "cmwk4ixj...",
      "type": "death_note_incremental_update",
      "status": "completed",
      "progress": 100,
      "paused": false,
      "archived": false,
      "trigger": "scheduled",
      "configId": "daily_incremental",
      "createdAt": "...",
      "completedAt": "...",
      "result": { "message": "..." }
    }
  ],
  "total": 42,
  "page": 1,
  "pageSize": 20,
  "totalPages": 3,
  "counts": { "pending": 0, "running": 0, "completed": 40, "failed": 2 }
}
```

> 任务对象现在固定带 `paused` / `archived` / `trigger` / `configId` 四个字段
> （见 `admin/data.md §2.1`）。`trigger` 用于任务页来源徽标与筛选；`configId` 是定时配置
> 反查（定时页「最近一次执行」点击跳 `/admin/tasks?config=<id>`）。

### 1.18 单个任务

```
GET /pubg/tasks/:taskId
```

**响应**（`data.task`，只列与状态轮询相关的字段）

```json
{
  "id": "cmwk4ixj...",
  "type": "sync_local_matches",
  "status": "running",
  "progress": 42,
  "phase": "同步比赛文件",
  "done": 1645,
  "total": 3917,
  "elapsedMs": 734000,
  "heartbeatAgeMs": 2100,
  "error": null,
  "result": null
}
```

`phase` / `done` / `total` **不落库**，来自进程内的进度表（见 `backend.md §5`）：
只在 pending/running 时有值，进程重启后为空（此时任务本身也会被判失败）。

`queue` 是**队列统计**（一次 groupBy 算本页所有任务）：

```json
"queue": { "total": 80, "done": 9, "failed": 1, "skipped": 0, "pending": 70, "running": 0 }
```

前端靠 `queue.pending > 0 && status === 'failed'` 决定要不要显示「续跑」按钮 ——
任务终结了但队列里还有没跑的场次，才值得续。没有工作项的任务给 `null`。

### 1.22 某玩家对局列表（管理端）

```
GET /pubg/tasks/player/:nickname/matches
```

玩家详情页的表格数据。

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | — | 必填 |
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | **30** | 每页条数 |
| `filter` | query | string | `all` | `all` / `no-analysis` / `no-sniping` / `no-kills` / `no-meta` |
| `from` | query | string | — | 日期起 |
| `to` | query | string | — | 日期止 |
| `team` | query | string | — | `solo` / `duo` / `squad` |
| `view` | query | string | — | `tpp` / `fpp` |
| `type` | query | string | — | 对局类型：`official` / `competitive` / `event` / `arcade` / `airoyale` / `tutorialatoz` / `custom` |
| `wins` | query | `1` | — | 只看吃鸡（**参数名是 `wins`，不是 `onlyWin`**） |
| `search` | query | string | — | 比赛 ID 片段（不区分大小写，`matchId contains`；与其它维度筛选叠加，分面计数不受影响） |

> 新前端走 `GET /pubg/tasks/players/:pubgId/matches`（按 `pubgId` 更稳定），参数与响应同上，同样支持 `search`。

### 1.23 进行中任务（任务中心）

```
GET /pubg/tasks/active
```

未结束的任务（`pending` + `running`），管理端左下角「任务中心」用。

**为什么需要它**：原来前端只能拿着自己的 `taskId` 每秒轮询 `/tasks/:id`，
组件一卸载那个定时器就没了 —— 40 分钟的同步切个页就再也看不到进度，
也看不到结果。

**响应**

```json
{
  "success": true,
  "data": {
    "count": 1,
    "items": [
      {
        "id": "cmwk4ixj...",
        "type": "sync_local_matches",
        "status": "running",
        "progress": 42,
        "phase": "同步比赛文件",
        "done": 1645,
        "total": 3917,
        "elapsedMs": 734000,
        "heartbeatAgeMs": 2100,
        "createdAt": "...",
        "startedAt": "..."
      }
    ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `elapsedMs` | 从 startedAt（没有则 createdAt）到现在 |
| `heartbeatAgeMs` | 距最后一次心跳多久；`> 60000` 说明可能卡住（后端 5 分钟才判失败） |
| `phase` / `done` / `total` | 阶段与计数，进程内易失 |

> 路由注册顺序：`active` **必须**写在 `:taskId` 之前，否则会被当成
> `taskId=active` 查库然后 404。

### 1.24 取消任务

```
POST /pubg/tasks/:taskId/cancel
```

**协作式取消**：库里状态立刻变 `cancelled`，执行侧在下一个检查点停下：

```
POST cancel
  → tasks.status = cancelled（立即）
  → 装饰器每秒轮询 isTaskCancelled → AbortController.abort()
  → 业务循环 checkCancelled() 抛 AbortError
  → executeTask 看到 cancelled，跳过写结果
```

所以「取消成功」= **已受理**，不保证当前这一场立刻中断。已经写入的数据不回滚。

**响应**

```json
{
  "success": true,
  "data": {
    "message": "已取消，执行侧会在下一个检查点停止",
    "task": { "id": "...", "status": "cancelled", "completedAt": "..." }
  }
}
```

**错误**

| 状态 | code | 含义 |
|---|---|---|
| 404 | `TASK_NOT_FOUND` | 任务不存在 |
| 409 | `TASK_ALREADY_FINISHED` | 已经是终态（完成/失败/已取消） |

> 幂等性：重复取消不会报 500，第二次会得到 409 + 当前状态，
> 前端据此把「取消」按钮收起即可。

### 1.25 暂停任务（可逆）

```
POST /pubg/tasks/:taskId/pause
```

**与取消的本质区别**：暂停可逆，取消不可逆。

暂停语义是「**当前工作项跑完就不再取下一个**」，不中断正在跑的那一场 ——
单场（解压 + `JSON.parse`）是同步原子操作，中途打断得不到好处，
反而可能留下半写状态。

队列里的 `pending` **全部保留**，随时可以继续。

**响应**

```json
{
  "success": true,
  "data": {
    "message": "已暂停，当前这一项跑完后停止",
    "task": { "id": "...", "status": "running", "paused": true }
  }
}
```

**错误**

| 状态 | code | 含义 |
|---|---|---|
| 404 | `TASK_NOT_FOUND` | 任务不存在 |
| 409 | `TASK_NOT_RUNNING` | 已经结束（完成/失败/取消），没有可暂停的东西 |

> `paused` 是独立字段，不是 `status` 的取值 —— 暂停期间 `status` 仍是 `running`。

### 1.26 继续任务

```
POST /pubg/tasks/:taskId/resume
```

把 `paused` 置回 false，消费循环在下一轮接着取下一条。

**响应**

```json
{
  "success": true,
  "data": { "message": "已继续", "task": { "status": "running", "paused": false } }
}
```

### 1.27 全局暂停 / 恢复

```
POST /pubg/tasks/pause-all
Content-Type: application/json

{ "paused": true }     // 省略 body 等价于 true
```

一次停掉**所有**任务的消费（各任务的 `paused` 字段不动）。

只放内存、不落库 —— 重启后任务本来就已经停了，不需要「记住全局暂停」。
单任务暂停是落库的，两者语义不同。

**响应**

```json
{ "success": true, "data": { "globalPaused": true, "message": "已全局暂停" } }
```

### 1.28 任务能力清单

```
GET /pubg/tasks/types
```

生产者与消费者的契约：前端据此知道「有哪些任务类型、占哪个资源池、
是否需要参数」，不用再维护一份写死的中文名映射。

**响应**

```json
{
  "success": true,
  "data": {
    "types": [
      {
        "type": "reparse_all",
        "label": "重解析全部",
        "hint": "所有比赛：击杀入库 + 跑分析",
        "resource": "cpu",
        "chunked": true,
        "exclusive": true
      }
    ],
    "scheduler": {
      "cpu":  { "running": 1, "limit": 1, "waiting": 1 },
      "db":   { "running": 0, "limit": 1, "waiting": 0 },
      "io":   { "running": 0, "limit": 3, "waiting": 0 }
    },
    "globalPaused": false
  }
}
```

`scheduler` 是实时快照 —— **`waiting > 0` 说明有任务在排队**，
前端据此解释「为什么我的任务一直 pending」。

### 1.29 只重算击杀事件

```
POST /pubg/tasks/pipeline
{ "scope": "all", "stages": ["kills"] }
```

只跑 `kills` 这一个阶段（遥测 → KillEvent），**不跑分析**。

| 场景 | 参数 |
|---|---|
| 击杀判定逻辑改了（武器归属、队伍过滤、时间窗） | `{ "scope": "all", "stages": ["kills"] }` |
| 狙击分析算法改了 | `{ "scope": "all", "stages": ["sniping"], "rebuild": "all" }` |
| 遥测重拉了，击杀和分析都要重算 | `{ "scope": "all" }` |

分析是重活（每场几百毫秒到几秒），击杀只是写库（几十毫秒）。
只改击杀时只传 `kills` 能省掉绝大部分时间。

**注意**：只跑 `kills` 时**不会**更新 `analyzedAt` —— 管理端的
「已解析 / 未解析」筛选因此能筛出「击杀变了但分析还没跟上」的场次。

**响应**

```json
{ "success": true, "data": { "message": "管线任务已创建（scope=all）", "taskId": "..." } }
```

### 1.30 补充历史 2D 回放（PUBG Bridge）

给老版本部署的历史对局补 2D 回放：只扫描 `matches` 里缺回放（`replay_status` 为空/error，或 `ok` 但文件丢失）且未剔除的场次，
从本地遥测流式取 canonical matchId → 调 PUBG Bridge web-replay → 落盘 `game-data/replay-data/{UTC 日期}/{uuid}.json.zst` →
回写 `replay_*` 列并同步 `excluded / exclude_reason`。不消耗 PUBG API Key，不重抓对局/遥测，不改分析结果。

```
GET  /pubg/replay-backfill/preview
POST /pubg/replay-backfill/run      { "retryUnavailable"?: boolean, "limit"?: number }
```

**预览响应**（`preview`）

```json
{
  "total": 5076, "ok": 0, "unavailable": 0, "failed": 0, "unknown": 5076,
  "excluded": 103, "pending": 4973, "unsupported": 0,
  "estimatedSeconds": 2736, "activeTask": null
}
```

- `pending` 为本次待处理数（`replay_status` 空/error，或 `ok` 但文件缺失；`retryUnavailable=true` 时含 `unavailable`）；
- `unsupported` 为待处理中的非 BR 模式场次（`arcade` / `event` / `tutorialatoz`，直接标 unavailable，不发请求）；
- `activeTask` 为当前排队/运行中的 `replay_backfill` 任务（含 `id/status/progress/phase/done/total`），没有则 `null`。

**发起响应**（`run`）

```json
{ "success": true, "data": { "taskId": "cmx…", "alreadyRunning": false, "message": "已创建补充 2D 回放任务" } }
```

- 已有 `replay_backfill` 任务运行/排队时不会重复创建，返回已有 `taskId` + `alreadyRunning: true`；
- 任务固定 2 并发、每场间隔 150ms；只更新 `matches.replay_*` / `excluded` 与回放文件；取消后已完成场次保留，再次调用自动续补；
- 结果 `code = "replay.backfill.done"`，`params = { total, ok, skipped, unavailable, failed }`；
  **任务本身完成即 `success:true`**（部分场次失败体现在 `failed` 与文案里，不会把整条任务标 failed）；
- 无本地遥测文件且无 `replay_canonical_id` 的场次会记录 `replay_status=error`、`replay_last_error=no_canonical_match_id`，计入 `failed`，下次可重试。

### 1.31 地图死亡记录（map_deaths 插件）

可选分析插件 `map_deaths` 的展示接口（需 admin token）。从遥测 `LogPlayerKillV2` /
`LogPlayerKill` 的 `victim.location` 或 2D 回放 `f` 事件（`y=0` 为死亡）提取每场死亡位置，
按地图世界尺寸归一化到 `[0,1]`，写 `map_death_events` 表；页面把点标记到 8192×8192（8K）高清底图上（Chimera/Summerland 无官方 8K 保留 4K）。

**展示口径（2026-12-31 收紧）**：管理端只展示「已生成死亡笔记的玩家」
（`death_note_generations.is_generated = 1`）自己的死亡位置，不展示同场其他玩家的死亡；
`players` 返回这些玩家及各自死亡数，`maps/matches/points` 均可传 `playerId` 只看其中一个
已生成玩家（传未生成玩家 id 返回空结果，不会越权）。

```
GET /pubg/map-deaths/players
GET /pubg/map-deaths/maps?playerId=
GET /pubg/map-deaths/matches?mapName=&playerId=&search=&limit=
GET /pubg/map-deaths/points?mapName=&matchId=&playerId=&search=&from=&to=&limit=
```

**已生成玩家列表响应**（`players`）

```json
{
  "players": [
    { "userId": "account.0593fc...", "nickname": "andySOSOS", "deaths": 109 }
  ],
  "totalDeaths": 109
}
```

**地图列表响应**（`maps`）

```json
{
  "maps": [
    {
      "mapName": "Baltic_Main",
      "label": "艾伦格",
      "imageUrl": "/maps/Baltic_Main.webp",
      "worldSize": 816000,
      "deaths": 26,
      "matches": 25
    }
  ],
  "totalDeaths": 109,
  "totalMatches": 108
}
```

- `imageUrl` 为高清俯视底图（`frontend/public/maps/<MapName>.webp`，8192×8192 8K；Chimera/Summerland 无官方 8K 保留 4096；无底图的地图返回 `null`）；
- `worldSize` 为地图边长（厘米）：8×8km=816000、4×4km=408000、3×3km=306000、2×2km=204000；坐标归一化时 816000 档乘 0.99609375 与底图对齐；
- `deaths` 只统计已生成玩家（或 `playerId` 指定的已生成玩家）的死亡标注；只返回有死亡标注的地图。

**对局列表响应**（`matches`）

```json
{
  "total": 26,
  "matches": [
    {
      "id": "d3f6…",
      "mapName": "Tiger_Main",
      "mapLabel": "泰戈",
      "playedAt": "2026-12-30T07:29:23.382Z",
      "gameMode": "squad",
      "matchType": "official",
      "deathCount": 85
    }
  ]
}
```

按 `playedAt` 倒序返回有「已生成玩家」死亡记录的对局，最多 200 场；`search` 按比赛 ID 片段过滤；
`deathCount` 只统计已生成玩家（或 `playerId` 指定玩家）在该场的死亡次数（不再统计同场其他玩家）。

**死亡点响应**（`points`）

```json
{
  "mapName": "Tiger_Main",
  "mapLabel": "泰戈",
  "imageUrl": "/maps/Tiger_Main.webp",
  "worldSize": 816000,
  "hasImage": true,
  "total": 26,
  "returned": 26,
  "truncated": false,
  "deaths": [
    {
      "id": 1,
      "matchId": "d3f6…",
      "mapName": "Tiger_Main",
      "victimId": "account.0593fc...",
      "victimName": "andySOSOS",
      "killerId": "account.…",
      "killerName": "Onsu_Ace",
      "weaponId": "WeapWinchester_C",
      "damageReason": "TorsoShot",
      "distance": 1938.65,
      "distanceM": 19,
      "x": 504456.125,
      "y": 511816.625,
      "z": 6566.28,
      "xNorm": 0.61575,
      "yNorm": 0.62486,
      "isSuicide": false,
      "isTeamKill": false,
      "isHeadshot": false,
      "timestamp": "2026-12-20T10:26:09.707Z",
      "source": "telemetry"
    }
  ]
}
```

- 必须提供 `mapName` 或 `matchId`，否则 400；
- `playerId` 可选：只返回该已生成死亡笔记玩家的死亡点；不传时返回全部已生成玩家的死亡点（仍不包含同场未生成玩家）；
- `matchId` 指定单场；不传时按地图返回最近死亡点（默认 `limit=5000`，上限 10000，`truncated` 表示是否被截断）；
- `search` 按死者 / 击杀者昵称或账号 ID（不区分大小写）过滤；
- `from` / `to` 为 ISO 时间，按死亡时间过滤；
- `source`：`telemetry`（遥测精确坐标 + 武器/距离/爆头）或 `replay`（2D 回放兜底，坐标精度 <1m）；
- 同一玩家同场多次死亡（复活后再死）会按时间保留多条记录。

> 插件总览 `GET /pubg/plugins/map_deaths/overview` 额外返回指标：`deaths`（死亡标注）、`matches`（覆盖场次）、`maps`（覆盖地图）。

### 1.32 官方战绩（player_stats 插件）

可选 user 级分析插件 `player_stats` 的展示与刷新接口（需 admin token）。数据来自 PUBG 官方
`players/{id}/seasons/{seasonId}` 与 `/seasons/lifetime` 的 `gameModeStats`，落
`player_season_stats` / `player_lifetime_stats` 快照表。页面与插件总览只读本地快照，不直接调官方接口。

**API 节约策略**

- 快照 TTL：当前赛季 6 小时、历史赛季 7 天（按需抓取）、生涯 24 小时；失败/404 负缓存 1 小时后再重试（保留上次成功数据与 `fetchedAt`）；
- 历史赛季：`player_season_stats` 按 `(pubg_id, season_id)` 多行存储，只在 `seasonId` 被指定且缺失/过期时才请求官方接口；
- 同一玩家并发刷新由 `PlayerStatsService.inflight` 单飞合并；
- 生涯接口仅支持 PC（steam）：其它区服直接写 `status:'unsupported'`，不请求官方接口；
- `force: true` 才跳过 TTL；普通刷新（或客户端 GET 的后台刷新）遵守 TTL，仅补缺失/过期。

```
GET  /pubg/player-stats/players
GET  /pubg/player-stats/data?pubgId=&seasonId=
POST /pubg/player-stats/refresh      body: { pubgId?, force?, seasonId? }
```

**已生成玩家快照列表响应**（`players`）

```json
{
  "seasonId": "division.bro.official.pc-2018-44",
  "ttl": { "seasonMinutes": 360, "historyMinutes": 10080, "lifetimeMinutes": 1440, "errorRetryMinutes": 60 },
  "players": [
    {
      "userId": "account.0593fc...",
      "nickname": "andySOSOS",
      "shardId": "steam",
      "season": {
        "status": "ok", "error": null,
        "fetchedAt": "2027-01-02T09:54:00.000Z",
        "checkedAt": "2027-01-02T09:54:00.000Z",
        "expiresAt": "2027-01-02T15:54:00.000Z",
        "stale": false, "hasData": true,
        "seasonId": "division.bro.official.pc-2018-44"
      },
      "seasonCount": 2,
      "lifetime": {
        "status": "ok", "error": null,
        "fetchedAt": "2027-01-02T09:54:00.000Z",
        "checkedAt": "2027-01-02T09:54:00.000Z",
        "expiresAt": "2027-01-03T09:54:00.000Z",
        "stale": false, "hasData": true
      },
      "refreshing": false
    }
  ],
  "generatedAt": "2027-01-02T10:00:00.000Z"
}
```

- `players` 只包含已生成死亡笔记玩家（`death_note_generations.is_generated = 1`），按昵称排序；
- `season` 为当前赛季快照（无当前赛季时取最近缓存赛季），`seasonCount` 为已缓存且抓取成功的赛季数量；
- `lifetime` 为 `null` 表示尚无快照；`status`：`ok` \| `error` \| `not_found` \| `unsupported`（仅 lifetime）；
- `stale`：快照过期。

**单玩家缓存详情响应**（`data?pubgId=&seasonId=`）

```json
{
  "ready": true,
  "pubgId": "account.0593fc...",
  "nickname": "andySOSOS",
  "shardId": "steam",
  "hasNote": true,
  "seasonId": "division.bro.official.pc-2018-44",
  "season": {
    "status": "ok", "error": null,
    "fetchedAt": "2027-01-02T09:54:00.000Z",
    "checkedAt": "2027-01-02T09:54:00.000Z",
    "expiresAt": "2027-01-02T15:54:00.000Z",
    "stale": false, "hasData": true,
    "seasonId": "division.bro.official.pc-2018-44",
    "gameModeStats": { "solo": { "roundsPlayed": 511, "wins": 11, "kills": 454 } }
  },
  "seasons": [
    {
      "id": "division.bro.official.pc-2018-44",
      "isCurrent": true, "cached": true, "hasData": true, "stale": false,
      "fetchedAt": "2027-01-02T09:54:00.000Z",
      "gameModeStats": { "solo": { "roundsPlayed": 511, "wins": 11, "kills": 454 } }
    },
    {
      "id": "division.bro.official.pc-2018-43",
      "isCurrent": false, "cached": true, "hasData": true, "stale": false,
      "fetchedAt": "2027-01-02T10:31:00.000Z",
      "gameModeStats": { "solo": { "roundsPlayed": 763, "wins": 2, "kills": 453 } }
    }
  ],
  "selectedSeasonId": "division.bro.official.pc-2018-44",
  "selectedSeason": {
    "status": "ok", "error": null,
    "fetchedAt": "2027-01-02T09:54:00.000Z",
    "checkedAt": "2027-01-02T09:54:00.000Z",
    "expiresAt": "2027-01-02T15:54:00.000Z",
    "stale": false, "hasData": true,
    "seasonId": "division.bro.official.pc-2018-44",
    "gameModeStats": { "solo": { "roundsPlayed": 511, "wins": 11, "kills": 454 } }
  },
  "lifetime": {
    "status": "ok", "error": null,
    "fetchedAt": "2027-01-02T09:54:00.000Z",
    "checkedAt": "2027-01-02T09:54:00.000Z",
    "expiresAt": "2027-01-03T09:54:00.000Z",
    "stale": false, "hasData": true,
    "gameModeStats": { "solo": { "roundsPlayed": 5969, "wins": 80, "kills": 3122 } }
  },
  "refreshing": false,
  "serverTime": "2027-01-02T10:00:00.000Z"
}
```

缺 `pubgId` 返回 400。`seasonId` 可选（历史赛季 id）；`seasons` 为最近 12 个赛季选项（按玩家区服过滤 PC/主机赛季，
已缓存时附带 `gameModeStats`），`selectedSeason` 为本次选中赛季快照（未缓存为 `null`）。`gameModeStats` 按
`solo/duo/squad/solo-fpp/duo-fpp/squad-fpp` 分组，只保留有限数字与 ≤64 字符的 `rankPointsTitle`。

**刷新响应**（`refresh`）

- 传 `pubgId`：只刷该玩家，`{ total: 1, results: [{ pubgId, nickname, ok: true, seasonId, season, lifetime }] }`，
  `message = "已刷新 <昵称> 的官方战绩"`；可同时传 `seasonId` 只刷新指定历史赛季（当前赛季未指定时刷当前赛季）；
- 不传 `pubgId`：顺序刷新全部已生成玩家，`{ total, results: [...] }`（单项失败为 `{ pubgId, nickname, ok: false, error }`），
  `message = "已刷新 <成功数>/<总数> 位玩家的官方战绩"`；
- 每次刷新的 `season` / `lifetime` 为 `{ action: 'fetched'|'skipped'|'not_found'|'error'|'unsupported', status, error? }`；
- 玩家不存在/缺少 `pubgId` 等业务异常转 400。

> 插件总览 `GET /pubg/plugins/player_stats/overview` 额外返回指标：`seasonCached`（赛季已缓存）、
> `lifetimeCached`（生涯已缓存）、`stale`（已过期）、`seasonRounds`（赛季场次）、`seasonKills`（赛季击杀）、
> `lastFetch`（最近刷新）；`targets[]` 按玩家给出同 key 指标，全部读本地快照不调 API。
> 刷新全部玩家时只刷新当前赛季 + 生涯（历史赛季缓存 7 天，过期后按需在详情里「刷新该赛季」补抓）。
>
> `POST /pubg/plugins/player_stats/reanalyze` 支持 user 级插件：传 `user=<昵称>` 只刷该玩家且
> `force: true`（跳过 TTL），不传则遍历全部已生成玩家（不强制）；返回 `{ taskId: null, plugin, label, user, rebuild, stages, dependencies, ran }`，
> 单用户失败返回 400。

---

## 2. 数据同步与解析 🔒

（上述 3.8 / 3.10 / 3.11 / 3.12 / 3.13 / 3.14 已覆盖主要接口，本节说明关联关系）

工具页（同步 / 插件 / 词表）的操作与接口对应；数据分组页面只读、不再提供任何修改按钮：

| 页面按钮 | 接口 |
|---|---|
| 同步与重跑 | `POST /pubg/tasks/sync-local-matches`（可带 `rerun`）/ `POST /pubg/tasks/pipeline` |
| 重跑单个插件 | `POST /pubg/plugins/:name/reanalyze`（依赖自动补齐；累积型默认 `rebuild:"all"`） |
| 重解析单场 | `POST /pubg/tasks/pipeline`（`scope:"match"`） |
| 重解析全部 / 清空重跑 | `POST /pubg/tasks/pipeline`（`scope:"all"`, `rebuild:"all"`） |
| 修改游戏词表 | `PUT /pubg/game-glossary/:category` |

---

## 3. 定时任务 🔒

前缀 `/admin/scheduled`。

### 3.1 配置列表

```
GET /admin/scheduled/tasks
```

**响应**

```json
{
  "rosterTotal": 5,
  "checkedTotal": 0,
  "refreshBatchSize": 800,
  "categories": { "death_note": 3, "sniper_leveled": 550, "roster_all": 148191 },
  "taskScopes": {
    "daily_incremental": { "categories": ["death_note"] },
    "nickname_refresh": { "categories": ["death_note", "sniper_leveled", "roster_all"] }
  },
  "taskTypes": [
    {
      "type": "daily_incremental",
      "label": "定时增量",
      "description": "拉取新比赛并解析分析（只对已生成死亡笔记的玩家成立：增量需要生成记录）",
      "taskType": "daily_incremental_batch",
      "categories": ["death_note"],
      "scopeMode": "players",
      "userSelectable": true,
      "supportsStage": false,
      "supportsRecentDays": false,
      "defaultCron": "0 * * * *",
      "defaultScopeType": "all",
      "defaultCategories": ["death_note"]
    },
    {
      "type": "clan_refresh",
      "label": "战队巡检",
      "description": "刷新到期战队资料（名称/tag/等级/人数，每轮小批量）；与玩家范围无关",
      "scopeMode": "none",
      "categories": [],
      "supportsStage": false,
      "supportsRecentDays": false
    },
    {
      "type": "stage_run",
      "label": "按插件补跑",
      "scopeMode": "stage",
      "categories": ["death_note", "sniper_leveled", "roster_all"],
      "supportsStage": true,
      "supportsRecentDays": true,
      "defaultCron": "0 2 * * *"
    }
  ],
  "configs": [
    {
      "id": "daily_incremental",
      "type": "daily_incremental",
      "name": null,
      "cron": "0 * * * *",
      "enabled": true,
      "scopeType": "category",
      "scopeCategories": ["death_note"],
      "stage": null,
      "recentDays": null,
      "lastRun": "2026-11-26T04:00:00.000Z",
      "nextRun": "2026-11-26T05:00:00.000Z",
      "running": false,
      "scopeCount": 3,
      "lastTask": {
        "id": "cmwk4ixj...",
        "type": "daily_incremental_batch",
        "status": "completed",
        "progress": 100,
        "trigger": "scheduled",
        "configId": "daily_incremental",
        "createdAt": "2026-11-26T04:00:01.000Z",
        "completedAt": "2026-11-26T04:12:30.000Z",
        "result": { "message": "定时增量完成：2 成功 0 失败" }
      }
    },
    {
      "id": "cmwx14flx0005vbh06badeod4",
      "type": "nickname_refresh",
      "name": "可疑玩家巡检",
      "cron": "0 0 1 1 *",
      "enabled": true,
      "scopeType": "category",
      "scopeCategories": ["sniper_leveled"],
      "stage": null,
      "recentDays": null,
      "lastRun": null,
      "nextRun": "2027-01-01T00:00:00.000Z",
      "running": false,
      "scopeCount": 550
    }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `id` | **主键**。同一 `type` 可以有多条配置，靠它区分 |
| `type` | 任务类型（不再唯一） |
| `name` | 自定义名称，为空时前端显示「类型 + 作用范围」 |
| `scopeType` / `scopeCategories` | 按玩家范围（`all` / `category`，多选取并集）；无玩家范围类型恒为 `all` / `null` |
| `stage` | `stage_run` 跑的插件名；其它类型为 `null` |
| `recentDays` | user 级 `stage_run` 的时间窗（天）；`null` = 全部 |
| `scopeCount` | 这次实际会覆盖多少人（后端现算，多类别取并集；无玩家范围/按场插件为 0） |
| `lastTask` | 最近一次产生的顶层任务（按 `tasks.config_id` 反查，`TaskInfo` 形状）；加 `config_id` 前创建的历史任务或从未执行过为 `null`（前端回退显示 `lastRun`） |
| `nextRun` | 现算的，不落库 |
| `running` | 该 `type` 是否有任务在跑（防重入是按类型的） |
| `taskTypes` | 可调度类型元信息（类型/说明/作用域形态/类别/是否支持 stage/recentDays/默认值）；管理端表单唯一来源 |
| `taskScopes` | 旧字段兼容（仅按玩家范围的类型） |

支持的 `type`：

| type | 说明 | 作用域 |
|---|---|---|
| `daily_incremental` | 增量更新（拉新比赛并解析；仅已生成死亡笔记玩家） | 玩家（类别仅 `death_note`） |
| `nickname_refresh` | 昵称巡检（反查当前昵称/历史，可顺带档案/战队/封禁） | 玩家（三类类别） |
| `clan_refresh` | 战队巡检（刷新到期战队资料） | 无玩家范围（固定 `all`） |
| `stage_run` | 按插件补跑（只补未分析/漏掉的场次，不清空重算） | 由插件 `scope` 决定：按场固定 `all`；按人可选玩家范围/类别与时间窗 |

> 默认配置只在配置表为空时启动播种（如 `daily_incremental` / `nickname_refresh` / `clan_refresh`）；
> 之后管理端的修改/启停/删除会持久生效。

### 3.2 新建

```
POST /admin/scheduled/tasks
```

**请求体**

```json
{
  "type": "stage_run",
  "cron": "0 2 * * *",
  "name": "狙击分析补跑",
  "stage": "sniping",
  "scopeType": "all"
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `type` | `daily_incremental` \| `nickname_refresh` \| `clan_refresh` \| `stage_run` | 必填 |
| `cron` | string | 必填，标准 5 段 |
| `name` | string? | 可选，留空则显示「类型 + 作用范围」 |
| `enabled` | boolean | 默认 `true` |
| `scopeType` | `all` \| `category` | 默认 `all`；`clan_refresh` / 按场 `stage_run` 只能传 `all` |
| `scopeCategories` | string[] | `scopeType=category` 时必填，至少一个；可选类别由类型决定：`daily_incremental` 仅 `death_note`；`nickname_refresh` 与按人 `stage_run` 可选三类（**可多选**，取并集） |
| `stage` | string? | `type=stage_run` 时**必填**；须为存在、启用且声明 `schedulable` 的插件（如 `kills` / `sniping`）；其它类型置 `null` |
| `recentDays` | number? | 仅**按人**（`scope: 'user'`）的 `stage_run` 可用，1~3650 整数；`null` = 全部；其它类型/按场插件传非空会 400 |

> 兼容旧字段：只传 `scopeCategory: "death_note"` 等价于 `scopeCategories: ["death_note"]`。

**同一 `type` 可以建多条**，差异在范围 × cron：

```
daily_incremental + ["death_note"]                   + 每小时     → 已生成笔记的玩家
nickname_refresh  + ["sniper_leveled"]             + 每天 03:30   → 可疑玩家
clan_refresh      + all                            + 每小时       → 到期战队分批刷新
stage_run(kills)  + all                            + 每天 02:00   → 补跑未分析场次
```

**作用范围是整体定义，不是名单**：

- `all` → 当前所有已生成笔记的玩家
- `category` → 当前属于所选类别（可多个，取**并集**）的人

两者都是**每次执行时现查**的。新增玩家自动纳入、移除的自动排除，
不需要改配置。

> 刻意不支持「指定用户名单」：名单存下来那一刻就开始腐化 ——
> 新增的玩家不在里面，删掉的还在。它和「按类别」意图相同，只是会腐化。

**错误**

| 状态 | code | 触发 |
|---|---|---|
| 400 | `INVALID_CONFIG` | 类型不在枚举内 / cron 语法不对 / 无玩家范围类型传 `category` / `stage_run` 缺 `stage` 或插件不可调度 / `recentDays` 用在不支持的插件上 / `category` 缺类别或类别不在允许范围 |

### 3.3 更新

```
PUT /admin/scheduled/tasks/:id
```

**请求体**（都可选）

```json
{
  "type": "stage_run",
  "name": "改个名字",
  "cron": "0 */2 * * *",
  "enabled": true,
  "stage": "sniping",
  "scopeType": "all",
  "scopeCategories": null,
  "recentDays": null
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | string?\|null | 传 `null` 清空（回退到自动描述） |
| `type` | string | 换类型（同时会清空新类型不适用的字段：stage/recentDays/范围按新类型校验） |
| `cron` | string | 标准 5 段 |
| `enabled` | boolean | 启停 |
| `scopeType` | `all` \| `category` | 作用范围 |
| `scopeCategories` | string[]\|null | 可多选；`scopeType=category` 时至少一个，切回 `all` 自动清空 |
| `stage` | string?\|null | `stage_run` 必填；切回其它类型时传 `null`（服务端也会清空） |
| `recentDays` | number?\|null | 仅按人 `stage_run` 有效；`null` = 全部 |

只改 `name` / `cron` / `enabled` 时不会重写其它字段；携带结构字段（`type` / `stage` /
`scopeType` / `scopeCategories` / `recentDays`）时会按新类型统一走一遍结构校验与清理。
保存后**立即重建 cron**，不需要重启服务。

**错误**

| 状态 | code | 触发 |
|---|---|---|
| 400 | `INVALID_CONFIG` | cron 语法不对 / scopeType 不在枚举内 / 无玩家范围类型传 category / stage_run 缺 stage 或插件不可调度 / recentDays 不支持 / 类别为空或不在允许范围 |

> 原来是 **HTTP 200 + `success:false`**。前端必须同时判 `res.ok` 和 `body.success`，
> 漏一处就会出现「提示已保存、但数据没变」。现在失败就是失败的状态码。

### 3.4 删除

```
DELETE /admin/scheduled/tasks/:id
```

删除配置并**立即停掉它的 cron**。历史执行记录（任务表里的那些）不受影响。

### 3.5 立即执行

```
POST /admin/scheduled/tasks/:id/run
```

`:id` 也接受旧的 `type`（`daily_incremental` / `nickname_refresh`）——
退化成「取该类型的第一条配置」，外部 cron 脚本不会突然 404。

手动「立即执行」与 cron 到点都会走 `dispatchConfig()`，但来源不同：
本接口产生的任务 `trigger=manual`（仍会写 `configId` 便于反查），cron 触发
（`fireConfig`）产生的任务 `trigger=scheduled`；本地同步后的自动解析接力是
`trigger=auto`，启动自动续跑（`death_note_resume`）是 `trigger=resume`。

**错误**

| 状态 | code | 含义 |
|---|---|---|
| 404 | `CONFIG_NOT_FOUND` | 既不是有效 id 也不是已知 type |
| 409 | `TASK_RUNNING` | 该类型已有任务在跑（防重入按 type，不是按配置） |

> 「已有任务在跑」不是失败，是冲突：前端应该提示「等它跑完」，
> 而不是弹一个红色的「操作失败」。

### 3.4 立即执行日增量（旧接口，已废弃）

```
POST /admin/scheduled/daily-incremental/run
```

> **@deprecated**：新代码用 `POST /admin/scheduled/tasks/:id/run`（传配置 id，
> 或继续传 `daily_incremental` 这个 type —— `:id` 两者都接受）。
>
> 兼容期行为：响应带 `Deprecation: true` 头 + `Link: rel="successor-version"`，
> body 里 `deprecated: true` / `successor: '/api/v1/pubg/admin/scheduled/tasks/:id/run'`。
> 退场条件：外部 cron 脚本全部切到新路径后删除（本仓库前端已不再调用它）。

---

## 4. API 监控 🔒

前缀 `/pubg/api`。

### 4.1 Key 状态

```
GET /pubg/api/keys
```

**响应**

```json
{
  "success": true,
  "total": 1,
  "available": 1,
  "items": [
    {
      "index": 0,
      "keyId": "env:0",
      "source": "env",
      "label": null,
      "masked": "eyJ0eXAi...",
      "disabled": false,
      "disabledReason": null,
      "cooldownMs": 0,
      "usedInWindow": 3,
      "quotaPerMinute": 10,
      "remaining": 7,
      "stats": {
        "total": 16, "ok": 16, "fail": 0, "limited": 0, "authFail": 0,
        "lastUsedAt": 1763442298000,
        "lastError": null
      }
    }
  ]
}
```

> Key 状态全在内存，**重启即重置**（配额窗口、冷却、错误计数）。
> 配额按最近 60 秒滑窗计算。
>
> 列表字段是 `items`（旧版叫 `keys`）。每项始终返回**脱敏值**
> （`masked` = 前 8 位 + `...`），token 原文永远不出后端。
>
> **`keyId` 是稳定标识**（`env:N` / `db:N`），停用和删除要用它而不是 `index`
> —— 删掉中间一个 key 时后面的 `index` 会全部变化。`source` 区分来源：
> `env` 的由部署配置决定（重启就会出现），只能停用不能删除；`manual`
> 是管理端添加的，可以删。

### 4.1.1 添加 API Key

```
POST /pubg/api/keys
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `token` | body | string | 是 | PUBG API Key（`eyJ` 开头的 JWT） |
| `label` | body | string | 否 | 备注，便于区分多个 key |

**响应**

```json
{ "success": true, "data": { "id": 3, "message": "已添加" } }
```

> **写库 + 立刻生效**：key 马上进内存池参与轮换，不用重启。
> 接口只做「`eyJ` 开头且长度 ≥ 20」的形式检查，真正的有效性由第一次
> 请求反映在 `stats.fail` / `stats.authFail` 里。

**错误**：400（token 为空或格式不对）、401（缺 admin token）。

### 4.1.2 启用 / 停用 API Key

```
PATCH /pubg/api/keys/:id
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `id` | path | number | 是 | 数据库主键（`keyId` 里 `db:` 后面那部分） |
| `enabled` | body | boolean | 是 | `true` 启用 / `false` 停用 |

**响应**

```json
{ "success": true, "data": { "id": 3, "enabled": false } }
```

> 停用**不删统计**：保留 `total` / `fail` / `limited` 便于判断这个 key
> 是不是被限流或封了。停用期间不参与 `acquire()` 轮换。

### 4.1.3 删除 API Key

```
DELETE /pubg/api/keys/:id
```

**响应**

```json
{ "success": true, "data": { "id": 3, "deleted": true } }
```

> 只能删 `manual` 来源的。`env` 的 key 不落库，删了也会在下次重启时回来，
> 接口层直接返回 404（库里查不到）。

### 4.1.4 内存诊断

```
GET /pubg/api/memory
```

排查内存问题时看这个 —— RSS 受 GC 与操作系统归还策略影响，看不出到底
是谁占的，这里给运行时信息、进程内存、cgroup 拆分与各缓存占用。

**响应**

```json
{
  "success": true,
  "data": {
    "runtime": { "name": "bun", "version": "1.5.0", "gcAvailable": true },
    "process": {
      "rss": 197.2,
      "heapTotal": 108.4,
      "heapUsed": 69.2,
      "external": 7.2,
      "arrayBuffers": 3.7,
      "vmRssMB": 204.3,
      "vmHwmMB": 636.5
    },
    "node": {
      "heapSizeLimitMB": null,
      "totalAvailableMB": null,
      "gcExposed": true,
      "mallocArenaMax": "2"
    },
    "cgroup": { "version": "v2", "limitMB": 2048, "currentMB": 512, "anonMB": 310, "fileMB": 190 },
    "cache": {
      "entries": 16,
      "bytesMB": 18.3,
      "maxEntries": 16,
      "maxBytesMB": 32
    },
    "plugins": {
      "sniping": {
        "entries": 164,
        "mb": 9.1,
        "detail": {
          "detectors": 1,
          "detectorsCap": 8,
          "rangeCacheEntries": 16,
          "rangeCacheMB": 8.2,
          "rangeCacheCap": 16,
          "matchCacheEntries": 47,
          "matchCacheMB": 0.9,
          "matchCacheCap": 48,
          "alarmCacheEntries": 100,
          "alarmCacheMB": 0.0
        }
      }
    },
    "limits": { "detectors": 8, "rangeCache": 16, "matchCache": 48 },
    "uptimeSec": 812
  }
}
```

| 字段 | 说明 |
|---|---|
| `runtime.name` / `runtime.version` | 实际运行时（`bun` / `node`）与版本 |
| `runtime.gcAvailable` | 当前运行时能否主动 GC（Bun 看 `Bun.gc`，Node 看 `global.gc`） |
| `rss` | `process.memoryUsage()` 口径的常驻内存（保留兼容）；**Bun 下会低估峰值**（实测 API 558MB 时内核 VmHWM 已 636MB），排查内存以 `vmHwmMB` / `vmRssMB` 与 `cgroup.anonMB` 为准 |
| `process.vmRssMB` | Linux `/proc/self/status` 的 `VmRSS`（当前 RSS，内核口径）；非 Linux / 读失败为 `null` |
| `process.vmHwmMB` | Linux `/proc/self/status` 的 `VmHWM`（进程历史峰值 RSS，**单调递增**）；非 Linux / 读失败为 `null`。`/proc/self/clear_refs` 重置实测不可用，所以只看绝对值与增量 |
| `heapUsed` | Node 下是 V8 堆实际使用；Bun/JSC 下只是 `process.memoryUsage()` 的兼容口径（无分代含义，甚至可能 used > total），**不要当成 V8 堆看** |
| `node.heapSizeLimitMB` / `totalAvailableMB` | 仅 Node（V8）有值；Bun 下固定返回 `null`（`v8.getHeapStatistics()` 在 JSC 下无意义） |
| `node.gcExposed` | GC 是否可用；Bun 恒为 `true`（内建 `Bun.gc`，无需启动参数），Node 需 `--expose-gc` |
| `external` / `arrayBuffers` | Buffer / TypedArray 占的堆外内存 |
| `cache.entries` | 当前缓存条数（上限 `maxEntries`） |
| `cache.bytesMB` | 缓存估算体积（上限 `maxBytesMB`） |
| `plugins.<name>` | `{ entries, mb }` 汇总；插件可另给 `detail` 细项（管理端只读前两个） |
| `plugins.sniping.detail` | `detectors / detectorsCap / detectorIdleMs / rangeCacheEntries / rangeCacheMB / rangeCacheCap / rangeCacheIdleMs / matchCacheEntries / matchCacheMB / matchCacheCap / alarmCacheEntries / alarmCacheMB` |
| `limits` | 从插件 `detail` 的动态上限读取：`detectors`（8）、`rangeCache`（16）、`matchCache`（按字节预算算）|

> 单位都是 MB（保留一位小数）。`sniping.mb` 只统计缓存估算体积（不含 detector 算法状态），
> `entries` 是 rangeCache+matchCache+alarmCache 条数+detector 实例数之和。

### 4.2 最近请求明细

```
GET /pubg/api/requests
```

**每次 HTTP 尝试（含重试）都通过请求 hook 记录**：请求信息（端点 / URL / 查询参数 /
脱敏 key 标签 / traceId / requestId / attempt）+ 响应结果（状态码、耗时、成功/失败、
rateLimited、错误信息、返回值预览 `responseData` + `responseSize` + `responseTruncated`）。
内存只保留最近 N 条（`API_REQUEST_RING_SIZE` 默认 500，且按 `API_REQUEST_RETENTION_DAYS`
默认 7 天清理）；同时逐条 JSONL 归档到 `logs/api-YYYY-MM-DD.log`（磁盘排障用，
**不在管理端日志页展示**），由日志系统按时间（`LOG_RETENTION_DAYS`）+ 数量（`LOG_MAX_FILES_PER_CHANNEL`）+
容量（`LOG_MAX_CHANNEL_MB`）定时清理（`LOG_CLEANUP_INTERVAL_MINUTES`）。
返回值序列化上限 `API_RESPONSE_MAX_CHARS`（默认 4000 字符）；遥测这类大数组只记长度+前 2 条样本。

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `limit` | query | number | 200 | 条数 |
| `endpoint` | query | string | — | `player` / `match` / `telemetry` |
| `failed` | query | `1` | — | 只看失败 |

**响应**

```json
{
  "capacity": 500,
  "size": 128,
  "memoryBytes": 61440,
  "items": [
    {
      "id": 128,
      "requestId": "req-1797...-128",
      "traceId": "api-1797...-120",
      "requestTime": "2026-11-18T07:00:16.954Z",
      "url": "https://api.pubg.com/shards/steam/players",
      "method": "GET",
      "tokenUsed": "key#1(eyJ0…X9)",
      "endpoint": "player",
      "params": { "filter[playerNames]": "andySOSOS" },
      "attempt": 1,
      "maxAttempts": 3,
      "responseStatus": 200,
      "responseTime": 430,
      "success": true,
      "rateLimited": false,
      "error": null,
      "responseData": "{\"data\":[{\"type\":\"player\",...}]}",
      "responseSize": 412,
      "responseTruncated": false
    }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `requestId` / `traceId` | 单次 HTTP 尝试 id / 同一逻辑请求（多次重试共享）traceId |
| `params` / `requestBody` | 解析后的 URL 查询参数 / 请求体预览（GET 通常无） |
| `attempt` / `maxAttempts` | 第几次尝试 / 最多允许次数（429、401/403、5xx 会重试） |
| `responseStatus` / `rateLimited` | HTTP 状态码 / 是否 429 限流 |
| `responseData` / `responseSize` / `responseTruncated` | 返回值预览（默认上限 4000 字符）/ 原始字符数 / 是否被截断 |
| `tokenUsed` | **脱敏后的 key 标签**，不包含 token 原文 |

> 管理端统一在「API」页的「最近请求」查看：点「详情」抽屉看完整请求参数、状态码、错误与返回值预览。
> 长期归档只落盘 `logs/api-YYYY-MM-DD.log`（JSONL）供磁盘排障，**不再通过管理端日志页展示**
> （`/pubg/admin/logs` 只读 `app` / `error` / `task` 纯文本频道）。

### 4.3 端点累计统计

```
GET /pubg/api/stats
```

| 参数 | 位置 | 类型 | 说明 |
|---|---|---|---|
| `endpoint` | query | string | 只查某个端点 |

**响应**

```json
{
  "success": true,
  "items": [
    { "endpoint": "player", "totalRequests": 16, "successCount": 16, "failureCount": 0,
      "rateLimitCount": 0, "avgResponseTime": 430 }
  ]
}
```

> 内存累加 + 每 30 秒批量 upsert 到 `api_stats` 表，重启后保留。

---

## 5. 日志查看 🔒

前缀 `/pubg/admin/logs`。

日志按频道分文件，路径 `logs/<channel>-YYYY-MM-DD.log`。

| 频道 | 文件 | 格式 | 内容 |
|---|---|---|---|
| `app` | `app-*.log` | 文本 | 常规流程 |
| `error` | `error-*.log` | 文本 | 仅错误 |
| `task` | `task-*.log` | 文本 | 任务生命周期 |

> 管理端日志页只展示以上三个**纯文本**频道。`logs/api-*.log`（PUBG API 请求明细，JSONL，
> 含 `params` / `responseData` 等嵌套字段）仅落盘供排障，**不在日志页展示**；管理端请到
> 「API」页 / `GET /pubg/api/requests` 查看结构化请求明细。`channel=api` 现在返回 400。

### 5.1 频道列表

```
GET /pubg/admin/logs/channels
```

**响应**

```json
{
  "success": true,
  "channels": [
    { "channel": "app", "label": "应用", "desc": "常规流程",
      "format": "text", "dates": ["2026-11-18", "2026-11-17"],
      "totalBytes": 8598323, "latest": "2026-11-18" }
  ]
}
```

### 5.2 读取日志

```
GET /pubg/admin/logs/read
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `channel` | query | string | **必填** | `app` / `error` / `task`（旧 `api` 已移除，返回 400；请求明细见 API 页） |
| `date` | query | string | 最新 | `YYYY-MM-DD` |
| `limit` | query | number | 500 | 返回行数 |
| `offset` | query | number | 0 | 从末尾往前的偏移（翻页用） |
| `q` | query | string | — | 关键字过滤（大小写不敏感） |

**响应**

```json
{
  "channel": "task",
  "date": "2026-11-18",
  "size": 17408,
  "format": "text",
  "total": 128,
  "totalBeforeFilter": 128,
  "start": 0,
  "end": 60,
  "hasMore": true,
  "lines": ["[2026-11-18T07:00:16] [TASK] Created task ..."]
}
```

**安全**：`channel` 走白名单，`?channel=../../etc/passwd` 返回 400；已移除的 `api` 频道同样返回 400。

**限制**：单文件读上限 10MB，超出返回 413（依赖日志轮转）。

---

---

## 附录 · 接口索引

共 **44 个**，全部需要 `x-admin-token`（🔒）。

> 数量按 controller 统计：`pubg/tasks` 37（状态 14 + 触发 13 + 数据 10）、
> `pubg/api` 7、`pubg/admin/logs` 2、`admin/scheduled` 6、
> `pubg/settings` 2、`pubg/cache` 2、`pubg/i18n` 1。
>
> 早先这里写「34 个」并漏了 7 条（`suspects`、`:taskId/pause`、`:taskId/resume`、
> `types`、`pause-all`、`kill-events/reparse`），
> 因为文档是按业务手写的，而路由分散在几个 controller 里 —— 现在按代码重新对齐。

### 任务状态（13）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/tasks/list` | 任务列表（分页 / 筛选） |
| GET | `/pubg/tasks/active` | 进行中任务（任务中心） |
| GET | `/pubg/tasks/:taskId` | 单个任务详情 |
| GET | `/pubg/tasks/types` | 任务类型清单（含各池占用） |
| POST | `/pubg/tasks/:taskId/cancel` | 取消任务 |
| POST | `/pubg/tasks/:taskId/pause` | 暂停任务 |
| POST | `/pubg/tasks/:taskId/resume` | 继续任务 |
| POST | `/pubg/tasks/pause-all` | 全部暂停 |
| GET | `/pubg/tasks/overview` | 管理端 KPI |
| GET | `/pubg/tasks/suspects` | 嫌疑人下钻（跨 target） |
| GET | `/pubg/tasks/suspects/account/:suspectUserId` | 单个嫌疑人（账号）详情：多 target + 逐场证据 |
| GET | `/pubg/tasks/local-matches` | 本地数据总览 |
| GET | `/pubg/tasks/nicknames` | 名册分页 |

> ⚠️ 这 14 个里有 9 个是**单段路径**，和 `@Get(':taskId')` 在同一个 controller 里，
> 靠源码顺序保证静态路由先命中。它们不能随便挪到别的 controller ——
> 详见 `architecture.md` §2.1。

### 任务触发（8）

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/pubg/tasks/pipeline` | **解析管线**：范围 × 阶段 × 重建档位 |
| GET | `/pubg/tasks/pipeline/stages` | 可用的阶段清单（前端渲染多选框） |
| POST | `/pubg/tasks/death-note/:nickname/featured` | 首页推荐位（打星） |
| GET | `/pubg/tasks/pipeline/config` | 全局插件开关 + 每个插件的元信息 |
| PUT | `/pubg/tasks/pipeline/config` | 保存全局开关（不删已有数据） |
| POST | `/pubg/tasks/pipeline/preview` | 预估影响范围（不建任务、不写库） |
| POST | `/pubg/tasks/pipeline/plugins/:name/purge` | 清空某插件的数据（破坏性） |
| GET | `/pubg/tasks/player/:nickname/stages` | 某个玩家的插件开关状态 |
| PUT | `/pubg/tasks/player/:nickname/stages` | 设置玩家级关闭（只能减不能加） |
| POST | `/pubg/tasks/sync-local-matches` | 扫描本地文件、入库新场次 |
| POST | `/pubg/tasks/death-note/:nickname/init` | 新建玩家（不拉数据） |
| POST | `/pubg/tasks/death-note/generate/:nickname` | 全量生成（走 API 拉取） |
| POST | `/pubg/tasks/death-note/incremental/:nickname` | 增量更新 |
| POST | `/pubg/tasks/death-note/refresh-latest/:nickname` | 刷新最新场次（旧 `force-generate` 仍兼容） |
| DELETE | `/pubg/tasks/death-note/:nickname` | 删除玩家 |

### 任务数据查询（8）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/tasks/local-matches/:date` | 某天明细 |
| GET | `/pubg/tasks/nicknames/:pubgId/history` | 昵称历史 |
| GET | `/pubg/tasks/death-note/list` | 死亡笔记列表 |
| GET | `/pubg/tasks/player/:nickname/matches` | 玩家对局列表 |

### 定时任务（6）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/admin/scheduled/tasks` | 定时配置 + taskTypes 元信息 |
| POST | `/admin/scheduled/tasks` | 新建定时配置 |
| PUT | `/admin/scheduled/tasks/:id` | 更新定时配置 |
| DELETE | `/admin/scheduled/tasks/:id` | 删除定时配置 |
| POST | `/admin/scheduled/tasks/:id/run` | 立即执行 |
| POST | `/admin/scheduled/daily-incremental/run` | 执行日增量（**已废弃**，带 `Deprecation` 头） |

### API 监控（7）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/api/keys` | Key 状态 |
| POST | `/pubg/api/keys` | 添加 Key |
| PATCH | `/pubg/api/keys/:id` | 启用 / 停用 |
| DELETE | `/pubg/api/keys/:id` | 删除 Key |
| GET | `/pubg/api/stats` | 端点统计 |
| GET | `/pubg/api/requests` | 请求明细 |
| GET | `/pubg/api/memory` | 内存诊断 |

### 日志（2）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/admin/logs/channels` | 日志频道 |
| GET | `/pubg/admin/logs/read` | 读取日志 |

### 补充 2D 回放（2）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/replay-backfill/preview` | 统计历史对局缺失/待补 2D 回放数量与运行中任务 |
| POST | `/pubg/replay-backfill/run` | 创建「补充 2D 回放」后台任务 |

### 官方战绩（3）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/player-stats/players` | 已生成死亡笔记玩家的赛季/生涯快照列表（只读本地） |
| GET | `/pubg/player-stats/data` | 指定玩家（`pubgId`）的官方战绩快照详情（含 `gameModeStats`） |
| POST | `/pubg/player-stats/refresh` | 刷新快照（可选 `pubgId` 单人、`force` 跳过 TTL；不传则遍历已生成玩家） |

### 地图死亡记录（4）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/map-deaths/players` | 已生成死亡笔记玩家列表及各自死亡标注数 |
| GET | `/pubg/map-deaths/maps` | 地图底图/已生成玩家死亡数/覆盖场次列表（可按 `playerId`） |
| GET | `/pubg/map-deaths/matches` | 某地图下有已生成玩家死亡记录的对局（最近 N 场，可按 `playerId`） |
| GET | `/pubg/map-deaths/points` | 按地图/对局/玩家/关键词返回已生成玩家死亡位置点（含归一化坐标） |

## 附录 · 枚举值

### 任务状态 status

| 值 | 说明 |
|---|---|
| `pending` | 已创建，等待执行 |
| `running` | 执行中 |
| `completed` | 成功 |
| `failed` | 失败 |
| `cancelled` | 被取消 |

### 任务类型 type

**权威清单是 `src/task/task.types.ts` 的 `TASK_TYPES`**，
`createTask(type: TaskType)` 与 `@ExecutableTask({ type })` 都用联合类型卡住，
写错在编译期就报错。共 **10 种**：

| 值 | 中文名 | 说明 | 资源池 | 有队列 | 触发方 |
|---|---|---|---|:-:|---|
| `sync_local_matches` | 同步本地数据 | 磁盘文件入库（**不解析**） | `db` | ✓ | 管理端按钮 |
| `pipeline_analyze` | 重跑分析 | **统一管线**：范围 × 环节 × 重跑方式，见下 | `cpu` | ✓ | 管理端按钮 |
| `daily_incremental_batch` | 定时增量（总） | cron 触发的聚合任务：给每个玩家建一条子任务，自己只写汇总 | `db` | ✗ | 定时任务 |
| `clan_refresh` | 战队巡检 | 向官方接口核对战队资料（名称/tag/等级/人数） | `io` | ✗ | 定时任务 |
| `nickname_refresh` | 昵称巡检 | 拉最新昵称 | `io` | ✓ | 定时任务 |
| `death_note_generate` | 生成死亡笔记 | 为玩家生成笔记（首次最慢） | `cpu` | ✓ | 管理端按钮 |
| `death_note_refresh_latest` | 刷新最新场次 | 只刷新 API 返回的场次并重算（保留旧场次） | `cpu` | ✓ | 管理端按钮 |
| `death_note_incremental_update` | 增量更新 | 只处理新对局 | `cpu` | ✓ | 定时任务（每小时） |
| `death_note_resume` | 断点续传 | 从历史任务的 `task_items` 继续上次中断的生成 | `cpu` | ✓ | 启动时自动 |
| `replay_backfill` | 补充 2D 回放 | 历史对局补抓 PUBG Bridge 2D 回放（2 并发；不重抓主数据） | `io` | ✗ | 管理端「数据→比赛」按钮 |

> **`pipeline_analyze` 取代了原来的 5 个类型**（`reparse_match` / `reparse_user` /
> `reparse_all` / `reparse_kill_events` / `sniping_rebuild`）。差异现在全在
> `Task.params` 里：`{ scope, matchIds?, nickname?, stages?, skip?, rebuild }`。
> 库里还留着这些旧类型的**历史任务**，前端 `api/task-types.ts` 用
> `LEGACY_TASK_TYPE_LABELS` 兜底显示 —— 别当它们是现役类型。

**资源池**决定并发（`cpu` 1 / `db` 1 / `io` 3，见 `admin/backend.md §2.3`），
**有队列**表示进度可从 `task_items` 统计、支持暂停与续跑（`POST /tasks/:id/continue`）。

> 历史教训：这份表曾经写成 `rebuild_sniping` / `reparse_telemetry`
> （前者顺序反了，后者根本不存在），还漏了 4 种。按那份表去查历史任务，一条都查不到。

### API endpoint

| 值 | 说明 |
|---|---|
| `player` | 按昵称查玩家 |
| `match` | 拉取对局详情 |
| `telemetry` | 拉取遥测文件 |
| `season` | 赛季列表 |

---

## 附录 · 2026-12 新增的四组接口

> 这四组是接口索引之外的补充说明（索引里已计入 41 个）。
>
> 2026-12-05 删掉 5 条没人用的历史接口：`tasks/latest`、`tasks/user/:userId`、
> `tasks/user/:userId/latest`、`tasks/users/nickname/:nickname/task-status`、
> `tasks/player/:nickname/suspects`（前者被 `overview`/`list`/`active` 覆盖，
> 中间三条是同一件事的三种查法，最后一条被 `tasks/suspects?target=` 取代）。
> 共同点：都在 **AdminModule** 里，但语义不属于「任务」——所以单独成节。

### A. 续跑：`POST /pubg/tasks/:taskId/continue`

把一条**已失败/被进程重启打断**的任务剩下的 `task_items` 接着跑完。

```json
POST /pubg/tasks/cmx8xi98q00006rh0tos5ej4b/continue
→ { "success": true, "data": { "result": {
      "code": "pipeline.continued",
      "params": { "processed": 350, "skipped": 0, "failed": 0, "total": 400 },
      "message": "续跑完成：本次处理 350 场（跳过 0、失败 0）" } } }
```

| 错误 | HTTP | code | 说明 |
|---|---|---:|---|
| 任务不存在 | 404 | `TASK_NOT_FOUND` | — |
| 不可续跑 | 409 | `TASK_NOT_CONTINUABLE` | 已完成 / 没有 pending 项 / 不是 `pipeline_analyze` |

三条硬约束（`PipelineService.continueTask`）：

1. **不重建** —— `rebuild: all` 会先清空已有证据，续跑再清一次等于把算好的全扔掉
2. **不入队** —— `enqueue()` 会 `deleteMany({taskId})`，一进来就把 pending 冲掉
3. **只对 `pipeline_analyze`** —— 只有它有工作项队列

启动时被标记为「服务重启，工作项中断」的那一条，会在续跑前被放回队列重跑一次；
真正解析失败的场次（坏文件）不在此列，避免无限重试。

> 与 `POST /pubg/tasks/:taskId/resume` 的区别：那个是**解除暂停**（任务还在跑，
> 让消费循环继续取下一个）；`continue` 是**任务已终结、把剩下的队列接着跑**。

### B. 运行期开关：`GET/PUT /pubg/settings/telemetry`

控制遥测解析走不走 worker 线程，**改完立即生效、重启保留**（存 `app_settings`）。

```json
GET /pubg/settings/telemetry
→ { "workerEnabled": false,
    "pool": { "size": 0, "alive": 0, "idle": 0, "waiting": 0,
              "inflight": 0, "crashes": 0, "maxOldMb": 256,
              "limitsEnforced": false },
    "fallbacks": 0,
    "settings": { "telemetry.worker.enabled": "0" } }

PUT /pubg/settings/telemetry   { "workerEnabled": true, "by": "admin-ui" }
→ { "ok": true, "workerEnabled": true, "pool": { … }, "fallbacks": 0 }
```

- `pool.size = 0` 表示 worker 未启用（默认）；打开后按需起池（第一次解析才 spawn）
- `fallbacks` 一直涨 = worker 在失败、已降级到主线程
- `crashes` 只统计**异常退出**；运营主动关闭导致的 `terminate` 不计入
- `limitsEnforced`：运行时是否真正执行 `resourceLimits` 堆上限。**Bun 下为 `false`**（Bun 忽略该参数，`maxOldMb` 不生效，启用 worker 需靠容器内存限制/RSS 监控兜底）；Node 下为 `true`

为什么做成运行期开关而不是 `.env`：这个取舍依赖机器（核数/磁盘/批量形状），
写死默认值换台机器就可能错，改 `.env` 又要重启。实测结论见 `architecture.md §8.5`。

### B3. 游戏词表：`GET/PUT /pubg/i18n/game-dict`

地图 / 模式 / 武器 / 队伍 / 对局类型 / 模式归类的**中文名**。这些词随赛季变，
所以存在 `game_glossary` 表里 —— **改它不用发版**（内置 JSON 只当种子与兜底）。

```json
GET /pubg/i18n/game-dict
→ { "version": "958cebfdfc9b",
    "categories": ["maps","gameModes","weapons","teams","matchTypes","modeKinds"],
    "counts": { "maps": 47, "gameModes": 31, "weapons": 216, "teams": 3, "matchTypes": 7, "modeKinds": 30 },
    "data": { "maps": { "Erangel": "艾伦格", … }, … } }
```

```json
PUT /pubg/i18n/game-dict
{ "category": "maps", "entries": { "TDM_Savage": "萨诺（团竞）" } }
→ { "category": "maps", "added": 1, "updated": 0, "removed": 0, "version": "3c5944f82fd7" }
```

- **整类替换**语义：`entries` 里没出现的键不动；**值为空串 = 删除该键**
- 写完立即重建内存字典 —— 公开接口 `GET /death-note/i18n/game-data` 下一个请求就是新文案
- `version` 是内容 sha1 前 12 位，变了说明字典动过

```json
GET /pubg/i18n/game-dict/missing?limit=20
→ { "missing": { "maps": [{ "key": "Heaven_Main", "count": 2, "lastSeenAt": "2026-11-29T…" }],
                 "gameModes": [{ "key": "mordor-fpp", "count": 3, "lastSeenAt": "2026-12-02T…" }], … } }
```

「字典里没收、但数据里出现过」的值。数据来自 **`glossary` 插件维护的 `game_term_seen`**
（每场累加次数与首末次），所以带时间维度 —— 能看出某个词是不是新赛季才冒出来的。
表还空（新部署、没跑过任务）时退回扫 `matches` / `kill_events`，那时没有 `lastSeenAt`。

赛季更新后界面显示 `TDM_Savage` 这类原始 id，就靠这个清单定位并补录。

### B2. 内存诊断：`GET /pubg/api/memory`

排查「容器内存 2GB」的第一站。**区分进程真占用与 page cache**，并自证当前运行时与 GC 是否可用：

```json
{ "runtime": { "name": "bun", "version": "1.5.0", "gcAvailable": true },
  "process": { "rss": 177.9, "heapTotal": 104.7, "heapUsed": 43.3,
               "external": 5.7, "arrayBuffers": 0.1,
               "vmRssMB": 182.4, "vmHwmMB": 636.5 },
  "node":    { "heapSizeLimitMB": null, "totalAvailableMB": null,
               "gcExposed": true, "mallocArenaMax": "2" },
  "cgroup":  { "version": "v2", "limitMB": 2048, "currentMB": 812,
               "anonMB": 520, "fileMB": 290 },
  "cache":   { "entries": 0, "bytesMB": 0, "maxEntries": 16, "maxBytesMB": 32 },
  "plugins": { "sniping": { "entries": 0, "mb": 0 } } }
```

| 字段 | 怎么读 |
|---|---|
| `runtime.name` / `runtime.version` | 实际运行时。生产为 `bun`，本地 Node 排障为 `node` |
| `runtime.gcAvailable` / `node.gcExposed` | `false` = 当前运行时无法主动 GC（Bun 内建 `Bun.gc` 恒为 true；Node 没带 `--expose-gc` 时 `global.gc()` 是**空操作**） |
| `node.heapSizeLimitMB` | **仅 Node**：老生代上限（没设 `--max-old-space-size` 时按宿主机内存推断成 GB 级）；Bun 下为 `null` |
| `process.heapUsed` | **仅 Node** 可当 V8 堆使用看；Bun/JSC 下口径不同，排查泄漏改看 `vmHwmMB` / `vmRssMB` 与 `cgroup.anonMB` |
| `process.vmHwmMB` / `process.vmRssMB` | Linux `/proc` 口径的峰值（VmHWM，单调递增）与当前 RSS（VmRSS）；**Bun 下排查峰值以 `vmHwmMB` 为准**，`process.rss` 低估峰值 |
| `cgroup.anonMB` | 进程真占的（内存紧张时不会自动释放） |
| `cgroup.fileMB` | page cache（读遥测/DB 产生，**可回收**）。`docker stats` 把它算进去了 |
| `plugins.*` | 各插件的内存缓存（狙击的范围缓存等） |

`cgroup` 在非容器环境为 `null`（读不到 `/sys/fs/cgroup`）。

Bun 运行时下没有 V8 堆上限/GC 开关这类启动参数，`NODE_HEAP_MB` / `NODE_EXPOSE_GC`
不再适用（容器入口与参数改造见 `architecture.md §8.6`）。

### C. 客户端接口缓存：`GET/DELETE /pubg/cache/client`

缓存的是死亡笔记的**按天 / 按区间查询结果**（单条 1~4MB，上限 16 条 / 32MB），
任务跑完时按用户自动失效。

```json
GET /pubg/cache/client
→ { "entries": 1, "bytes": 16864, "maxEntries": 16, "maxBytes": 33554432 }

DELETE /pubg/cache/client
→ { "cleared": 1, "clearedBytes": 16864,
    "after": { "entries": 0, "bytes": 0, "maxEntries": 16, "maxBytes": 33554432 } }
```

不做「按 key 删」：key 里带时区/昵称/日期区间，让运维拼 key 只会拼错，全清最省事
（代价是下一次查询回源，几秒）。

### D. 领域术语表：`GET /pubg/i18n/terms?lang=zh-CN`

任务名 / 环节名 / 档位名 / 任务状态的**权威定义**，前端按 `version` 缓存。

```json
{ "lang": "zh-CN", "version": "26b797af88c4",
  "terms": {
    "task":   { "pipeline_analyze": { "label": "重跑分析", "hint": "…" }, … },
    "stage":  { "kills": { "label": "击杀事件" }, "sniping": {…}, "roster": {…} },
    "status": { "running": { "label": "进行中" }, … },
    "level":  { "alarm": { "label": "高度可疑" }, … } } }
```

- `task` 来自 `TASK_META`，`stage` 来自各插件的 `label`（**加插件不用改这里**）
- `level` 只给名字，**解释性文字是界面文案**（前端 `i18n/zh-CN.ts` 的 `level.*.hint`）
- `version` = 内容 sha1 前 12 位，前端变了才刷新缓存；接口挂了用内置 fallback

配套：`tools/check-i18n-terms.mjs` 比对后端与前端兜底的键集合，缺键即失败。
详见 `admin/i18n.md`。

### E. 插件总览：`GET /pubg/plugins/:name/overview`

管理端**数据页**（`/admin/data/*`）首屏的总览吃这一个接口 ——
插件只要在代码里注册，页面上挂一行 `<AdPluginOverview name="x" />` 就有，前端不用改。
插件页（`/admin/plugins`）**不用**这个接口（它只管开关与清空）。

```json
{
  "name": "sniping", "label": "狙击分析",
  "enabled": true, "core": false, "schedulable": true, "canReanalyze": true,
  "costPerMatch": 0.45,
  "outputScope": "target",
  "coverage": { "totalMatches": 3925, "analyzedMatches": 3925, "ratio": 1 },
  "lastTask": { "id": "cmx…", "status": "completed", "progress": 100,
                "completedAt": "2026-12-04T11:35:00.000Z",
                "message": "续跑完成：本次处理 49 场（跳过 0、失败 0）" },
  "stats": [
    { "key": "analyzed",   "value": 3925 },
    { "key": "coverage",   "value": "100%" },
    { "key": "suspects",   "value": 2486 },
    { "key": "alarm",      "value": 38 },
    { "key": "watch",      "value": 87 },
    { "key": "prelim",     "value": 2361 },
    { "key": "evidence",   "value": 179162 },
    { "key": "lastIngest", "value": "12-05 16:00" }
  ],
  "targets": [
    { "userId": "account.0593…", "nickname": "andySOSOS", "hasNote": true,
      "stats": [ /* 与上面同 key、同顺序，只是口径是这个人的 */ ] }
  ]
}
```

| 字段 | 口径 |
|---|---|
| `coverage` | `user_matches.analyzed_at`（全场次口径，与插件无关） |
| `lastTask` | 最近一条「跑过这个 stage」的 `pipeline_analyze`（参数缺省 stages = 全跑，也算命中）；内部虚拟条目 `match_ingest` 取最近的 `sync_local_matches` |
| `stats[]` / `targets[].stats[]` | 插件自己算，**两者 key 与顺序必须一致**（切用户时卡片不增不减）；`key` 决定文案：通用 key 查前端词表、档位 key 查术语表、插件专属自带 `label` |

插件不存在时返回 **404** `PLUGIN_NOT_FOUND`（不是 200 + `success:false` ——
那样前端 `pick()` 会拿到空对象，错误信息全丢）。

> 内部虚拟条目 `match_ingest`（比赛拉取，非 analyzer）也走这个接口：
> `outputScope: 'target'`，`stats` = 汇总口径，`targets[]` = 每个死亡笔记用户
> （`user_matches` 里他参与的对局）的同 key 指标：入库对局 / 已剔除 / 已分析场次 /
> 分析覆盖；`canReanalyze: false`（前端数据页已不再渲染任何修改/重跑按钮）；不会 404。

配合：`GET /pubg/tasks/suspects` 新增 `target=<昵称>` 参数，只返回那个用户的名单
（解析不到昵称时返回空列表 + `target: null`）。

#### E2. 重新解析单个插件：`POST /pubg/plugins/:name/reanalyze`

插件管理页的「重跑」按钮走它（数据页只读展示，不再有修改按钮）。页面只传**插件名 + 可选用户**，
`stages` / `rebuild` 由后端按插件性质补默认值（页面拼必错，见 `plugin-contract.md §3.5.1`）。

```json
POST /api/v1/pubg/plugins/sniping/reanalyze
{ "user": "andySOSOS" }

→ { "success": true,
    "data": { "taskId": "cmx…", "plugin": "sniping", "label": "狙击分析",
              "user": "andySOSOS", "rebuild": "all",
              "stages": ["kills", "sniping"],
              "dependencies": [{ "name": "kills", "label": "击杀事件" }],
              "message": "已提交：重新解析 andySOSOS 的「狙击分析」（同时运行依赖：击杀事件）" } }
```

`stages`/`dependencies` 由插件声明的 `requires` 递归补齐（如狙击依赖击杀），仍然走同一条管线，
只是选择性执行该插件 + 依赖。任务参数会额外记录 `plugin` 来源与解析后的 `effectiveStages`：

| 选择 | `params`（落库） |
|---|---|
| 汇总 | `{ "scope": "all", "stages": ["sniping"], "rebuild": "all", "plugin": "sniping", "effectiveStages": ["kills","sniping"] }` |
| 某用户 | `{ "scope": "user", "nickname": "andySOSOS", "stages": ["sniping"], "rebuild": "all", "plugin": "sniping", "effectiveStages": ["kills","sniping"] }` |

`rebuild` 默认：`sniping` → `all`（累积算法，必须清空旧结果并从零重算，连带清空档位变更历史）；
`kills` / `player_profile` / `glossary` → `none`（自己按场覆盖写）。旧值 `analysis` 兼容并入 `all`。
重建清理只作用于本次参与且实现了 `resetState` 的插件（例如只重跑 `glossary` 不会清狙击证据）。

**user 级插件（`scope: 'user'`，如 `player_stats`）**：不走管线任务，由 `runForUser` 直接执行并返回
`{ taskId: null, plugin, label, user, rebuild, stages, dependencies, ran }`；传 `user=<昵称>` 只跑该玩家
（`force: true`），不传则遍历全部已生成死亡笔记玩家（`force: false`，遵守 TTL）；找不到用户返回 404，
单用户执行失败返回 400。

| 错误 | HTTP | 说明 |
|---|---|---|
| 插件不存在 | 404 | `PLUGIN_NOT_FOUND` |
| 内部虚拟条目 | 400 | `「比赛拉取」是内部基础能力，不是分析插件，无需重新解析`（如 `match_ingest`） |
| 用户没有对局/不是分析目标 | 404 | `找不到昵称为「x」的分析目标`（`pipeline.validate` 抛） |

---

## 附录 · 兼容层清单与退场条件（2026-12-16）

历史兼容**只允许**出现在下表里；新代码不要再加「第二套格式/第二个参数名」。
每一项都写了怎么判断可以删。

| 兼容项 | 位置 | 现状 | 退场条件 |
|---|---|---|---|
| 全局响应包装的 4 条分支 | `src/main.ts` 的 `res.json` 覆写 | ①已是 `{success,data}` 放行 ②Nest 异常（`statusCode`）放行 ③旧 `{success,...}` 剥出重包 ④普通对象整体包 `data` | 所有 controller 都改用 `successResponse()`（`src/common/api-response.ts`）且没有普通对象返回后，删掉 ③④ 两条 |
| `pageSize` 查询参数 | `GET /death-note/.../matches` | 与 `limit` 同义，前端传了两年 | `client-uni` 发版确认不再传 `pageSize` 后删除（只留 `limit`） |
| `/m/*` → `/n/*` 301 | `src/main.ts` | 旧分享链接的 entry | **永久保留**：外链无法改，删了等于让老链接 404（**仅客户端**；管理端路由不做兼容） |
| `POST /admin/scheduled/daily-incremental/run` | `scheduled-task.controller.ts` | 已标 `Deprecation`（H5），响应带 `Link: rel="successor-version"` | 外部 cron 脚本全部切到 `POST /admin/scheduled/tasks/:id/run` 后删除 |
| `death_note_force_generate` 历史任务类型 | 任务列表展示 | 只读展示（`LEGACY_TASK_TYPE_LABELS`），不再产生 | 库里查不到该 type 的任务行后可从展示兜底里删 |
| `death_note_progress` 表 | 已删除（迁移 `20261216000000`） | — | 已完成 |
| `sniper_*.state.gz` 旧状态文件 | `sniping-ingest.service.ts` 的 `removeStateFile` | 只在 reset 时顺手清理 | `GAME_DATA_DIR/analysis-state/` 无 `*.state.gz` 后删除三个成员（2026-03-31 前复查） |

> `getPlayerByNickname()` 不是 HTTP 兼容层，而是「旧调用名 + 新查询接口」的内部包装，
> 仍有 3 处调用；等调用方都换成 `getPlayersByNicknames()` 后可删。

### 响应信封

```
成功：{ "success": true, "data": { ... } }     message 放在 data 里
失败：HTTP 4xx/5xx + { "statusCode", "error", "message" }（Nest 异常，包装器有意放行）
```

运行时校验：`node tools/check-api-shape.mjs`（服务需已启动）。
