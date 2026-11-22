# PUBG Death Note Frontend

## 项目结构

```
frontend/
├── src/
│   ├── api/              # API 接口定义
│   │   ├── types.ts      # 类型定义
│   │   ├── http.ts       # fetch 封装（带时区头）
│   │   ├── death-note.ts # 公开接口
│   │   └── admin.ts      # 管理接口
│   ├── components/
│   │   ├── admin/ui/        # 管理端设计系统（Ad*）
│   │   │   ├── AdPage.vue        # 页面容器（间距 + 最大宽度）
│   │   │   ├── AdPageHead.vue    # 眉标 + 标题 + 说明 + 动作
│   │   │   ├── AdCard.vue        # 内容分区（白底 + 发丝线）
│   │   │   ├── AdTable.vue       # 表格（微标签表头 / 40px 行）
│   │   │   ├── AdButton.vue      # primary / default / ghost / danger
│   │   │   ├── AdTag.vue         # 状态微标签
│   │   │   ├── AdStat.vue        # 指标（标签 + 大数字）
│   │   │   ├── AdProgress.vue    # 进度条
│   │   │   ├── AdFilterTabs.vue  # 分段筛选 + 计数
│   │   │   ├── AdEmpty.vue       # 骨架 / 空态
│   │   │   ├── AdBanner.vue      # info / warn / error 提示条
│   │   │   ├── AdActivityBar.vue # 左下角「进行中任务」条（跨页面）
│   │   │   ├── AdToaster.vue     # toast 容器
│   │   │   └── AdConfirm.vue     # 确认框（替代 window.confirm）
│   │   ├── ui/              # 客户端组件（App*）
│   │   ├── KillItem.vue     # 击杀记录项
│   │   ├── MatchCard.vue    # 对局卡片
│   │   ├── DayCard.vue      # 日期卡片
│   │   └── StatsPanel.vue   # 统计面板
│   ├── composables/      # 组合式函数
│   │   ├── useFormat.ts       # 格式化工具
│   │   ├── useTaskPolling.ts  # 任务轮询（订阅全局任务中心）
│   │   ├── useQueryFilters.ts # 筛选状态 ↔ URL query
│   │   ├── useConfirm.ts      # Promise 化确认框
│   │   └── useAdminToast.ts   # 管理端 toast
│   ├── styles/           # 管理端样式
│   │   ├── reset.css        # 浏览器基线（两端共用）
│   │   ├── admin-tokens.css # 设计令牌（Sentry 浅色面）
│   │   └── admin-base.css   # 排版基线 / 表单 / 原子类
│   ├── stores/           # Pinia 状态管理（admin / tasks / i18n …）
│   ├── views/
│   │   ├── client/          # 客户端页面
│   │   └── admin/           # 管理端 9 个页面
│   ├── router/
│   ├── assets/client.css # 客户端样式（深色 + 橙色）
│   ├── App.vue
│   └── main.ts
├── vite.config.ts
├── tsconfig.json
└── package.json
```

## 路由配置

### 客户端路由 (`/n/:nickname`)

| 路径 | 名称 | 组件 | 说明 |
|------|------|------|------|
| `/n/:nickname` | deathnote | DeathNoteView | 死亡笔记主页面 |
| `/n/:nickname/victim` | victim | VictimQueryView | 受害者查询 |

### 管理后台路由 (`/admin`)

| 路径 | 名称 | 组件 | 说明 |
|------|------|------|------|
| `/admin` | admin-overview | OverviewView | 概览 |
| `/admin/players` | admin-players | DeathNoteManageView | 玩家管理 |
| `/admin/players/:nickname` | admin-player-detail | PlayerDetailView | 玩家对局详情 |
| `/admin/tasks` | admin-tasks | TaskListView | 任务列表 |
| `/admin/data` | admin-data | DataSyncView | 数据同步 |
| `/admin/roster` | admin-roster | RosterView | 名册 |
| `/admin/scheduled` | admin-scheduled | ScheduledTaskView | 定时任务 |
| `/admin/api` | admin-api | ApiMonitorView | API 监控 |
| `/admin/logs` | admin-logs | LogViewerView | 日志查看 |

