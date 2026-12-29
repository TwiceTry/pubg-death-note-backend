import { Injectable } from '@nestjs/common';
import { gunzip } from 'zlib';
import { promisify } from 'util';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { ReplayPathService } from './replay-path.service';
import { writeCompressedJsonFile } from '../telemetry/io';
import {
  UNSUPPORTED_REPLAY_MATCH_TYPES,
  computeMatchExclusion,
} from '../match/match-exclusion.util';

const gunzipAsync = promisify(gunzip);

/** PUBG Bridge 的 2D 回放接口（非官方文档，普通浏览器 UA 即可，无需登录） */
const REPLAY_API_BASE = 'https://bridge.pubg.com/api/v1/web-replay/replays';
const FETCH_TIMEOUT_MS = 20_000;
/** 普通浏览器 UA（接口对 UA 有要求，不能用默认 Node/undici UA） */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Bridge 不提供回放的对局类型定义在 `match-exclusion.util.ts`（与「默认剔除」同源）：
// arcade=TDM / event=SDM / tutorialatoz → 502/404，命中直接标 unavailable 不再请求。

/** `ensureReplay()` 的结果：ok 新写入 / skipped 本地已有 / unavailable 404 / error 其他失败 */
export type ReplayFetchStatus = 'ok' | 'skipped' | 'unavailable' | 'error';

export interface EnsureReplayInput {
  /** 本地比赛 id（UUID，与 matches.id / 文件名同口径） */
  matchId: string;
  /** 归档日期桶（UTC YYYY-MM-DD，与 match/telemetry 目录一致） */
  dateStr: string;
  /** 已有 canonical id（如从脚本/别处拿到）——没有就从 telemetryEvents 里找 */
  canonicalId?: string | null;
  /** 遥测事件（刚下载完的这份，里面 `LogMatchDefinition.MatchId` 就是 canonical id） */
  telemetryEvents?: any[] | null;
  /** 历史回填重试 unavailable 场次时传 true，跳过早退判断 */
  force?: boolean;
}

/**
 * 从遥测事件里取 **canonical matchId**（`match.bro.official.pc-2018-...`）。
 *
 * 为什么需要它：2D 回放接口只认 canonical id，不认 UUID；而 `matches.id`
 * 与所有本地文件名都是 UUID。`LogMatchDefinition.MatchId` 是唯一稳定来源
 * （PUBG API 的 match 响应里 `data.id` 也是 UUID）。
 */
export function extractCanonicalMatchId(
  events: any[] | null | undefined,
): string | null {
  if (!Array.isArray(events)) return null;
  for (const e of events) {
    if (e && e._T === 'LogMatchDefinition' && typeof e.MatchId === 'string') {
      const id = e.MatchId.trim();
      if (id) return id;
    }
  }
  return null;
}

/** 从回放 JSON 里取一个粗略时长（秒）：击杀/位置采样的最大 t */
function summarizeSeconds(replay: any): number | null {
  let max = 0;
  const push = (v: any) => {
    const n = Number(v);
    if (Number.isFinite(n) && n > max) max = n;
  };
  if (Array.isArray(replay?.f)) {
    for (const e of replay.f) push(e?.t);
  }
  if (Array.isArray(replay?.p)) {
    for (const pl of replay.p) {
      if (Array.isArray(pl?.t) && pl.t.length) push(pl.t[pl.t.length - 1]);
    }
  }
  return max > 0 ? Math.round(max) : null;
}

/**
 * 2D 回放的抓取与落盘。
 *
 * ## 来源
 *
 * `GET https://bridge.pubg.com/api/v1/web-replay/replays/{canonicalMatchId}`
 * → `{ replayData: base64(gzip(json)), statistics? }`
 * → base64 解码 → gzip 解压 → JSON（顶层 `p[]` 玩家 / `f[]` 击杀 / `t{}` 地图…）
 *
 * ## 落盘
 *
 * ```
 * game-data/replay-data/{UTC 日期}/{uuid}.json.zst   ← zstd（和遥测同一种压缩容器）
 * matches.replay_* 列                                 ← 状态 / canonical id / 摘要（2026-12-19 从 match_replays 并入）
 * ```
 *
 * ## 约束
 *
 * - **失败绝不抛出**：抓不到只记状态（unavailable/error），不能影响对局入库；
 * - **幂等**：本地已有 `status=ok` 且文件还在 → 直接 skipped；
 * - `404` 记 `unavailable`：避免对不可用场次反复打非官方接口；
 * - 坐标系（像素 × 约 1m，有固定偏移）与遥测（UE 厘米）**不是同一套**，
 *   本服务只落盘原始 JSON，不做换算（见 `research/sniping/NOTES.md §62`）。
 */
