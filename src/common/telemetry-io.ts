import { closeSync, existsSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'fs';
import { gzipSync, gunzipSync } from 'zlib';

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
