// src/sniping/telemetry-stream.ts
//
// 遥测文件的流式解析器。
//
// 背景：单场遥测 40~50MB / 5 万+ 事件，若整体 JSON.parse 会瞬间占用数百 MB 内存，
// 批量检测时必然 OOM。这里实现一个"极简 JSON 数组流式切分器"：
//   - 逐块读取（1MB），用状态机扫描顶层数组元素
//   - 每读完一个完整对象立即 JSON.parse 并回调，随后丢弃
//   - 内存占用恒定在 ~1 个块 + 单个事件
// 只支持 PUBG 遥测的实际形态（顶层是对象数组），不追求通用 JSON 解析能力。

import { closeSync, createReadStream, openSync, readSync } from 'fs';
import { gzipStream, sniff, zstdStream } from '../../../../telemetry/codec';
import { ISnipingTelemetryEvent } from './interfaces';
import { MatchSignals, PosSample } from './types';

/** 判断是否 AI 玩家（人机账号统一以 ai. 开头） */
export function isBotId(accountId: string | null | undefined): boolean {
  return !!accountId && accountId.toLowerCase().startsWith('ai.');
}

/**
 * 流式读取 JSON 数组，逐个产出元素。
 *
 * @param filePath 遥测文件路径
 * @param signal   用于任务取消
 */
/**
 * 读文件头的魔数判断容器（只读前 4 字节）。
 *
 * 判据统一走 `telemetry/codec.ts` —— 原来这里只认 gzip（`1f 8b`），
 * 而 2026-12 之后盘上全是 zstd，传入 `.zst` 会把二进制直接喂给状态机。
 */
