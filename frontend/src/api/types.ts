// ==================== 公开接口类型 ====================

export interface KillDetail {
  victimId: string
  victimName: string
  killerId: string
  killerName: string
  weaponId: string
  distance: number // 厘米
  isHeadshot: boolean
  matchTime: string
  mapName: string
}

export interface MatchDetail {
  matchId: string
  mapName: string
  gameMode: string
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
  totalMatches: number
  totalKills: number
  totalDeaths: number
  startDate?: string
  endDate?: string
  days: DayData[]
}

export interface AvailableDatesResponse {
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

export interface GameDataI18nResponse {
  success: boolean
  maps: Record<string, string>
  weapons: Record<string, string>
  gameModes: Record<string, string>
}

// ==================== 管理接口类型 ====================

export interface Task {
  id: string
  type: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  progress: number
  createdAt: string
  updatedAt: string
  result?: Record<string, any>
}

export interface TaskListResponse {
  success: boolean
  tasks: Task[]
  total: number
  page: number
  totalPages: number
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
  nickname: string
  isGenerated: boolean
  latestTaskType: string
  latestTaskProgress: number
  dailyIncrementalEnabled: boolean
  firstRequestTime: string
  lastUpdateTime: string | null
}

export interface DeathNoteListResponse {
  success: boolean
  data: DeathNoteRecord[]
}
