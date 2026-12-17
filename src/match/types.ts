// src/pubg/match/types.ts
//
// 比赛域的服务层数据结构（不是 API 响应，也不是数据库模型）。

import type { PubgMatchAttributes } from '../api-client/types';
import type { TelemetryEvent } from '../telemetry/types';

/**
 * 「一场比赛的完整数据」—— 读取路径的统一返回类型。
 *
 * `getMatchOriginalData()` 返回它，然后交给 `finalizeMatchProcessing()`
 * 做入库 + 分析。所以它同时带着原始元数据和遥测事件。
 */
export interface MatchDataResult {
  attributes: PubgMatchAttributes;
  /** 参与者 / roster / asset 等，JSON:API 的 included 数组 */
  included?: any[];
  telemetryEvents: TelemetryEvent[];
  /**
   * 本地比赛 JSON 的绝对路径。
   *
   * 给 async 的分析模块用：它们执行时遥测数组已经被释放，
   * 需要按路径自己回读文件。
   */
  dataPath: string;
}

// ==========================================
// 死亡笔记 / 展示层共用的「比赛视图」
// ==========================================
//
// 这三个类型原来在两个域各定义一份（`pubg/death-note` 生成层、
// `death-note` 展示层），字段完全一致但各自演化。
// 现在收敛到这里 —— 比赛相关的形状本来就属于比赛域。
//
// 依赖方向也随之纠正：原来是 `pubg/match/kill-event.service`
// 反过来 import 死亡笔记域的类型，现在两个域都指回比赛域。

/**
 * 单条击杀/死亡明细。
 *
 * `matchType` 是**可选**的：生成死亡笔记时不查这一列（外层 MatchGroup 已有），
 * 只有展示层会补上。合并时保留为可选，两端都兼容。
 */
export interface MatchKillDetail {
  matchId: string;
  matchTime: Date | null;
  mapName: string | null;
  gameMode: string | null;
  /** 对局类型：official / competitive / event / arcade / airoyale / tutorialatoz */
  matchType?: string | null;
  weaponId: string;
  victimName: string;
  victimId: string;
  killerName: string;
  killerId: string | null;
  distance: number;
  isHeadshot: boolean;
  /**
   * 是否击杀队友（同队误伤）。
   *
   * `killerTeamId === victimTeamId`（遥测的单场临时队伍，与长期战队无关）。
   * 老数据没有 teamId → `false`（无法判断，不猜测）。
   */
  isTeamKill?: boolean;
  timestamp: Date;
}

/** 一场比赛在「击杀视角」下的聚合：这场里我杀了谁、被谁杀 */
export interface MatchGroup {
  matchId: string;
  matchTime: Date | null;
  mapName: string | null;
  gameMode: string | null;
  /** 对局类型：official / competitive / event / arcade / airoyale / tutorialatoz */
  matchType: string | null;
  ranking: number | null;
  won: boolean;
  kills: number;
  deaths: number;
  killDetails: MatchKillDetail[];
  deathDetails: MatchKillDetail[];
}

/** 按天分组的比赛（展示层按日折叠用） */
export interface DayMatchGroup {
  date: string;
  matches: MatchGroup[];
  kills: number;
  deaths: number;
}
