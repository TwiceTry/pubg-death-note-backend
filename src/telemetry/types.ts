// src/pubg/telemetry.types.ts
//
// 遥测事件的结构（那个 2.3MB / 解压后 30MB 的 .json.gz 里的东西）。
//
// 只定义我们真正读的字段 —— 一次比赛有 5 万个事件、每个事件几十个字段，
// 全量建模既没必要也跟不上官方改动。

import type { DamageTypeCategory, DamageReason } from '../api-client/types';

/** 所有事件的公共字段 */
export interface TelemetryBaseEvent {
  /** Event Type，如 'LogPlayerKill' */
  _T: string;
  /** Event Timestamp（ISO 字符串） */
  _D: string;
  common?: {
    isGame?: number;
  };
}

/** 玩家/角色信息对象（出现在 killer / victim / character 上） */
export interface PubgCharacter {
  name: string;
  teamId: number;
  health: number;
  location: {
    x: number;
    y: number;
    z: number;
  };
  ranking: number;
  accountId: string;
  isInBlueZone?: boolean;
  isInRedZone?: boolean;
  zoneId?: string[];
}

/**
 * 旧版击杀事件（`LogPlayerKill`）。
 *
 * ⚠️ 新版比赛已经改用 `LogPlayerKillV2`，字段结构不同 ——
 * 那套用 `TelemetryKillEventV2` 描述。这里保留是因为历史比赛数据里还有。
 */
export interface LogPlayerKill extends TelemetryBaseEvent {
  _T: 'LogPlayerKill';
  attackId: number;
  /** killer 可能为 null（摔死 / 被载具压死 / 被毒死） */
  killer: PubgCharacter | null;
  victim: PubgCharacter;
  damageTypeCategory: DamageTypeCategory;
  damageCauserName?: string;
  damageReason?: DamageReason;
  distance: number;
  isSuicide: boolean;
}

/** 遥测数组里可能出现的事件（只列我们建模的两种，其余当 unknown 处理） */
export type TelemetryEvent = LogPlayerKill | TelemetryBaseEvent;

/**
 * 新版击杀事件（`LogPlayerKillV2`）。
 *
 * 与旧版的差别：伤害信息拆成 `finishDamageInfo` / `killerDamageInfo` 两块，
 * killer/victim 只带 accountId + name（没有完整 character）。
 */
export interface TelemetryKillEventV2 {
  _T: 'LogPlayerKillV2' | 'LogPlayerKill';
  _D: string;
  killer?: {
    accountId: string;
    name: string;
    /** 本局临时队伍（与长期战队无关；实测 killer/victim 都有） */
    teamId?: number;
  } | null;
  victim?: {
    accountId: string;
    name: string;
    /** 本局临时队伍；与 killer.teamId 相同即「击杀队友」 */
    teamId?: number;
  } | null;
  character?: {
    accountId: string;
    name: string;
    teamId?: number;
  } | null;
  finishDamageInfo?: {
    damageCauserName: string;
    distance: number;
    damageReason: string;
    damageTypeCategory?: string;
  };
  killerDamageInfo?: {
    damageCauserName: string;
    distance: number;
    damageReason: string;
    damageTypeCategory?: string;
  };
  weapon?: {
    weaponId: string;
    weaponClass: string;
  };
  distance?: number;
  isHeadshot?: boolean;
  timestamp?: string;
}
