import { Injectable, Logger } from '@nestjs/common';
import { gunzipSync, gzipSync } from 'zlib';
import { PrismaService } from '../prisma/prisma.service';
import { OnlineDetector } from './core/online';
import type { SuspectSnapshot, OnlineState } from './core/online';
import type { SprtConfig } from './core/sprt';
import { extractMatchSignalsFromEvents } from './core/telemetry-stream';
import type { MatchSignals } from './core/types';
import { computeCoAliveSpec } from './core/coalive';
import { computeMatchContacts, p0Top1 } from './core/online';
import type { MatchContact } from './core/online';
import type { SpecSig } from './core/coalive';

/** 默认 SPRT 配置（与 research 侧一致） */
const DEFAULT_CFG: SprtConfig = { p0: 0.15, p1: 0.5, alpha: 0.005, beta: 0.1 };
/** 贴近半径（米）。预计算的 spec 必须与检测器配置一致，所以提取成常量 */
const NEAR_M = 100;

/** 等级序，用于判断升降 */
const RANK: Record<string, number> = { alarm: 3, watch: 2, prelim: 1, normal: 0 };

export interface IngestResult {
  processed: boolean;
  reason?: 'duplicate' | 'target-absent' | 'already-ingested';
  events: number;
  transitions: Array<{ nickname: string; from: string; to: string; llr: number }>;
}

/**
 * 狙击行为检测服务。
 *
 * 算法在 `src/sniping/core/`（由 research/sniping 裁剪而来：只保留产品需要的 8 个文件，
 * 实验工具 analyzer/timeshift/replication/runs/detector/dataset/halflife/specificity/
 * attention/cli 不进入产品代码）。
 *
 * 本服务负责编排与持久化：
 *  - 目标 = 生成过死亡笔记的玩家（SniperTarget）
 *  - 算法内部状态以 gzip(JSON) 存在 stateBlob，跨进程续算
 *  - 每次 ingest 后写榜单（SniperSuspect）、逐场证据（SniperMatchEvidence）、档位变更（SniperTransition）
 */
@Injectable()
export class SnipingService {
  private readonly logger = new Logger(SnipingService.name);
  /** targetId(DB) -> 检测器（惰性从 stateBlob 恢复） */
  private readonly detectors = new Map<number, OnlineDetector>();

  constructor(private readonly prisma: PrismaService) {}

  // ---------------- 目标 ----------------

  /** 取得或创建目标（生成死亡笔记时调用） */
  async ensureTarget(userId: string, nickname: string) {
    return this.prisma.sniperTarget.upsert({
      where: { userId },
      create: { userId, nickname },
      update: { nickname },
    });
  }

  /** 从 stateBlob 恢复检测器；首次调用时创建空状态 */
  private async detector(targetId: number): Promise<OnlineDetector> {
    const cached = this.detectors.get(targetId);
    if (cached) return cached;

    const row = await this.prisma.sniperTarget.findUnique({ where: { id: targetId } });
    if (!row) throw new Error(`SniperTarget ${targetId} 不存在`);

    let det: OnlineDetector;
    if (row.stateBlob && row.stateBlob.length) {
      const state = JSON.parse(gunzipSync(row.stateBlob).toString('utf-8')) as OnlineState;
      det = new OnlineDetector(state);
    } else {
      det = OnlineDetector.create(row.userId, row.nickname, DEFAULT_CFG, {
        halflifeDays: 30,
        nearM: NEAR_M,
      });
    }
    this.detectors.set(targetId, det);
    return det;
  }

  // ---------------- 核心：吃一场对局 ----------------

