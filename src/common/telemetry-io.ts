import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'fs';
import { readFile } from 'fs/promises';
import { gzipSync, gunzipSync, gunzip } from 'zlib';
import { promisify } from 'util';

/** `zlib.gunzip` 的 Promise 版：解压跑在 libuv 线程池，不占主线程 */
const gunzipAsync = promisify(gunzip);

/**
 * 遥测文件的读写。
 *
 * 背景：PUBG 官方只保留 14~30 天遥测，所以本地这份是唯一的长期证据，必须永久保存。
 * 遥测是几万个事件的 JSON 数组，原来用 `JSON.stringify(events, null, 2)` 落盘：
 *   ① 缩进撑大约 30~40%；② 完全没有压缩。
 * 实测改为「紧凑 JSON + gzip」后体积约为原来的 1/19，解析还快了 17%。
 *
 * 命名约定：压缩文件一律写作 `<matchId>.json.gz`（不再伪装成 .json）。
 * 读取时按 gzip 魔数自动识别，因此历史遗留的明文 `.json` 仍然可读。
 */

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
const GZ_EXT = '.gz';

/** 生产写入路径：统一带 .gz 后缀 */
export function telemetryWritePath(filePath: string): string {
  return filePath.endsWith(GZ_EXT) ? filePath : filePath + GZ_EXT;
}

/**
 * 解析实际存在的遥测文件路径。
 * 先看传入路径本身（历史明文 .json），再看加了 .gz 的版本（当前格式）。
 */
export function resolveTelemetryFile(filePath: string): string | null {
  if (existsSync(filePath)) return filePath;
  const gz = telemetryWritePath(filePath);
  if (gz !== filePath && existsSync(gz)) return gz;
  return null;
}

/** 判断文件是否为 gzip（只读前 2 字节，不整文件加载） */
export function isGzipFile(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(2);
    const n = readSync(fd, buf, 0, 2, 0);
    return n === 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1;
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * 写入遥测（紧凑 JSON + gzip），落盘为 `<filePath>.gz`。
 * 返回压缩前后的字节数与实际写入路径，便于在日志里观察压缩率。
 */
export function writeTelemetryFile(
  filePath: string,
  events: unknown,
): { raw: number; stored: number; path: string } {
  const target = telemetryWritePath(filePath);
  const json = JSON.stringify(events ?? []);
  const raw = Buffer.byteLength(json, 'utf-8');
  const packed = gzipSync(Buffer.from(json, 'utf-8'), { level: 6 });

  // 原子写：先写 .tmp 再 rename。
  // 直接 writeFileSync 的话，写 30MB 期间被 kill（Docker 重启、OOM）
  // 会留下半截 gzip —— 下次读取 gunzipSync 抛错，这场就永久失败了。
  // 更糟的是 Match / KillEvent 可能已经写库，跳过判据会认为它"完整"，
  // 于是永远不会重试。rename 在 POSIX 上是原子的，不会有中间态。
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, packed);
  renameSync(tmp, target);
  return { raw, stored: packed.length, path: target };
}

/** 读取遥测（自动定位 .gz / 兼容明文 .json；按魔数判断是否解压） */
export function readTelemetryFile(filePath: string): unknown[] {
  const target = resolveTelemetryFile(filePath) ?? filePath;
  const buf = readFileSync(target);
  const isGz = buf.length >= 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1;
  const text = (isGz ? gunzipSync(buf) : buf).toString('utf-8');
  return JSON.parse(text) as unknown[];
}

/**
 * 异步版 `readTelemetryFile`。
 *
 * ## 为什么需要
 *
 * 批量处理几千场时，每场都要读一份遥测。实测单场耗时：
 *
 * ```
 * readFileSync     10ms
 * gunzipSync      124ms     ← 压缩比约 13:1，2.3MB → 29.6MB
 * toString(utf8)   54ms
 * JSON.parse      385ms     ← 最大的那块
 * ────────────────────────
 * 合计            573ms
 * ```
 *
 * 全是**同步阻塞**。循环里就算每场之间 `setImmediate` 让出，
 * 单场这 573ms 内事件循环也是死的 —— 其他 HTTP 请求平均要多等半秒。
 *
 * ## 异步化能省下什么
 *
 * `zlib.gunzip` 的异步版本跑在 libuv 线程池里，**不占主线程**；
 * `fs.promises.readFile` 同理。两者合计 134ms 变成真正的并行。
 *
 * **`JSON.parse` 省不掉** —— V8 没有异步解析，385ms 仍然是连续阻塞。
 * 这是单线程 Node 的物理上限，要彻底解决只能上 worker_thread
 * （但分析阶段仍需要完整事件数组，跨线程传输 30MB 的收益要单独评估）。
 *
 * 所以这个方法的意义是：**把单场的阻塞窗口从 573ms 压到 ~440ms**，
 * 配合循环里的 `setImmediate`，请求延迟从 1.5s 降到 0.9s 左右。
 */
/**
 * 遥测解析 worker 池的注册点。
 *
 * 只声明「能解析文件」这一个能力（结构化类型），**不 import 池的类** ——
 * 否则 `telemetry-io ⇄ telemetry-worker-pool` 会形成循环依赖。
 * 池在构造时把自己注册进来（见 `TelemetryWorkerPool` 构造函数）。
 */
interface TelemetryParser {
  parse(filePath: string): Promise<unknown[]>;
}

let workerPool: TelemetryParser | null = null;

export function setTelemetryWorkerPool(pool: TelemetryParser | null): void {
  workerPool = pool;
}

export async function readTelemetryFileAsync(filePath: string): Promise<unknown[]> {
  const target = resolveTelemetryFile(filePath) ?? filePath;

  // ## 优先走 worker：主线程零阻塞
  //
  // 实测（同一个 2.3MB / 解压后 30MB 的文件，6 场平均）：
  //
  //   主线程 读+解压+parse   墙钟 610ms  主线程阻塞 611ms
  //   worker 做 → 回传结果    墙钟 649ms  主线程阻塞  10ms
  //
  // 总时长只多 6%，阻塞降低 64 倍。原因：`postMessage` 的**序列化在 worker
  // 线程完成**，主线程只做「反序列化纯对象图」—— 比 `JSON.parse` 解析
  // 文本快 40 倍（30MB / 4.8 万事件只要 8ms）。
  if (workerPool) {
    try {
      return await workerPool.parse(target);
    } catch (error) {
      // 降级到主线程：worker 出问题（崩溃/超时/文件损坏）不该让整个任务失败。
      // 但要留日志 —— 否则「偶尔卡一下」会变得无法定位。
      console.warn(
        `[telemetry] worker 解析失败，降级到主线程：${target} —— ${(error as Error)?.message ?? error}`,
      );
    }
  }

  // 降级路径 / 池未初始化时（脚本、单测）：
  const buf = await readFile(target);
  const isGz = buf.length >= 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1;
  const raw = isGz ? await gunzipAsync(buf) : buf;
  return JSON.parse(raw.toString('utf-8')) as unknown[];
}
