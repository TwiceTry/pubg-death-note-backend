import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { chunkIdsIn } from '../common/query-shape.util';

export interface GameDataI18n {
  /** 地图 id → 中文名 */
  maps: Record<string, string>;
  /** 模式原值 → 中文全称（含 FPP / 街机 / 竞技等变体） */
  gameModes: Record<string, string>;
  /** 武器 / 载具 / 爆炸物 id → 中文名 */
  weapons: Record<string, string>;
  /** 队伍规模：solo / duo / squad */
  teams: Record<string, string>;
  /** 对局类型：official / competitive / event / ... */
  matchTypes: Record<string, string>;
  /** 模式归类：战术竞技 / 团队竞技 / 僵尸 / 竞技场 / 特殊玩法 */
  modeKinds: Record<string, string>;
}

/** 六个分类的固定顺序（也是前端 tab 的顺序） */
export const GLOSSARY_CATEGORIES = [
  'maps',
  'gameModes',
  'weapons',
  'teams',
  'matchTypes',
  'modeKinds',
] as const;
export type GlossaryCategory = (typeof GLOSSARY_CATEGORIES)[number];

/**
 * 游戏名词对照（地图 / 模式 / 武器 / 队伍 / 对局类型 / 模式归类）。
 *
 * ## 为什么是「数据」而不是代码常量
 *
 * 这些词随**赛季、版本、联动**天天变：新地图、新模式串、新武器 id。
 * 放在代码里意味着每改一个名字都要重新构建镜像 + 发版 + 部署 —— 而运营
 * 想加一条「新赛季地图叫某某」根本不该走发布流程。
 *
 * 所以：
 *
 * ```
 * game_glossary 表   ← 运行时权威（管理端可改，改完立即生效，不重启）
 * game-data-i18n.json ← 初始种子 + 兜底（新版本镜像自带的新键，DB 里没有也能翻）
 * ```
 *
 * 合并规则：**DB 优先，JSON 补缺**。这样两个方向都不丢东西 —— 运营改过的名字
 * 不会被新镜像覆盖，新版本新增的地图也不用等运营补录。
 */
@Injectable()
export class GameDataI18nService implements OnModuleInit {
  private readonly logger = new Logger(GameDataI18nService.name);
  private data: GameDataI18n = emptyData();
  /** 内容指纹，客户端可据此判断要不要刷新缓存 */
  private version = '';

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  /** 从 DB + 内置 JSON 重建内存字典（写操作后也会调） */
  async reload(): Promise<void> {
    const seed = readSeed();

    let rows: Array<{ category: string; key: string; label: string }> = [];
    try {
      rows = await this.prisma.client.gameGlossary.findMany({
        select: { category: true, key: true, label: true },
      });
    } catch (e) {
      // 表还没建（老库没跑迁移）时不要让服务起不来 —— 退回纯 JSON
      this.logger.warn(
        `game_glossary 读取失败，退回内置 JSON：${(e as Error)?.message}`,
      );
    }

    const merged = emptyData();
    for (const c of GLOSSARY_CATEGORIES) {
      Object.assign(merged[c], seed[c] ?? {});
    }
    for (const r of rows) {
      if (!isCategory(r.category)) continue;
      merged[r.category][r.key] = r.label;
    }

    this.data = merged;
    this.version = createHash('sha1')
      .update(JSON.stringify(merged))
      .digest('hex')
      .slice(0, 12);

    if (rows.length === 0) await this.seedFromJson(seed);
  }

  getI18nData(): GameDataI18n {
    return this.data;
  }

  getVersion(): string {
    return this.version;
  }