  /**
   * 用一场对局**已在内存中的遥测事件**更新目标的嫌疑状态并落库。
   *
   * 相比从文件重新解析（约 650ms/场），走内存事件只要约 50ms：
   * 上游 pubg 流程在 saveMatchData 时已经把事件解析好了。
   */
  async ingestMatch(params: {
    userId: string;
    nickname: string;
    matchId: string;
    telemetryEvents: unknown[];
    playedAt: number | null;
  }): Promise<IngestResult> {
    const target = await this.ensureTarget(params.userId, params.nickname);
    const det = await this.detector(target.id);

    if (det.hasIngested(params.matchId)) {
      return { processed: false, reason: 'already-ingested', events: 0, transitions: [] };
    }

    const signals = await extractMatchSignalsFromEvents(
      params.matchId,
      params.telemetryEvents as never[],
      new Set([params.userId]),
    );
    if (!signals.names.has(params.userId)) {
      return { processed: false, reason: 'target-absent', events: 0, transitions: [] };
    }

    // 共同存活期 + 接触：这是 O(P²) 的重计算，本方法内**只算一次**，
    // 同时喂给检测器与证据生成（原先两边各算一遍，白费约 100ms/场）。
    const spec = computeCoAliveSpec(signals, params.userId, { nearM: NEAR_M });
    const contacts = computeMatchContacts(signals, params.userId);

    // 本场"贴近过"的嫌疑人 → 用于取证据与算档位变化
    const contactPids = new Set<string>();
    for (const [pid, v] of spec) if (pid !== params.userId && v.targetSec > 0) contactPids.add(pid);

    // 变更前的档位：直接从库里读（只为本场涉及的人查，避免全量快照）
    const pids = [...contactPids];
    const prev = pids.length
      ? await this.prisma.sniperSuspect.findMany({
          where: { targetId: target.id, suspectUserId: { in: pids } },
          select: { suspectUserId: true, level: true },
        })
      : [];
    const prevLevel = new Map(prev.map((r) => [r.suspectUserId, r.level]));

    const events = det.ingest(signals, params.playedAt, params.matchId, { spec, contacts });

    // 注意：即使没有产生 candidate/alarm 事件，这一场也已经计入状态，
    // 必须落盘——否则重启后该场会被重复处理（幂等性依赖 ingested 集合持久化）。
    const transitions = await this.persist(target.id, det, contactPids, prevLevel, params.playedAt);

    // 逐场证据（全量）：只记"贴近过"的人，字段足以离线复算
    await this.persistEvidence(target.id, spec, contacts, params.matchId, params.playedAt);

    return { processed: true, events: events.length, transitions };
  }

  // ---------------- 落库 ----------------

