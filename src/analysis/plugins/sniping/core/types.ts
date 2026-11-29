// src/sniping/sniping.types.ts
//
// 狙击检测相关的类型定义。
// 命名分三层：
//   1. MatchSignals        —— 从单场遥测中抽取出的"精简信号"（内存友好）
//   2. MatchBehavior       —— 单场行为指标（纯计算，可复现）
//   3. SnipingDimension(s) —— 跨场聚合后的维度得分与最终报告

// ============================================================
// 第一层：单场遥测精简信号
// ============================================================

/** 位置采样（时间戳、坐标，单位厘米、是否在载具上） */
export interface PosSample {
  t: number;
  x: number;
  y: number;
  veh: 0 | 1;
}

/** 安全区采样 */
export interface CircleSample {
  t: number;
  cx: number;
  cy: number;
  r: number;
  alive: number;
}

/** 击杀记录 */
export interface KillRecord {
  killer: string;
  victim: string;
  t: number;
  /** 击杀距离（米），PUBG 原生字段 */
  dist: number | null;
  reason: string | null;
  weapon: string | null;

  /**
   * 遥测标记的自杀。注意它同时覆盖「主动自杀」和「掉线/退出」——
   * 两者都是 killer 为空、无伤害来源，遥测里分不开。
   */
  isSuicide?: boolean;
  /** 自杀时手里有武器（说明是真自杀，不是掉线） */
  suicideWithWeapon?: boolean;

  /**
   * 击杀发生时，凶手在安全区外、受害者在安全区内。
   *
   * 这是很强的意图信号：为了杀一个人甘愿在毒圈里掉血。正常人不会这么干。
   * 只有拿到双方位置与当期安全区时才判定，缺数据一律 undefined（不猜）。
   */
  killerOutsideZone?: boolean;
  /**
   * 更严格的一种：凶手在击杀前 30 秒还在圈内，说明是"专门跑出来"而非一直趴圈外。
   */
  cameFromInside?: boolean;
}

/** 载具乘坐区间 */
export interface VehicleInterval {
  enter: number;
  leave: number | null;
}

/**
 * 单场遥测的"精简信号"。
 * 只保留行为分析需要的字段，一场 47MB 的遥测解析后约 1MB 内存。
 */
export interface MatchSignals {
  matchId: string;
  /** 比赛开始时间（毫秒），用于把绝对时间换算成"第几分钟" */
  startMs: number | null;
  /** accountId -> 昵称 */
  names: Map<string, string>;
  /** accountId -> 本局队伍号（用于排除队友：队友天然全程同行） */
  teams: Map<string, number | null>;
  /** accountId -> 位置序列（按时间升序） */
  positions: Map<string, PosSample[]>;
  /** accountId -> 跳伞落点 */
  landing: Map<string, { x: number; y: number }>;
  /**
   * accountId -> 落地时刻（毫秒），与 landing 配对。
   *
   * 只比落点距离会把"都跳 P 城"当成跟随；加上时间差才能区分
   * "碰巧同一个点" 与 "你落地 20 秒后他跟过来"（NOTES §39）。
   */
  landingAt: Map<string, number>;
  /** `${attacker}>${victim}` -> 累计伤害 */
  damagePair: Map<string, number>;
  /** attackerId -> 累计造成伤害（含对 AI/载具） */
  damageDealt: Map<string, number>;
  /** attackerId -> 开火时间戳（仅关注对象） */
  attacks: Map<string, number[]>;
  kills: KillRecord[];
  circle: CircleSample[];
  /** 登出事件（含死亡后退出观战，判定时要自己排除） */
  logouts: Array<{ id: string; t: number }>;
  vehicles: Map<string, VehicleInterval[]>;
  /** 每场遥测的事件总数，作为数据完整性参考 */
  eventCount: number;
}

// ============================================================
// 第二层：单场行为指标
// ============================================================

/** 某个时间桶内的贴近度统计 */
export interface ClosenessBucket {
  /** 平均有多少人比嫌疑人更靠近目标 */
  meanCloser: number;
  /** 平均全场存活人数 */
  meanAlive: number;
  /** 平均距离（米） */
  meanDist: number;
  /** 该桶的采样点数 */
  samples: number;
}

/** 单场行为指标 */
export interface MatchBehavior {
  matchId: string;
  /** 落点距离（米） */
  landingDistM: number | null;
  /** 落点排名（1 = 全场离目标最近） */
  landingRank: number | null;
  landingTotal: number | null;
  /** 落点相对排名（rank / total） */
  landingRelRank: number | null;
  /** 嫌疑人落点坐标（厘米），用于"落点可塑性"判断 */
  landingX: number | null;
  landingY: number | null;
  /** 目标落点坐标（厘米） */
  victimLandingX: number | null;
  victimLandingY: number | null;

