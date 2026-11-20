# PUBG Death Note — 后端接口文档

> 本文档由 controller 源码 + 实际请求响应整理而成，覆盖当前全部 54 个接口。
> 修改接口时请同步更新本文档。

---

## 0. 通用约定

### 0.1 基础地址

```
http://<host>:3000/api/v1
```

所有路由都在 `main.ts` 里通过 `app.setGlobalPrefix('api/v1')` 统一加了前缀。

### 0.2 鉴权

部分接口需要管理端 Token，通过 **请求头** 传递：

```
x-admin-token: <ADMIN_API_TOKEN>
```

- Token 来自环境变量 `ADMIN_API_TOKEN`
- 缺失或不匹配返回 `401 Unauthorized`
- **哪些接口需要鉴权**：见每节标题后的标记
  - 🔓 公开（用户端页面直接调用）
  - 🔒 需鉴权（仅管理端调用）

### 0.3 响应约定

**用户端接口**（death-note / sniping）：直接返回业务对象，部分带 `success` 字段。

**管理端接口**：多数返回 `{ success: true, ... }`，异常由 NestJS 返回：

```json
{ "statusCode": 401, "message": "Invalid or missing admin token", "error": "Unauthorized" }
```

### 0.4 列表与分页

**所有返回集合的接口都用 `items` 字段**，分页接口带四个固定字段：

```json
{
  "success": true,
  "data": {
    "items": [ /* ... */ ],
    "page": 1,
    "pageSize": 20,
    "total": 76,
    "totalPages": 4
  }
}
```

| 字段 | 说明 |
|---|---|
| `items` | 列表数据 |
| `page` | 当前页（从 1 开始） |
| `pageSize` | 每页条数 |
| `total` | 总条数 |
| `totalPages` | 总页数 |

**请求参数**统一用 `page` / `limit`：

| 参数 | 说明 |
|---|---|
| `page` | 页码，默认 1 |
| `limit` | 每页条数（各接口有上限，见具体说明） |

> 入参是 `limit`、出参是 `pageSize` —— 前者是"要多少条"，后者是"实际每页多少条"（服务端可能夹紧上限）。

**非分页列表**只返回 `{ items: [...] }`。

**刻意保留语义名的例外**（这些不是「同质可替换的列表」，改成 `items` 会丢信息）：

> `normal` 档是「没被判定为可疑」的人，正常玩家每场都在里面（全量数据下 13 万+）。
> 它只在显式传 `level=normal` 时返回，不参与 `all`，否则会把真正要看的几百个可疑对象淹掉。

| 字段 | 接口 | 原因 |
|---|---|---|
| `days` | `/death-note/nickname/:nickname/matches` | 按天分组，每项含当天全部对局 |
| `channels` | `/pubg/admin/logs/channels` | 固定枚举（4 个频道），不增长 |
| `badges` | `/sniping/nickname/:nickname/match-badges` | 以 matchId 为键的 map，不是数组 |
| `ids` | `/sniping/nickname/:nickname/flagged-ids` | id 集合 |

### 0.5 错误码

| 状态码 | 含义 | 常见原因 |
|---|---|---|
| 200 | 成功 | — |
| 400 | 参数错误 | 频道名非法、日期格式错 |
| 401 | 未授权 | 缺少或错误的 `x-admin-token` |
| 404 | 资源不存在 | 昵称/DOM 未收录、日志文件不存在 |
| 500 | 服务端错误 | 数据库异常、外部 API 失败 |

### 0.6 通用参数

分页接口统一使用：

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `page` | number | 1 | 页码 |
| `limit` | number | 20 / 50 | 每页条数 |

日期参数统一为 `YYYY-MM-DD`（北京时间）。

---

## 1. 用户端 · 死亡笔记 🔓

前缀 `/death-note`。供 `/n/:nickname` 页面使用，无需鉴权。

### 1.1 查询对局（死亡笔记主数据）

```
GET /death-note/nickname/:nickname/matches
```

**这是死亡笔记页的核心接口**，返回指定范围内按天分组的对局。

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | 是 | 玩家昵称 |
| `date` | query | string | 否 | 单日查询，`YYYY-MM-DD` |
| `startDate` | query | string | 否 | 区间起（与 `endDate` 配对） |
| `endDate` | query | string | 否 | 区间止 |
| `page` | query | number | 否 | 分页页码（与 `pageSize` 配合，用于「最近 N 天」模式） |
| `limit` | query | number | 否 | 每页天数，默认 30（旧参数名 `pageSize` 仍兼容） |
| `lifetime` | query | `1` | 否 | 传 `1` 时 KPI 按全部历史统计 |

**优先级**：`date` > `startDate/endDate` > `page/limit`

**响应**

```json
{
  "success": true,
  "userId": "account.0593fc...",
  "nickname": "andySOSOS",
  "totalDays": 152,
  "startDate": "2026-11-17",
  "endDate": "2026-11-17",
  "page": 1,
  "pageSize": 30,
  "total": 152,
  "totalPages": 6,
  "days": [
    {
      "date": "2026-11-17",
      "matches": [ /* 对局对象，见 1.9 */ ],
      "kills": 3,
      "deaths": 10
    }
  ],
  "totalKills": 3,
  "totalDeaths": 10,
  "totalMatches": 10,
  "totalWins": 0,
  "totalAIKills": 1,
  "sniperMatchCount": 2
}
```