@Injectable()
export class ReplayService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paths: ReplayPathService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  /**
   * 确保某场的 2D 回放已落盘（抓不到就记录状态，不抛错）。
   *
   * 对局入库（`MatchIngestService.fetchMatchDataFromApi`）在遥测落盘之后调用，
   * 所以**增量 / 首次生成 / 重解析**所有「新下载一场」的路径行为一致。
   */
  async ensureReplay(input: EnsureReplayInput): Promise<ReplayFetchStatus> {
    const { matchId, dateStr } = input;
    try {
      const existing = await this.prisma.client.match.findUnique({
        where: { id: matchId },
        select: {
          replayStatus: true,
          replayCanonicalId: true,
          matchType: true,
        },
      });
      if (
        existing?.replayStatus === 'ok' &&
        this.paths.resolveReplayFile(matchId, dateStr)
      ) {
        return 'skipped';
      }
      // 已明确标注「拿不到」的场次（404 / 不支持的模式）：之后不再请求接口
      if (existing?.replayStatus === 'unavailable' && !input.force) {
        return 'unavailable';
      }
      // 不支持的模式：直接标注 unavailable，一次请求都不发
      if (
        existing?.matchType &&
        UNSUPPORTED_REPLAY_MATCH_TYPES.has(existing.matchType)
      ) {
        await this.record(matchId, {
          canonicalId: existing.replayCanonicalId ?? null,
          status: 'unavailable',
          lastError: `mode ${existing.matchType} 无 2D 回放（Bridge 不提供）`,
        });
        return 'unavailable';
      }

      const canonical =
        input.canonicalId || extractCanonicalMatchId(input.telemetryEvents);
      if (!canonical) {
        // 没有 canonical id 就拼不出接口地址：记 error，等下次/脚本补
        await this.record(matchId, {
          canonicalId: existing?.replayCanonicalId ?? null,
          status: 'error',
          lastError: 'no_canonical_match_id',
        });
        return 'error';
      }

      const url = `${REPLAY_API_BASE}/${encodeURIComponent(canonical)}`;
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': BROWSER_UA },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (res.status === 404) {
        await this.record(matchId, {
          canonicalId: canonical,
          status: 'unavailable',
          lastError: 'HTTP 404',
        });
        return 'unavailable';
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const body = (await res.json()) as { replayData?: string };
      const b64 = body?.replayData;
      if (typeof b64 !== 'string' || !b64) {
        throw new Error('replayData missing in response');
      }

      const jsonBuf = await gunzipAsync(Buffer.from(b64, 'base64'));
      const text = jsonBuf.toString('utf-8');
      const replay = JSON.parse(text);
      if (!replay || typeof replay !== 'object' || !Array.isArray(replay.p)) {
        throw new Error('replay JSON has no players[] (p)');
      }

      this.paths.ensureReplayDir(dateStr);
      const filePaths = this.paths.getReplayPaths(matchId, dateStr);
      const written = await writeCompressedJsonFile(
        filePaths.replayFilePath,
        replay,
      );

      await this.record(matchId, {
        canonicalId: canonical,
        status: 'ok',
        // 存相对 replay-data 的路径（如 `2026-06-16/<uuid>.json.zst`），换机器也不失效
        dataPath: path.relative(this.paths.replayDir, written.path),
        sizeBytes: written.stored,
        players: Array.isArray(replay.p) ? replay.p.length : null,
        kills: Array.isArray(replay.f) ? replay.f.length : null,
        matchSeconds: summarizeSeconds(replay),
        lastError: null,
      });
      return 'ok';
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 300);
      this.logger.warn(`[replay] ${matchId} 2D 回放抓取失败：${msg}`);
      try {
        await this.record(matchId, { status: 'error', lastError: msg });
      } catch {
        /* 记录状态失败也不能向上抛 */
      }
      return 'error';
    }
  }

  /** 更新 matches 行上的 replay_* 列；只更新传入的字段（保留已有 canonicalId 等） */
  private async record(
    matchId: string,
    data: {
      canonicalId?: string | null;
      status: string;
      dataPath?: string | null;
      sizeBytes?: number | null;
      players?: number | null;
      kills?: number | null;
      matchSeconds?: number | null;
      lastError?: string | null;
    },
  ): Promise<void> {
    const patch: any = {
      replayStatus: data.status,
      replayFetchedAt: new Date(),
    };
    if (data.canonicalId !== undefined)
      patch.replayCanonicalId = data.canonicalId;
    if (data.dataPath !== undefined) patch.replayDataPath = data.dataPath;
    if (data.sizeBytes !== undefined) patch.replaySizeBytes = data.sizeBytes;
    if (data.players !== undefined) patch.replayPlayers = data.players;
    if (data.kills !== undefined) patch.replayKills = data.kills;
    if (data.matchSeconds !== undefined)
      patch.replaySeconds = data.matchSeconds;
    if (data.lastError !== undefined) patch.replayLastError = data.lastError;
    await this.prisma.client.match.update({
      where: { id: matchId },
      data: patch,
    });
    await this.syncExclusion(matchId, data.status);
  }

  /**
   * 回放状态变化后同步「默认剔除」标记（与 computeMatchExclusion 同一套口径）。
   *
   * 只在拿到明确结论（ok / unavailable）时重算：
   *   · unavailable → excluded=true（无 2D 回放（Bridge 404））
   *   · ok          → 若此前仅因缺回放被剔除，则恢复 excluded=false
   * error 不改变原有剔除标记，等下次重试。
   */
  private async syncExclusion(
    matchId: string,
    replayStatus: string,
  ): Promise<void> {
    if (replayStatus !== 'ok' && replayStatus !== 'unavailable') return;
    const cur = await this.prisma.client.match.findUnique({
      where: { id: matchId },
      select: {
        matchType: true,
        dataStatus: true,
        telemetryStatus: true,
        excluded: true,
        excludeReason: true,
      },
    });
    if (!cur) return;
    const next = computeMatchExclusion({ ...cur, replayStatus });
    if (
      cur.excluded !== next.excluded ||
      cur.excludeReason !== next.excludeReason
    ) {
      await this.prisma.client.match.update({
        where: { id: matchId },
        data: { excluded: next.excluded, excludeReason: next.excludeReason },
      });
    }
  }
}
