/**
 * 客户端接口返回体类型。
 *
 * 与 `frontend/src/api/types.ts` 的「公开接口」部分是同一份契约，
 * 但这里**只保留客户端用到的部分**（管理端的 Task / ApiStats 不进来，
 * 小程序永远不会请求那些接口，带上只是把类型体积和心智负担放大）。
 *
 * ⚠️ 后端改字段时：`docs/client/api.md` + 这里 + web 端那份要一起改。
 */

export interface KillDetail {
  victimId: string;
  victimName: string;
  killerId: string;
  killerName: string;
  weaponId: string;
  /** 厘米 */
  distance: number;
  isHeadshot: boolean;
  /** 是否击杀队友（同队误伤）；老数据没有队伍信息时为 false */
  isTeamKill?: boolean;
  matchTime: string;
  mapName: string;
}

export interface MatchDetail {
  matchId: string;
  mapName: string;
  gameMode: string;
  /** 对局类型：official / competitive / event / arcade / airoyale / tutorialatoz */
  matchType?: string | null;
  matchTime: string;
  kills: number;
  deaths: number;
  ranking: number;
  won: boolean;
  killDetails: KillDetail[];
  deathDetails: KillDetail[];
}

export interface DayData {
  date: string;
  matches: MatchDetail[];
  kills: number;
  deaths: number;
}

export interface DeathNoteResponse {
  success: boolean;
  message?: string;
  nickname: string;
  totalMatches?: number;
  totalKills?: number;
  totalDeaths?: number;
  totalWins?: number;
  totalAIKills?: number;
  startDate?: string;
  endDate?: string;
  days: DayData[];
}

export interface AvailableDatesResponse {
  /** 日期 → 当天对局数（日历背景深浅用） */
  dailyTotals?: Record<string, number>;
  success: boolean;
  dates: string[];
  winDates: string[];
}

export interface SniperInfo {
  killerId: string;
  killerName: string;
  killsByThem: number;
  killsByMe: number;
  totalInteractions: number;
}

export interface SnipersResponse {
  success: boolean;
  message?: string;
  nickname: string;
  totalSnipers: number;
  snipers: SniperInfo[];
}

export interface VictimHistoryResponse {
  success: boolean;
  message?: string;
  killDetails: KillDetail[];
}

export interface GameDataI18nResponse {
  success: boolean;
  maps: Record<string, string>;
  weapons: Record<string, string>;
  gameModes: Record<string, string>;
  teams?: Record<string, string>;
  matchTypes?: Record<string, string>;
  modeKinds?: Record<string, string>;
}

/** 「和我交过手的人」列表项 */
export interface OpponentRow {
  userId: string;
  nickname: string;
}

/** 客户端 tab（来源于插件声明，`GET /plugins/client-tabs`） */
export interface ClientTab {
  key: string;
  label: string;
  order?: number;
}

/** 应用场景：昵称被复用时按场景消歧（见 docs/player-identity.md） */
export type PlayerScene = 'death-note' | 'sniping';