> 旧链接 `/admin/sync`、`/admin/deathnote`、`/admin/jobs` 保留重定向。

## 状态管理

### death-note Store

**状态字段：**

| 字段 | 类型 | 说明 |
|------|------|------|
| nickname | string | 当前查询的昵称 |
| days | DayData[] | 当前显示的日期数据 |
| allDaysData | DayData[] | 所有日期数据 |
| snipers | SniperInfo[] | 狙击者列表 |
| availableDates | string[] | 可用日期列表 |
| winDates | string[] | 胜利日期列表 |
| totalMatches | number | 总对局数 |
| totalKills | number | 总击杀数 |
| totalDeaths | number | 总死亡数 |
| loading | boolean | 加载状态 |
| error | string | 错误信息 |

**计算属性：**

| 属性 | 说明 |
|------|------|
| kdRatio | K/D 比率 |
| totalWins | 胜利场数 |
| totalAIKills | AI击杀数 |
| sniperMatchCount | 涉及狙击者的对局数 |

**方法：**

| 方法 | 参数 | 说明 |
|------|------|------|
| queryDeathNote | name, page, pageSize | 查询死亡笔记 |
| queryByDate | name, date | 按日期查询 |
| queryByDateRange | name, start, end | 按日期范围查询 |
| loadAvailableDates | name | 加载可用日期 |
| showAllDays | - | 显示所有日期 |

### i18n Store

**状态字段：**

| 字段 | 类型 | 说明 |
|------|------|------|
| maps | Record<string, string> | 地图名称映射 |
| weapons | Record<string, string> | 武器名称映射 |
| gameModes | Record<string, string> | 游戏模式映射 |
| loaded | boolean | 是否已加载 |

**方法：**

| 方法 | 参数 | 说明 |
|------|------|------|
| load | - | 加载国际化数据 |
| translateMap | mapName | 翻译地图名称 |
| translateMode | modeName | 翻译游戏模式 |
| translateWeapon | weaponId | 翻译武器名称 |

## 组合式函数

### useFormat

| 方法 | 参数 | 返回 | 说明 |
|------|------|------|------|
| formatDate | dateStr: string | string | 格式化日期 |
| formatDistance | centimeters: number | string | 格式化距离 |
| isAIPlayer | playerId: string | boolean | 判断是否AI玩家 |
| formatTaskType | type: string | string | 格式化任务类型 |
| formatDateTime | dateStr: string | string | 格式化日期时间 |

### useTaskPolling

用于轮询任务状态，自动更新进度。

## 管理端设计系统（Sentry 风格）

管理端与客户端是**两套独立的设计系统**，不共用组件、不共用令牌：

| | 客户端 | 管理端 |
|---|---|---|
| 视觉 | 深色 + 橙色（`assets/client.css` 的 `--c-*`） | Sentry 浅色面（`styles/admin-tokens.css`） |
| 组件 | `components/ui/App*` | `components/admin/ui/Ad*` |
| 作用域 | `body[data-area='client']` | `.admin` |

三条硬规则（详细取舍见 `docs/admin/frontend.md §0`）：

1. 分组靠 1px 发丝线，不靠色块与阴影；卡片 = 白底 + `--hairline` + 12px 圆角。
2. 动作色是近黑紫 `--night`，品牌紫 `--violet` 只承载「选中 / 链接 / 进行中」。
3. 页面 scoped 样式只写本页特有布局；通用外观一律进组件或 `admin-base.css` 的原子类。

## 构建配置

### Vite 配置要点

- **开发端口**: 5173
- **API 代理**: `/api` → `http://localhost:3000`
- **构建输出**: `../public` (根目录)
- **路径别名**: `@` → `src/`

## 开发说明

1. 确保后端服务运行在 `http://localhost:3000`
2. 开发环境下 API 请求通过 Vite 代理转发
3. 构建产物输出到项目根目录的 `public/` 文件夹，由后端静态文件服务托管
