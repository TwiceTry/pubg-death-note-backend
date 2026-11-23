// src/pubg/match/types.ts
//
// 比赛域的服务层数据结构（不是 API 响应，也不是数据库模型）。

import type { PubgMatchAttributes } from '../api-client/types';
import type { TelemetryEvent } from '../telemetry.types';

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
