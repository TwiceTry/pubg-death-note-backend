import { getApi } from '../runtime';
import { resolvePubgId } from './identity';

/**
 * 官方战绩（player_stats 插件）客户端接口。
 *
 * 只返回当前玩家自己的赛季数据卡与生涯总览（官方接口聚合数据）；
 * 不包含全服排行榜或其他玩家。服务端只读本地快照，过期/缺失时在后台
 * 单飞刷新（`refreshing: true`），客户端短轮询即可拿到更新。
 * 传 `seasonId` 可查询历史赛季（默认当前赛季；历史赛季缓存 7 天）。
 */

/** 官方 gameModeStats 单模式统计（只列客户端展示用到的字段，其余按可选） */
export interface PlayerModeStats {
  roundsPlayed?: number;
  wins?: number;
  losses?: number;
  top10s?: number;
  kills?: number;
  assists?: number;
  dBNOs?: number;
  damageDealt?: number;
  headshotKills?: number;
  longestKill?: number;
  roundMostKills?: number;
  maxKillStreaks?: number;
  timeSurvived?: number;
  longestTimeSurvived?: number;
  mostSurvivalTime?: number;
  heals?: number;
  boosts?: number;
  revives?: number;
  walkDistance?: number;
  rideDistance?: number;
  swimDistance?: number;
  weaponsAcquired?: number;
  vehicleDestroys?: number;
  roadKills?: number;
  teamKills?: number;
  suicides?: number;
  days?: number;
  rankPoints?: number;
  rankPointsTitle?: string;
  bestRankPoint?: number;
  [key: string]: number | string | null | undefined;
}

export interface PlayerStatsSnapshot {
  status: string;
  error?: string | null;
  fetchedAt?: string | null;
  checkedAt?: string | null;
  expiresAt?: string | null;
  stale: boolean;
  hasData: boolean;
  seasonId?: string | null;
  gameModeStats: Record<string, PlayerModeStats>;
}

/** 最近赛季选项（用于历史战绩查询） */
export interface PlayerStatsSeasonOption {
  id: string;
  isCurrent: boolean;
  cached: boolean;
  hasData: boolean;
  stale: boolean;
  fetchedAt: string | null;
  gameModeStats?: Record<string, PlayerModeStats>;
}

export interface PlayerStatsOverview {
  success?: boolean;
  ready: boolean;
  pubgId: string;
  nickname?: string | null;
  shardId?: string | null;
  hasNote?: boolean;
  seasonId?: string | null;
  season: PlayerStatsSnapshot | null;
  seasons?: PlayerStatsSeasonOption[];
  selectedSeasonId?: string | null;
  selectedSeason?: PlayerStatsSnapshot | null;
  lifetime: PlayerStatsSnapshot | null;
  refreshing: boolean;
  serverTime?: string;
}

export async function fetchPlayerStats(
  nickname: string,
  seasonId?: string,
): Promise<PlayerStatsOverview> {
  const { pubgId } = await resolvePubgId(nickname, 'death-note');
  const qs = seasonId ? `?seasonId=${encodeURIComponent(seasonId)}` : '';
  return getApi().get<PlayerStatsOverview>(
    `/player-stats/id/${encodeURIComponent(pubgId)}/overview${qs}`,
  );
}
