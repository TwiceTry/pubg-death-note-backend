import { getApi } from '../runtime';
import { resolvePubgId } from './identity';

/**
 * 地图死亡记录（map_deaths 插件）客户端接口。
 *
 * 公开只读；路径按 pubgId（`/map-deaths/id/:pubgId/...`），昵称在 api 层用
 * resolvePubgId 翻译一次并缓存。
 *
 * 权限边界：`scope='all'` 只统计该玩家参与过的对局（后端按 user_matches 过滤），
 * 不是全库死亡数据。
 */

export type MapDeathScope = 'me' | 'all';

export interface MapDeathMapSummary {
  mapName: string;
  label: string;
  imageUrl: string | null;
  worldSize: number;
  hasImage: boolean;
  myDeaths: number;
  allDeaths: number;
  matches: number;
}

export interface MapDeathOverview {
  success?: boolean;
  ready: boolean;
  pubgId: string;
  maps: MapDeathMapSummary[];
  totalMyDeaths: number;
  totalMyDeathMatches: number;
  totalAllDeaths: number;
  totalMatches: number;
  totalMaps: number;
}

export interface MapDeathPoint {
  id: number;
  matchId: string;
  mapName: string;
  mapLabel: string;
  victimId: string;
  victimName: string;
  killerId: string | null;
  killerName: string | null;
  weaponId: string | null;
  damageReason: string | null;
  distance: number | null;
  distanceM: number | null;
  x: number;
  y: number;
  z: number | null;
  xNorm: number;
  yNorm: number;
  isSuicide: boolean;
  isTeamKill: boolean;
  isHeadshot: boolean;
  timestamp: string;
  source: string;
  /** 死者是否为当前玩家 */
  isMine: boolean;
}

export interface MapDeathPoints {
  success?: boolean;
  mapName: string;
  mapLabel: string;
  imageUrl: string | null;
  worldSize: number;
  hasImage: boolean;
  scope: MapDeathScope;
  total: number;
  returned: number;
  truncated: boolean;
  deaths: MapDeathPoint[];
}

async function base(nickname: string): Promise<string> {
  const { pubgId } = await resolvePubgId(nickname, 'death-note');
  return `/map-deaths/id/${encodeURIComponent(pubgId)}`;
}

export async function fetchMapDeathOverview(
  nickname: string,
): Promise<MapDeathOverview> {
  return getApi().get<MapDeathOverview>(`${await base(nickname)}/overview`);
}

export async function fetchMapDeathPoints(
  nickname: string,
  params: {
    mapName: string;
    scope?: MapDeathScope;
    from?: string;
    to?: string;
    limit?: number;
  },
): Promise<MapDeathPoints> {
  return getApi().get<MapDeathPoints>(`${await base(nickname)}/points`, {
    mapName: params.mapName,
    scope: params.scope || 'me',
    from: params.from,
    to: params.to,
    limit: params.limit,
  });
}
