# 遥测 IO 收尾 · 任务清单

> 2026-12-04 立项。依据的三轮实测：`docs/architecture.md §8.5`、`tools/bench-telemetry-io.mjs`、
> 以及"gzip/zstd × Node/Go/Rust/C++ × generic/typed"的跨语言对比（结论已并入本文"不排期"一节）。
>
> 用法：逐条勾选；每条都有验收命令，**做完必须跑一遍**再把 `[ ]` 改 `[x]`。
> 分支约定：从 `dev` 起 `fix/*` / `feat/*` / `chore/*`，验完合回 `dev`。

---

## 0. 决策记录（2026-12-04）

| 议题 | 结论 | 影响 |
|---|---|---|
| zstd 校验和 / 历史文件 | **新文件开 XXH64 校验和；并为全部 4717 个历史文件重写一遍**（逐文件原地 rename，额外磁盘峰值仅单文件大小） | 新增 P1-5c 重写脚本与执行窗口 |
| worker 代码去留 | **先保留**（默认关闭），本次只做文档对齐；**2027-01-04 复盘**再定删留 | P2-7 降级为观察项，不当任务排 |
| `telemetry-stream.ts` 的 `filePath` 分支 | **补 zstd 支持**，不删分支 | P0-2 按"补齐"实现 |
| `tools/verify-telemetry-zstd.mjs` | **删除**（`.gz` 源已全部删掉，比对口径失效）；只提交 `backfill` 脚本 | P0-3 改为"清理 + 提交" |

---

## 1. 已完成，勿重复开发

| 项 | 位置 / 提交 |
|---|---|
| worker 内改同步解压（-50~80ms/场） | `src/telemetry/parser.worker.ts:145` / `68193c7` |
| 纠正"回传只阻塞 8ms / 降低 64 倍"的错误结论 | `parser.worker.ts` 头注释 + `docs/client/backend.md` + `docs/architecture-diagrams.md` / `68193c7` |
| 基准脚本入库 | `tools/bench-telemetry-io.mjs` / `68193c7`、`ef47abb` |
| 落盘换 zstd + 异步写（写盘 256→58ms、体积 -30%） | `src/telemetry/io.ts:148-172` / `c3ae817` |
| 全量回填（4717 场、8.6GB → 6.0GB） | 脚本 `tools/backfill-telemetry-zstd.mjs`（**未提交，见 P0-3**） |
| worker 默认关闭 + 管理端开关 | `reader.service.ts:116`、`admin/settings.controller.ts` / `660fad9`、`34a4a2d` |
| 定位"全量重建卡死"真凶是清空而非解析 | `a37affd` |

---

## 2. 任务

### [x] P0-1 · 修复 `readTelemetryFileAsync` 不认 zstd（线上正在坏）

> **2026-12-04 完成**：改用 `codec.sniff()` 三态 + 异步 `zstdDecompress`；
> 验收：worker 关（默认路径）下重解析一场 `.zst` → 处理 1 场 / 0 失败；
> `tools/check-telemetry-io.mjs` 的「同步/异步一致」用例通过。

- **现象**：默认读路径（`TELEMETRY_WORKERS=0`）走 `readTelemetryFileAsync`，它只判断 gzip 分支；
  遇到 `.json.zst` 会把二进制直接 `JSON.parse` → 抛 `Unexpected token '('`。
- **影响面**：`TelemetryReaderService.read()` → `match-path.service.ts:262` 的重解析 / 分析读遥测全部失败。
  盘上现有 4717 个 `.json.zst`、0 个 `.gz`，所以是**全量失效**。
- **改动**：`src/telemetry/io.ts:233-242`
  - 复用同文件的 `sniffTelemetryCodec(buf)` 做三态判断
  - zstd 分支用异步 `zstdDecompress`（libuv 线程池，别用 Sync，否则主线程多 40~60ms）
- **验收**：
  - `node tools/check-telemetry-io.mjs`（见 §3）退出码 0，其中"Async 与 Sync 对同一文件返回一致"用例通过
  - 抽 1 场跑一次 reparse 任务，日志 `via=main` 且事件数正常
- **分支**：`fix/telemetry-async-zstd-read`　**预估**：0.5h

### [x] P0-2 · `telemetry-stream.ts` 补 zstd（决策：补，不删）

> **2026-12-04 完成**：`sniffFile()` 三态 → `createZstdDecompress()` / `createGunzip()` / 直通。

- **现象**：`src/analysis/plugins/sniping/core/telemetry-stream.ts:13,29-56` 只有 `isGzipFile` + `createGunzip()`，
  传入 `.zst` 会把二进制当明文喂给状态机。当前无调用方（ingest 传的是 events），属潜在雷。
- **改动**：
  - 魔数三态判断（优先复用 P1-4 的 `codec.ts`，若 P1-4 未先做则临时本地判断）
  - gzip → `createGunzip()`；zstd → `createZstdDecompress()`；明文直通
  - 顶部注释同步改（"紧凑 JSON + gzip" → "zstd/gzip 双格式"）
