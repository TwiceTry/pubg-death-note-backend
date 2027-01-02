# 客户端接口

> 前缀 `/api/v1`，公开（🔓），无需鉴权。
> 通用规则（响应格式、分页、错误码、时区）见 `conventions.md`。
> 管理端接口见 `admin/api.md`。

---

## 1. 死亡笔记 🔓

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

### 1.6.1 落地页推荐位

```
GET /death-note/featured?limit=8
```

管理端在「玩家」页打星的、**已生成**的死亡笔记玩家，按 `featuredOrder` 升序、
同序按更新时间倒序。落地页（`/n/`）用这个接口渲染入口卡片。

```json
{ "success": true, "data": { "items": [
  { "nickname": "andySOSOS", "totalMatches": 3797, "featuredOrder": 0,
    "lastUpdateTime": "2026-11-30T06:00:00.954Z" }
] } }
```

- 没有昵称搜索（暂时关闭），落地页是唯一入口；名单为空就只显示提示文案
- 写接口在管理端：`POST /pubg/death-note/:昵称/featured`（body `{ featured, order? }`）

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

## 2. 狙击分析 🔓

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
      "encounter3Matches": 4,
      "followLandings": 2,
      "landingSamples": 30,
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
  "logoutAfterTargets": 0,
  "encounter3Matches": 4,
  "followLandings": 2,
  "landingSamples": 30
}
```

> `encounter3Matches`：同一局里与你「分开又重逢」≥3 次的场次数；
> `followLandings`：比你晚落地 5–120 秒且落点 ≤200 米的次数（`landingSamples` 是分母）。
> 两个都只用于展示，不参与档位与排序。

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
    "medianDist": 68,
    "encounters": 3,
    "landDelayS": 22,
    "landDistM": 180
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
| `encounters` | 本场与你「独立遭遇」的次数（≤120m、≥20s、间隔 >90s 算一次） |
| `landDelayS` | 比你晚落地多少秒（负数 = 他先落） |
| `landDistM` | 落点距离（米） |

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
      "encounters": 3,
      "landDelayS": 22,
      "landDistM": 180,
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

交过手的人里按昵称模糊搜索（用于「交手记录」页的输入建议）。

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

## 3. 地图死亡记录 🔓

前缀 `/map-deaths`（`map_deaths` 插件，可选）。供 `/n/:nickname/map` 页面使用；客户端仍用
`resolvePubgId(nickname, 'death-note')` 把昵称翻译成 `pubgId`，路径按 id 访问：

```
GET /map-deaths/id/:pubgId/overview?from=&to=
GET /map-deaths/id/:pubgId/points?mapName=&from=&to=&limit=
```

权限边界（2026-12-31 收紧）：公开只读，**只返回当前 `pubgId` 玩家自己的死亡位置**
（`victimId = pubgId`），不再提供「同场全部」，不展示同场其他玩家的死亡；
显式传 `scope=all` 返回 400。没有死亡记录/未知 id 返回 `ready:false` 空态。
**时间范围可选**：`from/to` 为 `YYYY-MM-DD`（按请求头 `X-Timezone` 的用户时区自然日），
两者都可省略（默认全部历史）；非法日期或 `from > to` 返回 400。
地图页用「全部 / 近 7 天 / 近 30 天 / 近 1 年」与日历选单日/区间筛选，概览统计、地图卡数量与点位同步过滤。

### 3.1 地图死亡概览

```
GET /map-deaths/id/:pubgId/overview?from=&to=
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `pubgId` | path | string | 是 | 玩家稳定账号 id |
| `from` | query | `YYYY-MM-DD` | 否 | 起始日期（含当天，用户时区） |
| `to` | query | `YYYY-MM-DD` | 否 | 结束日期（含当天，用户时区） |

**响应**

```json
{
  "success": true,
  "data": {
    "ready": true,
    "pubgId": "account.0593fc...",
    "totalMyDeaths": 109,
    "totalMyDeathMatches": 108,
    "totalMaps": 8,
    "maps": [
      {
        "mapName": "Baltic_Main",
        "label": "艾伦格",
        "imageUrl": "/maps/Baltic_Main.webp",
        "thumbUrl": "/maps/thumbs/Baltic_Main.webp",
        "worldSize": 816000,
        "hasImage": true,
        "myDeaths": 26
      }
    ]
  }
}
```

| 字段 | 说明 |
|---|---|
| `ready` | 当前时间范围内是否有可展示的地图死亡数据（无死亡记录/插件未解析为 false） |
| `maps` | 只包含当前时间范围内我有死亡标注的地图，按 `myDeaths` 降序、地图名兜底排序 |
| `myDeaths` | 当前玩家在这张地图、当前时间范围内的死亡标注数（`victimId = pubgId`） |
| `imageUrl` | 根路径 `/maps/<地图>.webp`（8K 8192×8192 高清底图；Chimera/Summerland 无官方 8K 保留 4K）；客户端用 `getPlatform().baseUrl` 拼绝对地址后给主地图 `<image>` 使用（H5 base 是 `/n/`，直接相对路径会变成 `/n/maps/...`） |
| `thumbUrl` | 根路径 `/maps/thumbs/<地图>.webp`（256×256 WebP 缩略图）；客户端地图卡只加载缩略图，避免一次解码多张 8K 大图 |

