import { Injectable, Logger } from '@nestjs/common';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import * as v8 from 'v8';
import * as vm from 'vm';
import { PrismaService } from '../prisma/prisma.service';
import { refreshCurrentNicknameOps } from '../common/nickname-history.util';
import { TimeUtil } from '../common/time.util';
import { OnlineDetector } from './core/online';
import { SnipingMatchViewService } from './sniping-match-view.service';
import {
  loadSuspectStates,
  buildSaveSuspectStatesOps,
  buildSaveDetectorStatsOp,
  loadDetectorStats,
  isMatchIngested,
  markMatchIngested,
  clearSuspectStates,
  clearIngested,
} from './suspect-state.store';
import type { SprtConfig } from './core/sprt';
import { extractMatchSignalsFromEvents } from './core/telemetry-stream';
import { computeCoAliveSpec } from './core/coalive';
import { computeMatchContacts, p0Top1, postLlr } from './core/online';
import type { MatchContact } from './core/online';
import type { SpecSig } from './core/coalive';
import { estimateSize } from '../common/cache.utils';

/** 默认 SPRT 配置（与 research 侧一致） */
const DEFAULT_CFG: SprtConfig = { p0: 0.15, p1: 0.5, alpha: 0.005, beta: 0.1 };
/** 贴近半径（米）。预计算的 spec 必须与检测器配置一致，所以提取成常量 */
const NEAR_M = 100;

export interface IngestResult {
  processed: boolean;
  reason?: 'duplicate' | 'target-absent' | 'already-ingested';
  events: number;
  transitions: Array<{
    nickname: string;
    from: string;
    to: string;
    llr: number;
  }>;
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
  /**
   * 批量模式：回填时状态每场都 gzip+落盘会随状态增长急剧变慢（实测 2.5→0.7 场/秒）。
   * 开启后跳过每场落盘，由调用方定期 flushState()。崩溃最多丢一个批次的进度（可重跑）。
   */
  private batchMode = false;

  setBatchMode(v: boolean) {
    this.batchMode = v;
  }

  /**
   * 手工刷新进度计数。
   *
   * 状态行（sniper_suspect_state）已经按场写完了，这里只需要同步
   * processed / lastIngestAt —— 保留方法是因为调用方（重建、增量）会定期调它
   * 来刷新界面上的进度。
   */
  async flushState(targetId: number) {
    const det = this.detectors.get(targetId);
    if (!det) return;
    await this.prisma.sniperTarget.update({
      where: { id: targetId },
      data: { processedMatches: det.state.processed, lastIngestAt: new Date() },
    });
  }

  /**
   * 算法状态文件目录。
   *
   * 为什么不再存数据库：stateBlob 是 21MB 的 gzip（解压 238MB），
   * 属于「运行期状态」而不是「需要查询的数据」。放在 SQLite 里会溢出成
   * 5000+ 个 overflow page，读一次要 170ms，备份还多背 21MB。
   * 挪到文件后可以顺序读，DB 也能瘦下来。
   */
  private get stateDir(): string {
    return join(process.env.GAME_DATA_DIR || './game-data', 'analysis-state');
  }

  private stateFilePath(targetId: number): string {
    return join(this.stateDir, `${targetId}.state.gz`);
  }

  private readStateFile(targetId: number): Buffer | null {
    try {
      const p = this.stateFilePath(targetId);
      if (!existsSync(p)) return null;
      return readFileSync(p);
    } catch {
      return null;
    }
  }

  /** 原子写：先写 .tmp 再 rename，避免中途崩溃留下半截状态文件 */
  private writeStateFile(targetId: number, buf: Buffer): void {
    const p = this.stateFilePath(targetId);
    mkdirSync(dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, p);
  }

  private removeStateFile(targetId: number): void {
    try {
      const p = this.stateFilePath(targetId);
      if (existsSync(p)) unlinkSync(p);
    } catch {
      /* ignore */
    }
  }

  /**
   * 批量模式下把所有脏状态一次性落盘。
   *
   * 为什么需要：单场 ingest 结束时写一次状态文件 = 22MB 写入 + gzip 238MB JSON。
   * 同步 3796 场就是 83GB 磁盘 IO，实测把一次本地同步拖到 2 小时 44 分。
   * 批量模式下只在每 N 场和结束时各落一次。
   */
  async flushAllStates(): Promise<void> {
    for (const targetId of this.detectors.keys()) {
      await this.flushState(targetId).catch(() => undefined);
    }
  }

  /** targetId(DB) -> 检测器（惰性从 stateBlob 恢复） */
  /**
   * 内存闸门。
   *
   * 这三个 Map 原来都只有「按时间清理」，没有容量上限 —— 只要构造出足够多的
   * 不同参数组合（不同 from/to/level、不同 target），就能一直堆下去。
   * 实测死亡笔记那条（SimpleCache）打 12 个不同日期区间涨 43MB 且不回落，
   * 这里同理，只是单条更小、更不容易被察觉。
   */
  /** 榜单查询缓存：最多几条（单条可能几百 KB） */
  private readonly RANGE_CACHE_MAX = 16;
  /** 榜单查询缓存：估算总字节上限 */
  private readonly RANGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  /**
   * 检测器实例上限。
   *
   * 每个 OnlineDetector 持有该 target 的完整算法状态（几十万嫌疑人），
   * 常驻几个是合理的，十几个就要考虑是不是在乱换 target 了。
   */
  private readonly DETECTORS_MAX = 8;

