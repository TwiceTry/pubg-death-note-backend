// src/pubg/api-client/types.ts
//
// PUBG 官方 API 的**响应结构**。
//
// 这些类型只描述「对方返回什么」，不含任何业务语义。所以它们归 api-client
// 所有 —— 如果哪天 PUBG 改了字段，只需要动这个文件，业务层不受影响。

// ==========================================
// 1. 基础枚举
// ==========================================

/** 游戏模式 */
export type GameMode =
  'solo' | 'solo-fpp' | 'duo' | 'duo-fpp' | 'squad' | 'squad-fpp';

/** 地图名称 */
export type MapName =
  | 'Erangel'
  | 'Miramar'
  | 'Sanhok'
  | 'Vikendi'
  | 'Karakin'
  | 'Haven'
  | 'Paramo'
  | 'Deston';

/** 比赛类型 */
export type MatchType = 'ranked' | 'unranked';

/** 平台类型 */
export type Platform = 'pc' | 'xbox' | 'psn';

/** 平台分片 */
export type PlatformShard =
  'kakao' | 'stadia' | 'steam' | 'tournament' | 'psn' | 'xbox' | 'console';

/** 平台-区域分片 */
export type PlatformRegionShard =
  | 'pc-as'
  | 'pc-eu'
  | 'pc-jp'
  | 'pc-kakao'
  | 'pc-krjp'
  | 'pc-na'
  | 'pc-oc'
  | 'pc-ru'
  | 'pc-sa'
  | 'pc-sea'
  | 'pc-tournament'
  | 'psn-as'
  | 'psn-eu'
  | 'psn-na'
  | 'psn-oc'
  | 'xbox-as'
  | 'xbox-eu'
  | 'xbox-na'
  | 'xbox-oc'
  | 'xbox-sa';

/** 服务器分片 ID */
export type ShardId = PlatformShard | PlatformRegionShard;

/** 赛季状态 */
export type SeasonState = 'preseason' | 'inprogress' | 'completed';

/** 伤害类型分类（遥测里也用这套枚举，所以放在这里共享） */
export type DamageTypeCategory =
  | 'Damage_Gun'
  | 'Damage_Explosion'
  | 'Damage_Melee'
  | 'Damage_BlueZone'
  | 'Damage_RedZone'
  | 'Damage_Fall'
  | 'Damage_Vehicle'
  | 'Damage_Drown'
  | 'Damage_Environment';

/** 伤害原因 */
export type DamageReason =
  'HeadShot' | 'TorsoShot' | 'ArmShot' | 'LegShot' | 'Unknown';

// ==========================================
// 2. HTTP 响应结构（JSON:API 标准）
// ==========================================

export interface PubgMatchAttributes {
  createdAt: string;
  duration: number;
  gameMode: GameMode;
  mapName: MapName;
  matchType: MatchType;
  shardId: ShardId;
  titleId: string;
  seasonState: SeasonState;
}

export interface PubgAssetAttributes {
  URL: string;
  createdAt: string;
  name: string;
}

/** 通用的 JSON:API Data 对象 */
export interface PubgResource<T = any> {
  type: string;
  id: string;
  attributes: T;
}

/** 具体的 Match 资源 */
export type PubgMatchResource = PubgResource<PubgMatchAttributes>;

/** 具体的 Asset 资源（遥测下载链接在这里） */
export type PubgAssetResource = PubgResource<PubgAssetAttributes>;

/** PUBG API 返回的完整比赛结构 */
export interface PubgMatchResponse {
  data: PubgMatchResource;
  // included 里混杂 participant / roster / asset 等多种形状，无法统一建模
  included: any[];
  links: {
    self: string;
  };
  meta: any;
}

// ==========================================
// 3. 玩家 / 赛季
// ==========================================

/** 玩家信息（`players/{id}` 的响应） */
export interface PubgPlayerInfo {
  id: string;
  name: string;
  /**
   * 最近对局 ID。
   *
   * ⚠️ 官方只返回最近 14 天 —— 所以「重解析全部」的场次必须从库里取，
   * 不能用这个字段（早期就踩过：3716 场只跑到 300 多场）。
   */
  matches?: string[];
  /** 战队 ID（`clan.<uuid>`）；无战队时官方返回空串或缺失 */
  clanId?: string;
  shardId?: string;
  titleId?: string;
  /** 数据版本号，官方经常返回空串 */
  patchVersion?: string;
  /**
   * 封禁状态：`Innocent` / `TemporaryBan` / `PermanentBan`。
   *
   * 对狙击分析有用：被封的账号往往已经不再出现，但历史上是重点对象。
   */
  banType?: string;
}

/**
 * 战队信息（`GET /shards/{region}/clans/{clanId}`）。
 *
 * players 接口只给 `clanId`，名称/tag/等级要单独查 —— 但**按 clanId 可长期缓存**
 * （战队改名/人数变化以天计），所以巡检时只有新 clanId 才产生请求。
 */
export interface PubgClanInfo {
  id: string;
  name: string;
  tag?: string;
  level?: number;
  memberCount?: number;
}

/** 赛季信息 */
export interface PubgSeason {
  id: string;
  isCurrent: boolean;
  startDate?: string;
  endDate?: string;
}

/**
 * 官方 `gameModeStats` 单模式统计（赛季 / 生涯共用）。
 *
 * 字段来自官方 OpenAPI `schemas/gameModeStats.yml`；全部可选，因为不同模式/
 * 版本可能缺字段，前端与存储都按「有值才展示」处理。`rankPointsTitle` 是
 * 字符串（如 `title-level`），其余是数字。
 */
export interface PubgGameModeStats {
  assists?: number;
  bestRankPoint?: number;
  boosts?: number;
  dBNOs?: number;
  dailyKills?: number;
  dailyWins?: number;
  damageDealt?: number;
  days?: number;
  headshotKills?: number;
  heals?: number;
  killPoints?: number;
  kills?: number;
  longestKill?: number;
  longestTimeSurvived?: number;
  losses?: number;
  maxKillStreaks?: number;
  mostSurvivalTime?: number;
  rankPoints?: number;
  rankPointsTitle?: string;
  revives?: number;
  rideDistance?: number;
  roadKills?: number;
  roundMostKills?: number;
  roundsPlayed?: number;
  suicides?: number;
  swimDistance?: number;
  teamKills?: number;
  timeSurvived?: number;
  top10s?: number;
  vehicleDestroys?: number;
  walkDistance?: number;
  weaponsAcquired?: number;
  weeklyKills?: number;
  weeklyWins?: number;
  winPoints?: number;
  wins?: number;
  [key: string]: number | string | undefined | null;
}

/** 按模式分组的官方统计（键：solo / duo / squad / solo-fpp / duo-fpp / squad-fpp） */
export type PubgGameModeStatsMap = Record<string, PubgGameModeStats>;
