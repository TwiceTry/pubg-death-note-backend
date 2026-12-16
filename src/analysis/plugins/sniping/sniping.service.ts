import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { P0_MODEL_VERSION } from './core/p0';
import { TimeUtil } from '../../../common/time.util';
import { SnipingMatchViewService } from './sniping-match-view.service';
import { SnipingQueryService } from './sniping-query.service';
import { SnipingIngestService } from './sniping-ingest.service';
import type { IngestResult } from './sniping-ingest.service';

/** 默认 SPRT 配置（与 research 侧一致） */
/** 贴近半径（米）。预计算的 spec 必须与检测器配置一致，所以提取成常量 */

/**
 * 狙击行为检测服务。
 *
 * 算法在 `src/sniping/core/`（由 research/sniping 裁剪而来：只保留产品需要的 8 个文件，
 * 实验工具 analyzer/timeshift/replication/runs/detector/dataset/halflife/specificity/
 * attention/cli 不进入产品代码）。
 *
 * 本服务负责编排与持久化：
 *  - 目标 = 生成过死亡笔记的玩家（SniperTarget）
 *  - 算法状态按行存在 `sniper_suspect_state`（旧版 gzip stateBlob 文件已废弃）
 *  - 每次 ingest 后写榜单（SniperSuspect）、逐场证据（SniperMatchEvidence）、档位变更（SniperTransition）
 */
@Injectable()
export class SnipingService {
  private readonly logger = new Logger(SnipingService.name);
  /**
   * 批量模式：回填时状态每场都 gzip+落盘会随状态增长急剧变慢（实测 2.5→0.7 场/秒）。
   * 开启后跳过每场落盘，由调用方定期 flushState()。崩溃最多丢一个批次的进度（可重跑）。
   */

  /**
   * 手工刷新进度计数。
   *
   * 状态行（sniper_suspect_state）已经按场写完了，这里只需要同步
   * processed / lastIngestAt —— 保留方法是因为调用方（重建、增量）会定期调它
   * 来刷新界面上的进度。
   */

  /** 原子写：先写 .tmp 再 rename，避免中途崩溃留下半截状态文件 */

  /**
   * 批量模式下把所有脏状态一次性落盘。
   *
   * 为什么需要：单场 ingest 结束时写一次状态文件 = 22MB 写入 + gzip 238MB JSON。
   * 同步 3796 场就是 83GB 磁盘 IO，实测把一次本地同步拖到 2 小时 44 分。
   * 批量模式下只在每 N 场和结束时各落一次。
   */

  constructor(
    private readonly prisma: PrismaService,
    private readonly time: TimeUtil,
    private readonly matchView: SnipingMatchViewService,
    private readonly query: SnipingQueryService,
    private readonly ingest: SnipingIngestService,
  ) {
    // 零假设表版本：排障/对比实验时能一眼看出跑的是哪一版（NOTES §61）
    this.logger.log(`[狙击] 零假设表 ${P0_MODEL_VERSION}`);

    // 每 60s 清理一次空闲缓存。为什么必须做：
    // 增量任务跑完 27 场后 RSS 从 158MB 涨到 1281MB，其中 249MB 是检测器持有的
    // 算法状态（解压后 238MB JSON），另 870MB 是 V8 已回收但未归还 OS 的堆。
    // 两者都不会自动释放，必须主动清理并触发 GC。
    const timer = setInterval(() => this.sweepCaches(), 60000);
    if (typeof (timer as any).unref === 'function') (timer as any).unref();
  }

  /** targetId -> 最后一次被 ingest 访问的时间戳，用于判断缓存是否闲置 */

  /**
   * 清理空闲缓存并尝试把堆归还给操作系统。
   *
   * 阈值选择：检测器 10 分钟——增量任务本身可能跑 4~5 分钟，太短会中途重载；
   * 查询缓存 2 分钟——榜单结果本就按 60s TTL 失效，多留一分钟给连点。
   */
  private sweepCaches() {
    // 三个缓存各归各的服务管：rangeCache → Query，detectors → Ingest，
    // matchCache/alarmCache → MatchView（原来漏了后者，过期项永远不删）
    this.query.sweep();
    this.ingest.sweepDetectors();
    this.matchView.sweepExpired();
  }

  /** 主动触发一次 V8 全量 GC（Node 默认不会把空闲页还给 OS） */

  /** 立即释放某个目标的检测器缓存（任务结束时调用，比等 10 分钟更及时） */

  // ---------------- 目标 ----------------

