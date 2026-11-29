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
import { PrismaService } from '../../../prisma/prisma.service';
import { refreshCurrentNicknameOps } from '../../../user/nickname-history.util';
import { OnlineDetector } from './core/online';
import type { SuspectSnapshot } from './core/online';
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
import { computeMatchContacts, p0Top1 } from './core/online';
import type { MatchContact } from './core/online';
import type { SpecSig } from './core/coalive';

/**
 * 狙击域的**写入侧**：ingestMatch 及其依赖的 detector 生命周期。
 *
 * ## 为什么需要这个服务
 *
 * 原来 `SnipingService` 2518 行，写入（本服务）、读查询、按场视图
 * 三件事混在一起。拆开后：
 *
 * ```
 * SnipingIngestService  写入 + detector 状态（本文件）
 * SnipingQueryService   读：谁可疑
 * SnipingMatchViewService 读：这一场谁在盯我
 * SnipingService        facade + 运维
 * ```
 *
 * ## 唯一持有 detector 状态的地方
 *
 * `detectors` 里每个 OnlineDetector 都带着该 target 的完整算法状态
 * （几十万嫌疑人，解压后实测 238MB）。**这个 Map 只能有一份** ——
 * 其他服务要用 detector 的数据，只能通过本服务的方法，不能自己再建一个。
 *
 * ## 生命周期
 *
 * ```
 * ensureTarget      确保 target 行存在
 * detector(id)      取/建 detector（按 LRU 淘汰，上限 DETECTORS_MAX）
 * ingestMatch       一场比赛进状态 → 落库
 * persist           把状态写成 suspects / transitions / state
 * flushState        只刷 processed / lastIngestAt（不落全量状态）
 * releaseDetector   主动释放（任务结束时调，比等 10 分钟更及时）
 * ```
 */
/**
 * 检测器默认参数：p0/p1 是零假设/备择假设下的「关注概率」，
 * alpha/beta 是 SPRT 的两类错误率。
 */
const DEFAULT_CFG: SprtConfig = { p0: 0.15, p1: 0.5, alpha: 0.005, beta: 0.1 };

/** 「贴近」半径（米）。证据与 detector 必须用同一个值，否则两边口径不一致 */
/** 遥测事件提取出的信号（`extractMatchSignalsFromEvents` 的返回类型） */
type MatchSignals = Awaited<ReturnType<typeof extractMatchSignalsFromEvents>>;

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

@Injectable()
export class SnipingIngestService {
  private readonly logger = new Logger(SnipingIngestService.name);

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
  /**
   * 检测器实例上限。
   *
   * 每个 OnlineDetector 持有该 target 的完整算法状态（几十万嫌疑人），
   * 常驻几个是合理的，十几个就要考虑是不是在乱换 target 了。
   */
  private readonly DETECTORS_MAX = 8;

  private readonly detectors = new Map<number, OnlineDetector>();

  private readonly detectorAccess = new Map<number, number>();

  private batchMode = false;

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

  constructor(private readonly prisma: PrismaService) {}

  setBatchMode(v: boolean) {
    this.batchMode = v;
  }

