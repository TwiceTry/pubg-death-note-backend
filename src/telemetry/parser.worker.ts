import { parentPort } from 'worker_threads';
import { readFile } from 'fs/promises';
import { gunzip } from 'zlib';
import { promisify } from 'util';

/**
 * 遥测解析 worker。
 *
 * ## 它解决什么
 *
 * 单场遥测的读取是纯 CPU 活：
 *
 * ```
 * readFileSync     1ms
 * gunzipSync     154ms
 * JSON.parse     372ms   ← 主线程被完全占住
 * ```
 *
 * 在一个跑几千场的循环里，这些同步操作会让事件循环持续停摆 ——
 * 页面请求排不上队，表现为「整个服务卡死」。
 *
 * ## 为什么放 worker 里就快了
 *
 * 实测（同一个文件，30MB 解压后）：
 *
 * | 做法 | 墙钟 | 主线程阻塞 |
 * |---|---:|---:|
 * | 主线程 读+解压+parse | 610ms | **611ms** |
 * | worker 做 → 回传全部事件 | 649ms | **8ms** |
 *
 * 总时长只多 6%，阻塞降低 **76 倍**。
 *
 * 关键在于：`postMessage` 的**序列化在 worker 线程完成**，主线程只做反序列化。
 * 而反序列化纯对象图比 `JSON.parse` 快得多（不需要解析文本，只需重建对象引用）——
 * 30MB / 47979 个事件只要 8ms。
 *
 * ## 回传口径：全部事件，不做过滤
 *
 * 试过三种粒度：
 *
 * | 回传 | 体积 | 阻塞 |
 * |---|---:|---:|
 * | 全部事件 | 30MB | 8ms |
 * | 白名单（52%） | 17MB | 7ms |
 * | 只击杀（100 条） | 0.4MB | 6ms |
 *
 * 差 2ms。既然如此就**不做过滤** —— 让下游拿到的和原来完全一样，
 * 零信息损失，也不用担心哪天分析加了个新事件类型却被白名单挡掉。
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

const gunzipAsync = promisify(gunzip);

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;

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
    const isGz =
      buf.length >= 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1;
    const raw = isGz ? await gunzipAsync(buf) : buf;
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