  /** 取得或创建目标（生成死亡笔记时调用） */
  /**
   * 彻底清空某个目标的全部分析结果（重建前调用）。
   *
   * 为什么要连算法状态一起删：状态里记着 processed 集合，
   * 不清掉的话重建时每一场都会被 already-ingested 挡住，
   * 新信号（圈外击杀 / 死后登出 / 死后自杀）根本算不出来。
   */

  /** 重建前把所有目标清理一遍，返回清掉的条数 */

  // ---------------- 核心：吃一场对局 ----------------

  /**
   * 用一场对局**已在内存中的遥测事件**更新目标的嫌疑状态并落库。
   *
   * 相比从文件重新解析（约 650ms/场），走内存事件只要约 50ms：
   * 上游 pubg 流程在 saveMatchData 时已经把事件解析好了。
   */

  // ---------------- 落库 ----------------

  /** 从 MatchSignals 抽取本场证据并落库 */

  /**
   * 写入一场对局的逐场证据（由 ingestMatch 内部调用）。
   * 需要 signals 里的距离/伤害等原始量，故与 ingest 分开，避免主流程变重。
   */

  // ---------------- 读 ----------------

  /**
   * 榜单。默认按证据强度（LLR）降序；支持切换排序维度。
   * 前端"狙击分析"页的第一屏就是这张榜。
   */
  /**
   * 按昵称查该目标下的嫌疑人（用于「对手查询」页跳转到某个人的分析）。
   * 用 contains 模糊匹配，因为用户可能只记得一部分。
   */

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

  /** 时间段查询的 60 秒缓存（status 与 board 会各请求一次） */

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

  // ══ 读侧查询：委托给 SnipingQueryService ══════════════════
  //
  // 榜单 / 嫌疑人下钻 / 证据 / 档位统计，与 detector 状态无关。
  // 保留同名转发，controller 层无需改动。

  async findSuspectsByName(targetId: number, name: string) {
    return this.query.findSuspectsByName(targetId, name);
  }

  /** 每场证据摘要 —— 转发到 query，供插件自己的 summarize() 用 */
  async evidenceStatsByMatch(targetId: number, matchIds: string[]) {
    return this.query.evidenceStatsByMatch(targetId, matchIds);
  }

  async listInRange(
    targetId: number,
    from?: string,
    to?: string,
    level?: string,
  ): Promise<Array<Record<string, any>>> {
    return this.query.listInRange(targetId, from, to, level);
  }

  clearRangeCache(): number {
    return this.query.clearRangeCache();
  }

  async rangeLevelCounts(
    targetId: number,
    from?: string,
    to?: string,
  ): Promise<Record<string, number>> {
    return this.query.rangeLevelCounts(targetId, from, to);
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
    return this.query.board(targetId, opts);
  }

  async transitions(targetId: number, days = 7) {
    return this.query.transitions(targetId, days);
  }

  async levelCounts(targetId: number) {
    return this.query.levelCounts(targetId);
  }

  async findSuspect(targetId: number, key: string) {
    return this.query.findSuspect(targetId, key);
  }

  async evidence(targetId: number, suspectUserId: string, limit = 200) {
    return this.query.evidence(targetId, suspectUserId, limit);
  }

  // ══ 写入侧：委托给 SnipingIngestService ══════════════════
  //
  // detector 状态只能有一份（238MB），所以由 Ingest 独占持有。
  // 这里保留同名转发，analyzer / 批量任务不用改。

  setBatchMode(v: boolean) {
    return this.ingest.setBatchMode(v);
  }

  async flushAllStates(): Promise<void> {
    return this.ingest.flushAllStates();
  }

  /**
   * 释放内存里的 detector 实例（不传参=全部），并强制一次 GC。
   *
   * 安全：detector 本身**无状态** —— suspect 明细逐场写进 `sniper_suspects` 表，
   * 内存里只留 `processed / sessionId` 这几个计数。所以清掉不影响正确性，
   * 下次 `detector()` 会重新建一个空的。
   *
   * 用途：长跑任务里每隔一批释放一次，避免 V8 堆只涨不落。
   */
  releaseDetector(targetId?: number): void {
    this.ingest.releaseDetector(targetId);
  }

  /**
   * 释放本服务持有的**全部**内存缓存：detector + rangeCache + matchView 缓存。
   *
   * `releaseResources()`（分析管线调用）走这里 —— 原来只清前两个，
   * `matchCache`（最多 32MB）和 `alarmCache` 留着。只丢引用，**不触发 GC**：
   * GC 的唯一责任方是批量任务边界（见 pipeline / batch hook）。
   */
  releaseCaches(): void {
    this.ingest.releaseDetector();
    this.query.clearRangeCache();
    this.matchView.clearCaches();
  }