> KPI 口径：默认按**查询范围**统计；传 `lifetime=1` 时 `totalKills/totalDeaths/totalMatches/totalWins/totalAIKills/sniperMatchCount` 均按全部历史计算。

### 1.2 有对局的日期

```
GET /death-note/nickname/:nickname/available-dates
```

日历用它标记「哪天有数据」。

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `nickname` | path | string | 是 |

**响应**

```json
{
  "success": true,
  "dates": ["2026-11-17", "2026-11-16", "..."],
  "winDates": ["2026-11-10", "..."]
}
```

- `dates`：有对局的日期（降序）
- `winDates`：吃过鸡的日期

### 1.3 狙击名单（死亡笔记侧）

```
GET /death-note/nickname/:nickname/snipers
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | 是 | 玩家昵称 |
| `target` | query | string | 否 | 只查某个嫌疑人 |

**响应**

```json
{
  "success": true,
  "userId": "account.0593fc...",
  "nickname": "andySOSOS",
  "totalSnipers": 7,
  "snipers": [ { "suspectUserId": "...", "nickname": "...", "level": "alarm", "llr": 3.2, "matches": 44 } ]
}
```

### 1.4 我杀某人

```
GET /death-note/nickname/:nickname/victim/:victimNickname
```

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `nickname` | path | string | 是 |
| `victimNickname` | path | string | 是 |

**响应**（无记录时）

> 有记录时 `killDetails` 是数组，每项含 `matchId` / `playedAt` / `weapon` / `distance` 等击杀详情；
> 前端用它渲染「我杀 TA 的每一场」。

```json
{
  "success": true,
  "data": {
    "message": "andySOSOS has never killed SomeGuy",
    "userId": "account.0593fc...",
    "nickname": "andySOSOS",
    "targetId": "unknown",
    "targetNickname": "SomeGuy",
    "killDetails": []
  }
}
```

### 1.5 某人杀我

```
GET /death-note/nickname/:nickname/killed-by/:killerNickname
```

参数与响应结构同 1.4，方向相反（`killerNickname` 击杀 `nickname`）。

### 1.6 单场击杀明细（按需加载）

```
GET /death-note/nickname/:nickname/match/:matchId/kill-details
```

**1.1 的区间查询只返回每场摘要**（`kills` / `deaths` 数字），`killDetails` 和
`deathDetails` 是**空数组**。展开某一张比赛卡片时再调这个接口取明细。

> 为什么这么设计：90 天区间有几千场、上万条击杀明细，全塞进列表响应会让
> body 到几 MB，而用户只会展开其中一两张卡片。单日查询（`?date=`）数据量小，
> 仍然直接带明细。

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `nickname` | path | string | 是 |
| `matchId` | path | string | 是 |

**响应**

```json
{
  "success": true,
  "data": {
    "kills": [
      { "matchId": "...", "weaponId": "WeapSLR_C", "victimName": "...", "victimId": "account...",
        "killerName": "andySOSOS", "killerId": "account...", "distance": 7480, "isHeadshot": false,
        "timestamp": "2026-11-19T02:29:00.000Z" }
    ],
    "deaths": [
      { "matchId": "...", "weaponId": "WeapSLR_C", "victimName": "andySOSOS", "victimId": "account...",
        "killerName": "kukafeidezuzong", "killerId": "account...", "distance": 7480, "isHeadshot": false,
        "timestamp": "2026-11-19T02:29:00.000Z" }
    ]
  }
}
```

> `distance` 单位是**厘米**（原始值），前端格式化时除以 100。

### 1.7 游戏数据字典

```
GET /death-note/i18n/game-data
```

返回地图 / 模式 / 武器 / 队伍 / 对局类型 / 玩法归类的完整中文名映射。

**前端**据此翻译原始 id，**后端不参与翻译**。

**响应**

```json
{
  "success": true,
  "maps":       { "Tiger_Main": "泰戈", "Erangel_Main": "艾伦格" },
  "gameModes":  { "solo": "单排", "squad-fpp": "四排 (FPP)", "sdm-fpp": "死斗模式 SDM (FPP)" },
  "weapons":    { "WeapSKS_C": "SKS", "WeapRPD_C": "RPD" },
  "teams":      { "solo": "单排", "duo": "双排", "squad": "四排" },
  "matchTypes": { "official": "普通匹配", "competitive": "竞技" },
  "modeKinds":  { "squad-fpp": "战术竞技", "zulu_hell": "僵尸" }
}
```

| 字段 | 条目数（当前） | 说明 |
|---|---|---|
| `maps` | 45 | 地图 id → 中文 |
| `gameModes` | 22 | 模式原值 → 中文全称（含 FPP/街机/竞技变体） |
| `weapons` | 155+ | 武器 / 载具 / 爆炸物 id → 中文 |
| `teams` | 3 | 队伍规模 |
| `matchTypes` | 6 | 对局类型 |
| `modeKinds` | 22 | 模式 → 玩法归类（战术竞技 / 团队竞技 / 僵尸 / 竞技场 / 特殊玩法） |

---

## 2. 用户端 · 狙击分析 🔓

前缀 `/sniping`。供 `/n/:nickname/sniping` 页面使用。

### 2.1 分析状态总览

```
GET /sniping/nickname/:nickname/status
```

页面头部统计，**每次进入页面必调**。

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | 是 | 玩家昵称 |
| `from` | query | string | 否 | 范围起（用于 counts 按范围统计） |
| `to` | query | string | 否 | 范围止 |

**响应**

```json
{
  "ready": true,
  "nickname": "andySOSOS",
  "lastIngestAt": "2026-11-18T07:00:16.954Z",
  "counts": { "alarm": 2, "watch": 1, "prelim": 4, "normal": 1488 },
  "matches": 1495,
  "range": null
}
```

- `ready=false`：还没有跑过狙击分析，前端显示空状态
- `range`：传了 from/to 时回显生效范围，否则为 `null`

### 2.2 嫌疑人对榜单

```
GET /sniping/nickname/:nickname/board
```

「按对手」视图的列表数据。

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | — | 必填 |
| `level` | query | string | `all` | `alarm` / `watch` / `prelim` / `normal` / `all`（`all` = 三类可疑档合计，**不含 normal**） |
| `limit` | query | number | 50 | 返回条数 |
| `sort` | query | string | 见下 | `rangeLlr` / `llr` / `rangeMatches` / `rangeTop1` / `rangeDrop` / `recent` |

**排序键的含义**（传了 `from`/`to` 时才区分口径）：

| 值 | 依据 | 默认 |
|---|---|---|
| `rangeLlr` | **本段证据度**：用这段日期内的证据重算 LLR | 传了范围时 |
| `llr` | **整体可疑度**：累计值，不受范围影响 | 没传范围时 |
| `rangeMatches` | 本段同场次数 | |
| `rangeTop1` | 本段「全场最关注」次数 | |
| `rangeDrop` | 本段落点重合次数 | |
| `recent` | 本段最后一次出现 | |

> 两者的区别：一个人历史可疑度 123.5，但最近 7 天几乎没有接触，
> `rangeLlr` 只有 1.3 —— 按 `llr` 排会排在最前（说明"他一直很可疑"），
> 按 `rangeLlr` 排会掉到后面（说明"这几天他没动"）。用户选时间范围
> 通常是后者的问题。
>
> **本段证据度不乘时间衰减**：范围已经是用户指定的历史段，
> 再按「距现在多久」衰减会让「三个月前那波」的排序失真。
| `from` | query | string | — | 范围起 |
| `to` | query | string | — | 范围止 |

**响应**

```json
{
  "nickname": "andySOSOS",
  "items": [
    {
      "id": 7,
      "suspectUserId": "account.b1a0...",
      "nickname": "SB_KuKaFei",
      "level": "alarm",
      "llr": 3.42,
      "matches": 44,
      "specMatches": 23,
      "top1Count": 23,
      "jointCount": 14,
      "dropHits": 12,
      "kills": 2,
      "deaths": 0,
      "farKills": 1,
      "firstSeenAt": "2026-06-16T...",
      "lastSeenAt": "2026-11-18T..."
    }
  ]
}
```

**传了 `from` / `to` 时**，每个 item 还会多带这组「本段」字段：

```json
{
  "rangeMatches": 10,
  "rangeTop1": 5,
  "rangeJoint": 3,
  "rangeDrop": 4,
  "rangeKills": 6,
  "rangeDeaths": 1,
  "rangeDamage": 1240,
  "rangeLlr": 10.2,
  "rangeFirst": "2026-11-14T...",
  "rangeLast": "2026-11-19T..."
}
```

| 字段 | 含义 |
|---|---|
| `rangeMatches` | 这段日期内的同场次数 |
| `rangeTop1` | 其中「全场最关注目标」的次数 |
| `rangeJoint` | 其中「最关注且伤害 ≥ 50」的次数 |
| `rangeDrop` | 其中落点重合的次数 |
| `rangeKills` / `rangeDeaths` | 本段击杀目标 / 被目标击杀 |
| `rangeDamage` | 本段对目标造成的总伤害 |
| `rangeLlr` | **本段证据度**：用范围内的计数 + 范围内的基线均值重算的 LLR |
| `rangeFirst` / `rangeLast` | 本段首次 / 最后一次出现 |

> `rangeLlr` 的口径：`postLlr(rank维) + postLlr(drop维)`，不乘时间衰减。
> 与累计 `llr` 的差别是没有 joint 维（evidence 表未存逐场的 `p0Joint`），
> 但 joint 是 top1 的子集（要求 top1 且伤害 ≥ 50），用 top1 计数不丢信息。

### 2.3 嫌疑人详情

```
GET /sniping/nickname/:nickname/suspect/:suspect
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | 是 | 玩家昵称 |
| `suspect` | path | string | 是 | 嫌疑人的 `suspectUserId` |

