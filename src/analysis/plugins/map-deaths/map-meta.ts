/**
 * 地图死亡记录：地图底图 / 世界尺寸元信息。
 *
 * 世界尺寸与映射系数来自 PUBG 遥测坐标约定 / 开源 2D 回放客户端
 * （pubgsh/client）：遥测 x/y 以厘米为单位，`worldSize` 为地图边长（cm）；
 * 816000 档（8×8km）的地图图片对应 8192×8192，而遥测世界是 8160×8160m，
 * 需要乘 0.99609375 才能和底图重合；其它档位按 1:1 映射。
 *
 * 底图是 PUBG 官方地图美术（版权归 KRAFTON 所有），取自官方
 * `github.com/pubg/api-assets` 的 8192×8192（8K）`*_No_Text_High_Res.png`
 * 转 WebP 放在 `frontend/public/maps/`（构建后由后端在 `/maps/<name>.webp` 提供）；
 * 两个已下线的活动地图（Chimera/Summerland）官方库没有 8K，保留 pubgsh/client 的 4K 图。
 * 地图卡缩略图放 `frontend/public/maps/thumbs/<name>.webp`（256×256），
 * 避免列表一次解码多张 8K 大图。
 */
export interface MapMeta {
  /** 遥测 / 回放中的地图 id（如 Tiger_Main） */
  name: string;
  /** 底图文件名（`/maps/<image>`）；没有底图的冷门地图为 null */
  image: string | null;
  /** 地图边长（厘米） */
  worldSize: number;
}

/** 重放坐标与图片的修正系数（PUBG 8km 地图：8128/8192 / 8160/8192 折算） */
export const MAP_8KM_SCALE = 0.99609375;

const MAP_METAS: MapMeta[] = [
  { name: 'Tiger_Main', image: 'Tiger_Main.webp', worldSize: 816000 },
  { name: 'Baltic_Main', image: 'Baltic_Main.webp', worldSize: 816000 },
  { name: 'Erangel_Main', image: 'Erangel_Main.webp', worldSize: 816000 },
  { name: 'Desert_Main', image: 'Desert_Main.webp', worldSize: 816000 },
  { name: 'Neon_Main', image: 'Neon_Main.webp', worldSize: 816000 },
  { name: 'DihorOtok_Main', image: 'DihorOtok_Main.webp', worldSize: 816000 },
  { name: 'Kiki_Main', image: 'Kiki_Main.webp', worldSize: 816000 },
  { name: 'Savage_Main', image: 'Savage_Main.webp', worldSize: 408000 },
  { name: 'Chimera_Main', image: 'Chimera_Main.webp', worldSize: 306000 },
  { name: 'Summerland_Main', image: 'Summerland_Main.webp', worldSize: 204000 },
  { name: 'Heaven_Main', image: 'Heaven_Main.webp', worldSize: 102000 },

  // 没有高清底图的模式/小地图：仍然记录并归一化坐标，页面用占位底图显示。
  { name: 'Zulu_Main', image: null, worldSize: 816000 },
  { name: 'Italy_TDM_Main', image: null, worldSize: 122400 },
  { name: 'Hacienda_M_Main', image: null, worldSize: 122400 },
  { name: 'Range_Main', image: null, worldSize: 122400 },
  { name: 'PillarCompound_Main', image: null, worldSize: 122400 },
  { name: 'Paradise_M_Main', image: null, worldSize: 122400 },
  { name: 'Boardwalk_Main', image: null, worldSize: 122400 },
  { name: 'Tutorial_Main', image: null, worldSize: 122400 },
];

const BY_NAME = new Map(MAP_METAS.map((m) => [m.name, m]));

/** 常见别名（旧/别称 map id → 标准 id） */
const ALIASES: Record<string, string> = {
  Erangel: 'Erangel_Main',
  Erangel_Main: 'Erangel_Main',
  Baltic: 'Baltic_Main',
  Tiger: 'Tiger_Main',
  Taego: 'Tiger_Main',
  Taego_Main: 'Tiger_Main',
  Desert: 'Desert_Main',
  Miramar: 'Desert_Main',
  Miramar_Main: 'Desert_Main',
  Savage: 'Savage_Main',
  Sanhok: 'Savage_Main',
  Sanhok_Main: 'Savage_Main',
  DihorOtok: 'DihorOtok_Main',
  Vikendi: 'DihorOtok_Main',
  Vikendi_Main: 'DihorOtok_Main',
  Rondo: 'Neon_Main',
  Rondo_Main: 'Neon_Main',
  Deston: 'Kiki_Main',
  Deston_Main: 'Kiki_Main',
};

/** 未知地图的默认世界尺寸（8×8km） */
export const DEFAULT_WORLD_SIZE = 816000;

export function resolveMapMeta(mapName: string | null | undefined): MapMeta {
  const raw = (mapName ?? '').trim();
  const canonical = ALIASES[raw] ?? raw;
  const known = BY_NAME.get(raw) ?? BY_NAME.get(canonical);
  if (known) return known;
  return { name: raw || 'Unknown', image: null, worldSize: DEFAULT_WORLD_SIZE };
}

export function allMapMetas(): MapMeta[] {
  return MAP_METAS;
}

export function worldSizeForMap(mapName: string | null | undefined): number {
  return resolveMapMeta(mapName).worldSize;
}

/** 归一化到 [0,1]；8km 档按 0.99609375 与底图对齐 */
export function normalizeMapCoord(rawCm: number, worldSizeCm: number): number {
  if (
    !Number.isFinite(rawCm) ||
    !Number.isFinite(worldSizeCm) ||
    worldSizeCm <= 0
  ) {
    return 0;
  }
  const scale = worldSizeCm === 816000 ? MAP_8KM_SCALE : 1;
  const v = (rawCm / worldSizeCm) * scale;
  return Math.min(1, Math.max(0, v));
}

export function mapImageUrl(mapName: string | null | undefined): string | null {
  const meta = resolveMapMeta(mapName);
  return meta.image ? `/maps/${meta.image}` : null;
}

/** 地图卡缩略图（256×256 WebP）；无底图的地图返回 null */
export function mapThumbUrl(mapName: string | null | undefined): string | null {
  const meta = resolveMapMeta(mapName);
  return meta.image ? `/maps/thumbs/${meta.image}` : null;
}
