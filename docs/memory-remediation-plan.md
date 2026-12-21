# 内存审计问题与开发修复方案（2026-12-21）

> 交付对象：开发 / 接手实现的代理  
> 来源审计：`docs/memory-audit-2026-12-21.md`（完整证据、12 分钟基准、单场剖析）  
> 基线：`dev` @ 当前 `dev`（Bun 1.5.0；生产 3000 已运行 1.5.0）  
> 范围：**除“流式解析”（未来方案）以外的全部审计建议**。  
> 本轮不做：遥测流式 JSON 解析 / `telemetry-stream` 重写 / MatchSignals 单遍提取 / `TELEMETRY_WORKERS` worker 紧凑回传改造——这些列为未来专题（见审计报告 §5 P0），本轮保持 `TELEMETRY_WORKERS=0` 与 CPU 并发 1 不变。

---

## 0. 结论摘要与修复目标

审计结论：800MB 不是泄漏，而是**单场遥测全量解析瞬时 +87~195MB × 每 20 场才 full GC 一次 + 同一批连续多份最大遥测叠加**造成的峰值；1.5 已把 12 分钟峰值从 804MB 降到 636.5MB、稳态从 364MB 降到 246MB。本轮不改解析方式，靠以下 6 项把峰值进一步压低、把真实峰值变得可观测、压低稳态与原生内存风险。

| 编号 | 优先级 | 问题 | 核心改法 | 预估工作量 |
|---|---|---|---|---|
| **MEM-01** | **P1** | 批量 GC 间隔 20 场过长；大遥测成簇时批次内叠峰 | 间隔 20→5（可配）；新增“大场次（events≥60K）即时清理”快路径 | 0.5–1 人日 |
| **MEM-02** | **P1** | 遥测读路径同时持有 compressed buf + raw Buffer + UTF-8 字符串 + 10 万事件对象 | 解压/转字符串后尽早断开中间引用；结果不变 | 0.5 人日 |
| **MEM-03** | **P2** | Prisma 查询计划缓存默认 200 | `.env.example` 改为 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=0`，部署同步 | 几分钟 + 验证 |
| **MEM-04** | **P2** | `/pubg/api/memory` 的 `rss` 在 Bun 下低估峰值；批量日志漏掉批次内峰值；mem-monitor 只有 RSS | 新增 `/proc/self/status` VmRSS/VmHWM；接口、批量日志、mem-monitor 全接入 | 0.5 人日 |
| **MEM-05** | **P2** | compose 内存限制被注释且注释过时；env 示例过时；worker 风险无醒目提示 | 启用 `mem_limit: 2g`；更新 Bun 1.5 数据/注释/环境变量文档 | 0.5 人日 |
| **MEM-06** | **P3** | 架构/API 文档未同步新内存口径；缺回归步骤与结果等价校验 | 更新 `docs/architecture.md §8.5`、`docs/admin/api.md`、`docs/lessons.md`；按本文验收 | 0.5 人日 |

**当前基准（Bun 1.5.0，2026-12-21 实测，12 分钟本地同步后解析）：**

- 峰值 RSS / VmHWM：**636.5 MB / 636.5 MB**
- GC 后稳态均值：**245.7 MB**；完整 4,183 场收尾：**250 MB**
- 吞吐：**3.29 场/秒**（12 分钟完成 2,370 / 4,183）

**本轮验收目标（不依赖流式解析）：**

- 12 分钟峰值 RSS 与 VmHWM：**硬指标 ≤550 MB**；力争 **≤480 MB**；
- GC 后稳态：**≤250 MB**（不劣化）；
- 吞吐：**≥3.1 场/秒**（相对 3.29 下降不超过 5%）；
- 业务结果与修改前完全一致（同一批场次的击杀/狙击/词条/战绩/任务进度结果无差异）。

---

## 1. MEM-01（P1）批量 GC 间隔 20 → 5 + 大场次即时清理

### 现状与根因

- `src/match/pipeline.service.ts:119`：`const PIPELINE_CLEANUP_EVERY = 20;`，在 `:617` 与 `:673` 传给 `createBatchMemoryCleanup` / `taskRunner.drain`。
- `src/match/match-task.service.ts:689`：重解析路径同样 `every: 20`（`:708` 传入 drain）。
- `src/match/match-task.service.ts:185` 的本地同步 `every: 100` **保持不动**（只读元数据、不解析遥测，无大对象）。
- `src/death-note/generation/generation.service.ts` 的 `DEATH_NOTE.BATCH_SIZE` 保持不动（生成阶段不走遥测全量解析）。
- 实测：1.4.5 20 场批次平均 7.54s、1.5 平均 6.08s；1.4.5 的 804MB/VmHWM 865MB 峰值发生在 940→960 场批次中间（连续处理 5 份 1.95–2.16MB 最大遥测），批次边界 GC 日志只看到 `GC 前 408MB→GC 后 372MB`。
- 1.5 的 `Bun.gc(true)` 实测约 **25–50ms**（~200MB live heap）；把 20 场一次改为 5 场一次，相当于每 20 场多 3 次 full GC，预计墙钟增加约 75–150ms / 6s 批次（约 1.2–2.5%），可接受。

### 推荐改法

#### 1) 间隔默认 5，支持 env 调整

在 `src/analysis/batch-memory-cleanup.ts` 增加共享配置（也可放 `src/common/constants.ts`，但目前该文件不存在，建议就近放这里导出）：

```ts
/** 遥测重解析路径的默认批量清理间隔（场） */
export const DEFAULT_TELEMETRY_CLEANUP_EVERY = 5;
/** 单场事件数达到该阈值视为重负载场次，处理完立即清理（不等批量边界） */
export const DEFAULT_HEAVY_TELEMETRY_EVENTS = 60_000;