**响应**：单个 `SnipingSuspect` 对象，字段同 2.2 的 `rows[]`，另含：

```json
{
  "formerNames": ["旧昵称1", "旧昵称2"],
  "outOfZoneKills": 1,
  "suicideAfterTargets": 0,
  "logoutAfterTargets": 0
}
```

### 2.4 逐场证据

```
GET /sniping/nickname/:nickname/suspect/:suspect/evidence
```

详情页「逐场记录」列表。

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | — | 必填 |
| `suspect` | path | string | — | 必填 |
| `limit` | query | number | 100 | 返回条数 |

**响应**

```json
{
  "suspect": "SB_KuKaFei",
  "items": [
  {
    "id": 1234,
    "matchId": "6d279cea-...",
    "playedAt": "2026-11-15T05:09:00.000Z",
    "top1": 1,
    "dropOverlap": 0,
    "kill": 1,
    "damage": 0,
    "targetSec": 100,
    "medianDist": 68
  }
  ]
}
```

字段含义：

| 字段 | 说明 |
|---|---|
| `top1` | 该场与目标的共处时长是否超过场上其他人（1/0） |
| `dropOverlap` | 跳伞落点是否重合（1/0） |
| `kill` | 是否击杀目标（1/0） |
| `damage` | 对目标造成的伤害 |
| `targetSec` | 100 米内共处秒数 |
| `medianDist` | 全场采样距离的中位数（**不是**共处时段内的距离） |

