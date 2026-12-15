import type { DayMatchGroup } from '../../match/types';

// src/death-note/death-note.types.ts

export interface UserInfo {
  id: string;
  name: string;
}

export interface DeathNoteStatusResponse {
  isGenerated: boolean;
  // 取值：'not_requested' | 'generating' | 'completed' | 'error' | 后端透传的其他值。
  // 用 string 是因为未来可能新增状态；具体取值见上，别窄化成字面量联合。
  status: string;
  message?: string;
  taskId: string | null;
  progress?: number;
  createdAt?: Date;
  startedAt?: Date | null;
  userId?: string;
  nickname?: string;
  error?: string;
}

export interface DeathNoteGenerationRequestResponse {
  taskId: string;
  userId: string;
  nickname: string;
  isIncremental?: boolean;
  message: string;
}

export interface KillEventResponse {
  matchTime: Date | null;
  mapName: string | null;
  gameMode: string | null;
  victimName: string | null;
}

export interface DeathNoteDataResponse {
  userId?: string;
  nickname?: string;
  totalKills?: number;
  totalDeaths?: number;
  killEvents?: KillEventResponse[];
  lastUpdated?: Date | null;
  isGenerated?: boolean;
  status?: string;
  userInfo?: UserInfo;
  error?: string;
  message?: string;
  progress?: number;
  taskId?: string | null;
}

export interface VictimKillDetail {
  matchId: string;
  matchTime: Date | null;
  mapName: string | null;
  gameMode: string | null;
  /** 对局类型：official / competitive / event / arcade / airoyale / tutorialatoz */
  matchType?: string | null;
  weaponId: string;
  distance: number;
  isHeadshot: boolean;
  timestamp: Date;
  killerId: string | null;
  killerName: string | null;
  victimId: string;
  victimName: string;
}

export interface VictimKillHistoryResponse {
  userId: string;
  nickname: string;
  targetId: string;
  targetNickname: string;
  killDetails: VictimKillDetail[];
}

export interface SeasonRefreshResponse {
  success: boolean;
  message?: string;
  seasons?: Array<{
    id: string;
    isCurrent: boolean;
    startDate?: string;
    endDate?: string;
  }>;
  error?: string;
}

export interface DeathNotePaginatedResponse {
  userId: string;
  nickname: string;
  totalDays: number;
  startDate: string | null;
  endDate: string | null;
  page: number;
  pageSize: number;
  /** 分页基准（= totalDays），与其它接口的分页字段保持一致 */
  total: number;
  totalPages: number;
  days: DayMatchGroup[];
  /**
   * 汇总统计。**三种查询都要给齐这五个**，否则客户端 KPI 面板会出现「有的格子
   * 有数、有的空格」：
   *
   * ```
   * 分页（page/limit）  累计口径（KPI 与列表不同源，这是刻意的）
   * 单日（date）        lifetime=1 时累计，否则当天
   * 区间（startDate）   只算这个区间（与 totalKills 同口径）
   * ```
   *
   * `totalWins` / `totalAIKills` 曾经只在「分页」与「单日 + lifetime」两种情况下
   * 出现 —— 结果按天查、按区间查时客户端拿到 undefined，「AI 击杀」常年显示 0。
   */
  totalKills?: number;
  totalDeaths?: number;
  totalMatches?: number;
  totalWins?: number;
  totalAIKills?: number;
}

export interface SniperPlayer {
  killerName: string;
  killerId: string | null;
  killsByThem: number;
  killsByMe: number;
  totalInteractions: number;
}

export interface SniperQueryResponse {
  userId: string;
  nickname: string;
  totalSnipers: number;
  snipers: SniperPlayer[];
}
