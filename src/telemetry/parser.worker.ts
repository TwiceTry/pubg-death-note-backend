import { parentPort } from 'worker_threads';
import { readFile } from 'fs/promises';
import { gunzipSync, zstdDecompressSync } from 'zlib';

/**
 * 遥测解析 worker。
 *
 * ## 它解决什么
 *
 * 单场遥测的读取是纯 CPU 活：
 *
 * ```
 * readFileSync      1ms
 * gunzipSync       85ms   ← 同步解压；异步版（chunked 实现）实测 120~143ms
 * toString          5ms
 * JSON.parse      263ms   ← 主线程被完全占住
 * ```
 *
 * 在一个跑几千场的循环里，这些同步操作会让事件循环持续停摆 ——
 * 页面请求排不上队，表现为「整个服务卡死」。
 *
 * ## 它到底改善了什么（2026-12 重测，原结论错了一处）
 *
 * 旧注释写「主线程阻塞从 611ms 降到 8ms」—— **那 8ms 只是反序列化一段**，
 * 不是 worker 链路的阻塞总量。三路独立测量互证，回传 30MB / 4.8 万事件对象
 * 的真实代价是 **300~450ms**：
 *
 * | 测法 | 结果 |
 * |---|---:|
 * | `structuredClone(events)` 单次 | 316~445ms |
 * | `v8.serialize` 107~115ms + `v8.deserialize` 257~308ms | 合计 360~420ms |
 * | worker 端到端 − 内部分段（`tools/bench-telemetry-io.mjs`） | 388~419ms |
 *
 * 实测（8 场固定样本，30MB 解压后；`tools/bench-telemetry-io.mjs`）：
 *
 * | 做法 | 墙钟/场 | 主线程阻塞/场 | 最长单次停顿 |
 * |---|---:|---:|---:|
 * | 主线程 读+解压+parse | **273ms** | 273ms（整段同步） | ~390ms |
 * | worker（异步解压，旧实现） | 717ms | 289ms | 299ms |
 * | worker（同步解压，现在） | **630ms** | 274ms | 327ms |
 *
 * **结论要说清楚**：阻塞总量**基本没变**（274 vs 289 vs 273），变的是形状 ——
 * 从「读盘/解压/parse 多段连续阻塞」变成「每场一次 300~400ms 的克隆长停顿」；
 * 而全链路**比主线程直读慢 2.6 倍**。
 *
 * 所以 worker 的价值不是「省掉阻塞」，而是：
 * · 把阻塞点集中到一次 `postMessage` 回调里，**可预期**（不会散落在同步循环各处）
 * · 读盘 / 解压 / `JSON.parse` 这段不再占主线程（给多 worker 并行留了余地）
 *
 * 对**没有交互压力的后台批量解析**，主线程直读其实是更快的选择。
 *
 * ## 回传口径：全部事件，不做过滤
 *
 * 三种粒度的差距，量级和「体积」不成正比 —— 克隆开销主要在**对象个数**，
 * 不在字节数（30MB→17MB 省不到 1/4 的时间，100 条那条省得明显但信息不够）：
 *
 * | 回传 | 体积 | 阻塞（本轮实测口径） |
 * |---|---:|---:|
 * | 全部事件 | 30MB | ~300–450ms |
 * | 白名单（52%） | 17MB | 略低（同量级） |
 * | 只击杀（100 条） | 0.4MB | 明显更低，但下游要更多事件类型 |
 *
 * 仍然**不做过滤** —— 让下游拿到的和原来完全一样，零信息损失，
 * 也不用担心哪天分析加了个新事件类型却被白名单挡掉。
 *
 * ## 职责边界
 *
 * 这个 worker **只做「读文件 → 解压 → parse」**，不碰数据库、不碰算法状态。
 *
 * 之所以不把分析也搬进来：`analyzeMatch` 依赖 detector 的内存状态
 * （238MB，跨场累积），跨线程管理成本远大于收益；而且它只占 42ms。
 */

interface ParseRequest {
  id: number;
  /** 已由主线程解析好的真实路径（.json 或 .json.gz 都存在的情况在那边判断） */
  filePath: string;
}

interface ParseSuccess {
  id: number;
  ok: true;
  events: unknown[];
  /** 解压后字节数，用于日志与容量观察 */
  bytes: number;
  /** READ_PROFILE=1 时的内部分段耗时 */
  detail?: string;
}

interface ParseFailure {
  id: number;
  ok: false;
  error: string;
}


const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
/** zstd 帧魔数 0x28 B5 2F FD（2026-12 起遥测用 zstd 落盘） */
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const;

if (!parentPort) {
  throw new Error('telemetry-parser.worker 必须作为 worker_thread 运行');
}

const port = parentPort;

// 内部是 async（要 await 读文件/解压），但 EventEmitter 的监听器签名期望 void。
// 这里刻意保留 async —— 错误已经在函数体内的 try/catch 里全部兜住，
// 不会产生悬空的 rejection，所以这条规则在这个位置不适用。
// eslint-disable-next-line @typescript-eslint/no-misused-promises
port.on('message', async (req: ParseRequest) => {
  const reply = (msg: ParseSuccess | ParseFailure) => port.postMessage(msg);

  const prof: Record<string, number> = {};
  const tick = (k: string) => {
    if (process.env.READ_PROFILE === '1') prof[k] = Date.now();
  };

  try {
    tick('t0');
    const buf = await readFile(req.filePath);
    tick('t1');

    // 按魔数判断是否需要解压（和解压前的实现保持一致：
    // 历史遗留的明文 .json 仍然可读）
    const isZstd =
      buf.length >= 4 &&
      buf[0] === ZSTD_MAGIC[0] &&
      buf[1] === ZSTD_MAGIC[1] &&
      buf[2] === ZSTD_MAGIC[2] &&
      buf[3] === ZSTD_MAGIC[3];
    const isGz =
      buf.length >= 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1;
    /**
     * 这里用**同步**解压。
     *
     * 异步 `zlib.gunzip` 走 libuv 线程池、内部是 chunked 实现，实测比同步慢一倍
     * （同一份 30MB：异步 120~143ms vs 同步 53~81ms）。而 worker 线程里没有别的
     * 事情可以跟它重叠 —— 异步只多两次线程池往返。
     *
     * 前提：一个 worker 同时只处理一个请求（`TelemetryWorkerPool` 的 pool 语义就是
     * 这样，`pending` 每个 worker 至多一条），所以同步阻塞它自己是安全的。
     */
    const raw = isZstd ? zstdDecompressSync(buf) : isGz ? gunzipSync(buf) : buf;
    tick('t2');

    const text = raw.toString('utf-8');
    tick('t3');

    const events = JSON.parse(text) as unknown[];
    tick('t4');

    // READ_PROFILE=1 时附带分段耗时（默认 undefined，响应结构与原来一致）。
    //
    // 注意：这里测不到 `postMessage` 的序列化开销 —— 它在 reply() 返回之后
    // 才发生，要测只能再发一条消息，那样反而干扰测量。
    // 需要看端到端差异时，用 `[读取计时]`（主线程侧）对比这里的内部耗时即可。
    const detail =
      prof.t4 === undefined
        ? undefined
        : `read=${prof.t1 - prof.t0} gunzip=${prof.t2 - prof.t1} ` +
          `toString=${prof.t3 - prof.t2} parse=${prof.t4 - prof.t3}`;

    reply({ id: req.id, ok: true, events, bytes: raw.length, detail });
  } catch (error) {
    reply({
      id: req.id,
      ok: false,
      error: (error as Error)?.message ?? String(error),
    });
  }
});