### 2.5 按场视图列表

```
GET /sniping/nickname/:nickname/matches
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | — | 必填 |
| `limit` | query | number | 100 | 条数 |
| `from` | query | string | — | 范围起 |
| `to` | query | string | — | 范围止 |
| `page` | query | number | — | 页码（**优先于 offset**） |
| `offset` | query | number | 0 | 偏移（无限滚动用，与 page 二选一） |

`total` 是**范围内总场次**，与 `items.length` 无关（每页上限 100）。
前端需要它来显示「共 N 场」—— 只用 items 长度的话，切时间范围时
数字永远是 100，看起来像范围没生效。

**响应**

```json
{
  "nickname": "andySOSOS",
  "total": 98,
  "items": [
    {
      "matchId": "...",
      "playedAt": "...",
      "mapName": "Tiger_Main",
      "gameMode": "squad-fpp",
      "ranking": 3,
      "won": false,
      "myKills": 2,
      "myDeaths": 1,
      "total": 35,
      "signals": 4,
      "top1Count": 1,
      "dropCount": 1,
      "killCount": 1,
      "damage": 87,
      "alarmCount": 1,
      "watchCount": 2
    }
  ]
}
```

### 2.6 单场分析

```
GET /sniping/nickname/:nickname/match/:matchId
```

「按场查看」展开某场后的完整分析。

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `nickname` | path | string | 是 |
| `matchId` | path | string | 是 |

**响应**

```json
{
  "found": true,
  "matchId": "...",
  "playedAt": "...",
  "total": 35,
  "suspects": [
    {
      "suspectUserId": "account.b1a0...",
      "nickname": "SB_KuKaFei",
      "level": "alarm",
      "llr": 153.9,
      "matches": 2,
      "specMatches": 1,
      "top1": true,
      "dropOverlap": false,
      "kill": true,
      "damage": 100,
      "targetSec": 100,
      "medianDist": 68,
      "killInfo": {
        "weapon": "WeapSKS_C",
        "distM": 541,
        "headshot": false
      }
    }
  ]
}
```

> `killInfo.weapon` 返回**原始 id**（如 `WeapSKS_C`），由前端 `i18n.translateWeapon()` 翻译。
>
> **`matches` 和 `specMatches` 是两个不同的数**：
>
> | 字段 | 含义 | 典型差异 |
> |---|---|---|
> | `matches` | 与该嫌疑人的**总同场次数** | 2 |
> | `specMatches` | 其中**构成接触**的场次（100 米内共处过） | 1 |
>
> 差的那部分就是「同场但从没靠近过」——比如被远距离一枪打死，或者
> 只是同一局而已。**前端显示「累计同场 N 次」必须用 `matches`**，
> 用 `specMatches` 会和详情页的「同场 2 场（1 场贴近过）」自相矛盾。

### 2.7 可疑 id 列表（轻量）

```
GET /sniping/nickname/:nickname/flagged-ids
```

死亡笔记列表给比赛卡片打标时用。**只返回 id，不返回昵称等详情**，比 `/board` 轻约 100 倍。

**响应**

```json
{ "ids": ["account.b1a0...", "account.3df4..."] }
```

> 只含 `alarm` / `watch` 两档。

### 2.8 批量场次徽章计数

```
GET /sniping/nickname/:nickname/match-badges
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | 是 | 玩家昵称 |
| `ids` | query | string | 否 | 逗号分隔的 matchId，不传则返回全部 |

**响应**

```json
{
  "badges": {
    "6d279cea-...": { "alarmCount": 1, "watchCount": 0, "killCount": 1, "dropCount": 1, "top1Count": 1 }
  }
}
```

### 2.9 每日可疑比例

```
GET /sniping/nickname/:nickname/daily-ratio
```

日历用它显示「哪天可疑多」。

**响应**

```json
{
  "nickname": "andySOSOS",
  "days": [
    { "date": "2026-11-18", "total": 10, "alarmMatches": 1, "watchMatches": 0 },
    { "date": "2026-11-17", "total": 12, "alarmMatches": 5, "watchMatches": 1 }
  ]
}
```

### 2.10 档位变化记录

```
GET /sniping/nickname/:nickname/transitions
```

某人从「普通」升到「轻度可疑」这类变化的流水。

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | — | 必填 |
| `days` | query | number | 30 | 回溯天数 |

**响应**

