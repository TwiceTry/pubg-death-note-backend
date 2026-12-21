// src/pubg/api-monitor.controller.ts
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { PubgApiService } from './pubg-api.service';
import { ApiStatsService } from './api-stats.service';
import { ApiRequestDetailService } from './api-request-detail.service';
import { cache } from '../common/cache.utils';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import {
  getRuntimeVersion,
  isBunRuntime,
  isGcAvailable,
  readProcStatusMemory,
} from '../common/runtime.util';
import { getHeapStatistics } from 'v8';
import { readFileSync } from 'fs';

/**
 * PUBG API 监控。
 *
 * 数据来源分两类：
 *   - key 池状态：纯内存（配额窗口、冷却、禁用、错误计数）
 *   - 请求明细：内存环形缓冲（最近 500 条，重启清空）
 *   - 聚合统计：内存 + 每 30 秒落库的历史
 *
 * 这里**不写任何库**，全是读内存。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/api')
export class ApiMonitorController {
  constructor(
    private readonly pubgApi: PubgApiService,
    private readonly statsService: ApiStatsService,
    private readonly detailService: ApiRequestDetailService,
    private readonly analysisRunner: AnalysisRunnerService,
  ) {}

  /**
   * 每个 key 的实时状态。
   *
   * 列表字段统一叫 items（原来是 keys）。返回的是**脱敏快照**：
   * 只有 `masked`（前 8 位 + ...），token 原文永远不出后端。
   */
  @Get('keys')
  listKeys(): Record<string, any> {
    const items = this.pubgApi.getKeySnapshot();
    return {
      total: items.length,
      available: items.filter(
        (k) => !k.disabled && k.cooldownMs === 0 && k.remaining > 0,
      ).length,
      items,
    };
  }

  /**
   * 添加一个 key。
   *
   * 写库 + 立刻进内存池，不用重启。env 里的 key 不经过这里，
   * 它们由部署配置决定（重启就会出现），所以从接口加的只会是 manual 来源。
   */
  @Post('keys')
  async addKey(
    @Body() body: { token?: string; label?: string },
  ): Promise<Record<string, any>> {
    const token = (body?.token || '').trim();
    if (!token) {
      throw new BadRequestException('token 不能为空');
    }
    // PUBG API key 是 JWT，形如 eyJ0eXAiOiJKV1Qi....；这里只做最基本的形式检查，
    // 真正的有效性由「能不能调通 API」决定（添加后第一次请求就会反映在 stats 里）。
    if (token.length < 20 || !token.startsWith('eyJ')) {
      throw new BadRequestException(
        'token 格式不对，PUBG API key 是以 eyJ 开头的 JWT',
      );
    }
    const r = await this.pubgApi.addRuntimeKey(token, body?.label ?? null);
    return { id: r.id, message: '已添加' };
  }

  /** 启用 / 停用（停用保留统计，便于事后判断这个 key 是不是被限流了） */
  @Patch('keys/:id')
  async updateKey(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { enabled?: boolean },
  ): Promise<Record<string, any>> {
    if (typeof body?.enabled !== 'boolean') {
      throw new BadRequestException('enabled 必须是布尔值');
    }
    const ok = await this.pubgApi.setRuntimeKeyEnabled(id, body.enabled);
    if (!ok) throw new NotFoundException('key 不存在');
    return { id, enabled: body.enabled };
  }

  /** 删除（只能删管理端添加的；env 的 key 不在库里） */
  @Delete('keys/:id')
  async deleteKey(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<Record<string, any>> {
    const ok = await this.pubgApi.removeRuntimeKey(id);
    if (!ok) throw new NotFoundException('key 不存在');
    return { id, deleted: true };
  }

  /**
   * 内存诊断。
   *
   * RSS 受 GC 与操作系统归还策略影响，看不出到底是谁占的；
   * 这里给运行时信息、进程内存、V8 专属堆指标（仅 Node）、cgroup 与各缓存占用。
   *
   * Bun 使用 JSC，`v8.getHeapStatistics()` 没有对应概念（常返回 0 或虚假上限），
   * 因此 `runtime.name = 'bun'` 时 `node.heapSizeLimitMB` / `totalAvailableMB` 返回 null，
   * 排查以 `vmHwmMB`（Linux /proc 峰值）/ `vmRssMB`、`cgroup.anonMB` 与插件缓存为准；
   * `process.rss` 是 `process.memoryUsage()` 口径（Bun 下明显低估峰值，仅保留兼容）。
   */
  @Get('memory')
  memory(): Record<string, any> {
    const m = process.memoryUsage();
    const proc = readProcStatusMemory();
    const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;
    const isBun = isBunRuntime();
    // Bun 下不调用 v8.getHeapStatistics()，避免返回误导性数值
    const heap = isBun ? null : getHeapStatistics();

    const plugins = this.analysisRunner.memoryStatsAll();
    const snDetail = (plugins.sniping?.detail ?? {}) as Record<string, unknown>;
    const num = (v: unknown, fallback: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };
    const limits = {
      detectors: num(snDetail.detectorsCap, 8),
      rangeCache: num(snDetail.rangeCacheCap, 16),
      matchCache: num(snDetail.matchCacheCap, 0),
    };

    return {
      runtime: {
        name: isBun ? 'bun' : 'node',
        version: getRuntimeVersion(),
        gcAvailable: isGcAvailable(),
      },
      process: {
        rss: mb(m.rss),
        heapTotal: mb(m.heapTotal),
        heapUsed: mb(m.heapUsed),
        external: mb(m.external),
        arrayBuffers: mb(m.arrayBuffers),
        // Linux 内核口径：排查峰值以 vmHwmMB / 容器 cgroup.anonMB 为准
        vmRssMB: proc.rssMB,
        vmHwmMB: proc.hwmMB,
      },
      /**
       * V8 的「老生代上限」与 GC 是否可用（仅 Node 有意义）。
       *
       * Node：不给 `--max-old-space-size` 时 V8 按**宿主机**内存推断上限
       * （容器里常见 4GB 级），垃圾就会攒到 GB 才回收，`docker stats` 于是显示 2GB+；
       * 没带 `--expose-gc` 时 `global.gc()` 是空操作。
       *
       * Bun：`gcAvailable` 来自内建 `Bun.gc`（无需启动参数）；
       * 两个 V8 堆字段固定为 null，`heapUsed`/`heapTotal` 是 Bun 的 process 口径，
       * 不代表 V8 分代，仅作兼容保留。
       */
      node: {
        heapSizeLimitMB: heap ? mb(heap.heap_size_limit) : null,
        totalAvailableMB: heap ? mb(heap.total_available_size) : null,
        gcExposed: isGcAvailable(),
        mallocArenaMax: process.env.MALLOC_ARENA_MAX ?? null,
      },
      /**
       * cgroup 分解：`anon` 才是进程真占的，`file` 是 page cache（读遥测/DB 产生的，
       * 内存紧张时内核会自己回收）。`docker stats` 把两者加在一起显示，所以
       * 「2GB」里可能有一大半是 cache。
       */
      cgroup: readCgroupMemory(mb),
      cache: {
        entries: cache.stats().entries,
        bytesMB: mb(cache.stats().bytes),
        maxEntries: cache.stats().maxEntries,
        maxBytesMB: mb(cache.stats().maxBytes),
      },
      plugins,
      // 上限从插件的 memoryStats.detail 动态取（不再手写 8/16，改常量后接口不会说谎）
      limits,
      uptimeSec: Math.round(process.uptime()),
    };
  }

  /** 最近请求（内存缓冲） */
  @Get('requests')
  async requests(
    @Query('limit') limit?: string,
    @Query('endpoint') endpoint?: string,
    @Query('failed') failed?: string,
  ): Promise<Record<string, any>> {
    const n = Math.min(Number(limit) || 100, 500);
    let rows;
    if (failed === '1') rows = await this.detailService.getFailedRequests(n);
    else if (endpoint)
      rows = await this.detailService.getRequestsByEndpoint(endpoint, n);
    else rows = await this.detailService.getRecentRequests(n);

    // 统一列表字段名 items（原 rows）；success 由全局中间件统一加
    return {
      items: rows,
      capacity: this.detailService.capacitySize,
      size: this.detailService.size,
      memoryBytes: this.detailService.memoryUsageBytes,
    };
  }

  /** 端点聚合统计（DB 历史 + 内存未落库部分） */
  @Get('stats')
  async stats(
    @Query('endpoint') endpoint?: string,
  ): Promise<Record<string, any>> {
    const data = await this.statsService.getStats(endpoint);
    // 原来是 { success, data: [...] }（data 是裸数组），改为 items
    return { items: data };
  }
}

