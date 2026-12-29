import { Injectable } from '@nestjs/common';
import { createReadStream } from 'fs';
import { createGunzip, createZstdDecompress } from 'zlib';
import type { Readable } from 'stream';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { TaskService } from '../task/task.service';
import { ExecutableTask, getCurrentTaskContext } from '../task/task.decorator';
import { MatchPathService } from './match-path.service';
import { ReplayService } from '../replay/replay.service';
import { ReplayPathService } from '../replay/replay-path.service';
import { UNSUPPORTED_REPLAY_MATCH_TYPES } from './match-exclusion.util';

/** 回放抓取是纯网络等待（Bridge 单场约 1.1s），固定 2 并发已足够且不压垮非官方接口 */
const BACKFILL_CONCURRENCY = 2;
const BACKFILL_GAP_MS = 150;
/** 单场估算（含 2 并发摊薄前）：约 1.1s */
const ESTIMATED_SECONDS_PER_MATCH = 1.1;
/** 从遥测解压流里找 canonical matchId，最多扫描这么多字符（正常首条事件就有） */
const CANONICAL_SCAN_LIMIT = 4_000_000;

export interface ReplayBackfillOptions {
  /** 重试之前被标记 unavailable 的场次（默认跳过） */
  retryUnavailable?: boolean;
  /** 只处理前 N 场（按比赛时间倒序；用于试跑/限量） */
  limit?: number;
}

export interface ReplayBackfillActiveTask {
  id: string;
  status: string;
  progress: number;
  phase?: string;
  done?: number;
  total?: number;
  createdAt?: string;
}

export interface ReplayBackfillPreview {
  total: number;
  ok: number;
  unavailable: number;
  failed: number;
  unknown: number;
  excluded: number;
  /** 本次待处理场次（缺失 / error，以及开启了 retryUnavailable 时的 unavailable） */
  pending: number;
  /** 待处理里 PUBG Bridge 不提供回放的非 BR 模式场次（会直接标记 unavailable，不请求网络） */
  unsupported: number;
  /** 粗略预计耗时（秒，2 并发） */
  estimatedSeconds: number;
  /** 当前正在跑/排队的补充任务（没有为 null） */
  activeTask: ReplayBackfillActiveTask | null;
}

export interface ReplayBackfillResult {
  success: boolean;
  message: string;
  total: number;
  ok: number;
  skipped: number;
  unavailable: number;
  failed: number;
  elapsedMs: number;
}

interface MatchRow {
  id: string;
  playedAt: Date;
  matchType: string | null;
  dataStatus: string | null;
  telemetryStatus: string | null;
  replayStatus: string | null;
  replayCanonicalId: string | null;
  excluded: boolean;
  excludeReason: string | null;
}

interface Candidate extends MatchRow {
  dateStr: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 从遥测文件（.json.zst / .json.gz / .json）流式取 canonical matchId。
 *
 * 只需要第一条 `LogMatchDefinition` 事件里的 `MatchId`；流式解压到匹配即销毁，
 * 不解压/解析整份 20~30MB 遥测，也不占内存。
 */
function extractCanonicalIdFromTelemetryFile(
  filePath: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    let fileStream: ReturnType<typeof createReadStream>;
    try {
      fileStream = createReadStream(filePath);
    } catch {
      resolve(null);
      return;
    }
    let source: Readable = fileStream;
    if (filePath.endsWith('.zst')) {
      source = fileStream.pipe(createZstdDecompress());
    } else if (filePath.endsWith('.gz')) {
      source = fileStream.pipe(createGunzip());
    }

    let text = '';
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      try {
        fileStream.destroy();
      } catch {
        /* ignore */
      }
      if (source !== fileStream) {
        try {
          source.destroy();
        } catch {
          /* ignore */
        }
      }
      resolve(value);
    };

    source.on('data', (chunk: Buffer | string) => {
      text += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const m = text.match(/"MatchId"\s*:\s*"(match\.[^"]+)"/);
      if (m) {
        finish(m[1]);
        return;
      }
      if (text.length > CANONICAL_SCAN_LIMIT) finish(null);
    });
    source.on('end', () => finish(null));
    source.on('error', () => finish(null));
    fileStream.on('error', () => finish(null));
  });
}