```json
{
  "nickname": "andySOSOS",
  "items": [
    {
      "id": 7,
      "targetId": 1,
      "nickname": "fdsfhgda",
      "at": "2026-11-18T07:00:16.954Z",
      "from": "normal",
      "to": "prelim",
      "llr": 1.929,
      "matches": 2
    }
  ]
}
```

### 2.11 昵称搜索

```
GET /sniping/nickname/:nickname/find
```

同场过的人里按昵称模糊搜索（用于「对手查询」页的输入建议）。

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | 是 | 当前玩家昵称 |
| `q` | query | string | 否 | 搜索关键词 |

**响应**

```json
{
  "items": [
    { "suspectUserId": "account.b1a0...", "nickname": "SB_KuKaFei", "level": "alarm" }
  ]
}
```

---

## 3. 管理端 · 任务与玩家 🔒

前缀 `/pubg/tasks`。**这一组是管理端主力接口**，共 23 个。

### 3.1 概览统计

```
GET /pubg/tasks/overview
```

管理端首页的 4 个 KPI。

**响应**

```json
{
  "success": true,
  "players": 2,
  "matches": 221,
  "targets": 2,
  "levels": { "alarm": 2, "watch": 1, "prelim": 4 },
  "runningTasks": 0
}
```

### 3.2 死亡笔记列表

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

### 3.3 新建玩家（不拉数据）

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

### 3.4 生成死亡笔记（走 API 全量拉取）

```
POST /pubg/tasks/death-note/generate/:nickname
```

从 PUBG API 拉取该玩家的全部对局。**消耗大量 API 配额**（每场约 2 次请求）。

### 3.5 增量更新

```
POST /pubg/tasks/death-note/incremental/:nickname
```

只拉最近的对局（约 100 场）。

### 3.6 强制重新生成

```
POST /pubg/tasks/death-note/force-generate/:nickname
```

忽略已有记录，重新全量拉取。

> ⚠️ 管理端「拉取」按钮已移除，此接口保留但前端不再调用。

### 3.7 删除玩家

```
DELETE /pubg/tasks/death-note/:nickname
```

**响应**

```json
{ "success": true, "deleted": { "generation": 1, "userMatches": 1495, "targets": 1 } }
```

### 3.8 同步本地数据

```
POST /pubg/tasks/sync-local-matches
```

读取 `game-data` 目录下的本地文件，入库并跑分析。**零 API 消耗**。

**请求体**（可选）

```json
{ "userIds": ["account.0593fc..."] }
```

- 传 `userIds`：只处理这些玩家，会建 `userMatch` 并跑分析
- 不传：处理全部本地文件，**只写 Match/KillEvent，不建玩家关联**

**响应**

```json
{ "success": true, "taskId": "cmwk4ixj...", "message": "同步任务已创建" }
```

### 3.9 重建狙击分析

```
POST /pubg/tasks/rebuild-sniping
```

清空算法状态，对全部已入库场次重跑分析（约 40 分钟 / 1500 场）。

### 3.10 重解析单场遥测