  /** 重置单个 target 的分析结果（keepTransitions 时保留档位变更历史） */
  async resetTargetState(
    targetId: number,
    opts: { keepTransitions?: boolean } = {},
  ): Promise<void> {
    // 内存缓存也要一起清：重置后 alarmCache 里若还留着旧 ids，
    // 下次 `alarmIdsOf` 会返回旧值（正确性问题，不只是内存）
    this.matchView.clearTargetCaches(targetId);
    return this.ingest.resetTargetState(targetId, opts);
  }

  async resetAllTargets(): Promise<{
    targets: number;
    evidence: number;
    suspects: number;
  }> {
    this.matchView.clearCaches();
    return this.ingest.resetAllTargets();
  }

  async ensureTarget(userId: string, nickname: string) {
    return this.ingest.ensureTarget(userId, nickname);
  }

  async ingestMatch(params: {
    userId: string;
    nickname: string;
    matchId: string;
    telemetryEvents: unknown[];
    playedAt: number | null;
    matchType?: string;
  }): Promise<IngestResult> {
    return this.ingest.ingestMatch(params);
  }

  /**
   * 多个玩家共享一次遥测扫描（`analyze` 走这条）。
   *
   * 单 target 走 `ingestMatch`，内部同样是这条路 —— 只有一次遍历。
   */
  async ingestMatchMulti(params: {
    matchId: string;
    telemetryEvents: unknown[];
    playedAt: number | null;
    targets: Array<{ userId: string; nickname: string }>;
    matchType?: string;
  }): Promise<Map<string, IngestResult>> {
    return this.ingest.ingestMatchMulti(params);
  }

  memoryStats(): {
    rangeCacheEntries: number;
    rangeCacheMB: number;
    rangeCacheCap: number;
    rangeCacheIdleMs: number;
    detectors: number;
    detectorsCap: number;
    detectorIdleMs: number;
    matchCacheEntries: number;
    matchCacheMB: number;
    matchCacheCap: number;
    alarmCacheEntries: number;
    alarmCacheMB: number;
  } {
    // matchCache / rangeCache / alarmCache 都已搬到独立服务，这里问它们要快照
    const mc = this.matchView.cacheStats();
    const rc = this.query.cacheStats();
    const ac = this.matchView.alarmCacheStats();
    return {
      rangeCacheEntries: rc.entries,
      rangeCacheMB: rc.mb,
      rangeCacheCap: rc.cap,
      rangeCacheIdleMs: rc.idleMs,
      detectorIdleMs: this.ingest.detectorIdleTimeoutMs(),
      detectors: this.ingest.detectorCount(),
      detectorsCap: this.ingest.detectorCap(),
      matchCacheEntries: mc.entries,
      matchCacheMB: mc.mb,
      // 动态算出来的上限（同步近似值，避免 memoryStats 变成 async）
      matchCacheCap: mc.cap,
      alarmCacheEntries: ac.entries,
      alarmCacheMB: ac.mb,
    };
  }

  /**
   * 范围内各档位的人数（一条 SQL，不搬 evidence）。
   *
   * status 只需要 4 个数字，原来却调 listInRange 把每个人的完整对象都算出来，
   * 90 天要 1.4 秒（聚合 13 万个对象）。这里直接让 SQLite 分组，
   * 实测 228ms，结果与旧实现一致（都是「范围内出现过的人」按累计档位分组）。
   */

  /** 档位变更流 */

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
      const user = await this.prisma.client.user.findFirst({
        where: { nickname: { equals: nickname } },
        select: { pubgId: true },
      });
      if (!user)
        return { hasDeathNote: false, matchCount: 0, isGenerated: false };

      const [gen, matchCount] = await Promise.all([
        this.prisma.client.deathNoteGeneration.findUnique({
          where: { userId: user.pubgId },
          select: { isGenerated: true },
        }),
        this.prisma.client.userMatch.count({ where: { userId: user.pubgId } }),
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
    return this.prisma.client.sniperTarget.findFirst({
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

  /** 找嫌疑人：优先按 suspectUserId，其次按昵称 */
  /** 批量补「曾用名」：一次 IN 查询，避免逐行 N+1 */

  /** 某个嫌疑人的逐场证据 */
}