- **验收**：用 `opts.filePath` 分别指向 `.json.zst` / `.json.gz` / `.json` 三种文件，各跑一次
  `extractMatchSignals`，产出 `signals.eventCount` 相同
- **分支**：`fix/sniping-stream-zstd`　**预估**：1h

### [x] P0-3 · 提交 backfill 脚本、删除 verify 脚本

> **2026-12-04 完成**：`backfill` 已提交（含 `--keep-source`）；`verify-telemetry-zstd.mjs` 已删除
> （`.gz` 源全部清空，比对口径失效）；回填结论已写进 `architecture §8.5`。

- **改动**：
  - `git add tools/backfill-telemetry-zstd.mjs`（当前有未提交改动）
  - 删除 `tools/verify-telemetry-zstd.mjs`（未跟踪；依赖已被删除的 `.gz`，口径失效）
  - 在 `docs/architecture.md` 落盘 zstd 那一节补一行：回填已完成（4717 场、8.6G→6.0G）、
    脚本是**一次性**工具、以后不再需要重跑
- **验收**：`git status` 干净；`node tools/backfill-telemetry-zstd.mjs --help`（或 `--limit 0`）不误伤数据
- **分支**：`chore/telemetry-backfill-commit`　**预估**：0.5h

### [x] P1-4 · 容器判定收敛成一处

> **2026-12-04 完成**：新增 `src/telemetry/codec.ts`（`sniff` / `decompressSync` / `gzipStream` / `zstdStream` /
> `zstdWriteParams` / `scanZstdFrames` / `assertReadableContainer`），`io.ts`、`parser.worker.ts`、
> `telemetry-stream.ts` 全部改调它。

- **现状**：`io.ts` 已有 `sniffTelemetryCodec`，但另有 3 份内联魔数：
  `parser.worker.ts:97-101`、`telemetry-stream.ts:35`、`tools/bench-telemetry-io.mjs:40`
- **改动**：抽 `src/telemetry/codec.ts`（导出 `sniff(buf)` / `isZstdFile()` / `isGzipFile()` / `decompressSync()`），
  上述 4 处统一调用；`io.ts` 里重复的常量迁过去
- **验收**：`grep -rn "0x1f\|0x28, 0xb5" src/ tools/` 只在 `codec.ts` 命中；`node tools/check-telemetry-io.mjs` 通过
- **分支**：`refactor/telemetry-codec`　**预估**：0.5d

### [x] P1-5 · zstd 校验和 + 多帧/截断防护 + 历史重写

> **2026-12-04 完成**：5a `zstdWriteParams()` 带 `ZSTD_c_checksumFlag`；5b `scanZstdFrames()`
> 校验「恰好一帧且帧尾=文件尾」（截断/拼接都抛错，验收脚本覆盖）；5c 全量重写 **4717/4717**
> 带 XXH64（`zstd -l` 显示 `Check: XXH64`，耗时 19 分钟，体积不变）。

拆三步做，顺序不能反。

**5a 写入开校验和**
- `io.ts:155-161` 的 `params` 加 `[ZSTD_c_checksumFlag]: 1`（`zlibConstants` 里已有该常量，取值方式同现有的 `zlibZstdLevelKey()`）
- 成本：+4 字节/文件，压缩耗时不变（实测 60→61ms）
- 同步更新 `io.ts` 头注释的表格（加一列"校验和"）

**5b 读取防护：整文件必须恰好一帧**
- 背景：Node 的 `zstdDecompressSync` / `createZstdDecompress` 遇到多帧拼接文件会**静默只解第一帧**
  （实测系统 zstd 解出 60.5MB，Node 出 30.2MB，且不报错）；截断文件在开启校验和后会抛 `checksum_wrong`，
  但多帧不会。
- 改动：在 `codec.ts` 加一个约 50 行的 zstd 帧扫描器（magic `28 B5 2F FD` → frame header descriptor →
  可选 FCS/dictID → 逐块 3 字节块头，直到 last-block 位），读取入口校验"帧数 == 1 且帧尾 == 文件尾"，
  否则抛明确错误；同时覆盖 skippable frame（`50 2A 4D 18`）不误判
- 验收：`node tools/check-telemetry-io.mjs` 里"人为截断 / `cat a.zst b.zst` 拼接"两个用例**必须抛错**；
  正常文件三态仍可读

**5c 历史文件重写（4717 个）**
- 新增 `tools/rewrite-telemetry-checksum.mjs`，逐文件：
  `read → zstdDecompressSync → sha256(raw) → zstdCompressSync(level 3, checksumFlag=1) → 再解压比 sha → tmp → rename`
  - 内置自校验（解压后 sha 必须与重写前一致，不一致立即中止且不覆盖原文件）
  - 支持 `--limit N` 先干跑，支持 `--dry-run`（只报告不写）
  - 串行执行（2 核机器，避免和线上任务抢 CPU）