  /** 各类目条数（管理端展示用） */
  stats(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const c of GLOSSARY_CATEGORIES)
      out[c] = Object.keys(this.data[c]).length;
    return out;
  }

  translateMap(mapId: string): string {
    return this.data.maps[mapId] || prettyTerm(mapId);
  }

  translateGameMode(modeId: string): string {
    return this.data.gameModes[modeId] || prettyTerm(modeId);
  }

  translateWeapon(weaponId: string): string {
    return this.data.weapons[weaponId] || prettyTerm(weaponId);
  }

  /** 模式归类；未收录返回空串（调用方自行决定兜底文案） */
  modeKind(modeId: string): string {
    return this.data.modeKinds?.[modeId] || '';
  }

  /**
   * 整类替换（管理端「保存」用）。
   *
   * 传进来的 `entries` 里**值为空串的键会被删除** —— 这是运营删词的方式，
   * 比再开一个 DELETE 接口直观。
   */
  async replaceCategory(
    category: GlossaryCategory,
    entries: Record<string, string>,
  ): Promise<{ added: number; updated: number; removed: number }> {
    const before = { ...this.data[category] };
    const toWrite: Array<{ category: string; key: string; label: string }> = [];
    const toRemove: string[] = [];

    for (const [key, raw] of Object.entries(entries ?? {})) {
      const k = key.trim();
      if (!k) continue;
      const label = (raw ?? '').trim();
      if (!label) {
        toRemove.push(k);
        continue;
      }
      toWrite.push({ category, key: k, label });
    }

    const db = this.prisma.client;

    if (toRemove.length) {
      // 分块：词表是人手工维护的，但导入整表时可能有上千条
      for (const chunk of chunkIdsIn(toRemove)) {
        await db.gameGlossary.deleteMany({
          where: { category, key: { in: chunk } },
        });
      }
    }
    // 逐条 upsert：条数是「人手工改的」，几十条的量级，不值得为它写 raw SQL
    for (const row of toWrite) {
      await db.gameGlossary.upsert({
        where: { category_key: { category, key: row.key } },
        create: row,
        update: { label: row.label },
      });
    }

    await this.reload();

    const after = this.data[category];
    let added = 0;
    let updated = 0;
    for (const [k, v] of Object.entries(after)) {
      if (!(k in before)) added++;
      else if (before[k] !== v) updated++;
    }
    const removed = Object.keys(before).filter((k) => !(k in after)).length;

    return { added, updated, removed };
  }

  /**
   * 「数据里出现过、字典里没收」的值 —— 发现新词的入口。
   *
   * 优先读 `glossary` 插件维护的 `game_term_seen`（带次数与首末次，能看出
   * 「这个词是不是新赛季才冒出来的」）；表还空时退回扫 `matches`/`kill_events`，
   * 保证新部署、还没跑过任何任务时这个清单也不是空的。
   */
  async missingKeys(
    limit = 20,
  ): Promise<
    Record<string, Array<{ key: string; count: number; lastSeenAt?: string }>>
  > {
    const seen = await this.readSeen();
    if (seen.length) {
      const out: Record<
        string,
        Array<{ key: string; count: number; lastSeenAt?: string }>
      > = {};
      for (const c of GLOSSARY_CATEGORIES) out[c] = [];
      for (const r of seen) {
        if (!isCategory(r.category)) continue;
        if (r.key in this.data[r.category]) continue;
        out[r.category].push({
          key: r.key,
          count: r.count,
          lastSeenAt: r.lastSeenAt ? r.lastSeenAt.toISOString() : undefined,
        });
      }
      for (const c of GLOSSARY_CATEGORIES) {
        out[c] = out[c].sort((a, b) => b.count - a.count).slice(0, limit);
      }
      return out;
    }

    return this.scanMissing(limit);
  }

  /** `game_term_seen` 全量（几百行，够小） */
  private async readSeen(): Promise<
    Array<{
      category: string;
      key: string;
      count: number;
      lastSeenAt: Date | null;
    }>
  > {
    try {
      const rows = await this.prisma.client.gameTermSeen.findMany({
        select: { category: true, key: true, count: true, lastSeenAt: true },
      });
      return rows as any[];
    } catch {
      return [];
    }
  }

  /** 兜底：直接扫库（没跑过 glossary 插件时用） */
  private async scanMissing(
    limit: number,
  ): Promise<Record<string, Array<{ key: string; count: number }>>> {
    const db = this.prisma.client;
    const out: Record<string, Array<{ key: string; count: number }>> = {};

    const take = (
      group: Array<{ k: string | null; c: number }>,
      cat: GlossaryCategory,
    ) =>
      group
        .filter((g) => g.k && !(g.k in this.data[cat]))
        .sort((a, b) => b.c - a.c)
        .slice(0, limit)
        .map((g) => ({ key: g.k as string, count: g.c }));

    try {
      const [maps, modes, types] = await Promise.all([
        db.match.groupBy({ by: ['mapName'], _count: { _all: true } }),
        db.match.groupBy({ by: ['gameMode'], _count: { _all: true } }),
        db.match.groupBy({ by: ['matchType'], _count: { _all: true } }),
      ]);
      out.maps = take(
        maps.map((r: any) => ({ k: r.mapName, c: r._count._all })),
        'maps',
      );
      out.gameModes = take(
        modes.map((r: any) => ({ k: r.gameMode, c: r._count._all })),
        'gameModes',
      );
      out.matchTypes = take(
        types.map((r: any) => ({ k: r.matchType, c: r._count._all })),
        'matchTypes',
      );
    } catch (e) {
      this.logger.warn(`扫描未收录名词失败：${(e as Error)?.message}`);
    }

    try {
      const weapons = await db.killEvent.groupBy({
        by: ['weaponId'],
        _count: { _all: true },
      });
      out.weapons = take(
        weapons.map((r: any) => ({ k: r.weaponId, c: r._count._all })),
        'weapons',
      );
    } catch {
      /* 忽略 */
    }

    return out;
  }

  /** 表为空时用内置 JSON 种一次（只管「有没有」，不管「新不新」） */
  private async seedFromJson(seed: GameDataI18n): Promise<void> {
    const rows: Array<{ category: string; key: string; label: string }> = [];
    for (const c of GLOSSARY_CATEGORIES) {
      for (const [key, label] of Object.entries(seed[c] ?? {})) {
        rows.push({ category: c, key, label });
      }
    }
    if (!rows.length) return;
    try {
      await this.prisma.client.gameGlossary.createMany({ data: rows });
      this.logger.log(`游戏词表已从内置 JSON 种入 ${rows.length} 条`);
    } catch (e) {
      this.logger.warn(`种入游戏词表失败：${(e as Error)?.message}`);
    }
  }
}