```
POST /pubg/tasks/telemetry/reparse/match/:matchId
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `matchId` | path | string | 是 | 对局 id |
| `forceRefresh` | query | `1` | 否 | 传 `1` 时重新下载遥测文件 |

### 3.11 重解析某玩家全部对局

```
POST /pubg/tasks/reparse/user/:userId
```

### 3.12 全局重解析

```
POST /pubg/tasks/reparse/all
```

⚠️ 极慢，慎用。

### 3.13 本地数据总览

```
GET /pubg/tasks/local-matches
```

数据页的主题数据。

**响应**

```json
{
  "success": true,
  "items": [ { "date": "2026-11-17", "count": 14, "files": 14, "inDb": 14, "telemetry": 14, "bytes": 26123456 } ],
  "totalDates": 153,
  "totalFiles": 3881,
  "totalInDb": 3881,
  "totalTelemetry": 3881,
  "totalBytes": 7483920192,
  "missingDb": 0,
  "missingTelemetry": 0,
  "range": { "from": "2026-06-16", "to": "2026-11-17" }
}
```

### 3.14 某天本地数据明细

```
GET /pubg/tasks/local-matches/:date
```

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `date` | path | string | 是（`YYYY-MM-DD`） |

### 3.15 名册分页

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

### 3.16 某人昵称历史

```
GET /pubg/tasks/nicknames/:pubgId/history
```

| 参数 | 位置 | 类型 | 必填 |
|---|---|---|---|
| `pubgId` | path | string | 是 |

### 3.17 任务列表

```
GET /pubg/tasks/list
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | 20 | 每页条数 |
| `status` | query | string | — | `pending` / `running` / `completed` / `failed` / `cancelled` |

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
      "createdAt": "...",
      "completedAt": "...",
      "message": "..."
    }
  ],
  "total": 42,
  "page": 1,
  "pageSize": 20,
  "totalPages": 3,
  "counts": { "pending": 0, "running": 0, "completed": 40, "failed": 2 }
}
```

### 3.18 单个任务

```
GET /pubg/tasks/:taskId
```

### 3.19 最新任务

```
GET /pubg/tasks/latest
```

### 3.20 某用户的任务

```
GET /pubg/tasks/user/:userId
GET /pubg/tasks/user/:userId/latest
```

### 3.21 按昵称查最新任务状态

```
GET /pubg/tasks/users/nickname/:nickname/task-status
```

前端轮询用，比 `/user/:userId/latest` 方便（不需要先知道 userId）。

### 3.22 某玩家对局列表（管理端）

```
GET /pubg/tasks/player/:nickname/matches
```

玩家详情页的表格数据。

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `nickname` | path | string | — | 必填 |
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | 50 | 每页条数 |
| `filter` | query | string | `all` | `all` / `unparsed` / `no_sniper` / ... |
| `from` | query | string | — | 日期起 |
| `to` | query | string | — | 日期止 |
| `team` | query | string | — | `solo` / `duo` / `squad` |
| `view` | query | string | — | `tpp` / `fpp` |
| `onlyWin` | query | `1` | — | 只看吃鸡 |

---

## 4. 管理端 · 数据同步与解析 🔒

（上述 3.8 / 3.10 / 3.11 / 3.12 / 3.13 / 3.14 已覆盖主要接口，本节说明关联关系）

数据页的操作与接口对应：

| 页面按钮 | 接口 |
|---|---|
| 同步本地比赛数据 | `POST /pubg/tasks/sync-local-matches` |
| 重解析单场 | `POST /pubg/tasks/telemetry/reparse/match/:matchId` |
| 重解析全部 | `POST /pubg/tasks/reparse/all` |
| 重建狙击分析 | `POST /pubg/tasks/rebuild-sniping` |

---

## 5. 管理端 · 定时任务 🔒

前缀 `/admin/scheduled`。

### 5.1 配置列表

```
GET /admin/scheduled/tasks
```

**响应**

```json
{
  "rosterTotal": 5,
  "checkedTotal": 0,
  "refreshBatchSize": 800,
  "categories": { "death_note": 2, "sniper_leveled": 7, "roster_all": 3310 },
  "configs": [
    {
      "type": "daily_incremental",
      "cron": "0 * * * *",
      "enabled": true,
      "scopeType": "all",
      "scopeUsers": [],
      "lastRunAt": "2026-11-17T23:00:00.000Z",
      "lastStatus": "success"
    }
  ]
}
```

支持的 `type`：

| type | 说明 |
|---|---|
| `daily_incremental` | 增量更新（对已生成死亡笔记的玩家） |
| `nickname_refresh` | 昵称巡检（检查名册里的昵称是否变更） |

### 5.2 更新配置

```
PUT /admin/scheduled/tasks/:type
```

**请求体**

```json
{
  "cron": "0 * * * *",
  "enabled": true,
  "scopeType": "all",
  "scopeUsers": ["account.0593fc..."]
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `cron` | string | 标准 5 段 cron（分 时 日 月 周） |
| `enabled` | boolean | 是否启用 |
| `scopeType` | `all` \| `selected` | 全部玩家 / 指定玩家 |
| `scopeUsers` | string[] | `scopeType=selected` 时的 userId 列表 |

### 5.3 立即执行

```
POST /admin/scheduled/tasks/:type/run
```

### 5.4 立即执行日增量（旧接口）

```
POST /admin/scheduled/daily-incremental/run
```

> 保留兼容，新代码建议用 5.3。

---

## 6. 管理端 · 分析队列 🔒

前缀 `/admin/analysis`。

### 6.1 队列统计

```
GET /admin/analysis/stats
```

**响应**

```json
{
  "counts": { "pending": 0, "running": 1, "done": 1495, "failed": 3 },
  "total": 1499,
  "queue": { "concurrency": 2, "active": 1, "waiting": 0 },
  "analyzers": ["kill_event", "sniper", "..."],
  "byAnalyzer": { "kill_event": { "done": 1495, "failed": 0 } }
}
```

### 6.2 任务列表

```
GET /admin/analysis/jobs
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `status` | query | string | — | 状态过滤 |
| `page` | query | number | 1 | 页码 |
| `limit` | query | number | 50 | 每页条数 |

**响应**

```json
{ "items": [ { "id": 1, "matchId": "...", "analyzer": "sniper", "status": "done", "error": null, "createdAt": "..." } ],
  "total": 1499, "page": 1, "pageSize": 50, "totalPages": 30 }
```

### 6.3 重试单个

```
POST /admin/analysis/jobs/:id/retry
```

### 6.4 重试全部失败

```
POST /admin/analysis/retry-failed
```

---

## 7. 管理端 · API 监控 🔒

前缀 `/pubg/api`。

### 7.1 Key 状态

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

### 7.1.1 添加 API Key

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

### 7.1.2 启用 / 停用 API Key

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

### 7.1.3 删除 API Key

```
DELETE /pubg/api/keys/:id
```

**响应**

```json
{ "success": true, "data": { "id": 3, "deleted": true } }
```

> 只能删 `manual` 来源的。`env` 的 key 不落库，删了也会在下次重启时回来，
> 接口层直接返回 404（库里查不到）。

### 7.1.4 内存诊断

```
GET /pubg/api/memory
```

排查内存问题时看这个 —— RSS 受 GC 与操作系统归还策略影响，看不出到底
是谁占的，这里直接给 V8 堆与缓存的真实占用。

**响应**

```json
{
  "success": true,
  "data": {
    "process": {
      "rss": 197.2,
      "heapTotal": 108.4,
      "heapUsed": 69.2,
      "external": 7.2,
      "arrayBuffers": 3.7
    },
    "cache": {
      "entries": 16,
      "bytesMB": 18.3,
      "maxEntries": 16,
      "maxBytesMB": 32
    },
    "sniping": {
      "rangeCacheEntries": 16,
      "rangeCacheMB": 8.7,
      "detectors": 2
    },
    "limits": { "detectors": 8, "rangeCache": 16 },
    "uptimeSec": 812
  }
}
```

| 字段 | 说明 |
|---|---|
| `rss` | 进程常驻内存（含未归还给系统的部分） |
| `heapUsed` | V8 堆实际使用 —— **排查泄漏主要看这个** |
| `external` / `arrayBuffers` | Buffer / TypedArray 占的堆外内存 |
| `cache.entries` | 当前缓存条数（上限 `maxEntries`） |
| `cache.bytesMB` | 缓存估算体积（上限 `maxBytesMB`） |
| `sniping.rangeCacheEntries` | 榜单查询缓存条数（上限 16） |
| `sniping.rangeCacheMB` | 榜单查询缓存估算体积（上限 32MB） |
| `sniping.detectors` | 常驻的算法检测器实例数（上限 8） |

> 单位都是 MB（保留一位小数）。

### 7.2 最近请求明细

```
GET /pubg/api/requests
```

**明细只存内存**（最近 500 条环形缓冲），不写数据库。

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
      "requestTime": "2026-11-18T07:00:16.954Z",
      "url": "https://api.pubg.com/shards/steam/players",
      "method": "GET",
      "tokenUsed": "eyJ0eXAi...",
      "responseTime": 430,
      "success": true,
      "endpoint": "player",
      "error": null
    }
  ]
}
```

> 长期归档见 `/pubg/admin/logs` 的 `api` 频道（JSONL 格式，落文件）。

### 7.3 端点累计统计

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

## 8. 管理端 · 日志查看 🔒

前缀 `/pubg/admin/logs`。

日志按频道分文件，路径 `logs/<channel>-YYYY-MM-DD.log`。

| 频道 | 文件 | 格式 | 内容 |
|---|---|---|---|
| `app` | `app-*.log` | 文本 | 常规流程 |
| `error` | `error-*.log` | 文本 | 仅错误 |
| `api` | `api-*.log` | **JSONL** | PUBG API 请求明细 |
| `task` | `task-*.log` | 文本 | 任务生命周期 |

### 8.1 频道列表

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

### 8.2 读取日志

```
GET /pubg/admin/logs/read
```

| 参数 | 位置 | 类型 | 默认 | 说明 |
|---|---|---|---|---|
| `channel` | query | string | **必填** | `app` / `error` / `api` / `task` |
| `date` | query | string | 最新 | `YYYY-MM-DD` |
| `limit` | query | number | 500 | 返回行数 |
| `offset` | query | number | 0 | 从末尾往前的偏移（翻页用） |
| `q` | query | string | — | 关键字过滤（大小写不敏感） |

**响应**

```json
{
  "channel": "api",
  "date": "2026-11-18",
  "size": 17408,
  "format": "jsonl",
  "total": 128,
  "totalBeforeFilter": 128,
  "start": 0,
  "end": 60,
  "hasMore": true,
  "lines": ["{\"t\":\"2026-11-18T07:00:16\",\"endpoint\":\"player\",...}"]
}
```

**安全**：`channel` 走白名单，`?channel=../../etc/passwd` 返回 400。

**限制**：单文件读上限 10MB，超出返回 413（依赖日志轮转）。

---

## 9. 系统

### 9.1 根路径

```
GET /
```

返回服务标识字符串，用于存活探测。

---

## 附录 A · 接口索引

### 公开接口（18 个）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/death-note/nickname/:nickname/matches` | 对局主数据 |
| GET | `/death-note/nickname/:nickname/available-dates` | 有数据的日期 |
| GET | `/death-note/nickname/:nickname/snipers` | 狙击名单 |
| GET | `/death-note/nickname/:nickname/victim/:victimNickname` | 我杀某人 |
| GET | `/death-note/nickname/:nickname/killed-by/:killerNickname` | 某人杀我 |
| GET | `/death-note/i18n/game-data` | 游戏数据字典 |
| GET | `/sniping/nickname/:nickname/status` | 分析状态 |
| GET | `/sniping/nickname/:nickname/board` | 嫌疑人对榜单 |
| GET | `/sniping/nickname/:nickname/suspect/:suspect` | 嫌疑人详情 |
| GET | `/sniping/nickname/:nickname/suspect/:suspect/evidence` | 逐场证据 |
| GET | `/sniping/nickname/:nickname/matches` | 按场列表 |
| GET | `/sniping/nickname/:nickname/match/:matchId` | 单场分析 |
| GET | `/sniping/nickname/:nickname/flagged-ids` | 可疑 id（轻量） |
| GET | `/sniping/nickname/:nickname/match-badges` | 场次徽章计数 |
| GET | `/sniping/nickname/:nickname/daily-ratio` | 每日可疑比例 |
| GET | `/sniping/nickname/:nickname/transitions` | 档位变化 |
| GET | `/sniping/nickname/:nickname/find` | 昵称搜索 |
| GET | `/` | 存活探测 |

### 需鉴权接口（36 个）

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/pubg/tasks/overview` | 管理端 KPI |
| GET | `/pubg/tasks/death-note/list` | 死亡笔记列表 |
| POST | `/pubg/tasks/death-note/:nickname/init` | 新建玩家 |
| POST | `/pubg/tasks/death-note/generate/:nickname` | 全量生成 |
| POST | `/pubg/tasks/death-note/incremental/:nickname` | 增量更新 |
| POST | `/pubg/tasks/death-note/force-generate/:nickname` | 强制重生成 |
| DELETE | `/pubg/tasks/death-note/:nickname` | 删除玩家 |
| POST | `/pubg/tasks/sync-local-matches` | 同步本地数据 |
| POST | `/pubg/tasks/rebuild-sniping` | 重建狙击分析 |
| POST | `/pubg/tasks/telemetry/reparse/match/:matchId` | 重解析单场 |
| POST | `/pubg/tasks/reparse/user/:userId` | 重解析玩家 |
| POST | `/pubg/tasks/reparse/all` | 全局重解析 |
| GET | `/pubg/tasks/local-matches` | 本地数据总览 |
| GET | `/pubg/tasks/local-matches/:date` | 某天明细 |
| GET | `/pubg/tasks/nicknames` | 名册分页 |
| GET | `/pubg/tasks/nicknames/:pubgId/history` | 昵称历史 |
| GET | `/pubg/tasks/list` | 任务列表 |
| GET | `/pubg/tasks/latest` | 最新任务 |
| GET | `/pubg/tasks/:taskId` | 单个任务 |
| GET | `/pubg/tasks/user/:userId` | 用户任务 |
| GET | `/pubg/tasks/user/:userId/latest` | 用户最新任务 |
| GET | `/pubg/tasks/users/nickname/:nickname/task-status` | 按昵称查任务 |
| GET | `/pubg/tasks/player/:nickname/matches` | 玩家对局列表 |
| GET | `/admin/scheduled/tasks` | 定时配置 |
| PUT | `/admin/scheduled/tasks/:type` | 更新配置 |
| POST | `/admin/scheduled/tasks/:type/run` | 立即执行 |
| POST | `/admin/scheduled/daily-incremental/run` | 执行日增量 |
| GET | `/admin/analysis/stats` | 队列统计 |
| GET | `/admin/analysis/jobs` | 队列列表 |
| POST | `/admin/analysis/jobs/:id/retry` | 重试单个 |
| POST | `/admin/analysis/retry-failed` | 重试全部失败 |
| GET | `/pubg/api/keys` | Key 状态 |
| POST | `/pubg/api/keys` | 添加 Key |
| PATCH | `/pubg/api/keys/:id` | 启用 / 停用 |
| DELETE | `/pubg/api/keys/:id` | 删除 Key |
| GET | `/pubg/api/requests` | 请求明细 |
| GET | `/pubg/api/memory` | 内存诊断 |
| GET | `/pubg/api/stats` | 端点统计 |
| GET | `/pubg/admin/logs/channels` | 日志频道 |
| GET | `/pubg/admin/logs/read` | 读取日志 |

---

## 附录 B · 枚举值速查

### 档位 level

| 值 | 中文 | 含义 |
|---|---|---|
| `alarm` | 高度可疑 | LLR 最高档 |
| `watch` | 中度可疑 | — |
| `prelim` | 轻度可疑 | 初步判定 |
| `normal` | 普通 | 未达阈值 |

### 任务状态 status

| 值 | 说明 |
|---|---|
| `pending` | 已创建，等待执行 |
| `running` | 执行中 |
| `completed` | 成功 |
| `failed` | 失败 |
| `cancelled` | 被取消 |

### 任务类型 type

| 值 | 说明 |
|---|---|
| `death_note_generate` | 全量生成死亡笔记 |
| `death_note_incremental_update` | 增量更新 |
| `death_note_force_generate` | 强制重生成 |
| `sync_local_matches` | 同步本地数据 |
| `rebuild_sniping` | 重建狙击分析 |
| `reparse_telemetry` | 重解析遥测 |

### API endpoint

| 值 | 说明 |
|---|---|
| `player` | 按昵称查玩家 |
| `match` | 拉取对局详情 |
| `telemetry` | 拉取遥测文件 |

---

## 附录 C · 前后端字段约定

### 后端只传原始 id，翻译在前端

| 内容 | 后端返回 | 前端处理 |
|---|---|---|
| 地图 | `Tiger_Main` | `i18n.translateMap()` → 泰戈 |
| 模式 | `squad-fpp` | `useFormat().parseMode()` → 四排 FPP |
| 武器 | `WeapSKS_C` | `i18n.translateWeapon()` → SKS |
| 对局类型 | `official` | `i18n.translateMatchType()` → 普通匹配 |

**后端不做任何裁剪或翻译**，字典统一走 `/death-note/i18n/game-data`。

### KPI 口径

| 接口 | KPI 范围 |
|---|---|
| `/death-note/.../matches?date=X` | 那一天 |
| `/death-note/.../matches?startDate&endDate` | 区间合计 |
| `/death-note/.../matches?page&pageSize` | 全部历史 |
| `/death-note/.../matches?...&lifetime=1` | 全部历史 |

吃鸡 / AI 击杀 / 被狙击局三项：后端按范围算，若返回 `-1` 表示「未提供」，前端回退到从当前列表统计。