  /** 分桶贴近度 */
  closeness: Record<string, ClosenessBucket>;
  /** 全程"我是离目标最近的人"的比例 */
  closestRate: number;
  /** 100 米内累计贴近时长（秒）——判定的核心硬指标 */
  proximitySeconds: number;
  /** 采样点数 */
  samples: number;

  /** 远距离时位移指向目标的比例 */
  towardRatio: number | null;
  towardSamples: number;

  /** 嫌疑人 -> 目标 的伤害 */
  damageS2V: number;
  /** 目标 -> 嫌疑人 的伤害 */
  damageV2S: number;
  /** 嫌疑人总输出 */
  damageSTotal: number;
  /** 伤害集中度 = damageS2V / damageSTotal */
  damageConcentration: number | null;
  /** 附近无第三方时对目标开火的比例（"只打你一个人"） */
  soloFocusRatio: number | null;
  attackSamples: number;

  /** 目标死亡后嫌疑人的移动速度变化（after / before，越小越"失去目的"） */
  postDeathSpeedRatio: number | null;

  /** 目标在圈内、嫌疑人在圈外的时间占比（为追人出圈） */
  outOfZoneRatio: number | null;

  /** 载具同步率（双方同时开车的重叠时长占比） */
  vehicleSyncRatio: number | null;

  /** 双方互杀情况 */
  pairKill: 'S>V' | 'V>S' | null;
  /** 击杀距离（米） */
  pairKillDistanceM: number | null;

  /** 目标死亡时间戳（毫秒），用于证据卡片 */
  victimDeathMs: number | null;
}

// ============================================================
// 第三层：跨场聚合与报告
// ============================================================

/** 判定结论（离散，没有中间态） */
export type SnipingVerdict =
  'confirmed' | 'suspected' | 'normal' | 'insufficient';

/** 规则命中情况：判定完全由这些布尔规则决定 */
export interface RuleHit {
  /** 规则标识 */
  key: string;
  /** 人类可读的规则说明 */
  name: string;
  /** 是否满足 */
  passed: boolean;
  /** 实际观测值，用于复核 */
  detail: string;
}

/** 一个"游戏时段"（约等于一场直播）内的同局情况 */
export interface SessionReport {
  /** 时段开始/结束（ISO） */
  start: string | null;
  end: string | null;
  /** 时段内目标自己的对局总数 */
  targetMatches: number;
  /** 其中与该嫌疑玩家同局的局数 */
  sameMatches: number;
  /** 时段内最长"连续同局"次数 */
  consecutiveStreak: number;
  /** 实际解析了遥测的局数 */
  analyzed: number;
  /** 有"接触"（贴近/伤害/击杀）的局数 */
  contactMatches: number;
  /** 落点重合（全场前 3 或 <=200m）的局数 */
  dropOverlapMatches: number;
  matchIds: string[];
}

export interface SnipingEvidenceCard {
  matchId: string;
  playedAt: string | null;
  mapName: string | null;
  landingDistM: number | null;
  landingRank: number | null;
  landingTotal: number | null;
  closestRate: number;
  /** 100m 内累计贴近时长（秒） */
  proximitySeconds: number;
  damageS2V: number;
  damageV2S: number;
  pairKill: 'S>V' | 'V>S' | null;
  pairKillDistanceM: number | null;
  postDeathSpeedRatio: number | null;
  /** 该场是否构成"接触"证据 */
  contact: boolean;
  notes: string[];
}

export interface SnipingCandidate {
  userId: string;
  nickname: string;
  matchesTogether: number;
  sameTeamCount: number;
  sameTeamRatio: number;
  cooccurPercentile: number;
  isBot: boolean;
}

export interface SnipingReportResult {
  targetUserId: string;
  targetNickname: string;
  suspectUserId: string;
  suspectNickname: string;
  /** 最终结论：断崖式判定，不是分数 */
  verdict: SnipingVerdict;
  /** 仅用于列表排序（confirmed=300 / suspected=200 / normal=100 / insufficient=0 起步），不参与判定 */
  severity: number;
  rules: RuleHit[];
  /** 按同一时段聚合的同局情况，最关键的那一段排第一 */
  sessions: SessionReport[];
  matchesTogether: number;
  matchesAnalyzed: number;
  sameTeamRatio: number;
  cooccurPercentile: number;
  evidence: SnipingEvidenceCard[];
  note?: string;
}

export interface DetectionOptions {
  /** 只看同场次数最多的前 N 名候选 */
  maxCandidates?: number;
  /** 每个候选最多分析多少场 */
  maxMatchesPerSuspect?: number;
  /** 同场次数下限 */
  minMatches?: number;
  /** 指定只检测这些玩家（昵称或 accountId） */
  only?: string[];
  /** 相邻两局间隔超过多少分钟算作另一个时段 */
  sessionGapMinutes?: number;
  /** 只计算跨局撞车，不解析遥测（很快） */
  cooccurrenceOnly?: boolean;
}