- **执行顺序**：5a 合入 → 5c `--limit 20` 手工验 → 5b 合入 → 5c 全量（估计 10~20 分钟）
- **验收**：
  - `zstd -l <新文件>` 显示 `Check: XXH64`
  - 全量后随机抽 20 个文件：`sha256(解压内容)` 与重写前一致（脚本内断言已覆盖）
  - `du -sh game-data/telemetry-data` 基本不变（+4B/文件）
- **分支**：`feat/telemetry-zstd-checksum`（5a+5b）、`chore/telemetry-checksum-rewrite`（5c）　**预估**：1d + 运行窗口

### [x] P1-6 · 注释/文档与"worker 已默认关闭"对齐

> **2026-12-04 完成**：`reader.service.ts` / `io.ts` / `task.module.ts` / `worker-pool.service.ts` 四处改口径，
> 并注明 worker 保留观察期至 **2027-01-04**。`grep "worker 优先|主线程零阻塞"` 已无命中。

- **要改的 4 处**：
  1. `reader.service.ts:99-101` —— 现写"worker 优先，失败降级主线程"，实际默认 `pool.size === 0` 走主线程
  2. `io.ts:222-224` —— 现写"业务代码请用 read() —— 它走 worker，主线程零阻塞"
  3. `io.ts:24-31` —— 开头仍写"改为紧凑 JSON + gzip 后体积 1/19"（容器已换 zstd）
  4. `parser.worker.ts:56-64` —— 仍保留"回传全部事件、白名单不值得"的旧结论，与本文件底部的实测数据矛盾
- **另加**：`worker-pool.service.ts` 顶部注明"默认关闭，保留观察期至 **2027-01-04**，到期复盘去留（决策记录见本文 §0）"
- **验收**：`grep -rn "worker 优先\|主线程零阻塞" src/` 无命中；
  `docs/client/backend.md`、`docs/architecture-diagrams.md`、`docs/architecture.md` 里关于 worker 是否主路径的表述与新注释一致
- **分支**：`docs/telemetry-worker-default-off`　**预估**：0.5h

---

## 3. 验收脚本（新增）

项目目前 **0 个 jest 用例**（`find src -name '*.spec.ts'` 为空），所以不引入单测框架，改为一个可复跑的检查脚本：

`tools/check-telemetry-io.mjs`，退出码非 0 即失败，断言：

1. 三态可读：`.json.zst` / `.json.gz` / 明文 `.json` 都能被 `readTelemetryFile` 与 `readTelemetryFileAsync` 读出，且两者事件数一致
2. 截断的 `.zst` 必须抛错（P1-5b 后启用）
3. `cat a.zst b.zst` 拼接的文件必须抛错（P1-5b 后启用）
4. 写入 → 读回的往返一致（`writeTelemetryFile` + `readTelemetryFile`，事件数相同）
5. 新写文件带校验和（读 `zstd` 帧头 bit 判断，或直接断言 `stored` 比上次多 4 字节）

性能回归仍用 `tools/bench-telemetry-io.mjs`：

```bash
node tools/bench-telemetry-io.mjs --variant main-zstd --matches 12
```

对照基线（24 场 / 2 核 i5-8400T）：主线程 zstd 约 250ms/场、峰值 RSS 约 440MB。

---

## 4. 排期建议

| 时间 | 任务 |
|---|---|
| Day 1 上午 | **P0-1**（线上故障，优先合入 dev 并部署）、P0-2、P0-3 |
| Day 1 下午 | P1-4、P1-6 |
| Day 2 | P1-5a → 5c（`--limit 20`）→ 5b → 5c 全量 |

---

## 5. 不排期（已有数据证明不值得，勿再提）

| 方案 | 否掉的原因（实测） |
|---|---|
| worker 回传白名单（SLIM） | 只对"worker 开启"有效；worker 已默认关闭，前提消失。若 2027-01 复盘决定启用 worker，再单独评估 |
| 池=2 + 预取窗口 | 同上；且实测 RSS 从 888MB 涨到 1355MB |
| 换 Go / Rust / C++ 解析 | 泛型对象模型下 Go ≈ Node（376 vs 370ms）、Rust 慢 2.5 倍；只有改成 typed 才有收益，但那要连分析器 + 238MB detector 状态一起重写 |
| msgpack 容器 | 裸 msgpack 23.9MB 且解包 296ms ≈ `JSON.parse` 254ms；msgpack+zstd 体积更小但读没有更快 |
| `v8.serialize` + `transferList` 零拷贝 | `v8.deserialize` 257~308ms ≈ 现在的结构克隆反序列化，只省 IPC 的 ~10ms 拷贝 |
| zstd 字典压缩 | 实测体积可再降 25%，但字典必须与档案同寿命保存，长期可读性风险不值得 |