### 3.2 地图死亡点

```
GET /map-deaths/id/:pubgId/points?mapName=&from=&to=&limit=
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `pubgId` | path | string | 是 | 玩家稳定账号 id |
| `mapName` | query | string | 是 | 地图 id（如 `Tiger_Main`），缺省 400 |
| `scope` | query | — | 否 | 已取消；仅接受省略或 `scope=me`，传 `scope=all` 返回 400（不展示其他玩家） |
| `from` | query | `YYYY-MM-DD` | 否 | 起始日期（含当天，用户时区；可只传一端） |
| `to` | query | `YYYY-MM-DD` | 否 | 结束日期（含当天，用户时区；非法日期/`from > to` 返回 400） |
| `limit` | query | number | 否 | 默认 5000，上限 10000；超限截断并由 `truncated` 标记 |

- 支持可选 `from/to` 日期范围：返回该玩家在该地图、该时间范围内的死亡标注（按时间倒序）；
  不传时返回全部历史。客户端用 `X-Timezone` 按用户本地自然日切分（与死亡笔记分组口径一致）。

**响应**

```json
{
  "success": true,
  "data": {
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
        "matchId": "678bc720-...",
        "mapName": "Tiger_Main",
        "mapLabel": "泰戈",
        "victimId": "account.0593fc...",
        "victimName": "andySOSOS",
        "killerId": "account....",
        "killerName": "Onsu_Ace",
        "weaponId": "WeapWinchester_C",
        "damageReason": "HeadShot",
        "distance": 1938.65,
        "distanceM": 19,
        "x": 504456.1,
        "y": 511816.6,
        "z": 6566.3,
        "xNorm": 0.61575,
        "yNorm": 0.62486,
        "isSuicide": false,
        "isTeamKill": false,
        "isHeadshot": true,
        "timestamp": "2026-12-30T08:06:09.707Z",
        "source": "telemetry",
        "isMine": true
      }
    ]
  }
}
```

- 坐标 `xNorm/yNorm` 已按地图世界尺寸归一化到 `[0,1]`（x 向右、y 向下），客户端直接用于百分比定位；
- 客户端接口所有记录的 `isMine` 恒为 `true`（只返回当前玩家自己的死亡）；`source` 为 `telemetry`（遥测）或 `replay`（2D 回放兜底，武器/距离等可能为 null）；
- 同一玩家同场多次死亡（复活后再死）会按时间返回多条。

---

## 4. 官方战绩 🔓

前缀 `/player-stats`（`player_stats` 插件，可选）。供 `/n/:nickname/stats` 页面使用；客户端仍用
`resolvePubgId(nickname, 'death-note')` 把昵称翻译成 `pubgId`，路径按 id 访问：

```
GET /player-stats/id/:pubgId/overview?seasonId=
```

权限边界：公开只读，**只返回当前 `pubgId` 玩家自己的赛季数据卡与生涯总览**（官方接口聚合数据），
不包含全服排行榜或其他玩家。

**历史战绩查询**：`seasonId` 可选（默认当前赛季）。响应返回最近 12 个赛季的 `seasons[]`
（按玩家区服过滤 PC/主机赛季）与 `selectedSeason`（本次选中的赛季快照）；历史赛季按需抓取并缓存 7 天，
只有用户点选某个赛季时才会请求官方接口。

**API 节约**：服务端只读本地快照（`player_season_stats` / `player_lifetime_stats`），不直接请求官方接口；
快照缺失/过期（当前赛季 6h、历史赛季 7d、生涯 24h、失败/404 负缓存 1h）且该玩家已生成死亡笔记时，服务端在后台
单飞刷新并立刻返回旧数据，响应带 `refreshing: true`，客户端短轮询即可拿到更新（通常 1~2 次）。
生涯接口仅支持 PC（steam），非 steam 区服返回 `lifetime.status: "unsupported"`，不请求官方接口。

### 4.1 玩家官方战绩概览

```
GET /player-stats/id/:pubgId/overview?seasonId=
```

| 参数 | 位置 | 类型 | 必填 | 说明 |
|---|---|---|---|---|
| `pubgId` | path | string | 是 | 玩家稳定账号 id |
| `seasonId` | query | string | 否 | 历史赛季 id（如 `division.bro.official.pc-2018-43`）；缺省/非法时用当前赛季 |

**响应**

```json
{
  "success": true,
  "data": {
    "ready": true,
    "pubgId": "account.0593fc...",
    "nickname": "andySOSOS",
    "shardId": "steam",
    "hasNote": true,
    "seasonId": "division.bro.official.pc-2018-44",
    "season": {
      "status": "ok",
      "error": null,
      "fetchedAt": "2027-01-02T09:54:00.000Z",
      "checkedAt": "2027-01-02T09:54:00.000Z",
      "expiresAt": "2027-01-02T15:54:00.000Z",
      "stale": false,
      "hasData": true,
      "seasonId": "division.bro.official.pc-2018-44",
      "gameModeStats": {
        "solo": { "roundsPlayed": 511, "wins": 11, "top10s": 82, "kills": 454, "damageDealt": 51132, "headshotKills": 155, "longestKill": 214.8, "timeSurvived": 362400 },
        "squad-fpp": { "roundsPlayed": 0 }
      }
    },
    "seasons": [
      {
        "id": "division.bro.official.pc-2018-44",
        "isCurrent": true,
        "cached": true,
        "hasData": true,
        "stale": false,
        "fetchedAt": "2027-01-02T09:54:00.000Z",
        "gameModeStats": { "solo": { "roundsPlayed": 511, "wins": 11, "kills": 454 } }
      },
      {
        "id": "division.bro.official.pc-2018-43",
        "isCurrent": false,
        "cached": false,
        "hasData": false,
        "stale": true,
        "fetchedAt": null,
        "gameModeStats": {}
      }
    ],
    "selectedSeasonId": "division.bro.official.pc-2018-44",
    "selectedSeason": {
      "status": "ok",
      "error": null,
      "fetchedAt": "2027-01-02T09:54:00.000Z",
      "checkedAt": "2027-01-02T09:54:00.000Z",
      "expiresAt": "2027-01-02T15:54:00.000Z",
      "stale": false,
      "hasData": true,
      "seasonId": "division.bro.official.pc-2018-44",
      "gameModeStats": { "solo": { "roundsPlayed": 511, "wins": 11, "kills": 454 } }
    },
    "lifetime": {
      "status": "ok",
      "error": null,
      "fetchedAt": "2027-01-02T09:54:00.000Z",
      "checkedAt": "2027-01-02T09:54:00.000Z",
      "expiresAt": "2027-01-03T09:54:00.000Z",
      "stale": false,
      "hasData": true,
      "gameModeStats": { "solo": { "roundsPlayed": 5969, "wins": 80, "kills": 3122 } }
    },
    "refreshing": false,
    "serverTime": "2027-01-02T10:00:00.000Z"
  }
}
```

| 字段 | 说明 |
|---|---|
| `ready` | 赛季或生涯任一快照有数据时为 true（都没有时页面显示空态） |
| `hasNote` | 该玩家是否已生成死亡笔记（只有已生成玩家才会触发后台刷新） |
| `seasonId` | 当前赛季 id（来自 `seasons.is_current`） |
| `season` | 当前赛季快照（查看历史赛季时仍返回，用于顶部「当前赛季」信息） |
| `seasons` | 最近 12 个赛季选项（按玩家区服过滤 PC/主机赛季，当前赛季在前）；`cached` 是否有快照、`hasData`、`stale`、`fetchedAt`、`gameModeStats`（已缓存时附带，用于赛季历史列表） |
| `selectedSeasonId` / `selectedSeason` | 本次查询选中的赛季 id 与其快照（默认当前赛季；未缓存为 `null`，后台刷新时 `refreshing: true`） |
| `lifetime` | 生涯快照；无快照为 `null` |
| 快照通用字段 | `status`：`ok` \| `error` \| `not_found` \| `unsupported`（仅 lifetime）；`stale` 为过期；`hasData` 为是否有可展示数据；`gameModeStats` 按 `solo/duo/squad/solo-fpp/duo-fpp/squad-fpp` 分组 |
| `refreshing` | 服务端是否正在后台刷新该玩家（客户端轮询直到为 false） |
| `error` | 最近一次失败原因（成功时为 `null`） |

> 客户端官方战绩页实现见 `frontend.md §5.1`，客户端封装在 `client-core/src/api/player-stats.ts`。

---

## 5. 系统

### 9.1 根路径

```
GET /
```

返回服务标识字符串，用于存活探测。

---

## 附录 A · 接口索引

共 **24 个**，全部公开（🔓）。

> 2026-12 补齐：`GET /death-note/nickname/:nickname/opponents`（交手记录页的
> 昵称/曾用名联想就靠它）、`GET /plugins/client-tabs`（客户端插件 tab）、
> `GET /sniping/nickname/:nickname/find`（昵称搜索）、
> `GET /map-deaths/id/:pubgId/{overview,points}`（死亡地图页）。

> 管理端的 42 个接口见 `admin/api.md` 的附录。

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
| GET | `/player-stats/id/:pubgId/overview` | 官方战绩概览（本人赛季数据卡 + 生涯总览快照） |
| GET | `/map-deaths/id/:pubgId/overview` | 死亡地图概览（地图/本人死亡统计） |
| GET | `/map-deaths/id/:pubgId/points` | 死亡地图点位（仅本人死亡、地图、时间范围） |
| GET | `/` | 存活探测 |

## 附录 B · 枚举值

### 档位 level

| 值 | 中文 | 含义 |
|---|---|---|
| `alarm` | 高度可疑 | LLR 最高档 |
| `watch` | 中度可疑 | — |
| `prelim` | 轻度可疑 | 初步判定 |
| `normal` | 普通 | 未达阈值 |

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