export function readTelemetryCleanupEvery(): number {
  const n = Number(process.env.PIPELINE_CLEANUP_EVERY);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 20) : DEFAULT_TELEMETRY_CLEANUP_EVERY;
}

export function readHeavyTelemetryEvents(): number {
  const n = Number(process.env.HEAVY_TELEMETRY_EVENTS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_HEAVY_TELEMETRY_EVENTS;
}
```

- `src/match/pipeline.service.ts:119`：`const PIPELINE_CLEANUP_EVERY = readTelemetryCleanupEvery();`（默认即 5）。
- `src/match/match-task.service.ts:689`：`every: readTelemetryCleanupEvery()`（重解析同样默认 5）。
- `.env.example` 增加可选配置（带注释，默认值即可）：
  ```dotenv
  # 遥测重解析批量 GC 间隔（场，默认 5；1-20）
  # PIPELINE_CLEANUP_EVERY=5
  # 单场事件数达到该值视为重负载场次，处理完立即触发一次清理（默认 60000）
  # HEAVY_TELEMETRY_EVENTS=60000
  ```

> 只改 pipeline 与 reparse；不要改 sync（100）和 generation（BATCH_SIZE）。不要把 `every` 降到 1（每场 full GC 约 25–50ms，吞吐损失会超过 5%）。

#### 2) 重负载场次即时清理（保留“唯一 GC 责任方”架构）

当前架构约定（`batch-memory-cleanup.ts:18-24`）：**GC 只能由批量边界 `createBatchMemoryCleanup` 执行，插件/单场处理不自行 GC**。按这个约定实现，而不是在 `MatchIngestService` 里直接调 `forceGc`：

1. `src/task/task-runner.service.ts:15-18` 扩展 `TaskItemOutcome`：
   ```ts
   export interface TaskItemOutcome {
     status: 'done' | 'failed' | 'skipped';
     error?: string;
     /** 该工作项本身是内存重负载（如大遥测），需要在返回后立即触发一次批次清理 */
     memoryHeavy?: boolean;
   }
   ```
2. `TaskRunner.drain`（`:146-170`）的 `batchBoundary` 选项增加 `triggerOnHeavy?: boolean`（默认 false / 或由调用方显式传 true）；在循环里（约 `:206-231`）把边界条件从 `processed % every === 0` 扩展为：
   ```ts
   const isHeavy = outcome.memoryHeavy === true && boundary?.triggerOnHeavy === true;
   const boundaryDue = boundary && every > 0 && (processed % every === 0 || isHeavy);
   if (boundaryDue) {
     await boundary.onBoundary({
       processed,
       total,
       reason: processed % every === 0 ? 'count' : 'heavy',
     });
   }
   ```
   注意 `onBoundary` 回调的 `info` 类型可加可选 `reason?: 'count' | 'heavy'`（不破坏现有调用方）。
3. `src/match/pipeline.service.ts` 的单场处理回调（约 `:640-665`，调用 `getMatchOriginalData` / `finalizeMatchProcessing` 的位置）：
   - 在 `getMatchOriginalData(item.key)` 拿到 `data` 后、调用 `finalizeMatchProcessing` **之前**记录 `const eventCount = data?.telemetryEvents?.length ?? 0;`（`finalizeMatchProcessing` 会在 finally 里把该数组 `length=0`）；
   - `return { status: 'done' as const, memoryHeavy: eventCount >= readHeavyTelemetryEvents() };`
   - 在 `taskRunner.drain(..., { batchBoundary: { every: cleanup.every, triggerOnHeavy: true, onBoundary: cleanup.hook } })` 打开开关。
4. `src/match/match-task.service.ts` 的重解析同路径（`:708` 附近）如果同样能拿到遥测事件数，按同样方式返回 `memoryHeavy`；若拿不到事件数则先只把 `every` 改为 5（不强求）。
5. 重负载边界会走完整的 `flushAllStates → releaseAllResources → forceGc → 采样`（与普通边界一致，幂等），日志里 `processed` 可能不是 5 的倍数，可在日志前缀注明 `（重负载）`（可选，不影响验收）。

参考阈值理由：遥测文件压缩 p99=1.96MB、中位事件数 42,181、最大 103,836；`events ≥ 60,000` 覆盖最大的一批场次（本次峰值批的 5 份大文件都会命中），避免把普通场次也提前 GC。

### 验收

- 12 分钟基准：峰值 RSS 与 VmHWM 较当前 636.5MB 明显下降（目标见 §0）；GC 后稳态不高于 250MB；吞吐 ≥3.1 场/秒。
- 日志中可见每 5 场一次清理，且大文件场次后出现非 5 倍数 `processed` 的重负载清理记录（如启用日志标记）。
- 任务进度/完成总数/失败数与改前一致（GC 只是释放内存，不改业务逻辑）；`bun check` / `bun lint --no-script src` / `bun fmt --check src` 通过。

---

## 2. MEM-02（P1）遥测读取路径中间副本尽早释放

### 现状

`src/telemetry/io.ts:194-212`：

```ts
export async function readTelemetryFileAsync(filePath: string): Promise<unknown[]> {
  const target = resolveTelemetryFile(filePath) ?? filePath;
  const buf = await readFile(target);
  assertReadableContainer(buf);
  const codec = sniff(buf);
  const raw = codec === 'zstd' ? await ... : codec === 'gzip' ? await gunzipAsync(buf) : buf;
  return parseTelemetryJson(raw.toString('utf-8'));
}
```

单场剖析（最大文件）：解压后 raw Buffer 61MB + `toString` 字符串 61MB + 103,836 个事件对象同时存在 → 峰值 218.5MB（基线 23MB，增量 +195MB）。中位文件增量 +91MB。有效输出（MatchSignals 等）远小于这些中间对象。

### 推荐改法（不改结果、不加 GC）

1. 在 `readTelemetryFileAsync` 中把中间引用尽早置空，减少下一次 GC 时的存活图（JS 不能保证立刻回收，但能确保 GC 发生时不再持有）：
   ```ts
   export async function readTelemetryFileAsync(filePath: string): Promise<unknown[]> {
     const target = resolveTelemetryFile(filePath) ?? filePath;
     let buf: Buffer | null = await readFile(target);
     assertReadableContainer(buf);
     const codec = sniff(buf);
     let raw: Buffer | null =
       codec === 'zstd'
         ? await new Promise<Buffer>((resolve, reject) =>
             zstdDecompress(buf!, (err, out) => (err ? reject(err) : resolve(out))),
           )
         : codec === 'gzip'
           ? await gunzipAsync(buf)
           : buf;
     buf = null; // 压缩包 Buffer 在解压后即可释放（最多 ~2.4MB，顺手）
     if (!raw) throw new Error(`遥测解压结果为空: ${target}`);
     let text: string | null = raw.toString('utf-8');
     raw = null; // 关键：解析期间不再持有 26~61MB Buffer
     try {
       return parseTelemetryJson(text!);
     } finally {
       text = null;
     }
   }
   ```
   - `parseTelemetryJson` 保持唯一 `JSON.parse` 入口不动；不要改变异常类型（脚本会验证截断/多帧防护）。
   - `src/telemetry/parser.worker.ts:117-131` 的 `buf/raw/text` 也按同样方式在使用后置空（worker 默认关闭，但顺手保持一致，避免将来开启时双份存活）。
2. `src/match/match-ingest.service.ts:277-366` 已有 `finally { events.length = 0 }`（不要删除），不需要额外 GC；如需可把 `events` 引用相关局部变量在 `finally` 前清掉，但当前注释已说明原因，保持即可。
3. **不要**在本函数里调用 `Bun.gc`，GC 仍由 MEM-01 的批量边界负责。

### 验收

- `bun tools/check-telemetry-io.mjs` 全绿（三态可读、sync/async 一致、截断/多帧报错、往返、XXH64 校验）。
- 单场大变量剖析（`/tmp/mem-profile-one.mjs` 方式）峰值不高于修改前（预期解析阶段可少一份 Buffer 存活；由于 GC 时机非确定，不承诺固定降幅）。
- 12 分钟基准结果与改前一致（进度/结果无变化）。

---

## 3. MEM-03（P2）Prisma 查询计划缓存设为 0

### 现状

- `src/prisma/prisma.service.ts:72-84`：默认上限 200（`readPlanCacheMaxSize()`），支持 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE`（0=禁用）。
- `.env.example:162-164` 目前是注释掉的 `# PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=200`。
- 历史实测（`docs/bun-benchmark.md §5.5`，500 场）：cache=0 比缓存更**快**（173s → 142–147s），内存 0.06MB vs 1.23MB。它不是 800MB 峰值的主因，但属于低成本优化。

### 推荐改法

1. `.env.example:162-164` 改为默认开启 0：
   ```dotenv
   # Prisma 查询计划缓存上限（默认 200；0 = 禁用缓存，内存优先）
   # 2026-12-15 500 场 A/B：0 时 142-147s / 0.06MB，200 时 173s / 1.23MB
   PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=0
   ```
2. 部署环境的 `.env` 同步设置为 0（compose 通过 `env_file: .env` 读取；不要把该变量写进 compose 的 `environment` 固定段，避免与 `.env` 双写冲突）。
3. `src/prisma/prisma.service.ts:81` 注释补充“生产推荐 0；默认兼容仍为 200”。
4. 无需改 `readPlanCacheMaxSize()` 实现；如部署后觉得读查询 P95 变差（历史测试未出现），再评估改回 200。

### 验收

- 启动日志/接口确认 env 生效（可临时在 `/pubg/api/memory` 或启动日志打印；非必需）。
- 用 200–500 场重解析或读接口压测：耗时 ≤ 改前 +2%，内存不劣化；`tools/check-query-shape.mjs` 若可运行则通过（本轮未改查询形状）。
- `.env.example` 与 `docs/architecture.md §8.5` 描述一致。

---

## 4. MEM-04（P2）内存监控补齐：/proc VmRSS/VmHWM + 批次峰值 + mem-monitor

### 现状与口径问题

- `/pubg/api/memory`（`src/api-client/api-monitor.controller.ts:128-194`）的 `process.rss` 来自 `process.memoryUsage()`；Bun 下明显低估峰值：
  - 1.4.5 实测峰值：API `rss=677.6MB` vs `/proc` **804.1MB**
  - 1.5 实测峰值：API `rss=558.6MB` vs `/proc` **636.5MB**
- `src/analysis/batch-memory-cleanup.ts:67-85` 只在 GC 前/后采样 `process.memoryUsage()`，批次内峰值不可见（峰值批次 960 场边界记到 GC 前 408 / 后 372，而批次中实际到过 804/865）。
- `tools/mem-monitor.js` 已通过 `ss` 找到 3000 进程并读 `/proc/<pid>/status` 的 `VmRSS`，但没有 `VmHWM`。
- 已实测 `/proc/self/clear_refs` 写 `5` 在本机/容器环境**不生效**（写前 VmHWM 48.6MB，分配 50MB 后 98.7MB，重置后仍 98.7MB）；**不要设计依赖 clear_refs 重置**。使用单调递增的 VmHWM + 记录上次值求“本批新高”即可。

### 推荐改法

1. **公共 helper**：在 `src/common/runtime.util.ts` 增加（放在 `forceGc` 附近，`runtime.util.ts` 已有运行时兼容工具）：
   ```ts
   import { readFileSync } from 'node:fs';

   export interface ProcStatusMemory {
     rssMB: number | null;
     hwmMB: number | null;
   }

   /** Linux 内核口径：VmRSS（当前 RSS）与 VmHWM（进程峰值 RSS，单调递增）；非 Linux/读取失败返回 null */
   export function readProcStatusMemory(): ProcStatusMemory {
     try {
       const status = readFileSync('/proc/self/status', 'utf8');
       const toMB = (key: string): number | null => {
         const m = status.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, 'm'));
         return m ? Math.round((Number(m[1]) / 1024) * 10) / 10 : null;
       };
       return { rssMB: toMB('VmRSS'), hwmMB: toMB('VmHWM') };
     } catch {
       return { rssMB: null, hwmMB: null };
     }
   }
   ```
   （如不想在 util 中引入 `node:fs`，可单独建 `src/common/memory.util.ts`；保持可单元测试的解析函数。）
2. **`/pubg/api/memory`**：在 `src/api-client/api-monitor.controller.ts:128-194` 的 `memory()` 中读取 `const proc = readProcStatusMemory();`，在返回的 `process` 对象中**保留现有字段不变**并新增：
   ```ts
   process: {
     rss: mb(m.rss),          // 保留：Bun process.memoryUsage 口径
     heapTotal: mb(m.heapTotal),
     heapUsed: mb(m.heapUsed),
     external: mb(m.external),
     arrayBuffers: mb(m.arrayBuffers),
     vmRssMB: proc.rssMB,     // 新增：/proc VmRSS（内核口径，Linux）
     vmHwmMB: proc.hwmMB,     // 新增：/proc VmHWM（进程峰值，Linux；非 Linux 为 null）
   }
   ```
   - 注释中说明：**排查峰值以 `vmHwmMB` / 容器 `cgroup.anonMB` 为准**；`process.rss` 保留兼容。
   - 更新 `docs/admin/api.md:1292-1355`（字段表）与 `:1744-1770`（内存诊断章节/示例）：补充 `vmRssMB`、`vmHwmMB` 含义、Linux-only、与 `cgroup.anonMB` 的区别。
3. **批量清理日志**：`src/analysis/batch-memory-cleanup.ts:67-90` 的 hook 内：
   - 在闭包里保存 `let lastSeenHwm: number | null = null;`
   - 在 `after` 采样后读取 `const proc = readProcStatusMemory();`
   - 当日志已有信息后追加：`VmHWM ${proc.hwmMB ?? '-'}MB`；若 `lastSeenHwm !== null && proc.hwmMB !== null && proc.hwmMB > lastSeenHwm`，追加 `（本批新高 +${(proc.hwmMB - lastSeenHwm).toFixed(0)}MB）`，然后更新 `lastSeenHwm`。
   - 这样即使批次中间冲到 865MB、边界 RSS 只有 408MB，边界日志也会显示 `VmHWM 865MB（本批新高 +...）`，直接暴露批次内峰值；不改 GC 流程。
4. **`tools/mem-monitor.js`**：`pidAndRss()`（约 `:43-55`）同时解析 `/proc/<pid>/status` 的 `VmHWM`，采样行输出增加 `HWM xxxMB`；文件头注释同步说明。该脚本原本每 5 秒采样，用于实时观察。
5. **（可选）`api-monitor.controller.memory()` 的 cgroup 分支**保持不动；`node`/`runtime` 现有字段保持兼容。

### 验收

- Linux 下 `curl -H "x-admin-token: ..." http://127.0.0.1:3000/api/v1/pubg/api/memory` 返回 `process.vmRssMB`、`process.vmHwmMB`（非 Linux/读失败返回 `null`，不抛错）。
- 跑一段基准时批量清理日志出现 `VmHWM` 字段，且峰值批次能看到 `VmHWM` 明显高于边界 RSS（验证监控能抓到批次内峰值）。
- `tools/mem-monitor.js 60` 输出含 `HWM`；`bun check` / `bun lint --no-script src` / `bun fmt --check src` 通过；`docs/admin/api.md` 示例/字段表同步。
- 不修改已有字段名/类型，避免破坏前端或其他调用方。

---

## 5. MEM-05（P2）容器与运行环境

### 现状

- `docker-compose.yml:20-34` 的 `mem_limit: 2g` 被注释，且注释仍写 Bun 1.4.5 / 407MB 旧数据；`environment` 固定容器身份（NODE_ENV/TZ/DATABASE_URL/LOG_DIR/GAME_DATA_DIR），通过 `env_file: .env` 读取业务配置。
- `.env.example:153-164` 仍写“运行时为 Bun 1.4.5”“每 20 场强制回收一次”；`TELEMETRY_WORKERS=0` 在 `:123`，但没有内存风险提示。
- `Dockerfile:184-197` 已设置 `MALLOC_ARENA_MAX=2 / MMAP_THRESHOLD_ / TRIM_THRESHOLD_`（只作用于 glibc 原生分配，保留）。
- 本次主机基准启动日志显示 `MALLOC_ARENA_MAX=默认`；容器内原生分配表现可能更好，最终以容器内基准为准。
- 本机有 `podman`（无 docker），可做容器构建/运行冒烟（如环境可用）。

### 推荐改法

1. **`docker-compose.yml`**：
   - 取消注释并启用 `mem_limit: 2g`（放在 `ports:` 之后或服务级）；
   - 把上方内存参考注释更新为 2026-12-21 的 Bun 1.5.0 数据：
     - idle ~150–210MB（生产 `/pubg/api/memory` 实测 ~207MB）；
     - 12 分钟本地同步解析（4,183 场未完成至 2,370 场）：峰值 636MB / VmHWM 636MB（1.4.5 为 804MB / 865MB）；
     - GC 后稳态 ~246MB（完成 4,183 场后 250MB）；
     - 建议 `mem_limit: 2g`；本轮优化验收后可按需评估降到 1.5g；**在流式解析前不要低于 1g**；
   - 保留 `env_file: .env` 与 `MALLOC_*` 注释；不要把 `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` 写进 compose `environment`（避免与 `.env` 双写）。
2. **`.env.example`**：
   - 第 153-164 行内存章节更新：
     - `Bun 1.4.5` → `Bun 1.5.0`；
     - “每 20 场强制回收一次” → “默认每 5 场强制回收一次，单场事件数 ≥ 60000 时处理完立即清理；可用 `PIPELINE_CLEANUP_EVERY` / `HEAVY_TELEMETRY_EVENTS` 调整”；
     - 增加 `PIPELINE_CLEANUP_EVERY=5`、`HEAVY_TELEMETRY_EVENTS=60000` 注释说明；
     - `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE=0`（MEM-03）；
     - 排查内存口径加上 `/proc` VmRSS/VmHWM（MEM-04）。
   - 第 123 行 `TELEMETRY_WORKERS=0` 旁增加警告注释：
     ```dotenv
     # ⚠️ 保持 0：当前 worker 会把完整 events 对象图通过 IPC 回传（每个 worker 额外 100~150MB，
     # 且结构化克隆 300~450ms/场）。要做 worker 并行必须先改成只回传紧凑信号，见
     # docs/memory-audit-2026-12-21.md。不要为了“异步”直接改成 1。
     TELEMETRY_WORKERS=0
     ```
3. **Dockerfile**：不改 `MALLOC_*`；注释中“Bun 1.4.5”如还有则改为 1.5.0（注意我们已完成 1.5 迁移，如已更新则不重复改）。
4. **验证**：在具备 Docker/Podman 或 CI 的环境执行 `docker build` / `docker compose config`，确认 `mem_limit: 2g` 生效；容器内跑 12 分钟基准确认不 OOM、峰值/稳态符合目标。
   - 注：当前主机基准未设置 `MALLOC_*`，容器复测数字可能略有差异，属正常；验收时以同环境前后对比为准。

### 验收

- `docker compose config` 输出包含 `mem_limit: 2g`；注释与当前版本/基准一致。
- `.env.example` 更新完成，不再出现“Bun 1.4.5 / 每 20 场”过时描述；`TELEMETRY_WORKERS=0` 警告醒目。
- 容器内 12 分钟基准在 2g 限制下正常完成（无 OOM）；若本地无法运行容器，则写明由 CI/目标机验证。
- 未改变 `QUEUE_CONCURRENCY`、分析并发（cpu=1）与 Dockerfile `MALLOC_*`。

---

## 6. MEM-06（P3）文档、守卫与回归验收

### 文档更新（必须同步）

1. `docs/architecture.md §8.5`（内存章节）：
   - 更新“每 20 场强制回收” → 新的默认 5 场 + 重负载即时清理（MEM-01）；
   - 补充 Bun 内存口径：`process.memoryUsage().rss` 峰值低估，以 `/proc` VmRSS/VmHWM（`/pubg/api/memory` 新增字段）与容器 `cgroup.anonMB` 为准；VmHWM 单调递增；`/proc/self/clear_refs` 重置实测不可用；
   - 补充 worker 风险（保持 `TELEMETRY_WORKERS=0`；全量 events 回传会使内存更差）；
   - 更新基准数字：1.5 峰值 636.5MB / 稳态 246MB / 完成 4,183 场 250MB，1.4.5 对照 804/865MB；
   - 保留/指向本方案 `docs/memory-remediation-plan.md` 与 `docs/memory-audit-2026-12-21.md`。
2. `docs/admin/api.md`：按 MEM-04 更新 `GET /pubg/api/memory` 的字段表、示例和排查建议（见 `:1292-1355`、`:1744-1770`）。
3. `docs/lessons.md`（建议追加一条简短经验，不覆写历史）：
   - “Bun 下看内存峰值用 `/proc` VmHWM，不要只看 `process.memoryUsage().rss`；批量全量 JSON 解析的峰值取决于 GC 间隔 × 单批最大文件簇，基线/稳态不等于峰值。”
4. `.env.example`、`docker-compose.yml` 注释、必要的代码注释（`batch-memory-cleanup.ts` 顶部注释“每 20 场”更新）。
5. 历史文档不动：`docs/bun-benchmark.md`、`docs/memory-audit.md`、`docs/memory-audit-2026-12-21.md` 作为历史/本次审计记录保留；新方案单独成文。

### 开发约束 / 守卫

- **不要**在本轮实现流式解析、修改 `MatchSignals` / `telemetry-stream.ts` 事件提取逻辑，或启用 `TELEMETRY_WORKERS`；
- **不要**在插件/单场处理里自行 `Bun.gc`（保持唯一 GC 责任方：`createBatchMemoryCleanup`）；
- 不要改 `QUEUE_CONCURRENCY` 或分析任务并发（cpu=1 是内存稳定前提）；
- 不要为了省内存改变查询结果、排序、筛选和任务进度语义；MEM-02 必须保持异常类型一致；
- 不要用生产 `prisma/dev.db` / 3000 端口启动基准；不要顺手提交工作区中其他人的未提交改动，建议基于干净 `dev` 新建分支/worktree。

### 回归命令（Bun 1.5 环境）

```bash
cd /home/twist/items/pubg-death-note-backend
bun fmt --check src
bun check -p tsconfig.check.json
bun lint --no-script src
bun run build                      # nest build
bun tools/check-telemetry-io.mjs   # MEM-02 必跑
# 可选：bun tools/check-query-shape.mjs（若存在/适用）；本次未改查询形状
```
注：仓库当前没有 `*.spec.ts` 测试文件；`bun test --pass-with-no-tests src` 无实际用例，主要依靠上述脚本 + 基准 + 结果等价校验。

### 结果等价校验（必须）

- 用同一份临时基线 DB 与同一小批场次（建议 50 场，包含最大遥测文件与普通场次），分别在修改前后跑解析，比较：
  - `matches` / `user_matches` 数量、`kill_events` 行数与校验和；
  - 狙击相关表（`sniper_suspects`、`sniper_suspect_evidence`、`sniper_suspect_aliases` 等）数量/摘要；
  - `game_glossary` 词条数与内容摘要；
  - `users` 昵称/战绩等更新结果、任务 `done/failed/skipped` 计数；
- 仅改 GC/监控/配置的 MEM-01/03/04/05 理论上结果零差异；MEM-02 需确保 `readTelemetryFileAsync` 异常行为仍符合 `tools/check-telemetry-io.mjs`。

### 内存基准复测步骤（验收用，参照 2026-12-21 方法）

1. 新建临时目录与**全新临时 DB**（`DATABASE_URL=file:/tmp/mem-bench/dev.db`），执行 `bun tools/migrate-deploy.mjs`；从当前 `prisma/dev.db` 只读复制测试玩家（`clans` + `users` 中 `andySOSOS`、`death_note_generations` 设 `is_generated=1`、`sniper_targets` 设 `state_blob=null, processed_matches=0`、`game_glossary`），并把 `scheduled_task_configs` 全部置 `enabled=0`（否则启动会注册整点 cron）。
2. 启动隔离实例（不要动 3000）：`PORT=3101`、临时 `DATABASE_URL`/`LOG_DIR`、`GAME_DATA_DIR=<repo>/game-data`、`ADMIN_API_TOKEN` 取现有 `.admin-token`、`ADMIN_TOKEN_FILE=/tmp/.../.admin-token`、`NODE_ENV=production`、`TELEMETRY_WORKERS=0`；`--env-file=.env`（shell 环境变量优先）。
3. 触发 `POST /api/v1/pubg/tasks/sync-local-matches`，等自动接力 `pipeline_analyze` 出现后开始计时；**跑 12 分钟**（或直到完成），每 500ms 读 `/proc/<pid>/status` VmRSS/VmHWM，每 1–2s 调 `/pubg/api/memory`，每 1s 记录 `done/total/phase`。
4. 指标：峰值 RSS、VmHWM、GC 后稳态均值、吞吐（done/秒）、完成时稳态；记录 GC 次数/日志中重负载清理标记；核对任务 done/failed。
5. 清理临时 DB/日志/进程；不要留下后台进程。
6. 验收阈值：峰值 RSS/VmHWM **≤550MB（硬线，目标 ≤480MB）**；稳态 **≤250MB**；吞吐 **≥3.1 场/秒**（≥当前 3.29 的 94%）；无结果差异。

---

## 7. 建议提交拆分与顺序

1. **提交 1（MEM-02 + MEM-01）**：遥测读引用释放；GC 间隔与重负载即时清理（含 `TaskItemOutcome`/`batchBoundary`/pipeline/reparse、batch cleanup 配置读取）；跑 `check-telemetry-io`、类型检查、短基准。
2. **提交 2（MEM-04）**：`readProcStatusMemory` + `/pubg/api/memory` 新字段 + 批量日志 VmHWM + `tools/mem-monitor.js`；更新 `docs/admin/api.md`。
3. **提交 3（MEM-03 + MEM-05 + MEM-06）**：`.env.example` / `docker-compose.yml` / 注释 / `docs/architecture.md §8.5` / `docs/lessons.md`；跑完整 12 分钟基准与容器验证（如可用）。

每步独立跑 `bun fmt --check src`、`bun check -p tsconfig.check.json`、`bun lint --no-script src`、`bun run build`，并在最终提交说明中放入基准前后对比（峰值/稳态/吞吐/GC 间隔/结果一致性）。

---

## 8. 关键文件/行号速查

| 项 | 位置 |
|---|---|
| 批量 GC 间隔（管线） | `src/match/pipeline.service.ts:119,617,673` |
| 批量 GC 间隔（重解析） | `src/match/match-task.service.ts:689,708`（同步 `:185` 保持 100） |
| 批量清理实现/日志 | `src/analysis/batch-memory-cleanup.ts:59-91` |
| 任务边界/单场结果 | `src/task/task-runner.service.ts:15-18,146-170,206-231` |
| 管线单场回调 | `src/match/pipeline.service.ts:640-665`（`getMatchOriginalData` / `finalizeMatchProcessing`） |
| 遥测读取与解析 | `src/telemetry/io.ts:124,194-212`；worker：`src/telemetry/parser.worker.ts:117-131` |
| 遥测事件清理 | `src/match/match-ingest.service.ts:277,363-366` |
| Prisma plan cache | `src/prisma/prisma.service.ts:72-92,235`；`.env.example:162-164` |
| 内存 API | `src/api-client/api-monitor.controller.ts:128-194`；`docs/admin/api.md:1292-1355,1744-1770` |
| runtime 工具 | `src/common/runtime.util.ts`（`forceGc` 附近新增 `readProcStatusMemory`） |
| 实时内存监控脚本 | `tools/mem-monitor.js`（`pidAndRss()` 附近） |
| 容器配置 | `docker-compose.yml:20-57`；`Dockerfile:184-197`（MALLOC 环境） |
| env 示例 | `.env.example:123,153-164` |
| 架构内存章节 | `docs/architecture.md §8.5` |
| 遥测 IO 验收脚本 | `tools/check-telemetry-io.mjs`（用 `bun` 运行） |

---

## 9. 明确不在本轮范围（未来方案）

- **P0 流式 JSON 解析 / 单遍提取**：复用 `src/telemetry/codec.ts` 的 `sniffFileCodec()/gzipStream()/zstdStream()`，把 26–61MB 字符串与 4.2–10.4 万事件对象彻底消掉（见 `docs/memory-audit-2026-12-21.md §5 P0`）。预计能把峰值从 ~450–550MB 进一步压到 ≤400MB，工作量 2–4 人日，单独专题排期。
- **`TELEMETRY_WORKERS` 紧凑回传改造**：worker 只回传精简后的 `MatchSignals`/击杀/名单等；在此之前保持 worker=0。
- **`MatchSignals` 结果复用给 kills/roster/glossary 的单遍扫描**：与流式解析一起做。
- **改 SQLite/Prisma/引入新运行时/调 `--smol` 等**：不在本轮。