  private readonly detectors = new Map<number, OnlineDetector>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeUtil,
    private readonly matchView: SnipingMatchViewService,
  ) {
    // 每 60s 清理一次空闲缓存。为什么必须做：
    // 增量任务跑完 27 场后 RSS 从 158MB 涨到 1281MB，其中 249MB 是检测器持有的
    // 算法状态（解压后 238MB JSON），另 870MB 是 V8 已回收但未归还 OS 的堆。
    // 两者都不会自动释放，必须主动清理并触发 GC。
    const timer = setInterval(() => this.sweepCaches(), 60000);
    if (typeof (timer as any).unref === 'function') (timer as any).unref();
  }

  /** targetId -> 最后一次被 ingest 访问的时间戳，用于判断缓存是否闲置 */
  private readonly detectorAccess = new Map<number, number>();
  private gcFn: (() => void) | null = null;

  /**
   * 清理空闲缓存并尝试把堆归还给操作系统。
   *
   * 阈值选择：检测器 10 分钟——增量任务本身可能跑 4~5 分钟，太短会中途重载；
   * 查询缓存 2 分钟——榜单结果本就按 60s TTL 失效，多留一分钟给连点。
   */
  private sweepCaches() {
    const now = Date.now();
    let freed = 0;
    for (const [k, v] of this.rangeCache) {
      if (now - v.at > 120000) {
        this.rangeCache.delete(k);
        freed++;
      }
    }
    for (const [id, ts] of this.detectorAccess) {
      if (now - ts > 600000) {
        this.detectors.delete(id);
        this.detectorAccess.delete(id);
        freed++;
      }
    }
    if (freed > 0) {
      this.tryGc();
    }
  }

  /** 主动触发一次 V8 全量 GC（Node 默认不会把空闲页还给 OS） */
  private tryGc() {
    try {
      if (!this.gcFn) {
        // 运行期打开 expose-gc，无需重启进程带 --expose-gc

        v8.setFlagsFromString('--expose-gc');

        this.gcFn = vm.runInNewContext('gc') as () => void;
      }
      this.gcFn?.();
    } catch {
      /* 拿不到 gc 就跳过，不影响功能 */
    }
  }

  /** 立即释放某个目标的检测器缓存（任务结束时调用，比等 10 分钟更及时） */
  releaseDetector(targetId?: number) {
    if (targetId !== undefined) {
      this.detectors.delete(targetId);
      this.detectorAccess.delete(targetId);
    } else {
      this.detectors.clear();
      this.detectorAccess.clear();
    }
    this.tryGc();
  }

  // ---------------- 目标 ----------------

  /** 取得或创建目标（生成死亡笔记时调用） */
  /**
   * 彻底清空某个目标的全部分析结果（重建前调用）。
   *
   * 为什么要连算法状态一起删：状态里记着 processed 集合，
   * 不清掉的话重建时每一场都会被 already-ingested 挡住，
   * 新信号（圈外击杀 / 死后登出 / 死后自杀）根本算不出来。
   */
  async resetTargetState(targetId: number): Promise<void> {
    // 先移出内存，避免后续请求又用回旧状态
    this.detectors.delete(targetId);
    const removed: Record<string, number> = {};

    const [ev, su, tr] = await this.prisma.$transaction([
      this.prisma.sniperMatchEvidence.deleteMany({
        where: { suspect: { targetId } },
      }),
      this.prisma.sniperSuspect.deleteMany({ where: { targetId } }),
      this.prisma.sniperTransition.deleteMany({ where: { targetId } }),
    ]);
    removed.evidence = ev.count;
    removed.suspects = su.count;
    removed.transitions = tr.count;

    // 状态行 / 幂等集合 / 全局计数 / 遗留的 gz 文件，一起清干净
    await clearSuspectStates(this.prisma, targetId);
    await clearIngested(this.prisma, targetId);
    await this.prisma.client.sniperDetectorStats.deleteMany({
      where: { targetId },
    });
    this.removeStateFile(targetId);
    await this.prisma.sniperTarget.update({
      where: { id: targetId },
      data: { stateBlob: null, processedMatches: 0, lastIngestAt: null },
    });

    this.logger.log(
      `[狙击] 重置目标 ${targetId}：证据 ${removed.evidence} 条 / 嫌疑人 ${removed.suspects} / 档位变更 ${removed.transitions}`,
    );
  }

  /** 重建前把所有目标清理一遍，返回清掉的条数 */
  async resetAllTargets(): Promise<{
    targets: number;
    evidence: number;
    suspects: number;
  }> {
    const targets = await this.prisma.sniperTarget.findMany({
      select: { id: true },
    });
    let evidence = 0;
    let suspects = 0;
    for (const t of targets) {
      const beforeEv = await this.prisma.sniperMatchEvidence.count({
        where: { suspect: { targetId: t.id } },
      });
      const beforeSu = await this.prisma.sniperSuspect.count({
        where: { targetId: t.id },
      });
      await this.resetTargetState(t.id);
      evidence += beforeEv;
      suspects += beforeSu;
    }
    return { targets: targets.length, evidence, suspects };
  }

  async ensureTarget(userId: string, nickname: string) {
    return this.prisma.sniperTarget.upsert({
      where: { userId },
      create: { userId, nickname },
      update: { nickname },
    });
  }







  private async detector(targetId: number): Promise<OnlineDetector> {
    const cached = this.detectors.get(targetId);
    if (cached) {
      this.detectorAccess.set(targetId, Date.now());
      return cached;
    }

    const row = await this.prisma.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true, nickname: true },
    });
    if (!row) throw new Error(`SniperTarget ${targetId} 不存在`);

    const det = OnlineDetector.create(row.userId, row.nickname, DEFAULT_CFG, {
      halflifeDays: 30,
      nearM: NEAR_M,
    });

    const stats = await loadDetectorStats(this.prisma, targetId);
    if (stats) {
      det.state.processed = stats.processed;
      det.state.sessionId = stats.sessionId;
      det.state.lastMatchAt = stats.lastMatchAt;
      det.state.clockAt = stats.clockAt;
    }
    // suspects 故意留空：每场只把本场的人装进来，算完就写回并清掉

    // 超上限先淘汰最久没访问的（detectorAccess 记的是访问时间）
    while (this.detectors.size >= this.DETECTORS_MAX) {
      let victim: number | null = null;
      let oldest = Infinity;
      for (const [id, at] of this.detectorAccess) {
        if (id === targetId) continue;
        if (at < oldest) {
          oldest = at;
          victim = id;
        }
      }
      if (victim === null) break;
      this.detectors.delete(victim);
      this.detectorAccess.delete(victim);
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
    // 阶段标记：出错时能直接看出是哪个 await 炸的。
    // Prisma 的 raw query 参数错误只给 "Code: N/A / Message: N/A"，
    // 不标阶段就只能一路二分。
    let step = 'ensureTarget';

    // 阶段计时：INGEST_PROFILE=1 时打印各步骤耗时。
    // 用于定位「分析为什么慢」—— 之前只记录步骤名（出错时才有用），
    // 拿不到耗时分布，只能靠猜。
    const profiling = process.env.INGEST_PROFILE === '1';
    const t0 = Date.now();
    let tPrev = t0;
    const profile: string[] = [];

    try {
      return await this.ingestMatchInner(params, (v) => {
        step = v;
        if (profiling) {
          const now = Date.now();
          profile.push(`${v}=${now - tPrev}`);
          tPrev = now;
        }
      });
    } catch (e) {
      const err = e as Error;
      throw new Error(
        `ingestMatch[${step}] match=${params.matchId?.slice(0, 8)} target=${params.nickname} :: ${err?.message}`,
      );
    } finally {
      if (profiling && profile.length) {
        this.logger.log(
          `[ingest 计时] ${params.matchId.slice(0, 8)} ${profile.join(' | ')} | 合计 ${Date.now() - t0}ms`,
        );
      }
    }
  }

  private async ingestMatchInner(
    params: {
      userId: string;
      nickname: string;
      matchId: string;
      telemetryEvents: unknown[];
      playedAt: number | null;
    },
    mark: (step: string) => void,
  ): Promise<IngestResult> {
    const target = await this.ensureTarget(params.userId, params.nickname);
    mark('detector');
    const det = await this.detector(target.id);

    // 幂等：原来查 detector 内存里的 Set，现在查 sniper_ingested 表
    mark('isMatchIngested');
    if (await isMatchIngested(this.prisma, target.id, params.matchId)) {
      return {
        processed: false,
        reason: 'already-ingested',
        events: 0,
        transitions: [],
      };
    }

    mark('extractSignals');
    const signals = await extractMatchSignalsFromEvents(
      params.matchId,
      params.telemetryEvents as never[],
      new Set([params.userId]),
    );
    if (!signals.names.has(params.userId)) {
      return {
        processed: false,
        reason: 'target-absent',
        events: 0,
        transitions: [],
      };
    }

    // 共同存活期 + 接触：这是 O(P²) 的重计算，本方法内**只算一次**，
    // 同时喂给检测器与证据生成（原先两边各算一遍，白费约 100ms/场）。
    const spec = computeCoAliveSpec(signals, params.userId, { nearM: NEAR_M });
    const contacts = computeMatchContacts(signals, params.userId);

    // 本场"贴近过"的嫌疑人 → 用于取证据与算档位变化
    const contactPids = new Set<string>();
    for (const [pid, v] of spec)
      if (pid !== params.userId && v.targetSec > 0) contactPids.add(pid);
    // 远距离击杀/伤害者也必须落库：他们可能从未贴近（targetSec=0），
    // 只从 spec 取会导致 suspects 表不更新、档位永远停在 normal（Light_Jett 119m 案例）。
    for (const [pid, c] of contacts) {
      if (pid === params.userId) continue;
      if (c.killedTarget || c.damageToTarget > 0) contactPids.add(pid);
    }

    // 变更前的档位：直接从库里读（只为本场涉及的人查，避免全量快照）
    const pids = [...contactPids];
    mark('prevSuspects');
    const prev = pids.length
      ? await this.prisma.sniperSuspect.findMany({
          where: { targetId: target.id, suspectUserId: { in: pids } },
          select: { suspectUserId: true, level: true, nickname: true },
        })
      : [];
    const prevLevel = new Map(prev.map((r) => [r.suspectUserId, r.level]));
    // 旧昵称：undefined 表示首次接触（要落一条历史），有值且不同表示改名
    const prevNickname = new Map(
      prev.map((r) => [r.suspectUserId, r.nickname]),
    );

    // 只把本场同场者装进检测器。ingest 内部对他们做 matches++ / 各类计数累积，
    // 涉及的永远是这批人（除了时段切换 —— 那里已改为惰性判断，不再全量遍历）。
    const sameMatchPids = [...signals.names.keys()].filter(
      (p) => p !== params.userId,
    );
    mark(`loadSuspectStates(${sameMatchPids.length})`);
    const loaded = await loadSuspectStates(
      this.prisma,
      target.id,
      sameMatchPids,
    );
    det.state.suspects = Object.fromEntries(loaded);

    mark('det.ingest');
    const events = det.ingest(signals, params.playedAt, params.matchId, {
      spec,
      contacts,
    });

    // 注意：即使没有产生 candidate/alarm 事件，这一场也已经计入状态，
    // 必须落盘——否则重启后该场会被重复处理（幂等性依赖 ingested 集合持久化）。
    mark(`persist(suspects=${Object.keys(det.state.suspects).length})`);
    const transitions = await this.persist(
      target.id,
      det,
      contactPids,
      prevLevel,
      prevNickname,
      params.playedAt,
    );

    // 逐场证据（全量）：只记"贴近过"的人，字段足以离线复算
    mark('persistEvidence');
    await this.persistEvidence(
      target.id,
      spec,
      contacts,
      params.matchId,
      params.playedAt,
    );

    // 状态行已由 persist 写回，这里标记本场已处理并释放本场对象
    mark('markMatchIngested');
    await markMatchIngested(this.prisma, target.id, params.matchId);
    det.state.suspects = {};

    return { processed: true, events: events.length, transitions };
  }

  // ---------------- 落库 ----------------

  private async persist(
    targetId: number,
    det: OnlineDetector,
    contactPids: Set<string>,
    prevLevel: Map<string, string>,
    prevNickname: Map<string, string>,
    playedAt: number | null,
  ): Promise<IngestResult['transitions']> {
    // 只算「本场接触过的人」，不要对全部 13 万嫌疑人做快照——
    // 那是 O(总人数) 的每场开销，重建时会随进度线性变慢（实测 284ms → 1830ms）
    const touched = det.snapshotOf(contactPids);
    // 不再要求 specMatches>0：纯远距离击杀者 specMatches 可能为 0，但仍需落库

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
        // 击杀类计数：界面上用来解释"为什么他在观察档"（原先进不了 watch 的人没有理由可讲）
        kills: s.kills ?? 0,
        farKills: s.farKills ?? 0,
        outOfZoneKills: s.outOfZoneKills ?? 0,
        suicideAfterTargets: s.suicideAfterTargets ?? 0,
        logoutAfterTargets: s.logoutAfterTargets ?? 0,
        // 局内行为证据（NOTES §39）：只展示，不参与排序与档位
        encounter3Matches: s.encounter3Matches ?? 0,
        followLandings: s.followLandings ?? 0,
        landingSamples: s.landingSamples ?? 0,
        deaths: s.deaths ?? 0,
        matches: s.matches ?? 0,
      };
      return this.prisma.sniperSuspect.upsert({
        where: {
          targetId_suspectUserId: { targetId, suspectUserId: s.userId },
        },
        create: {
          targetId,
          suspectUserId: s.userId,
          ...common,
          firstSeenAt: seen,
          lastSeenAt: seen,
        },
        update: common,
        select: { id: true },
      });
    });
    // 昵称历史：首次接触 or 改名时落一条。
    // 这里不做"每次同场都更新 lastSeenAt"——那会产生几十万次写，
    // 而 lastSeenAt 完全可以用 evidence 表的最大时间反推。
    const nicknameOps: any[] = [];
    for (const s of touched) {
      const before = prevNickname.get(s.userId);
      if (before === s.nickname) continue;
      // 用比赛时间而不是"解析时间"：后者会让所有昵称的 lastSeenAt
      // 都变成同一次解析的时刻，重名时无法判断谁先改的名。
      // 同时用 MAX/MIN 保证单调——重放老比赛不会把时间戳改回去。
      //
      // 注意这里**不再**自己置 isCurrent=1：
      // 新行先按 0 写入，紧接着由 refreshCurrentNicknameOps 按「lastSeenAt 最大」
      // 统一裁决谁是当前昵称。原来的写法有两个问题（见 nickname-history.util.ts）：
      //   · 清零条件是「本 target 是否见过他」，多 target 场景下会漏清 → 两行都 1
      //   · rawExecute 返回普通 Promise，脱离事务，与清零没有先后保证
      // 原来是 `INSERT ... ON CONFLICT DO UPDATE SET firstSeenAt = MIN(...),
      // lastSeenAt = MAX(...)`。Prisma 的 upsert 表达不了「取较小/较大值」，
      // 改成先查再决定写什么。
      //
      // 竞态说明：查询在事务外，但 connection_limit=1、ingest 串行，
      // 且同一批 touched 里每个 userId 只出现一次（同一场不会有重复的
      // (pubgId, nickname)），所以不会出现「两次查不到都去 create」。
      const prevNick = await this.prisma.client.nicknameHistory.findUnique({
        where: {
          pubgId_nickname: { pubgId: s.userId, nickname: s.nickname },
        },
        select: { id: true, firstSeenAt: true, lastSeenAt: true },
      });
      if (!prevNick) {
        nicknameOps.push(
          this.prisma.client.nicknameHistory.create({
            data: {
              pubgId: s.userId,
              nickname: s.nickname,
              isCurrent: false,
              firstSeenAt: seen,
              lastSeenAt: seen,
            },
          }),
        );
      } else {
        // 单调：重放老比赛不能把时间戳改回去
        const first =
          prevNick.firstSeenAt.getTime() < seen.getTime()
            ? prevNick.firstSeenAt
            : seen;
        const last =
          prevNick.lastSeenAt.getTime() > seen.getTime()
            ? prevNick.lastSeenAt
            : seen;
        // 两个值都没变就不用写（重放整场时大部分是这种情况）
        if (
          first.getTime() !== prevNick.firstSeenAt.getTime() ||
          last.getTime() !== prevNick.lastSeenAt.getTime()
        ) {
          nicknameOps.push(
            this.prisma.client.nicknameHistory.update({
              where: { id: prevNick.id },
              data: { firstSeenAt: first, lastSeenAt: last },
            }),
          );
        }
      }
      // 按时间重算该 id 的当前昵称（两条 SQL，进同一个事务）
      nicknameOps.push(
        ...(await refreshCurrentNicknameOps(this.prisma.client, s.userId)),
      );
    }

    // 档位变更（只为真正变化的少数人生成写入操作）
    const transOps: Array<
      ReturnType<typeof this.prisma.sniperTransition.create>
    > = [];
    for (const s of touched) {
      const before = prevLevel.get(s.userId) ?? 'normal';
      if (before === s.level) continue;
      transitions.push({
        nickname: s.nickname,
        from: before,
        to: s.level,
        llr: s.llr,
      });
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

    // 计数走事务（和 suspects/证据保持一致）
    const stateOps = [
      this.prisma.sniperTarget.update({
        where: { id: targetId },
        data: {
          processedMatches: det.state.processed,
          lastIngestAt: new Date(),
        },
      }),
    ];

    // 算法状态也并进**同一个事务**。
    //
    // 原来是 gzip 整个 state 落一个文件；现在只写本场这几十上百人。
    // 但不能写成独立事务：SQLite 单写者，每多一个写事务就多一次抢锁 ——
    // 实测拆成独立事务后，并发 ingest 时 parseAndSaveKillEvents 的大事务
    // 立刻开始报 `database is locked`。
    //
    // 进同一事务还有个好处：状态行与 suspects/证据原子提交，
    // 不会出现「状态认为算过了、证据却没写」。
    const stateWriteOps = buildSaveSuspectStatesOps(
      this.prisma.client,
      targetId,
      Object.values(det.state.suspects),
    );
    const statsOp = buildSaveDetectorStatsOp(this.prisma.client, targetId, {
      processed: det.state.processed,
      sessionId: det.state.sessionId,
      lastMatchAt: det.state.lastMatchAt,
      clockAt: det.state.clockAt,
    });

    const batch = [
      ...ops,
      ...transOps,
      ...nicknameOps,
      ...stateOps,
      ...stateWriteOps,
      statsOp,
    ];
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
        where: {
          targetId,
          suspectUserId: { in: pidsInBatch },
          firstSeenAt: { gt: seen },
        },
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
      const c = contacts.get(pid);
      // 远距离击杀者（targetSec=0 但 killedTarget）也要留证据行，否则详情页看不到那一枪
      if (v.targetSec <= 0 && !c?.killedTarget) continue;
      rows.push({
        suspectUserId: pid,
        matchId,
        playedAt: at,
        targetSec: v.targetSec,
        medianDist: v.d0Median ?? null,
        // 局内行为证据（NOTES §39）：遭遇次数 / 落地时间差 / 落点距离
        encounters: c?.encounters ?? 0,
        landDelayS: c?.landingDelayS ?? null,
        landDistM: c?.landingDistM ?? null,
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
      /** 本场与目标的独立遭遇次数（NOTES §39） */
      encounters: number;
      /** 比目标晚落地多少秒；缺数据为 null */
      landDelayS: number | null;
      /** 落点距离（米） */
      landDistM: number | null;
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
    const pids = [
      ...new Set(
        rows.map((r) => r.suspectUserId).filter((x): x is string => !!x),
      ),
    ];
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
        // targetId 冗余写入：读的时候靠它走 (targetId, playedAt) 索引，省掉 JOIN suspects
        return {
          ...rest,
          targetId,
          suspectId: idByPid.get(suspectUserId) as number,
        };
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

    const res = await this.prisma.sniperMatchEvidence.createMany({
      data: fresh,
    });
    return res.count;
  }

  // ---------------- 读 ----------------

  /**
   * 榜单。默认按证据强度（LLR）降序；支持切换排序维度。
   * 前端"狙击分析"页的第一屏就是这张榜。
   */
  /**
   * 按昵称查该目标下的嫌疑人（用于「对手查询」页跳转到某个人的分析）。
   * 用 contains 模糊匹配，因为用户可能只记得一部分。
   */
  async findSuspectsByName(targetId: number, name: string) {
    const q = (name || '').trim();
    if (!q) return [];

    const SELECT = {
      id: true,
      nickname: true,
      suspectUserId: true,
      level: true,
      llr: true,
      specMatches: true,
    } as const;

    // ① 当前昵称匹配 —— 分档查，每档都能吃满 (targetId, level, llr) 索引
    //
    // 写成单条 `targetId + nickname LIKE + ORDER BY llr` 时，SQLite 会放弃
    // 复合索引（level 是范围条件，第三列 llr 排不上序），改走 targetId 唯一索引
    // 扫全部 13.2 万行再临时排序 —— 实测 344ms。
    // 拆成三个等值条件后走 targetId_level_llr_idx，只扫对应档位的几十~几百行，49ms。
    //
    // 只查可疑档：输入建议是给「查这个人是谁」，13 万个 normal 里搜出来没有意义。
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;
    const parts = await Promise.all(
      LEVELS.map((lv) =>
        this.prisma.sniperSuspect.findMany({
          where: { targetId, level: lv, nickname: { contains: q } },
          select: SELECT,
          orderBy: { llr: 'desc' },
          take: 10,
        }),
      ),
    );
    const byName = parts
      .flat()
      .sort((a, b) => (b.llr || 0) - (a.llr || 0))
      .slice(0, 10);

    // ② 曾用名匹配：历史表 → pubgId → 当前记录
    // 这一步是必要的：对方改名后当前昵称里已经没有旧名了，
    // 但用户记得的往往正是那个旧名（实测 167 个重点对象里有 11 个改过名）。
    const merged: Array<
      (typeof byName)[number] & { matchedFormerName?: string }
    > = byName.map((r) => ({ ...r }));
    const seen = new Set(byName.map((r) => r.suspectUserId));

    try {
      const hist = await this.prisma.nicknameHistory.findMany({
        where: { nickname: { contains: q } },
        select: { pubgId: true, nickname: true },
        orderBy: { lastSeenAt: 'desc' },
        take: 50,
      });
      const formerByUid = new Map<string, string>();
      for (const h of hist) {
        if (!formerByUid.has(h.pubgId)) formerByUid.set(h.pubgId, h.nickname);
      }
      const uids = [...formerByUid.keys()].filter((u) => !seen.has(u));
      if (uids.length) {
        const extra = await this.prisma.sniperSuspect.findMany({
          where: { targetId, suspectUserId: { in: uids } },
          select: SELECT,
          orderBy: { llr: 'desc' },
        });
        for (const r of extra) {
          merged.push({
            ...r,
            matchedFormerName: formerByUid.get(r.suspectUserId),
          });
        }
      }
    } catch {
      // 历史表查不到不影响当前昵称的结果
    }

    return merged.sort((a, b) => (b.llr || 0) - (a.llr || 0)).slice(0, 10);
  }

  /**
   * 按时间段重新分析：从逐场证据重算 LLR 与档位。
   *
   * ⚠️ 当前 UI 已不再使用这个方法。选时间段的正确语义是 listInRange（列人、档位取累计值），
   * 因为窗口越短 Beta 先验收缩越强，7 天窗口下连 I-m_twist 都会从 alarm 掉到 watch 以下。
   * 保留此方法仅用于离线分析"某段独立看会是什么样"。
   *
   * 为什么不直接过滤累计档位：sniper_suspects 里存的是**全量累计**的 LLR，
   * 拿它当"最近 7 天"的结果会把三个月前的证据也带进来。
   * 证据表里有每场的 top1/joint/drop/零假设，足以按同一公式重算。
   *
   * 注意：时间段越短，Beta 先验(S=5)收缩越强，LLR 会整体偏低——这是预期行为。
   */
  /**
   * 列出【某时间段内出现过】的可疑对象，档位用**累计值**。
   *
   * 语义：看这段时间谁来找过我。档位取累计值而不是按窗口重算 ——
   * 短窗口会把 Beta 先验拉满，老狙击者也会掉成 normal。
   *
   * 性能：先按档位筛 suspect，再只查这批人的 evidence。
   *
   *   原来的写法是 `evidence.findMany({ targetId, playedAt范围 })`，
   *   把范围内全部证据搬进内存再 JS 聚合。90 天是 15.5 万行、13 万个对象，
   *   其中只有约 3000 行属于那 528 个可疑对象，其余 15.2 万行是 normal ——
   *   算出来也没用（all 档不含 normal），却要花 7 秒。
   *
   *   现在按 suspectId 分批查（有 suspectId_playedAt_idx 索引），
   *   只搬真正要展示的那批人的证据。
   *
   * @param level 'alarm' | 'watch' | 'prelim' | 'normal' | 'all'（all = 三类可疑档）
   */
  async listInRange(
    targetId: number,
    from?: string,
    to?: string,
    level?: string,
  ): Promise<Array<Record<string, any>>> {
    // key 必须带时区：from/to 是「用户那边的日期」，后端按请求时区换算成
    // UTC 区间。不同时区查询同一对 from/to 会命中不同的比赛集合，
    // 不带时区会让 A 用户拿到 B 用户的结果。
    const key = `list|${this.time.timezone}|${targetId}|${from || ''}|${to || ''}|${level || ''}`;
    const hit = this.rangeCache.get(key);
    if (hit && Date.now() - hit.at < 60000) return hit.rows;

    // ① 候选对象：按档位筛。未指定 / 'all' = 三类可疑档（不含 normal）
    //
    // ⚠️ 不能写成 `level: { not: 'normal' }`：`(targetId, level, llr)` 索引里
    // level 是范围条件，SQLite 用不上它过滤，只能走 targetId 那一列扫全部
    // 14.4 万行再逐行判断 —— 实测 369ms。拆成三个等值查询各走满索引，
    // 合计约 7ms（实测 alarm 1ms / watch 2ms / prelim 4ms）。
    //
    // 同一个坑在 findSuspectsByName 里也记过（那边 344ms → 49ms）。
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;
    const selectFields = {
      id: true,
      nickname: true,
      suspectUserId: true,
      level: true,
      llr: true,
      specMatches: true,
      top1Count: true,
      jointCount: true,
      dropHits: true,
      kills: true,
      farKills: true,
      outOfZoneKills: true,
      suicideAfterTargets: true,
      logoutAfterTargets: true,
      deaths: true,
      matches: true,
      firstSeenAt: true,
      lastSeenAt: true,
    } as const;

    const fetchByLevel = (lv: string, take?: number) =>
      this.prisma.sniperSuspect.findMany({
        where: { targetId, level: lv },
        take,
        select: selectFields,
      }) as Promise<Array<Record<string, any>>>;

    let suspects: Array<Record<string, any>>;
    if (level === 'normal') {
      // normal 档在真实数据里有十几万人，加个上限防止接口被拖垮
      suspects = await fetchByLevel('normal', 2000);
    } else if (level && level !== 'all') {
      suspects = await fetchByLevel(level);
    } else {
      // 三类可疑档并行取，合起来 532 行
      const parts = await Promise.all(LEVELS.map((lv) => fetchByLevel(lv)));
      suspects = parts.flat();
    }

    if (!suspects.length) {
      this.setRangeCache(key, []);
      return [];
    }

    const ids = suspects.map((x) => x.id);

    // ② 只查这批人的 evidence（分批 IN，避免超长列表）
    const tsWhere: any = {};
    // 按请求时区换算（原写法是 UTC 边界）
    if (from) tsWhere.gte = this.time.dayBounds(from).start;
    if (to) tsWhere.lte = this.time.dayBounds(to).end;

    const ev: Array<Record<string, any>> = [];
    const CHUNK = 400;
    for (let k = 0; k < ids.length; k += CHUNK) {
      const part = (await this.prisma.sniperMatchEvidence.findMany({
        where: {
          suspectId: { in: ids.slice(k, k + CHUNK) },
          ...(from || to ? { playedAt: tsWhere } : {}),
        },
        select: {
          suspectId: true,
          playedAt: true,
          top1: true,
          joint: true,
          dropOverlap: true,
          kill: true,
          damage: true,
          // 范围内重算 LLR 需要每场的零假设基线
          p0Top1: true,
          dropBaseRate: true,
        },
      })) as Array<Record<string, any>>;
      ev.push(...part);
    }

    if (!ev.length) {
      this.setRangeCache(key, []);
      return [];
    }

    // ③ 聚合（现在只涉及几百人，不是十几万）
    const agg = new Map<
      number,
      {
        n: number;
        top1: number;
        joint: number;
        drop: number;
        kill: number;
        dmg: number;
        p0Sum: number;
        dropBaseSum: number;
        first: Date;
        last: Date;
      }
    >();
    for (const r of ev) {
      let a = agg.get(r.suspectId);
      if (!a) {
        agg.set(
          r.suspectId,
          (a = {
            n: 0,
            top1: 0,
            joint: 0,
            drop: 0,
            kill: 0,
            dmg: 0,
            p0Sum: 0,
            dropBaseSum: 0,
            first: r.playedAt,
            last: r.playedAt,
          }),
        );
      }
      a.n++;
      if (r.top1) a.top1++;
      if (r.joint) a.joint++;
      if (r.dropOverlap) a.drop++;
      if (r.kill) a.kill++;
      a.dmg += r.damage || 0;
      // 零假设基线按场累加，最后取均值（与 online.ts 的 muDrop 口径一致：
      // 用均值而不是逐场累加，避免个别冷门局的极低基线把 LLR 抬得过高）
      a.p0Sum += Number(r.p0Top1) || 0;
      a.dropBaseSum += Number(r.dropBaseRate) || 0;
      if (r.playedAt < a.first) a.first = r.playedAt;
      if (r.playedAt > a.last) a.last = r.playedAt;
    }

    // ④ 本段「被反杀」：证据表没有该字段，从 killEvent 按时间窗聚合
    //    （killerId = 目标本人，victimId = 嫌疑人，即「我在这段时间里杀了他几次」）
    const deathByUid = new Map<string, number>();
    const targets = await this.prisma.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    if (targets) {
      // 直接用上面已经查到的 suspects，不再重复查一遍 suspect 表
      const uids = suspects
        .filter((x) => agg.has(x.id))
        .map((x) => x.suspectUserId)
        .filter(Boolean);
      if (uids.length) {
        const killRows = await this.prisma.killEvent.groupBy({
          by: ['victimId'],
          where: {
            killerId: targets.userId,
            victimId: { in: uids },
            ...(from || to ? { timestamp: tsWhere } : {}),
          },
          _count: { _all: true },
        });
        for (const r of killRows) {
          if (r.victimId) deathByUid.set(r.victimId, r._count._all);
        }
      }
    }

    // ⑤ 组装：suspects 里已经有全部展示字段，不需要再查一次
    const out = suspects
      .filter((m) => agg.has(m.id))
      .map((m) => {
        const a = agg.get(m.id)!;
        // 本段证据度：用范围内的计数 + 范围内的基线均值，按 online.ts 的
        // postLlr 公式重算。**不乘时间衰减** —— 范围已经是用户指定的历史段，
        // 再按「距现在多久」衰减会让「三个月前那波」的排序失真。
        //
        // 口径说明：累计 llr = max(top1维, joint维) + drop维；
        // 这里只算 top1维 + drop维。joint 是 top1 的子集
        // （要求 top1 且伤害 >= 50），用 top1 计数不丢信息，
        // 而且 evidence 表没有存逐场的 p0Joint，无法精确重算 joint 维。
        const muTopRange = a.p0Sum / a.n;
        const muDropRange = a.dropBaseSum / a.n;
        const rangeLlr =
          postLlr(a.top1, a.n, muTopRange) +
          postLlr(a.drop, a.n, Math.max(muDropRange, 0.01));
        return {
          ...m,
          rangeMatches: a.n,
          rangeTop1: a.top1,
          rangeJoint: a.joint,
          rangeDrop: a.drop,
          rangeKills: a.kill,
          rangeDeaths: deathByUid.get(m.suspectUserId) || 0,
          rangeDamage: Math.round(a.dmg),
          rangeLlr: Math.round(rangeLlr * 10) / 10,
          rangeFirst: a.first,
          rangeLast: a.last,
        };
      });
    out.sort(
      (x: Record<string, any>, y: Record<string, any>) =>
        (y.llr || 0) - (x.llr || 0),
    );
    this.setRangeCache(key, out);
    return out;
  }

  /** 时间段查询的 60 秒缓存（status 与 board 会各请求一次） */
  private rangeCache = new Map<
    string,
    { at: number; rows: Array<Record<string, any>>; bytes: number }
  >();

  /**
   * 按场列表（`matchSummaries` + `matchSummaryCount`）的缓存。
   *
   * ## 为什么不复用 rangeCache
   *
   * rangeCache 存「时间段内的人」，这里存「每场的聚合摘要」。
   * key 空间和淘汰节奏都不一样 —— 混在一起会让一方的大对象把另一方顶掉。
   *
   * ## 容量是动态的
   *
   * 固定条数不好使：1 个 target 时开 48 条纯浪费，20 个 target 时 16 条天天被挤。
   * 所以按「能产生多少种查询组合」推算：
   *
   *     entries = BASE × target 数 × 范围组合数
   *
   * 范围组合数从「数据覆盖多少天」推 —— 天数越多，用户越可能切
   * 7 天 / 30 天 / 90 天 / 全部，组合就越多。
   *
   * 三层兜底：下限 MIN（别一上来就淘汰）、上限 HARD_MAX（target 爆炸时不吃光内存）、
   * 外加字节上限（单条可能很大，条数够了字节未必够）。
   */
  private readonly MATCH_CACHE_MIN = 8;
  private readonly MATCH_CACHE_HARD_MAX = 48;
  private readonly MATCH_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  private readonly MATCH_CACHE_TTL_MS = 60_000;


  /** 容量推算的输入（target 数 / 数据跨度天数），5 分钟刷新 */




  clearRangeCache(): number {
    const n = this.rangeCache.size;
    if (n > 0) {
      this.rangeCache.clear();
      this.logger.log(`[缓存] 重建前清空榜单缓存 ${n} 条`);
    }
    return n;
  }

  /**
   * 某 target 下 alarm 档的 suspectId 列表（1 分钟内缓存）。
   *
   * 用于把「JOIN suspects 过滤 level」改写成「先取 id 再 IN」——
   * Prisma 的 groupBy 不支持 JOIN。
   * 一次 matchBadges 会分批多次调用，缓存避免重复查。
   */

  // ══ 按场视图：全部委托给 SnipingMatchViewService ══════════
  //
  // 这 8 个方法只读 DB + 走 matchCache，与 detector 状态无关，
  // 已拆到 sniping-match-view.service.ts。这里保留同名转发，
  // 是为了 controller 层不用跟着改。

  async flaggedIds(
    targetId: number,
    levels: string[] = ['alarm', 'watch'],
  ): Promise<string[]> {
    return this.matchView.flaggedIds(targetId, levels);
  }

  async matchBadges(
    targetId: number,
    matchIds: string[],
  ): Promise<
    Record<
      string,
      {
        signals: number;
        top1Count: number;
        dropCount: number;
        killCount: number;
        alarmCount: number;
      }
    >
  > {
    return this.matchView.matchBadges(targetId, matchIds);
  }

  async matchSummaryCount(
    targetId: number,
    from?: string,
    to?: string,
  ): Promise<number> {
    return this.matchView.matchSummaryCount(targetId, from, to);
  }

  async matchSummaries(
    targetId: number,
    limit = 30,
    from?: string,
    to?: string,
    offset = 0,
  ): Promise<Array<Record<string, any>>> {
    return this.matchView.matchSummaries(targetId, limit, from, to, offset);
  }

  async matchDetail(
    targetId: number,
    matchId: string,
  ): Promise<Record<string, any> | null> {
    return this.matchView.matchDetail(targetId, matchId);
  }

  async dailyRatio(targetId: number): Promise<
    Array<{
      date: string;
      total: number;
      alarmMatches: number;
      watchMatches: number;
    }>
  > {
    return this.matchView.dailyRatio(targetId);
  }

  async analyzedMatchCount(targetId: number): Promise<number> {
    return this.matchView.analyzedMatchCount(targetId);
  }

  async killCounts(
    targetUserId: string,
  ): Promise<
    Map<string, { name: string; kills: number; lastAt: Date | null }>
  > {
    return this.matchView.killCounts(targetUserId);
  }

  memoryStats(): {
    rangeCacheEntries: number;
    rangeCacheMB: number;
    detectors: number;
    matchCacheEntries: number;
    matchCacheMB: number;
    matchCacheCap: number;
  } {
    let bytes = 0;
    for (const v of this.rangeCache.values()) bytes += v.bytes;
    // matchCache 已搬到 SnipingMatchViewService，这里问它要快照
    const mc = this.matchView.cacheStats();
    return {
      rangeCacheEntries: this.rangeCache.size,
      rangeCacheMB: Math.round((bytes / 1024 / 1024) * 10) / 10,
      detectors: this.detectors.size,
      matchCacheEntries: mc.entries,
      matchCacheMB: mc.mb,
      // 动态算出来的上限（同步近似值，避免 memoryStats 变成 async）
      matchCacheCap: mc.cap,
    };
  }

  private setRangeCache(key: string, rows: Array<Record<string, any>>): void {
    const size = estimateSize(rows);

    // 已经存在同 key 时先删，避免 size 重复计算
    this.rangeCache.delete(key);

    while (this.rangeCache.size > 0) {
      let total = size;
      for (const v of this.rangeCache.values()) total += v.bytes;
      const overCount = this.rangeCache.size >= this.RANGE_CACHE_MAX;
      const overBytes = total > this.RANGE_CACHE_MAX_BYTES;
      if (!overCount && !overBytes) break;

      // 淘汰最旧的一条
      let victim: string | null = null;
      let oldest = Infinity;
      for (const [k, v] of this.rangeCache) {
        if (v.at < oldest) {
          oldest = v.at;
          victim = k;
        }
      }
      if (!victim) break;
      this.rangeCache.delete(victim);
    }

    this.rangeCache.set(key, { at: Date.now(), rows, bytes: size });
  }

  /**
   * 范围内各档位的人数（一条 SQL，不搬 evidence）。
   *
   * status 只需要 4 个数字，原来却调 listInRange 把每个人的完整对象都算出来，
   * 90 天要 1.4 秒（聚合 13 万个对象）。这里直接让 SQLite 分组，
   * 实测 228ms，结果与旧实现一致（都是「范围内出现过的人」按累计档位分组）。
   */
  async rangeLevelCounts(
    targetId: number,
    from?: string,
    to?: string,
  ): Promise<Record<string, number>> {
    const out: Record<string, number> = {
      alarm: 0,
      watch: 0,
      prelim: 0,
      normal: 0,
    };
    // 按请求时区换算（原写法是 UTC 边界）
    const gte = from
      ? this.time.dayBounds(from).start
      : new Date('2000-01-01T00:00:00.000Z');
    const lte = to
      ? this.time.dayBounds(to).end
      : new Date('2099-12-31T23:59:59.999Z');
    // 原来是 `COUNT(DISTINCT e.suspectId) GROUP BY s.level`（evidence JOIN suspects）。
    //
    // Prisma 没有 count-distinct，但 `SniperSuspect` 上有 `evidence` 反向关系，
    // 所以可以换个方向数：**遍历 suspects，判断「是否有范围内的证据」**，
    // 这在 SQL 里等价于 `COUNT(DISTINCT suspectId) GROUP BY level`。
    //
    //   旧 raw       219ms
    //   拉行去重法   1637ms（拉 134,645 个 id，7.7×）
    //   本实现       542ms（relation filter，2.5×）  ← 选这个
    //
    // 四个档位并行查，各走 (targetId, level) + (suspectId, playedAt) 索引。
    // evidence.some 里**不需要再写 targetId** —— suspects 的 targetId 已经限定了
    // 范围，加上去只是多一个过滤条件（实测 642ms → 542ms）。
    const LEVELS = ['alarm', 'watch', 'prelim', 'normal'] as const;
    const counts = await Promise.all(
      LEVELS.map((lv) =>
        this.prisma.client.sniperSuspect.count({
          where: {
            targetId,
            level: lv,
            evidence: { some: { playedAt: { gte, lte } } },
          },
        }),
      ),
    );
    LEVELS.forEach((lv, i) => {
      out[lv] = counts[i];
    });
    return out;
  }

  private async queryByLevels<T>(
    targetId: number,
    orderBy: any[],
    take: number,
    extraWhere: Record<string, any> = {},
    select?: any,
  ): Promise<T[]> {
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;
    const parts = await Promise.all(
      LEVELS.map((lv) =>
        this.prisma.sniperSuspect.findMany({
          where: { targetId, level: lv, ...extraWhere },
          orderBy,
          take,
          ...(select ? { select } : {}),
        }),
      ),
    );
    return (parts as any[]).flat() as T[];
  }

  async board(
    targetId: number,
    opts: {
      level?: string;
      limit?: number;
      sort?: string;
      from?: string;
      to?: string;
    } = {},
  ) {
    // level === 'all' 表示「三类可疑档混在一起看」，**不含 normal**。
    //
    // 曾经为了修「数据量小时四个 tab 全 0」把它改成含 normal，
    // 结果全量数据下「全部」变成 13 万人（normal 13.2 万 + 可疑 528）——
    // 普通玩家是「没被判定为可疑」的人，列出来没有任何意义，
    // 反而把真正要看的 528 个人淹掉。空态问题应该用文案解决，不是塞数据。
    const lv = opts.level && opts.level !== 'all' ? opts.level : undefined;
    // ---- 指定时间段：列出这段时间露过面的人，档位仍用累计值 ----
    // 不重算分数：短窗口会把 Beta 先验拉满，老狙击者也会掉成 normal。
    if (opts.from || opts.to) {
      // 把档位直接传给 listInRange —— 它在查 evidence 之前就先按 level 筛人，
      // 只搬这几百人的证据。原来是不带档位查全部（15.5 万行）再在内存里 filter，
      // 90 天要 4.7 秒。
      const list0 = await this.listInRange(
        targetId,
        opts.from,
        opts.to,
        opts.level,
      );
      let list = list0;
      // 排序键：
      //   rangeLlr（默认，有范围时）— 本段证据度，用这段日期内的证据重算
      //   llr                      — 整体可疑度（累计值，不受范围影响）
      //   rangeMatches / rangeTop1 / rangeDrop — 本段各项计数
      //   recent                   — 本段最后一次出现
      //
      // 之前这里写死用 b.llr / b.specMatches（都是累计值），
      // 范围只决定「谁进列表」，不参与排序 —— 用户选了 7 天，
      // 排在前面的仍是靠历史数据堆起来的老人。
      const key = opts.sort || 'rangeLlr';
      list = list.sort((a, b) => {
        if (key === 'llr') return b.llr - a.llr || b.rangeLlr - a.rangeLlr;
        if (key === 'rangeMatches')
          return b.rangeMatches - a.rangeMatches || b.rangeLlr - a.rangeLlr;
        if (key === 'rangeTop1')
          return b.rangeTop1 - a.rangeTop1 || b.rangeLlr - a.rangeLlr;
        if (key === 'rangeDrop')
          return b.rangeDrop - a.rangeDrop || b.rangeLlr - a.rangeLlr;
        if (key === 'recent')
          return (
            +new Date(b.rangeLast || b.lastSeenAt) -
            +new Date(a.rangeLast || a.lastSeenAt)
          );
        // 默认：本段证据度
        return b.rangeLlr - a.rangeLlr || b.llr - a.llr;
      });
      return this.attachFormerNames(list.slice(0, opts.limit ?? 50));
    }

    const sortMap: Record<string, any[]> = {
      llr: [{ llr: 'desc' }, { specMatches: 'desc' }],
      matches: [{ specMatches: 'desc' }, { llr: 'desc' }],
      top1: [{ top1Count: 'desc' }, { llr: 'desc' }],
      drop: [{ dropHits: 'desc' }, { llr: 'desc' }],
      recent: [{ lastSeenAt: 'desc' }, { llr: 'desc' }],
    };
    const orderBy = sortMap[opts.sort || 'llr'] || sortMap.llr;
    const cap0 = opts.limit ?? 50;
    let rows: Array<Record<string, any>>;
    if (lv) {
      // 指定单档：等值条件，索引正常
      rows = (await this.prisma.sniperSuspect.findMany({
        where: { targetId, level: lv },
        orderBy,
        take: cap0,
      })) as Array<Record<string, any>>;
    } else {
      // 「全部」= 三类可疑档：分档查再合并（见 queryByLevels 的注释）
      rows = await this.queryByLevels<Record<string, any>>(
        targetId,
        orderBy,
        cap0,
      );
      rows.sort((a, b) => (b.llr || 0) - (a.llr || 0));
      if (rows.length > cap0) rows.length = cap0;
    }

    // 叠加「击杀硬规则」：被同一账号击杀 >=2 次 → 至少进 prelim 档。
    // 这类人可能因远距离狙杀而完全没有贴近证据（LLR≈0），必须单独捞出来。
    const target = await this.prisma.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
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
        ? [...kills.entries()]
            .filter(([id, k]) => k.kills >= 2 && !seen.has(id))
            .map(([id]) => id)
        : [];
      if (missing.length) {
        const extra = (await this.prisma.sniperSuspect.findMany({
          where: { targetId, suspectUserId: { in: missing } },
        })) as Array<Record<string, any>>;
        for (const r of extra) {
          const k = kills.get(r.suspectUserId)!;
          r.targetKills = k.kills;
          r.lastKilledAt = k.lastAt;
          // 只有「原本是 normal、被硬规则提升到 prelim」的人才该并入。
          //
          // 原来这里无条件 rows.push(r)，于是按 prelim 筛选时，alarm/watch
          // 档的人也被塞了进来 —— 实测 level=prelim 返回 139 条，前几条全是
          // level=alarm。档位筛选必须严格，否则列表和左侧计数对不上。
          if (r.level !== 'normal') continue;
          r.level = 'prelim';
          rows.push(r);
        }
      }

      // 仅「落点预警」档按击杀优先（该档本就是弱证据清单，硬事件更该先看）；
      // 预警/观察档必须保持 LLR 统计排序，不能被击杀数打乱。
      if (opts.level === 'prelim') {
        rows.sort(
          (a, b) =>
            (b.targetKills || 0) - (a.targetKills || 0) ||
            (b.llr || 0) - (a.llr || 0),
        );
      }

      // 硬规则并入的人可能让结果超出 limit（实测 limit=5 返回 139 条），
      // 接口承诺多少条就该返回多少条。
      const cap = opts.limit ?? 50;
      if (rows.length > cap) rows.length = cap;
    }
    return this.attachFormerNames(rows);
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
  /**
   * target 不存在时的诊断信息（给前端空态用）。
   *
   * 目的：区分「还没生成死亡笔记」和「有对局但分析没跑过」——
   * 后者是可以在管理端触发修复的，前者只能先走生成流程。
   */
  async diagnoseMissingTarget(nickname: string): Promise<{
    hasDeathNote: boolean;
    matchCount: number;
    isGenerated: boolean;
  }> {
    try {
      const user = await this.prisma.user.findFirst({
        where: { nickname: { equals: nickname } },
        select: { pubgId: true },
      });
      if (!user)
        return { hasDeathNote: false, matchCount: 0, isGenerated: false };

      const [gen, matchCount] = await Promise.all([
        this.prisma.deathNoteGeneration.findUnique({
          where: { userId: user.pubgId },
          select: { isGenerated: true },
        }),
        this.prisma.userMatch.count({ where: { userId: user.pubgId } }),
      ]);
      return {
        hasDeathNote: !!gen,
        isGenerated: !!gen?.isGenerated,
        matchCount,
      };
    } catch {
      return { hasDeathNote: false, matchCount: 0, isGenerated: false };
    }
  }

  async findTargetByNickname(nickname: string) {
    if (!nickname) return null;
    // 必须显式 select：stateBlob 有 20.9MB，全字段读一次要 170ms，
    // 而每个狙击接口都会先查 target —— 这是之前所有接口 ~180ms 底噪的根因。
    // 实测：全字段 190ms / 排除 stateBlob 11.8ms / 只 id 0.4ms。
    return this.prisma.sniperTarget.findFirst({
      where: { nickname: { equals: nickname } },
      select: {
        id: true,
        userId: true,
        nickname: true,
        lastIngestAt: true,
        processedMatches: true,
      },
    });
  }

  /** 各档位人数 */
  async levelCounts(targetId: number) {
    const rows = await this.prisma.sniperSuspect.groupBy({
      by: ['level'],
      where: { targetId },
      _count: { _all: true },
    });
    const out: Record<string, number> = {
      alarm: 0,
      watch: 0,
      prelim: 0,
      normal: 0,
    };
    for (const r of rows) out[r.level] = r._count._all;
    return out;
  }

  /** 找嫌疑人：优先按 suspectUserId，其次按昵称 */
  /** 批量补「曾用名」：一次 IN 查询，避免逐行 N+1 */
  private async attachFormerNames(
    rows: Array<Record<string, any>>,
  ): Promise<Array<Record<string, any>>> {
    const uids = [...new Set(rows.map((r) => r.suspectUserId).filter(Boolean))];
    if (!uids.length) return rows;
    const hs = await this.prisma.nicknameHistory.findMany({
      where: { pubgId: { in: uids } },
      select: { pubgId: true, nickname: true, lastSeenAt: true },
      orderBy: { lastSeenAt: 'asc' },
    });
    const byUid = new Map<string, string[]>();
    for (const h of hs) {
      const arr = byUid.get(h.pubgId) || [];
      arr.push(h.nickname);
      byUid.set(h.pubgId, arr);
    }
    for (const r of rows) {
      const all = byUid.get(r.suspectUserId) || [];
      r.formerNames = all.filter((n) => n !== r.nickname);
    }
    return rows;
  }

  async findSuspect(targetId: number, key: string) {
    const byId = await this.prisma.sniperSuspect.findUnique({
      where: { targetId_suspectUserId: { targetId, suspectUserId: key } },
    });
    if (byId) {
      const [withNames] = await this.attachFormerNames([{ ...byId }]);
      return withNames;
    }

    const byName = await this.prisma.sniperSuspect.findFirst({
      where: { targetId, nickname: key },
      orderBy: { llr: 'desc' },
    });
    if (byName) {
      const [withNames] = await this.attachFormerNames([{ ...byName }]);
      return withNames;
    }

    // 按旧名查：历史表 → pubgId → 当前 suspect。
    // 没有这一步，对方改名后你搜旧名就彻底失联了。
    const hist = await this.prisma.nicknameHistory.findFirst({
      where: { nickname: key },
      orderBy: { lastSeenAt: 'desc' },
      select: { pubgId: true },
    });
    if (!hist) return null;
    const row = await this.prisma.sniperSuspect.findUnique({
      where: {
        targetId_suspectUserId: { targetId, suspectUserId: hist.pubgId },
      },
    });
    if (!row) return null;
    const [withNames] = await this.attachFormerNames([{ ...row }]);
    return withNames;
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