/**
 * 历史对局补充 2D 回放（PUBG Bridge web-replay）。
 *
 * 老版本部署的对局没有 2D 回放文件与 `matches.replay_*` 状态；本服务扫描这些场次：
 *   matches.replay_status 为空 / error（或 ok 但文件丢失）
 *     → 从本地遥测流式取 canonical matchId
 *     → ReplayService.ensureReplay() 调 Bridge 并落盘 replay-data/{UTC 日期}/{uuid}.json.zst
 *     → 回写 replay_* 列 & 默认剔除标记
 *
 * 特点：
 *   · 不消耗 PUBG API Key（Bridge 是非官方公开接口）；不重抓对局/遥测/分析；
 *   · 幂等可续跑：已完成（status=ok 且文件在）跳过；失败的场次下次点会重试；
 *   · 任务化：进度/取消走 TaskService；固定 2 并发，已成功场次不会因取消丢失。
 */
@Injectable()
export class ReplayBackfillService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paths: MatchPathService,
    private readonly replayPaths: ReplayPathService,
    private readonly replays: ReplayService,
    // @ExecutableTask 运行时要求类上有 taskService（用于取消/进度）
    private readonly taskService: TaskService,
    private readonly logger: DualOutputLoggerService,
    private readonly time: TimeUtil,
  ) {}

  /** 当前正在跑/排队的补充任务（用于防重复触发 & 页面恢复进度） */
  async getActiveTask(): Promise<ReplayBackfillActiveTask | null> {
    const t = await this.prisma.client.task.findFirst({
      where: {
        type: 'replay_backfill',
        status: { in: ['pending', 'running', 'paused'] },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        status: true,
        progress: true,
        createdAt: true,
      },
    });
    if (!t) return null;
    const detail = this.taskService.getProgressDetail(t.id);
    return {
      id: t.id,
      status: t.status,
      progress: t.progress,
      ...(detail
        ? { phase: detail.phase, done: detail.done, total: detail.total }
        : {}),
      createdAt:
        t.createdAt instanceof Date
          ? t.createdAt.toISOString()
          : String(t.createdAt),
    };
  }

  /** 管理端预览：多少场已补齐 / 还需要补 / 是否已有任务在跑 */
  async preview(
    opts: ReplayBackfillOptions = {},
  ): Promise<ReplayBackfillPreview> {
    const { rows, candidates } = await this.scan(opts);
    let ok = 0;
    let unavailable = 0;
    let failed = 0;
    let unknown = 0;
    let excluded = 0;
    for (const r of rows) {
      if (r.excluded) excluded++;
      if (r.replayStatus === 'ok') ok++;
      else if (r.replayStatus === 'unavailable') unavailable++;
      else if (r.replayStatus === 'error' || r.replayStatus === 'missing')
        failed++;
      else unknown++;
    }
    const unsupported = candidates.filter(
      (c) => !!c.matchType && UNSUPPORTED_REPLAY_MATCH_TYPES.has(c.matchType),
    ).length;
    const networkCandidates = Math.max(0, candidates.length - unsupported);
    const estimatedSeconds =
      networkCandidates > 0
        ? Math.max(
            1,
            Math.ceil(
              (networkCandidates * ESTIMATED_SECONDS_PER_MATCH) /
                BACKFILL_CONCURRENCY,
            ),
          )
        : 0;
    return {
      total: rows.length,
      ok,
      unavailable,
      failed,
      unknown,
      excluded,
      pending: candidates.length,
      unsupported,
      estimatedSeconds,
      activeTask: await this.getActiveTask(),
    };
  }

  /**
   * 创建并后台执行「补充 2D 回放」任务。
   *
   * 与其它 @ExecutableTask(async:true) 方法一样：装饰器立即返回 `{ taskId }`，
   * 实际执行在后台跑，进度/取消由装饰器与 TaskService 管理。
   */
  @ExecutableTask({
    type: 'replay_backfill',
    async: true,
    buildResult: (result) => {
      const r = result as ReplayBackfillResult;
      // 任务本身完成（部分场次失败不影响整任务状态：失败数在 params/文案里体现；
      // 若 success=false，TaskService 会把整条任务标 failed 并只显示 error 文本）
      return {
        ...r,
        success: true,
        message: r.message,
        code: 'replay.backfill.done',
        params: {
          total: r.total,
          ok: r.ok,
          skipped: r.skipped,
          unavailable: r.unavailable,
          failed: r.failed,
        },
      };
    },
  })
  async runBackfill(
    opts: ReplayBackfillOptions = {},
  ): Promise<ReplayBackfillResult> {
    const ctx = getCurrentTaskContext();
    const taskId = ctx?.taskId;
    const startedAt = Date.now();

    const retryUnavailable = opts.retryUnavailable === true;
    const limit =
      typeof opts.limit === 'number' &&
      Number.isFinite(opts.limit) &&
      opts.limit > 0
        ? Math.min(Math.floor(opts.limit), 100_000)
        : undefined;

    const { candidates } = await this.scan({
      retryUnavailable,
      limit,
    });
    const total = candidates.length;

    if (taskId) {
      await this.prisma.client.task
        .update({
          where: { id: taskId },
          data: {
            params: JSON.stringify({
              retryUnavailable,
              limit: limit ?? null,
              total,
            }),
          },
        })
        .catch(() => undefined);
    }

    if (!total) {
      await ctx?.updateProgress(100, {
        phase: '补充 2D 回放',
        done: 0,
        total: 0,
      });
      const message = '没有需要补充的 2D 回放';
      this.logger.log(`[replay-backfill] ${message}`);
      return {
        success: true,
        message,
        total: 0,
        ok: 0,
        skipped: 0,
        unavailable: 0,
        failed: 0,
        elapsedMs: Date.now() - startedAt,
      };
    }

    await ctx?.updateProgress(0, {
      phase: '补充 2D 回放',
      done: 0,
      total,
    });

    let ok = 0;
    let skipped = 0;
    let unavailable = 0;
    let failed = 0;
    let settled = 0;
    let nextIndex = 0;

    const reportProgress = async () => {
      const pct = Math.min(100, Math.round((settled / total) * 100));
      await ctx?.updateProgress(pct, {
        phase: '补充 2D 回放',
        done: settled,
        total,
      });
    };

    const worker = async (): Promise<void> => {
      while (true) {
        // 取消检查：抛 AbortError → executeTask 记录任务为 cancelled（已完成场次保留）
        ctx?.checkCancelled();
        const idx = nextIndex++;
        if (idx >= total) return;

        const c = candidates[idx];
        let status: 'ok' | 'skipped' | 'unavailable' | 'error';
        try {
          status = await this.backfillOne(c, retryUnavailable);
        } catch (e) {
          if (isAbortError(e)) throw e;
          this.logger.warn(
            `[replay-backfill] ${c.id} 处理异常：${(e as Error)?.message ?? e}`,
          );
          status = 'error';
        }

        if (status === 'ok') ok++;
        else if (status === 'skipped') skipped++;
        else if (status === 'unavailable') unavailable++;
        else failed++;

        settled++;
        if (settled % 2 === 0 || settled === total) {
          await reportProgress();
        }
        if (BACKFILL_GAP_MS > 0) await sleep(BACKFILL_GAP_MS);
      }
    };

    const results = await Promise.allSettled(
      Array.from({ length: Math.min(BACKFILL_CONCURRENCY, total) }, () =>
        worker(),
      ),
    );
    const rejected = results.find(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    if (rejected) throw rejected.reason;

    await reportProgress();
    const elapsedMs = Date.now() - startedAt;
    const parts = [
      `成功 ${ok} 场`,
      `跳过 ${skipped} 场`,
      ...(unavailable > 0 ? [`无回放 ${unavailable} 场`] : []),
      ...(failed > 0 ? [`失败 ${failed} 场`] : []),
    ];
    const message = `补充 2D 回放完成：${parts.join('，')}`;
    this.logger.log(
      `[replay-backfill] ${message}（${(elapsedMs / 1000).toFixed(1)}s）`,
    );
    return {
      success: true,
      message,
      total,
      ok,
      skipped,
      unavailable,
      failed,
      elapsedMs,
    };
  }

  /**
   * 扫描全部 matches，算出待补列表（按 playedAt 倒序，新场次优先）。
   *
   * 候选口径：
   *   · replay_status=ok 且文件还在 → 跳过
   *   · replay_status=ok 但文件丢失 → 重抓
   *   · replay_status=unavailable → 默认跳过；retryUnavailable=true 时重试
   *   · 其他（NULL / error / missing）且未剔除 → 待补
   *   · excluded=true 的场次（无回放模式 / 缺对局 / 缺遥测）默认跳过
   */
  private async scan(
    opts: ReplayBackfillOptions,
  ): Promise<{ rows: MatchRow[]; candidates: Candidate[] }> {
    const rows = await this.prisma.client.match.findMany({
      select: {
        id: true,
        playedAt: true,
        matchType: true,
        dataStatus: true,
        telemetryStatus: true,
        replayStatus: true,
        replayCanonicalId: true,
        excluded: true,
        excludeReason: true,
      },
      orderBy: { playedAt: 'desc' },
    });

    const retryUnavailable = opts.retryUnavailable === true;
    const candidates: Candidate[] = [];
    for (const r of rows) {
      const dateStr = this.time.utcDayKey(r.playedAt);
      if (r.replayStatus === 'ok') {
        if (!this.replayPaths.resolveReplayFile(r.id, dateStr)) {
          candidates.push({ ...r, dateStr });
        }
        continue;
      }
      if (r.replayStatus === 'unavailable') {
        if (!retryUnavailable) continue;
        const replayReason = r.excludeReason ?? '';
        const retryable =
          !r.excluded ||
          replayReason.startsWith('无 2D 回放') ||
          replayReason.startsWith('模式 ');
        if (retryable) candidates.push({ ...r, dateStr });
        continue;
      }
      if (r.excluded) continue;
      candidates.push({ ...r, dateStr });
    }

    const limit =
      typeof opts.limit === 'number' &&
      Number.isFinite(opts.limit) &&
      opts.limit > 0
        ? Math.floor(opts.limit)
        : undefined;
    return {
      rows,
      candidates: limit ? candidates.slice(0, limit) : candidates,
    };
  }

  /** 处理单场：解析 canonical → 抓取落盘 → 状态/剔除由 ReplayService 统一更新 */
  private async backfillOne(
    c: Candidate,
    retryUnavailable: boolean,
  ): Promise<'ok' | 'skipped' | 'unavailable' | 'error'> {
    // 重新读一次：避免任务启动后别的路径已经处理过
    const cur = await this.prisma.client.match.findUnique({
      where: { id: c.id },
      select: {
        replayStatus: true,
        replayCanonicalId: true,
        matchType: true,
      },
    });
    if (!cur) return 'error';
    if (
      cur.replayStatus === 'ok' &&
      this.replayPaths.resolveReplayFile(c.id, c.dateStr)
    ) {
      return 'skipped';
    }
    if (cur.replayStatus === 'unavailable' && !retryUnavailable) {
      return 'skipped';
    }

    // 不支持的模式直接交给 ensureReplay：它会标 unavailable 且不发请求
    const unsupported =
      !!cur.matchType && UNSUPPORTED_REPLAY_MATCH_TYPES.has(cur.matchType);

    let canonicalId = cur.replayCanonicalId || null;
    if (!canonicalId && !unsupported) {
      const telemetryFile = this.paths.findMatchFile(
        this.paths.telemetryDir,
        `${c.id}.json`,
      );
      if (telemetryFile) {
        canonicalId = await extractCanonicalIdFromTelemetryFile(telemetryFile);
      }
      if (!canonicalId) {
        this.logger.warn(
          `[replay-backfill] ${c.id} 未找到有效遥测，无法解析 canonical matchId`,
        );
      }
    }

    return this.replays.ensureReplay({
      matchId: c.id,
      dateStr: c.dateStr,
      canonicalId,
      force: retryUnavailable,
    });
  }
}

function isAbortError(e: unknown): boolean {
  return e instanceof DOMException
    ? e.name === 'AbortError'
    : (e as { name?: string })?.name === 'AbortError';
}
