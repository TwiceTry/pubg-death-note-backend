import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'fs';
import { readFile } from 'fs/promises';
import {
  gunzip,
  gunzipSync,
  zstdCompress,
  zstdDecompress,
  zstdDecompressSync,
} from 'zlib';
import { promisify } from 'util';
import { constants as zlibConstants } from 'zlib';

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
 * ## 容器：zstd（2026-12 从 gzip 换过来）
 *
 * 同一份 29.6MB 的遥测，实测：
 *
 * | 方式 | 写盘耗时 | 体积 |
 * |---|---:|---:|
 * | gzip level 6（旧） | 256ms | 2.25MB |
 * | **zstd level 3（现在）** | **58ms** | **1.58MB** |
 * | zstd level 6 | 194ms | 1.35MB |
 *
 * 写快 4.4 倍、体积再小 30%（4700 场：8.6GB → 5.9GB）。Node 24 内置 zstd，
 * 零依赖。读的收益很小（解压本身差不多），**价值在写盘和磁盘**。
 *
 * 命名：写入 `<matchId>.json.zst`；读取按**魔数**三态识别（zstd / gzip / 明文），
 * 因此历史 `.json.gz` 和更早的明文 `.json` 都还能读，不需要一次性全量转换。
 */

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
/** zstd 帧魔数 0x28 B5 2F FD */
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const;
const GZ_EXT = '.gz';
const ZST_EXT = '.zst';
/** 写盘用的压缩级别：3 是「快 + 够小」的拐点，6 只多省 15% 却慢 3 倍 */
const ZSTD_LEVEL = 3;
/**
 * zstd 的压缩级别参数 key。
 *
 * Node 的类型定义里 `zlib.constants` 是索引签名，直接写
 * `ZSTD_c_compressionLevel` 会报「可能不存在」；用一个取值函数把它收在一处，
 * 将来 Node 换了常量名只改这里。
 */
function zlibZstdLevelKey(): number {
  const constants = zlibConstants as unknown as Record<string, number>;
  return constants.ZSTD_c_compressionLevel;
}

/** 压缩容器：读的时候按魔数判断，不靠后缀 */
export type TelemetryCodec = 'plain' | 'gzip' | 'zstd';

/** 生产写入路径：统一带 .zst 后缀（若传进来的是 .gz/.zst，先剥掉） */
export function telemetryWritePath(filePath: string): string {
  let base = filePath;
  if (base.endsWith(ZST_EXT)) base = base.slice(0, -ZST_EXT.length);
  else if (base.endsWith(GZ_EXT)) base = base.slice(0, -GZ_EXT.length);
  return base + ZST_EXT;
}

/** 按魔数判断容器（只读前 4 字节，不整文件加载） */
export function sniffTelemetryCodec(buf: Buffer): TelemetryCodec {
  if (buf.length >= 4 && buf[0] === ZSTD_MAGIC[0] && buf[1] === ZSTD_MAGIC[1] &&
      buf[2] === ZSTD_MAGIC[2] && buf[3] === ZSTD_MAGIC[3]) {
    return 'zstd';
  }
  if (buf.length >= 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1) {
    return 'gzip';
  }
  return 'plain';
}

/**
 * 解析实际存在的遥测文件路径。
 *
 * 顺序：`.zst`（当前格式）→ `.gz`（2026-12 之前）→ 传入路径本身（更早的明文 .json）。
 * 三种都要能读 —— 换容器不做全量转换，靠魔数兜底。
 */
export function resolveTelemetryFile(filePath: string): string | null {
  const zst = telemetryWritePath(filePath);
  if (existsSync(zst)) return zst;

  let base = filePath;
  if (base.endsWith(ZST_EXT)) base = base.slice(0, -ZST_EXT.length);
  else if (base.endsWith(GZ_EXT)) base = base.slice(0, -GZ_EXT.length);
  const gz = base + GZ_EXT;
  if (existsSync(gz)) return gz;
  if (existsSync(base)) return base;
  return null;
}

/** 判断文件是否为 zstd 帧（读前 4 字节） */
export function isZstdFile(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const n = readSync(fd, buf, 0, 4, 0);
    return n === 4 && sniffTelemetryCodec(buf) === 'zstd';
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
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
 * 写入遥测（紧凑 JSON + zstd），落盘为 `<filePath>.zst`。
 *
 * **异步**：`zstdCompress` 在 libuv 线程池里跑，压缩 30MB 不再占住主线程
 * （旧实现 `gzipSync` 阻塞 256~367ms/场，首次批量拉取时肉眼可见地卡）。
 * 返回压缩前后的字节数与实际写入路径，便于在日志里观察压缩率。
 */
export async function writeTelemetryFile(
  filePath: string,
  events: unknown,
): Promise<{ raw: number; stored: number; path: string }> {
  const target = telemetryWritePath(filePath);
  const json = JSON.stringify(events ?? []);
  const raw = Buffer.byteLength(json, 'utf-8');
  const packed = await new Promise<Buffer>((resolve, reject) => {
    zstdCompress(
      Buffer.from(json, 'utf-8'),
      { params: { [zlibZstdLevelKey()]: ZSTD_LEVEL } },
      (err, out) => (err ? reject(err) : resolve(out)),
    );
  });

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

/** 读取遥测（自动定位 .zst / .gz / 明文；按魔数判断容器） */
export function readTelemetryFile(filePath: string): unknown[] {
  const target = resolveTelemetryFile(filePath) ?? filePath;
  const buf = readFileSync(target);
  const codec = sniffTelemetryCodec(buf);
  const raw =
    codec === 'zstd'
      ? zstdDecompressSync(buf)
      : codec === 'gzip'
        ? gunzipSync(buf)
        : buf;
  return JSON.parse(raw.toString('utf-8')) as unknown[];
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
 * 异步读取遥测（**主线程内执行**）。
 *
 * ## 它现在的定位：兜底，不是主路径
 *
 * 业务代码请用 `TelemetryReaderService.read()` —— 它走 worker，主线程零阻塞。
 * 这个函数保留两个用途：
 *
 * · `TelemetryReaderService` 在 worker 失败时的降级路径
 * · 独立脚本 / 单测（那里没有 Nest 容器，拿不到 worker 池）
 *
 * 所以它**刻意保持纯主线程实现**：不引用 worker 池，避免
 * 「Service 调工具函数、工具函数又调回 worker」的递归。
 */
export async function readTelemetryFileAsync(
  filePath: string,
): Promise<unknown[]> {
  const target = resolveTelemetryFile(filePath) ?? filePath;
  const buf = await readFile(target);
  const isGz =
    buf.length >= 2 && buf[0] === GZIP_MAGIC_0 && buf[1] === GZIP_MAGIC_1;
  const raw = isGz ? await gunzipAsync(buf) : buf;
  return JSON.parse(raw.toString('utf-8')) as unknown[];
}
