import { getApi } from '../runtime';
import { resolvePubgId } from './identity';

/**
 * 地图死亡记录（map_deaths 插件）客户端接口。
 *
 * 公开只读；路径按 pubgId（`/map-deaths/id/:pubgId/...`），昵称在 api 层用
 * resolvePubgId 翻译一次并缓存。
 *
 * 权限边界：只返回当前玩家自己的死亡位置，不提供「同场全部」，
 * 也不会展示同场其他玩家的死亡；支持可选日期范围 `from/to`（YYYY-MM-DD，
 * 用户时区自然日），省略时返回全部历史。
 */

export interface MapDeathMapSummary {
  mapName: string;
  label: string;
  imageUrl: string | null;
  /** 地图卡缩略图（256×256 WebP）；老接口可能没有该字段，前端回退 imageUrl */
  thumbUrl?: string | null;
  worldSize: number;
  hasImage: boolean;
  myDeaths: number;
}

export interface MapDeathOverview {
  success?: boolean;
  ready: boolean;
  pubgId: string;
  maps: MapDeathMapSummary[];
  totalMyDeaths: number;
  totalMyDeathMatches: number;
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
  /** 死者是否为当前玩家（客户端接口恒为 true） */
  isMine: boolean;
}

export interface MapDeathPoints {
  success?: boolean;
  mapName: string;
  mapLabel: string;
  imageUrl: string | null;
  worldSize: number;
  hasImage: boolean;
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
  params: { from?: string; to?: string } = {},
): Promise<MapDeathOverview> {
  return getApi().get<MapDeathOverview>(`${await base(nickname)}/overview`, {
    from: params.from,
    to: params.to,
  });
}

export async function fetchMapDeathPoints(
  nickname: string,
  params: {
    mapName: string;
    from?: string;
    to?: string;
    limit?: number;
  },
): Promise<MapDeathPoints> {
  return getApi().get<MapDeathPoints>(`${await base(nickname)}/points`, {
    mapName: params.mapName,
    from: params.from,
    to: params.to,
    limit: params.limit,
  });
}