  private async persist(
    targetId: number,
    det: OnlineDetector,
    contactPids: Set<string>,
    prevLevel: Map<string, string>,
    playedAt: number | null,
  ): Promise<IngestResult['transitions']> {
    const all = det.snapshot(1e9);
    const touched = all.filter((s) => contactPids.has(s.userId) && s.specMatches > 0);

    const transitions: IngestResult['transitions'] = [];
    const seen = playedAt ? new Date(playedAt) : new Date();

    // 逐个 upsert 会产生 N 次往返（288 人 ≈ 1.4s），改用一次性事务批量提交
    const ops = touched.map((s) => {
      const common = {
        nickname: s.nickname,
        level: s.level,
        llr: s.llr,
        specMatches: s.specMatches,
        top1Count: s.top1Count,
        jointCount: s.jointCount,
        dropHits: s.dropHitCount ?? 0,
        llrTop1: s.llrTop1 ?? 0,
        llrJoint: s.llrJoint ?? 0,
        llrDrop: s.llrDrop ?? 0,
      };
      return this.prisma.sniperSuspect.upsert({
        where: { targetId_suspectUserId: { targetId, suspectUserId: s.userId } },
        create: { targetId, suspectUserId: s.userId, ...common, firstSeenAt: seen, lastSeenAt: seen },
        update: common,
        select: { id: true },
      });
    });
    // 档位变更（只为真正变化的少数人生成写入操作）
    const transOps: Array<ReturnType<typeof this.prisma.sniperTransition.create>> = [];
    for (const s of touched) {
      const before = prevLevel.get(s.userId) ?? 'normal';
      if (before === s.level) continue;
      transitions.push({ nickname: s.nickname, from: before, to: s.level, llr: s.llr });
      transOps.push(
        this.prisma.sniperTransition.create({
          data: {
            targetId,
            nickname: s.nickname,
            from: before,
            to: s.level,
            llr: s.llr,
            matches: s.specMatches,
          },
        }),
      );
    }

    // 状态快照（续算用）
    const stateOp = this.prisma.sniperTarget.update({
      where: { id: targetId },
      data: {
        stateBlob: gzipSync(Buffer.from(JSON.stringify(det.state), 'utf-8')),
        lastIngestAt: new Date(),
      },
    });

    // 一次事务提交：suspects + transitions + stateBlob（避免多次 fsync）
    const batch = [...ops, ...transOps, stateOp];
    if (batch.length) await this.prisma.$transaction(batch);

    // 首末时间需取"最早/最晚"，不能简单用当前场覆盖（对局可能乱序到达）
    const pidsInBatch = touched.map((x) => x.userId);
    if (pidsInBatch.length) {
      await this.prisma.sniperSuspect.updateMany({
        where: {
          targetId,
          suspectUserId: { in: pidsInBatch },
          OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: seen } }],
        },
        data: { lastSeenAt: seen },
      });
      await this.prisma.sniperSuspect.updateMany({
        where: { targetId, suspectUserId: { in: pidsInBatch }, firstSeenAt: { gt: seen } },
        data: { firstSeenAt: seen },
      });
    }

    return transitions;
  }

  /** 从 MatchSignals 抽取本场证据并落库 */
  private async persistEvidence(
    targetId: number,
    spec: Map<string, SpecSig>,
    contacts: Map<string, MatchContact>,
    matchId: string,
    playedAt: number | null,
  ): Promise<void> {
    // 本场落点热门度（落点维度的零假设）
    let near = 0;
    let dropN = 0;
    for (const [pid, v] of spec) {
      if (v.targetSec <= 0) continue;
      near += 1;
      if (contacts.get(pid)?.dropOverlap) dropN += 1;
    }
    const dropBaseRate = near > 0 ? dropN / near : 0;

    const at = playedAt ? new Date(playedAt) : new Date();
    type EvidenceRow = Parameters<SnipingService['recordEvidence']>[1][number];
    const rows: EvidenceRow[] = [];
    for (const [pid, v] of spec) {
      if (v.targetSec <= 0) continue;
      const c = contacts.get(pid);
      rows.push({
        suspectUserId: pid,
        matchId,
        playedAt: at,
        targetSec: v.targetSec,
        medianDist: v.d0Median ?? null,
        damage: c?.damageToTarget ?? 0,
        kill: !!c?.killedTarget,
        dropOverlap: !!c?.dropOverlap,
        top1: v.top1,
        joint: v.top1 && (c?.damageToTarget ?? 0) >= 50,
        p0Top1: p0Top1(v.neighbours),
        dropBaseRate,
      });
    }
    if (rows.length) await this.recordEvidence(targetId, rows);
  }

  /**
   * 写入一场对局的逐场证据（由 ingestMatch 内部调用）。
   * 需要 signals 里的距离/伤害等原始量，故与 ingest 分开，避免主流程变重。
   */
  async recordEvidence(
    targetId: number,
    rows: Array<{
      suspectUserId: string;
      matchId: string;
      playedAt: Date;
      targetSec: number;
      medianDist: number | null;
      damage: number;
      kill: boolean;
      dropOverlap: boolean;
      top1: boolean;
      joint: boolean;
      p0Top1: number;
      dropBaseRate: number;
    }>,
  ): Promise<number> {
    if (!rows.length) return 0;
    // 机器人/无 accountId 的玩家会产生 undefined 的 suspectUserId，必须过滤，否则 Prisma 的 in[] 会报错
    const pids = [...new Set(rows.map((r) => r.suspectUserId).filter((x): x is string => !!x))];
    const suspects = await this.prisma.sniperSuspect.findMany({
      where: { targetId, suspectUserId: { in: pids } },
      select: { id: true, suspectUserId: true },
    });
    const idByPid = new Map(suspects.map((s) => [s.suspectUserId, s.id]));
    const data = rows
      .filter((r) => r.suspectUserId && idByPid.has(r.suspectUserId))
      .map((r) => {
        // 去掉业务字段，只留 Prisma 认识的列
        const { suspectUserId, ...rest } = r;
        return { ...rest, suspectId: idByPid.get(suspectUserId) as number };
      });
    if (!data.length) return 0;

    // SQLite 不支持 createMany 的 skipDuplicates，先查已存在的 (suspectId, matchId) 再过滤
    const existing = await this.prisma.sniperMatchEvidence.findMany({
      where: {
        suspectId: { in: [...new Set(data.map((d) => d.suspectId))] },
        matchId: { in: [...new Set(data.map((d) => d.matchId))] },
      },
      select: { suspectId: true, matchId: true },
    });
    const seen = new Set(existing.map((e) => `${e.suspectId}:${e.matchId}`));
    const fresh = data.filter((d) => !seen.has(`${d.suspectId}:${d.matchId}`));
    if (!fresh.length) return 0;

    const res = await this.prisma.sniperMatchEvidence.createMany({ data: fresh });
    return res.count;
  }

  // ---------------- 读 ----------------

  /**
   * 榜单。默认按证据强度（LLR）降序；支持切换排序维度。
   * 前端"狙击分析"页的第一屏就是这张榜。
   */
  /**
   * 目标被击杀的账号统计：killerId -> { name, kills, lastAt }。
   *
   * 模型的三个维度（最关注 / 联合 / 落点）都以"贴身 100m"为前提，
   * 而远距离开镜狙杀（100~300m）不产生贴近记录，结构上隐形。
   * 击杀是硬事件，不依赖统计推断，因此单独统计、单独叠加到榜单。
   */
  async killCounts(
    targetUserId: string,
  ): Promise<Map<string, { name: string; kills: number; lastAt: Date | null }>> {
    const rows = await this.prisma.killEvent.groupBy({
      by: ['killerId'],
      where: { victimId: targetUserId, killerId: { not: null } },
      _count: { _all: true },
      _max: { timestamp: true },
    });
    const ids = rows.map((r) => r.killerId).filter((x): x is string => !!x);
    const names = ids.length
      ? await this.prisma.killEvent.findMany({
          where: { killerId: { in: ids }, victimId: targetUserId },
          select: { killerId: true, killerName: true },
          distinct: ['killerId'],
        })
      : [];
    const nameById = new Map(names.map((n) => [n.killerId as string, n.killerName || '']));
    const out = new Map<string, { name: string; kills: number; lastAt: Date | null }>();
    for (const r of rows) {
      if (!r.killerId) continue;
      out.set(r.killerId, { name: nameById.get(r.killerId) || '', kills: r._count._all, lastAt: r._max.timestamp ?? null });
    }
    return out;
  }

  async board(targetId: number, opts: { level?: string; limit?: number; sort?: string } = {}) {
    const sortMap: Record<string, any[]> = {
      llr: [{ llr: 'desc' }, { specMatches: 'desc' }],
      matches: [{ specMatches: 'desc' }, { llr: 'desc' }],
      top1: [{ top1Count: 'desc' }, { llr: 'desc' }],
      drop: [{ dropHits: 'desc' }, { llr: 'desc' }],
      recent: [{ lastSeenAt: 'desc' }, { llr: 'desc' }],
    };
    const rows = (await this.prisma.sniperSuspect.findMany({
      where: { targetId, ...(opts.level ? { level: opts.level } : { level: { not: 'normal' } }) },
      orderBy: sortMap[opts.sort || 'llr'] || sortMap.llr,
      take: opts.limit ?? 50,
    })) as Array<Record<string, any>>;

    // 叠加「击杀硬规则」：被同一账号击杀 >=2 次 → 至少进 prelim 档。
    // 这类人可能因远距离狙杀而完全没有贴近证据（LLR≈0），必须单独捞出来。
    const target = await this.prisma.sniperTarget.findUnique({ where: { id: targetId }, select: { userId: true } });
    if (target) {
      const kills = await this.killCounts(target.userId);
      const seen = new Set(rows.map((r) => r.suspectUserId));

      // 只做"补字段"：击杀数始终附上，供界面展示
      for (const r of rows) {
        const k = kills.get(r.suspectUserId);
        if (!k) continue;
        r.targetKills = k.kills;
        r.lastKilledAt = k.lastAt;
        if (k.kills >= 2 && r.level === 'normal') r.level = 'prelim';
      }

      // 不在结果里的重犯击杀者：仅在「未筛档位」或「筛 prelim」时强制并入。
      // 按 alarm/watch 筛选时绝不能混入其他档位的人，否则会污染统计排序。
      const mayPromote = !opts.level || opts.level === 'prelim';
      const missing = mayPromote
        ? [...kills.entries()].filter(([id, k]) => k.kills >= 2 && !seen.has(id)).map(([id]) => id)
        : [];
      if (missing.length) {
        const extra = (await this.prisma.sniperSuspect.findMany({
          where: { targetId, suspectUserId: { in: missing } },
        })) as Array<Record<string, any>>;
        for (const r of extra) {
          const k = kills.get(r.suspectUserId)!;
          r.targetKills = k.kills;
          r.lastKilledAt = k.lastAt;
          if (r.level === 'normal') r.level = 'prelim';
          rows.push(r);
        }
      }

      // 仅「落点预警」档按击杀优先（该档本就是弱证据清单，硬事件更该先看）；
      // 预警/观察档必须保持 LLR 统计排序，不能被击杀数打乱。
      if (opts.level === 'prelim') {
        rows.sort((a, b) => (b.targetKills || 0) - (a.targetKills || 0) || (b.llr || 0) - (a.llr || 0));
      }
    }
    return rows;
  }

  /** 档位变更流 */
  async transitions(targetId: number, days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    return this.prisma.sniperTransition.findMany({
      where: { targetId, at: { gte: since } },
      orderBy: { at: 'desc' },
      take: 200,
    });
  }

  /** 按昵称找目标（大小写不敏感，便于前端直接用 URL 里的昵称） */
  async findTargetByNickname(nickname: string) {
    if (!nickname) return null;
    return this.prisma.sniperTarget.findFirst({
      where: { nickname: { equals: nickname } },
    });
  }

  /** 各档位人数 */
  async levelCounts(targetId: number) {
    const rows = await this.prisma.sniperSuspect.groupBy({
      by: ['level'],
      where: { targetId },
      _count: { _all: true },
    });
    const out: Record<string, number> = { alarm: 0, watch: 0, prelim: 0, normal: 0 };
    for (const r of rows) out[r.level] = r._count._all;
    return out;
  }

  /** 找嫌疑人：优先按 suspectUserId，其次按昵称 */
  async findSuspect(targetId: number, key: string) {
    const byId = await this.prisma.sniperSuspect.findUnique({
      where: { targetId_suspectUserId: { targetId, suspectUserId: key } },
    });
    if (byId) return byId;
    return this.prisma.sniperSuspect.findFirst({
      where: { targetId, nickname: key },
      orderBy: { llr: 'desc' },
    });
  }

  /** 某个嫌疑人的逐场证据 */
  async evidence(targetId: number, suspectUserId: string, limit = 200) {
    const s = await this.prisma.sniperSuspect.findUnique({
      where: { targetId_suspectUserId: { targetId, suspectUserId } },
      select: { id: true },
    });
    if (!s) return [];
    return this.prisma.sniperMatchEvidence.findMany({
      where: { suspectId: s.id },
      orderBy: { playedAt: 'desc' },
      take: limit,
    });
  }
}