function isCategory(x: string): x is GlossaryCategory {
  return (GLOSSARY_CATEGORIES as readonly string[]).includes(x);
}

function emptyData(): GameDataI18n {
  return {
    maps: {},
    gameModes: {},
    weapons: {},
    teams: {},
    matchTypes: {},
    modeKinds: {},
  };
}

/** 内置种子（随镜像发布，只当兜底与初始值） */
function readSeed(): GameDataI18n {
  try {
    const filePath = join(__dirname, 'game-data-i18n.json');
    const raw = readFileSync(filePath, 'utf-8');
    return { ...emptyData(), ...(JSON.parse(raw) as GameDataI18n) };
  } catch {
    return emptyData();
  }
}

/**
 * 未知名词的**美化兜底**。
 *
 * 地图/武器名是「必备显示项」—— 赛季一更新就会出现字典里还没有的 id，
 * 而把 `TDM_Savage`、`Erangel_Main`、`WeapRevo7_C` 原样丢给玩家是不可接受的。
 *
 * 规则（前端 `client-core/src/stores/i18n.ts` 里有一份**等价实现**，改这里要同步）：
 *
 * ```
 * TDM_Savage        → Savage      去掉模式前缀（TDM_ / TDM_M_ …）
 * Erangel_Main      → Erangel     去掉地图后缀（_Main / _M_Main / _Baltic …）
 * WeapRevo7_C       → Revo7       去掉武器前缀 Weap 与 _C 后缀
 * mordor-fpp        → Mordor Fpp  连字符转空格、首字母大写
 * ```
 *
 * 只做字符串整形，**不做猜测**：整形后仍不可读时保留整形结果，
 * 由运营在「数据 → 词表」里补一条真名。
 */
export function prettyTerm(id: string | null | undefined): string {
  const raw = (id ?? '').trim();
  if (!raw) return '';

  let s = raw;

  // 前缀：模式类别 / 武器类型
  s = s.replace(/^(TDM|BR|CS|DM|FFA|ESports)_/i, '');
  s = s.replace(/^Weap/i, '');

  // 后缀：地图变体、武器变体
  s = s.replace(/(_M)?_Main$/i, '');
  s = s.replace(/_(C|Baltic|Paranal|TDM|Main)$/i, '');

  // 分隔符 → 空格，驼峰拆词
  s = s.replace(/[_-]+/g, ' ');
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  s = s.replace(/\s+/g, ' ').trim();

  if (!s) return raw;

  // 首字母大写（`savage` → `Savage`），全大写缩写保持原样
  return s
    .split(' ')
    .map((w) =>
      /^[A-Z0-9]{2,}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(' ');
}
