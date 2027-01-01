// ==================== 公开接口类型 ====================

export interface KillDetail {
  victimId: string
  victimName: string
  killerId: string
  killerName: string
  weaponId: string
  distance: number // 厘米
  isHeadshot: boolean
  /** 是否击杀队友（同队误伤）；老数据没有队伍信息时为 false */
  isTeamKill?: boolean
  matchTime: string
  mapName: string
}

export interface MatchDetail {
  matchId: string
  mapName: string
  gameMode: string
  /** 对局类型：official / competitive / event / arcade / airoyale / tutorialatoz */
  matchType?: string | null
  matchTime: string
  kills: number
  deaths: number
  ranking: number
  won: boolean
  killDetails: KillDetail[]
  deathDetails: KillDetail[]
}

export interface DayData {
  date: string
  matches: MatchDetail[]
  kills: number
  deaths: number
}

export interface DeathNoteResponse {
  success: boolean
  message?: string
  nickname: string
  // 后端可能在响应中提供终身/区间汇总统计；缺失时由前端从 days 推导
  totalMatches?: number
  totalKills?: number
  totalDeaths?: number
  startDate?: string
  endDate?: string
  days: DayData[]
}

export interface AvailableDatesResponse {
  /** 日期 → 当天对局数（日历背景深浅用） */
  dailyTotals?: Record<string, number>
  success: boolean
  dates: string[]
  winDates: string[]
}

export interface SniperInfo {
  killerId: string
  killerName: string
  killsByThem: number
  killsByMe: number
  totalInteractions: number
}

export interface SnipersResponse {
  success: boolean
  message?: string
  nickname: string
  totalSnipers: number
  snipers: SniperInfo[]
}

export interface VictimHistoryResponse {
  success: boolean
  message?: string
  killDetails: KillDetail[]
}

// 两名玩家相互击杀的汇总（与狙击手详情结构一致）
export interface VsKillSummary {
  myKills: number
  theirKills: number
  myKillDetails: KillDetail[]
  theirKillDetails: KillDetail[]
}

export interface VictimResult extends VsKillSummary {
  targetName: string
}

export interface GameDataI18nResponse {
  success: boolean
  maps: Record<string, string>
  weapons: Record<string, string>
  gameModes: Record<string, string>
  /** 队伍规模：solo / duo / squad → 中文 */
  teams?: Record<string, string>
  /** 对局类型：official / competitive / ... → 中文 */
  matchTypes?: Record<string, string>
  /** 模式归类：战术竞技 / 团队竞技 / 僵尸 / 竞技场 / 特殊玩法 */
  modeKinds?: Record<string, string>
}

// ==================== 管理接口类型 ====================

export interface Task {
  id: string
  type: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  progress: number
  createdAt: string
  updatedAt: string
  /** 开始/完成时间（任务详情接口返回；pending 时可能为 null/缺省） */
  startedAt?: string | null
  completedAt?: string | null
  result?: Record<string, any>
  /**
   * 任务参数（后端已解析成对象）。
   *
   * 目前只有 `pipeline_analyze` 会用：`{ scope, targetId, matchIds, stages,
   * skip, rebuild }`。任务列表靠它区分「这个解析管线跑了什么」——
   * 否则一排「解析管线」完全看不出差别。
   */
  params?: {
    scope?: 'all' | 'user' | 'match'
    targetId?: number
    nickname?: string
    matchIds?: string[]
    stages?: string[]
    /** 后端解析依赖后实际要跑的插件（如 sniping → kills + sniping） */
    effectiveStages?: string[]
    /** 单个插件重跑时的来源插件名 */
    plugin?: string
    skip?: string[]
    rebuild?: 'none' | 'analysis' | 'all'
    [key: string]: any
  } | null
  /** 失败原因（后端 Task.error 原样透出） */
  error?: string | null
  /** 是否被暂停（暂停后不再取下一个工作项，队列保留） */
  paused?: boolean
  /** 是否已归档（超出按类型保留量、默认列表不显示） */
  archived?: boolean
  /** 触发来源：manual / scheduled / auto / resume */
  trigger?: 'manual' | 'scheduled' | 'auto' | 'resume'
  /** 定时配置 id（定时配置触发时有值，可跳回定时页定位配置） */
  configId?: string | null
  /** 关联用户 id（用户相关任务才有） */
  userId?: string | null
  /** 父任务 id。null = 顶层任务 */
  parentId?: string | null
  /** 子任务总数。>0 表示这是个「分组任务」，自己不跑数据 */
  childCount?: number
  /** 已完成的子任务数 */
  childDone?: number
  /** 失败的子任务数（父任务此时仍是 completed，只是有黄标） */
  childFailed?: number
  /** 队列统计：这类任务每个工作项一行，比内存进度更可靠（重启后仍准确） */
  queue?: {
    total: number
    done: number
    failed: number
    skipped: number
    pending: number
    running: number
  }
  /**
   * 阶段明细：`phase` 是「在做什么」，`done/total` 是「到第几个」。
   *
   * 这三个字段**不落库**，来自后端进程内的进度表（见
   * `src/task/task-progress.registry.ts`）。所以：
   *   · 只有 pending/running 的任务有值
   *   · 重启后为空（此时任务本来也会被判失败）
   */
  phase?: string
  done?: number
  total?: number
  /** 仅 /tasks/active 返回：已运行时长与心跳年龄（毫秒） */
  elapsedMs?: number
  heartbeatAgeMs?: number | null
}

export interface TaskListResponse {
  success: boolean
  /** 统一列表字段（原来是 tasks，各接口叫法不一：rows / data / channels…） */
  items: Task[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  /** 各状态条数，供页签显示数字 */
  counts?: Record<string, number>
}

export interface TaskStatusResponse {
  success: boolean
  task: Task
}

export interface CreateTaskResponse {
  success: boolean
  taskId: string
  message?: string
}

export interface DeathNoteRecord {
  /** account.xxx，批量操作要用 */
  userId: string
  nickname: string
  /** 所在区服（steam / kakao / psn / xbox）；null = 存量未识别 */
  shardId?: string | null
  isGenerated: boolean
  latestTaskType: string
  latestTaskProgress: number
  dailyIncrementalEnabled: boolean
  firstRequestTime: string
  lastUpdateTime: string | null
  /** 是否挂在客户端落地页（`/n/`）的推荐位上 */
  featured?: boolean
  /** 推荐位排序（小的在前） */
  featuredOrder?: number
}

export interface DeathNoteListResponse {
  success: boolean
  /** 统一列表字段名（原 data） */
  items: DeathNoteRecord[]
  total: number
}