function sniffFile(filePath: string): 'plain' | 'gzip' | 'zstd' {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const n = readSync(fd, buf, 0, 4, 0);
    return sniff(n > 0 ? buf.subarray(0, n) : Buffer.alloc(0));
  } catch {
    return 'plain';
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export async function* streamJsonArray(
  filePath: string,
  signal?: AbortSignal,
): AsyncGenerator<ISnipingTelemetryEvent> {
  // 遥测以「紧凑 JSON + zstd」保存（2026-12 起；更早是 gzip，再早是明文），
  // 三种都按魔数识别 —— 明文历史文件同样可读。
  const codec = sniffFile(filePath);
  const raw = createReadStream(filePath, { highWaterMark: 1 << 20 });
  const stream = (
    codec === 'zstd' ? raw.pipe(zstdStream()) : codec === 'gzip' ? raw.pipe(gzipStream()) : raw
  ).setEncoding('utf8');

  let buffer = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  let elementStart = -1;
  /**
   * 跨块的续扫起点。
   * 当上一块中留有一个未闭合的对象时，它的 '{' 已经让 depth=1，
   * 下一块必须从下标 1 开始扫描，否则会把同一个 '{' 再算一次，depth 永远回不到 0。
   */
  let startAt = 0;

  try {
    for await (const chunk of stream) {
      if (signal?.aborted) {
        throw new DOMException('Task was cancelled', 'AbortError');
      }

      buffer += chunk as string;
      const parsed: ISnipingTelemetryEvent[] = [];
      const length = buffer.length;

      for (let i = startAt; i < length; i++) {
        const code = buffer.charCodeAt(i);

        if (inString) {
          if (escaped) escaped = false;
          else if (code === 92)
            escaped = true; // \
          else if (code === 34) inString = false; // "
          continue;
        }

        if (code === 34) {
          inString = true;
        } else if (code === 123) {
          // {
          if (depth === 0) elementStart = i;
          depth++;
        } else if (code === 125) {
          // }
          depth--;
          if (depth === 0 && elementStart >= 0) {
            parsed.push(JSON.parse(buffer.slice(elementStart, i + 1)));
            elementStart = -1;
          }
        }
      }

      // 只保留未解析完的残片，避免字符串反复拼接的内存复制开销
      if (elementStart >= 0) {
        // 残片以元素自身的 '{' 开头，下一块从下标 1 继续扫，
        // 因此这里必须把扫描状态"回拨"到该 '{' 之后，而不是沿用块尾状态
        buffer = buffer.slice(elementStart);
        elementStart = 0;
        depth = 1;
        inString = false;
        escaped = false;
        startAt = 1;
      } else {
        buffer = '';
        depth = 0;
        inString = false;
        escaped = false;
        startAt = 0;
      }

      for (const event of parsed) {
        yield event;
      }
    }
  } finally {
    stream.destroy();
  }
}

interface ExtractOptions {
  matchId: string;
  /** 从文件流式解析（与 events 二选一） */
  filePath?: string;
  /**
   * 已有的事件序列（与 filePath 二选一）。
   * 上游 pubg 流程在 saveMatchData 时 telemetryEvents 已在内存里，
   * 走这个入口可省掉一次 30MB+ 的读盘与解析。
   */
  events?:
    Iterable<ISnipingTelemetryEvent> | AsyncIterable<ISnipingTelemetryEvent>;
  /** 需要保留"攻击/载具"细节的账号（嫌疑人 + 目标），其他人的位置仍然全部保留 */
  interesting: Set<string>;
  signal?: AbortSignal;
}

/** 从内存中的事件数组解析（产品侧流水线用，避免二次读盘） */
export async function extractMatchSignalsFromEvents(
  matchId: string,
  events: Iterable<ISnipingTelemetryEvent>,
  interesting: Set<string> = new Set(),
): Promise<MatchSignals> {
  return extractMatchSignals({ matchId, events, interesting });
}

/**
 * 把一场遥测压缩成行为分析所需的最小信号集。
 *
 * 保留策略：
 * - 位置：**所有玩家**都保留（"对全场排名"这个指标必须依赖全场）
 * - 跳点/伤害/击杀/安全区：全部保留（体量很小）
 * - 开火/载具：只保留关注对象，避免 8k 条开火事件占内存
 */
export async function extractMatchSignals(
  opts: ExtractOptions,
): Promise<MatchSignals> {
  const signals: MatchSignals = {
    matchId: opts.matchId,
    startMs: null,
    names: new Map(),
    teams: new Map(),
    positions: new Map(),
    landing: new Map(),
    landingAt: new Map(),
    damagePair: new Map(),
    damageDealt: new Map(),
    attacks: new Map(),
    kills: [],
    circle: [],
    logouts: [],
    vehicles: new Map(),
    eventCount: 0,
  };

  const pushPos = (pid: string, sample: PosSample) => {
    const list = signals.positions.get(pid);
    if (list) list.push(sample);
    else signals.positions.set(pid, [sample]);
  };

  const source =
    opts.events ?? streamJsonArray(opts.filePath as string, opts.signal);
  for await (const event of source) {
    signals.eventCount++;
    const t = event._D ? Date.parse(event._D) : NaN;
    if (Number.isNaN(t)) continue;

    switch (event._T) {
      case 'LogMatchStart': {
        if (signals.startMs === null) signals.startMs = t;
        for (const c of event.characters || []) {
          const id = c?.character?.accountId;
          const name = c?.character?.name;
          if (id && name) signals.names.set(id, name);
          if (id) signals.teams.set(id, c?.character?.teamId ?? null);
        }
        break;
      }

      case 'LogPlayerPosition': {
        const ch = event.character;
        const id = ch?.accountId;
        if (!id) break;
        if (ch.name) signals.names.set(id, ch.name);
        if (ch.teamId !== undefined) signals.teams.set(id, ch.teamId ?? null);
        const loc = ch.location;
        if (!loc) break;
        pushPos(id, { t, x: loc.x, y: loc.y, veh: ch.isInVehicle ? 1 : 0 });
        break;
      }

      case 'LogParachuteLanding': {
        const ch = event.character;
        const id = ch?.accountId;
        if (!id || !ch.location) break;
        if (ch.name) signals.names.set(id, ch.name);
        signals.landing.set(id, { x: ch.location.x, y: ch.location.y });
        signals.landingAt.set(id, t);
        break;
      }

      case 'LogPlayerTakeDamage': {
        const attacker = event.attacker || {};
        const victim = event.victim || {};
        const ap = attacker.accountId;
        const vp = victim.accountId;
        if (attacker.name && ap) signals.names.set(ap, attacker.name);
        if (victim.name && vp) signals.names.set(vp, victim.name);

        const damage = typeof event.damage === 'number' ? event.damage : 0;
        // 环境伤害（摔落/蓝圈）attacker 与 victim 相同，不算作"打人"
        if (!ap || !vp || ap === vp) break;

        const key = `${ap}>${vp}`;
        signals.damagePair.set(
          key,
          (signals.damagePair.get(key) || 0) + damage,
        );
        signals.damageDealt.set(
          ap,
          (signals.damageDealt.get(ap) || 0) + damage,
        );
        break;
      }

      case 'LogPlayerAttack': {
        const ap = event.attacker?.accountId;
        if (!ap || !opts.interesting.has(ap)) break;
        const list = signals.attacks.get(ap);
        if (list) list.push(t);
        else signals.attacks.set(ap, [t]);
        break;
      }

      case 'LogPlayerLogout': {
        const id = event.accountId;
        if (id) signals.logouts.push({ id, t });
        break;
      }

      case 'LogPlayerKillV2': {
        const killer = event.killer?.accountId || '';
        const victim = event.victim?.accountId || '';
        if (!victim) break;
        if (event.killer?.name) signals.names.set(killer, event.killer.name);
        if (event.victim?.name) signals.names.set(victim, event.victim.name);
        const info = event.killerDamageInfo || {};
        signals.kills.push({
          killer,
          victim,
          t,
          // 遥测里的 distance 单位是厘米（与 location 一致），统一转成米
          dist: typeof info.distance === 'number' ? info.distance / 100 : null,
          reason: info.damageReason || null,
          weapon: info.damageCauserName || null,
          // isSuicide 覆盖「主动自杀」和「掉线/退出」，两者在遥测里长得一样；
          // 带武器（victimWeapon 非空）的才是真用武器自杀
          isSuicide: event.isSuicide === true,
          suicideWithWeapon: event.isSuicide === true && !!event.victimWeapon,
        });
        break;
      }

      case 'LogGameStatePeriodic': {
        const gs = event.gameState;
        if (!gs || !gs.safetyZonePosition) break;
        signals.circle.push({
          t,
          cx: gs.safetyZonePosition.x,
          cy: gs.safetyZonePosition.y,
          r: gs.safetyZoneRadius ?? 0,
          alive: gs.numAlivePlayers ?? 0,
        });
        break;
      }

      case 'LogVehicleRide': {
        const id = event.character?.accountId;
        if (!id || !opts.interesting.has(id)) break;
        const list = signals.vehicles.get(id) || [];
        list.push({ enter: t, leave: null });
        signals.vehicles.set(id, list);
        break;
      }

      case 'LogVehicleLeave': {
        const id = event.character?.accountId;
        if (!id || !opts.interesting.has(id)) break;
        const list = signals.vehicles.get(id);
        const last = list?.[list.length - 1];
        if (last && last.leave === null) last.leave = t;
        break;
      }

      default:
        break;
    }
  }

  // 位置序列按时间排序（遥测通常已有序，这里兜底）
  for (const list of signals.positions.values()) {
    list.sort((a, b) => a.t - b.t);
  }
  signals.circle.sort((a, b) => a.t - b.t);

  markZoneKills(signals);

  return signals;
}

/**
 * 标记「从圈外击杀圈内目标」的击杀。
 *
 * 为什么值得单独看：为了杀一个人甘愿在毒圈里掉血，几乎不可能是巧合。
 * 正常玩家被毒圈压着的时候只会往安全区跑，反方向的行为只有"追人"一个解释。
 *
 * 判定需要三份数据同时可用：击杀时刻的圈、凶手位置、受害者位置。
 * 任一缺失就跳过——宁可漏判，也不要用错位的圈把无辜的人标上。
 */
const ZONE_LOOKBACK_MS = 30_000;
const POS_WINDOW_MS = 8_000;

function markZoneKills(signals: MatchSignals): void {
  if (!signals.circle.length || !signals.kills.length) return;

  const circleAt = (
    t: number,
  ): { cx: number; cy: number; r: number } | null => {
    let lo = 0;
    let hi = signals.circle.length - 1;
    let best: { cx: number; cy: number; r: number } | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const c = signals.circle[mid];
      if (c.t <= t) {
        best = { cx: c.cx, cy: c.cy, r: c.r };
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  };

  /** 取 t 附近（±window）最近的一条位置 */
  const posAt = (pid: string, t: number, window = POS_WINDOW_MS) => {
    const list = signals.positions.get(pid);
    if (!list || !list.length) return null;
    let lo = 0;
    let hi = list.length - 1;
    let bestIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].t <= t) {
        bestIdx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (bestIdx < 0) return null;
    const s = list[bestIdx];
    return Math.abs(s.t - t) <= window ? s : null;
  };

  const outside = (
    p: { x: number; y: number },
    c: { cx: number; cy: number; r: number },
  ) => Math.hypot(p.x - c.cx, p.y - c.cy) > c.r;

  for (const k of signals.kills) {
    const c = circleAt(k.t);
    if (!c) continue;
    const kp = posAt(k.killer, k.t);
    const vp = posAt(k.victim, k.t);
    if (!kp || !vp) continue;

    if (!outside(kp, c) || outside(vp, c)) continue;

    k.killerOutsideZone = true;
    // 30 秒前还在圈内 → 是"专门跑出来"，不是一直趴圈外蹲人
    const prev = posAt(
      k.killer,
      k.t - ZONE_LOOKBACK_MS,
      ZONE_LOOKBACK_MS + POS_WINDOW_MS,
    );
    k.cameFromInside = prev ? !outside(prev, c) : false;
  }
}