/**
 * 读 cgroup 的内存构成（v2 优先，退回 v1）。
 *
 * 容器里 `docker stats` 的 MEM USAGE 把 **page cache** 也算进去 ——
 * 本项目要读 6GB 遥测 + SQLite WAL，cache 占几百 MB 很正常，但那部分是可回收的。
 * 想知道「进程真占多少」，看 `anon`。
 */
function readCgroupMemory(
  mb: (n: number) => number,
): Record<string, any> | null {
  const num = (path: string): number | null => {
    try {
      const raw = readFileSync(path, 'utf8').trim();
      if (!raw || raw === 'max') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  };

  // v2
  const v2Max = num('/sys/fs/cgroup/memory.max');
  const v2Cur = num('/sys/fs/cgroup/memory.current');
  if (v2Max !== null || v2Cur !== null) {
    let anon: number | null = null;
    let file: number | null = null;
    try {
      for (const line of readFileSync(
        '/sys/fs/cgroup/memory.stat',
        'utf8',
      ).split('\n')) {
        const [k, v] = line.trim().split(/\s+/);
        if (k === 'anon') anon = Number(v);
        if (k === 'file') file = Number(v);
      }
    } catch {
      /* 没权限就只给总量 */
    }
    return {
      version: 'v2',
      limitMB: v2Max === null ? null : mb(v2Max),
      currentMB: v2Cur === null ? null : mb(v2Cur),
      anonMB: anon === null ? null : mb(anon),
      fileMB: file === null ? null : mb(file),
    };
  }

  // v1
  const v1Max = num('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  const v1Cur = num('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  if (v1Max !== null || v1Cur !== null) {
    let rss: number | null = null;
    let cacheB: number | null = null;
    try {
      for (const line of readFileSync(
        '/sys/fs/cgroup/memory/memory.stat',
        'utf8',
      ).split('\n')) {
        const [k, v] = line.trim().split(/\s+/);
        if (k === 'total_rss') rss = Number(v);
        if (k === 'total_cache') cacheB = Number(v);
      }
    } catch {
      /* 忽略 */
    }
    return {
      version: 'v1',
      limitMB: v1Max === null ? null : mb(v1Max),
      currentMB: v1Cur === null ? null : mb(v1Cur),
      anonMB: rss === null ? null : mb(rss),
      fileMB: cacheB === null ? null : mb(cacheB),
    };
  }

  return null;
}
