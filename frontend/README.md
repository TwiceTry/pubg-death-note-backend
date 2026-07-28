# PUBG Death Note Frontend

## 概述

前端项目基于 Vue 3 + TypeScript + Vite 构建，使用 Pinia 进行状态管理，Vue Router 进行路由控制。

## 技术栈

| 技术 | 版本 | 用途 |
|------|------|------|
| Vue | ^3.5.16 | 前端框架 |
| TypeScript | ^5.8.3 | 类型安全 |
| Vite | ^6.3.5 | 构建工具 |
| Pinia | ^3.0.2 | 状态管理 |
| Vue Router | ^4.5.1 | 路由管理 |

## 项目结构

```
frontend/
├── src/
│   ├── api/              # API 接口定义
│   │   ├── types.ts      # 类型定义
│   │   ├── death-note.ts # 公开接口
│   │   └── admin.ts      # 管理接口
│   ├── components/       # 公共组件
│   │   ├── KillItem.vue     # 击杀记录项
│   │   ├── MatchCard.vue    # 对局卡片
│   │   ├── DayCard.vue      # 日期卡片
│   │   ├── StatsPanel.vue   # 统计面板
│   │   └── ProgressBar.vue  # 进度条
│   ├── composables/      # 组合式函数
│   │   ├── useFormat.ts     # 格式化工具
│   │   └── useTaskPolling.ts # 任务轮询
│   ├── stores/           # Pinia 状态管理
│   │   ├── death-note.ts    # 死亡笔记数据
│   │   ├── i18n.ts          # 游戏数据国际化
│   │   ├── calendar.ts      # 日历状态
│   │   └── admin.ts         # 管理后台状态
│   ├── views/            # 页面视图
│   │   ├── client/          # 客户端页面
│   │   │   ├── ClientLayout.vue      # 客户端布局
│   │   │   ├── DeathNoteView.vue     # 死亡笔记主页面
│   │   │   ├── DeathNoteCalendar.vue # 日历视图
│   │   │   └── VictimQueryView.vue   # 受害者查询
│   │   └── admin/           # 管理后台页面
│   │       ├── AdminLayout.vue       # 管理后台布局
│   │       ├── TaskListView.vue      # 任务列表
│   │       ├── DataSyncView.vue      # 数据同步
│   │       └── DeathNoteManageView.vue # 死亡笔记管理
│   ├── router/           # 路由配置
│   │   └── index.ts
│   ├── assets/           # 静态资源
│   │   └── client.css
│   ├── App.vue           # 根组件
│   └── main.ts           # 入口文件
├── vite.config.ts        # Vite 配置
├── tsconfig.json         # TypeScript 配置
└── package.json          # 项目配置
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
| `/admin/tasks` | admin-tasks | TaskListView | 任务列表 |
| `/admin/sync` | admin-sync | DataSyncView | 数据同步 |
| `/admin/deathnote` | admin-deathnote | DeathNoteManageView | 死亡笔记管理 |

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

## API 类型定义

### 公开接口类型

| 类型 | 说明 |
|------|------|
| KillDetail | 击杀详情 |
| MatchDetail | 对局详情 |
| DayData | 每日数据 |
| DeathNoteResponse | 死亡笔记响应 |
| AvailableDatesResponse | 可用日期响应 |
| SniperInfo | 狙击者信息 |
| SnipersResponse | 狙击者列表响应 |
| VictimHistoryResponse | 受害者历史响应 |
| GameDataI18nResponse | 游戏数据国际化响应 |

### 管理接口类型

| 类型 | 说明 |
|------|------|
| Task | 任务 |
| TaskListResponse | 任务列表响应 |
| TaskStatusResponse | 任务状态响应 |
| CreateTaskResponse | 创建任务响应 |
| DeathNoteRecord | 死亡笔记记录 |
| DeathNoteListResponse | 死亡笔记列表响应 |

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

## 构建配置

### Vite 配置要点

- **开发端口**: 5173
- **API 代理**: `/api` → `http://localhost:3000`
- **构建输出**: `../public` (根目录)
- **路径别名**: `@` → `src/`

### 脚本命令

| 命令 | 说明 |
|------|------|
| `npm run dev` | 启动开发服务器 |
| `npm run build` | 生产构建（含类型检查） |
| `npm run build:no-check` | 生产构建（跳过类型检查） |
| `npm run preview` | 预览构建产物 |

## 开发说明

1. 确保后端服务运行在 `http://localhost:3000`
2. 开发环境下 API 请求通过 Vite 代理转发
3. 构建产物输出到项目根目录的 `public/` 文件夹，由后端静态文件服务托管