  async flushState(targetId: number) {
    const det = this.detectors.get(targetId);
    if (!det) return;
    await this.prisma.sniperTarget.update({
      where: { id: targetId },
      data: { processedMatches: det.state.processed, lastIngestAt: new Date() },
    });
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

  async flushAllStates(): Promise<void> {
    for (const targetId of this.detectors.keys()) {
      await this.flushState(targetId).catch(() => undefined);
    }
  }

  /**
   * 主动触发一次 GC。
   *
   * ## 为什么必须靠启动参数
   *
   * 试过三种运行期「打开」的方式，**在 Node 24 上全部无效**：
   *
   * ```
   * v8.setFlagsFromString('--expose-gc')   // 运行期不再生效
   * vm.runInNewContext('gc')               // 新上下文里没有 gc
   * vm.runInThisContext('gc')              // 同样 ReferenceError
   * ```
   *
   * 只有启动时带 `--expose-gc`（见 package.json 的 `start:prod`），
   * `global.gc` 才是函数。没带就静默跳过 —— 功能不受影响，只是内存回收
   * 交给 V8 自己决定。
   *
   * 这个坑的代价：原来的实现**一次都没真正 GC 过**，日志却一直打印
   * 「已释放 detector 并 GC」，跑 1,400 场 RSS 涨到 1.1GB。
   */
  private tryGc() {
    try {
      const g = (global as { gc?: () => void }).gc;
      if (typeof g === 'function') g();
    } catch {
      /* 没带 --expose-gc 就跳过 */
    }
  }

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

  async resetTargetState(
    targetId: number,
    opts: { keepTransitions?: boolean } = {},
  ): Promise<void> {
    // 先移出内存，避免后续请求又用回旧状态
    this.detectors.delete(targetId);
    const removed: Record<string, number> = {};

    // 证据和嫌疑人是「分析结果」，一起清。
    const [ev, su] = await this.prisma.$transaction([
      this.prisma.sniperMatchEvidence.deleteMany({
        where: { suspect: { targetId } },
      }),
      this.prisma.sniperSuspect.deleteMany({ where: { targetId } }),
    ]);
    removed.evidence = ev.count;
    removed.suspects = su.count;

    // 档位变更历史默认也清（完全重建），但 keepTransitions 时保留。
    //
    // 它和「证据」性质不同：证据是算法输出，重算就能重建；而档位变更
    // 是**时间线**（「这个人什么时候从 normal 升到 watch」），
    // 重算一次就抹掉等于数据丢失。
    if (!opts.keepTransitions) {
      const tr = await this.prisma.sniperTransition.deleteMany({
        where: { targetId },
      });
      removed.transitions = tr.count;
    }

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

  /**
   * 单 target 入口（保持兼容）。
   *
   * 内部走 `ingestMatchMulti` —— 「一个 target」和「多个 target」是同一条
   * 代码路径，不会出现两条路径行为不一致。
   */
  async ingestMatch(params: {
    userId: string;
    nickname: string;
    matchId: string;
    telemetryEvents: unknown[];
    playedAt: number | null;
  }): Promise<IngestResult> {
    const out = await this.ingestMatchMulti({
      matchId: params.matchId,
      telemetryEvents: params.telemetryEvents,
      playedAt: params.playedAt,
      targets: [{ userId: params.userId, nickname: params.nickname }],
    });
    return (
      out.get(params.userId) ?? {
        processed: false,
        reason: 'target-absent',
        events: 0,
        transitions: [],
      }
    );
  }

  /**
   * 多个 target 共享一次遥测扫描。
   *
   * ## 为什么能共享
   *
   * `extractMatchSignals` 产出的 `MatchSignals` 里：
   *
   * ```
   * names / positions / landing / teams / damage*   全场共享，与 target 无关
   * attacks / vehicles                              Map<accountId, ...>，按人分组
   * ```
   *
   * 后两个虽然由 `interesting` 过滤，但过滤只是「省内存」——
   * 传所有 target 的并集，`attacks.get(targetId)` 拿到的仍然只有这个
   * target 自己的记录。
   *
   * 所以「3 个 target 共享一次」和「1 个 target 跑 3 次」结果完全一致，
   * 只是遥测少遍历 2 遍（30MB × 2）。
   */
  async ingestMatchMulti(params: {
    matchId: string;
    telemetryEvents: unknown[];
    playedAt: number | null;
    targets: Array<{ userId: string; nickname: string }>;
  }): Promise<Map<string, IngestResult>> {
    const out = new Map<string, IngestResult>();
    if (!params.targets.length) return out;

    const profiling = process.env.INGEST_PROFILE === '1';
    const t0 = Date.now();

    // ① 一次提取（interesting = 所有 target 的并集）
    const signals = await extractMatchSignalsFromEvents(
      params.matchId,
      params.telemetryEvents as never[],
      new Set(params.targets.map((t) => t.userId)),
    );

    if (profiling) {
      this.logger.log(
        `[ingest 计时] ${params.matchId.slice(0, 8)} extractSignals=${Date.now() - t0}ms` +
          `（${params.targets.length} 个 target 共享）`,
      );
    }

    // ② 每个 target 走各自的落库流程
    for (const t of params.targets) {
      out.set(t.userId, await this.applySignals(t, signals, params));
    }
    return out;
  }

  /**
   * 用已提取的 signals 跑一个 target 的落库流程。
   *
   * 从原来的 `ingestMatchInner` 拆出来的 —— 那时「提取 signals」和「落库」
   * 是一个方法，导致 N 个 target 要扫 N 遍遥测。
   */
  private async applySignals(
    target: { userId: string; nickname: string },
    signals: MatchSignals,
    params: { matchId: string; playedAt: number | null },
  ): Promise<IngestResult> {
    // 阶段标记：出错时能直接看出是哪个 await 炸的。
    // Prisma 的 raw query 参数错误只给 "Code: N/A / Message: N/A"。
    let step = 'ensureTarget';

    try {
      const t = await this.ensureTarget(target.userId, target.nickname);

      step = 'detector';
      const det = await this.detector(t.id);

      // 幂等：同一场对同一个 target 只处理一次
      step = 'isMatchIngested';
      if (await isMatchIngested(this.prisma, t.id, params.matchId)) {
        return {
          processed: false,
          reason: 'already-ingested',
          events: 0,
          transitions: [],
        };
      }

      // 这个 target 没参与本场（观战 / 掉线 / 数据缺失）
      if (!signals.names.has(target.userId)) {
        return {
          processed: false,
          reason: 'target-absent',
          events: 0,
          transitions: [],
        };
      }

      step = 'buildMatchContext';
      // 共同存活 + 接触 + 本场同场者：纯计算，不碰 DB
      const ctx = this.buildMatchContext(signals, { userId: target.userId });

      // 变更前的档位：只为本场涉及的人查，避免全量快照
      step = 'prevSuspects';
      const prev = await this.loadPrevSuspects(t.id, ctx.contactPids);

      step = `loadSuspectStates(${ctx.sameMatchPids.length})`;
      const loaded = await loadSuspectStates(
        this.prisma,
        t.id,
        ctx.sameMatchPids,
      );
      det.state.suspects = Object.fromEntries(loaded);

      step = 'det.ingest';
      const events = det.ingest(signals, params.playedAt, params.matchId, {
        spec: ctx.spec,
        contacts: ctx.contacts,
      });

      // 注意：即使没有产生 candidate/alarm 事件，这一场也已经计入状态，
      // 必须落盘——否则重启后该场会被重复处理（幂等性依赖 ingested 持久化）。
      step = `persist(suspects=${Object.keys(det.state.suspects).length})`;
      const transitions = await this.persist(
        t.id,
        det,
        ctx.contactPids,
        prev.prevLevel,
        prev.prevNickname,
        params.playedAt,
      );

      // 逐场证据（全量）：只记「贴近过」的人，字段足以离线复算
      step = 'persistEvidence';
      await this.persistEvidence(
        t.id,
        ctx.spec,
        ctx.contacts,
        params.matchId,
        params.playedAt,
      );

      // 状态行已由 persist 写回，这里标记本场已处理并释放本场对象
      step = 'markMatchIngested';
      await markMatchIngested(this.prisma, t.id, params.matchId);
      det.state.suspects = {};

      return { processed: true, events: events.length, transitions };
    } catch (e) {
      const err = e as Error;
      throw new Error(
        `applySignals[${step}] match=${params.matchId?.slice(0, 8)} target=${target.nickname} :: ${err?.message}`,
      );
    }
  }

  /**
   * 本场的「共同存活 + 接触」计算。
   *
   * O(P²) 的重计算，**每场只算一次**，同时喂给 detector 和证据生成
   * （原先两边各算一遍，白费约 100ms/场）。
   *
   * 纯计算、不碰 DB —— 可以单独测，理论上也能搬进 worker。
   */
  private buildMatchContext(
    signals: MatchSignals,
    params: { userId: string },
  ): {
    spec: Map<string, SpecSig>;
    contacts: Map<string, MatchContact>;
    contactPids: Set<string>;
    sameMatchPids: string[];
  } {
    const spec = computeCoAliveSpec(signals, params.userId, { nearM: NEAR_M });
    const contacts = computeMatchContacts(signals, params.userId);

    // 本场「贴近过」的嫌疑人 → 用于取证据与算档位变化
    const contactPids = new Set<string>();
    for (const [pid, v] of spec)
      if (pid !== params.userId && v.targetSec > 0) contactPids.add(pid);
    // 远距离击杀/伤害者也必须落库：他们可能从未贴近（targetSec=0），
    // 只从 spec 取会导致 suspects 表不更新、档位永远停在 normal
    // （Light_Jett 119m 案例）。
    for (const [pid, c] of contacts) {
      if (pid === params.userId) continue;
      if (c.killedTarget || c.damageToTarget > 0) contactPids.add(pid);
    }

    // 只把本场同场者装进检测器。ingest 内部对他们做 matches++ / 各类计数累积，
    // 涉及的永远是这批人（时段切换已改为惰性判断，不再全量遍历）。
    const sameMatchPids = [...signals.names.keys()].filter(
      (p) => p !== params.userId,
    );

    return { spec, contacts, contactPids, sameMatchPids };
  }

  /**
   * 本场涉及的人在**上一场结束时**的档位与昵称。
   *
   * 只查 `contactPids`（本场接触过的几十上百人），不做全量快照 ——
   * 全量是 O(总嫌疑人数) 的每场开销。
   */
  private async loadPrevSuspects(
    targetId: number,
    contactPids: Set<string>,
  ): Promise<{
    prevLevel: Map<string, string>;
    prevNickname: Map<string, string>;
  }> {
    const pids = [...contactPids];
    const prev = pids.length
      ? await this.prisma.sniperSuspect.findMany({
          where: { targetId, suspectUserId: { in: pids } },
          select: { suspectUserId: true, level: true, nickname: true },
        })
      : [];

    return {
      prevLevel: new Map(prev.map((r) => [r.suspectUserId, r.level])),
      // 旧昵称：undefined 表示首次接触（要落一条历史），有值且不同表示改名
      prevNickname: new Map(prev.map((r) => [r.suspectUserId, r.nickname])),
    };
  }

  /**
   * 把 detector 状态落库。
   *
   * 拆成「构建批次」+「执行事务」两半：
   *
   * ```
   * buildPersistBatch  纯组装（含几次只读查询：昵称历史）
   * 本方法             一次 $transaction + 首末时间修正
   * ```
   *
   * ⚠️ **整个批次必须同一个事务**。SQLite 单写者，拆成多个写事务会立刻
   * 开始报 `database is locked`（实测：parseAndSaveKillEvents 的大事务
   * 并发时必现）。进同一事务还能保证「状态行与 suspects/证据原子提交」，
   * 不会出现「状态认为算过了、证据却没写」。
   */
  private async persist(
    targetId: number,
    det: OnlineDetector,
    contactPids: Set<string>,
    prevLevel: Map<string, string>,
    prevNickname: Map<string, string>,
    playedAt: number | null,
  ): Promise<IngestResult['transitions']> {
    // ⚠️ 必须用**交互式事务**（`$transaction(async (tx) => ...)`），
    // 不能传数组（`$transaction([...])`）。
    //
    // 原因（Prisma issue #30487，7.4.0 引入的 query plan cache）：
    // 数组式事务会把「batch 里 query 的数量」算进 **cache key**。
    // 我们每场的 batch 长度 = 本场 suspect 数 + 昵称变更数 + 档位变更数，
    // 每场都不同 → 每次新增一个 plan 缓存条目，**且永不复用、永不释放**。
    //
    // 实测代价：跑 2,573 场后 heap 里堆了
    //   · 20,249 个 `INSERT INTO sniper_suspects` 字符串
    //   · 55,962 个 templateSql
    //   · 290 个 52MB 的 `{"batch":[...]}` 参数包
    // 合计 1.7MB/场，跑满 3,760 场会把 5.9GB 的机器撑爆。
    //
    // 交互式事务里每条都是**单条 upsert/update/create**，shape 恒定 → 缓存命中。
    let built!: Awaited<ReturnType<typeof this.buildPersistBatch>>;
    await this.prisma.$transaction(async (tx) => {
      built = await this.buildPersistBatch(
        tx,
        targetId,
        det,
        contactPids,
        prevLevel,
        prevNickname,
        playedAt,
      );
      // 逐个 await：每条的 SQL 形态固定
      for (const op of built.batch) await op;
    });

    // 首末时间取「最早/最晚」，不能简单用当前场覆盖（对局可能乱序到达）
    await this.saveSeenAround(targetId, built.touched, built.seen);

    return built.transitions;
  }

  /**
   * 组装持久化批次（不执行）。
   *
   * 里面包含四类写入：嫌疑人榜单 / 昵称历史 / 档位变更 / 状态与统计。
   * 全部返回给 `persist` 一次性提交。
   */
  private async buildPersistBatch(
    tx: any,
    targetId: number,
    det: OnlineDetector,
    contactPids: Set<string>,
    prevLevel: Map<string, string>,
    prevNickname: Map<string, string>,
    playedAt: number | null,
  ): Promise<{
    touched: SuspectSnapshot[];
    seen: Date;
    batch: any[];
    transitions: IngestResult['transitions'];
  }> {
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
      return tx.sniperSuspect.upsert({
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
      const prevNick = await tx.nicknameHistory.findUnique({
        where: {
          pubgId_nickname: { pubgId: s.userId, nickname: s.nickname },
        },
        select: { id: true, firstSeenAt: true, lastSeenAt: true },
      });
      if (!prevNick) {
        nicknameOps.push(
          tx.nicknameHistory.create({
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
            tx.nicknameHistory.update({
              where: { id: prevNick.id },
              data: { firstSeenAt: first, lastSeenAt: last },
            }),
          );
        }
      }
      // 按时间重算该 id 的当前昵称（两条 SQL，进同一个事务）
      nicknameOps.push(...(await refreshCurrentNicknameOps(tx, s.userId)));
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
        tx.sniperTransition.create({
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
      tx.sniperTarget.update({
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
      tx,
      targetId,
      Object.values(det.state.suspects),
    );
    const statsOp = buildSaveDetectorStatsOp(tx, targetId, {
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

    return { touched, seen, batch, transitions };
  }

  /**
   * 首末时间：只往前/往后推，不会被重放的老比赛改回去。
   *
   * 放在事务外是刻意的 —— 这两条 updateMany 是幂等收敛的，
   * 失败一次下次还会补上，不值得为它占住事务。
   */
  private async saveSeenAround(
    targetId: number,
    touched: SuspectSnapshot[],
    seen: Date,
  ): Promise<void> {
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
  }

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
    type EvidenceRow = Parameters<
      SnipingIngestService['recordEvidence']
    >[1][number];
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

  /**
   * 清理超过 10 分钟没访问的 detector（`sweepCaches` 调用）。
   *
   * 阈值 10 分钟：增量任务本身可能跑 4~5 分钟，太短会中途重载状态。
   * 返回释放的条数，调用方据此决定是否触发 GC。
   */
  sweepDetectors(): number {
    const now = Date.now();
    let freed = 0;
    for (const [id, ts] of this.detectorAccess) {
      if (now - ts > 600_000) {
        this.detectors.delete(id);
        this.detectorAccess.delete(id);
        freed++;
      }
    }
    if (freed > 0) this.tryGc();
    return freed;
  }

  /** detector 实例数（memoryStats 用） */
  detectorCount(): number {
    return this.detectors.size;
  }
}
