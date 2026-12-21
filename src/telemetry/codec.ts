import { closeSync, openSync, readSync } from 'fs';
import { constants as zlibConstants } from 'zlib';
import {
  gunzipSync,
  zstdDecompressSync,
  createGunzip,
  createZstdDecompress,
} from 'zlib';
import type { Transform } from 'stream';

/**
 * 遥测文件的**容器判定**（唯一实现处）。
 *
 * 2026-12 落盘从 gzip 换成 zstd 之后，判定逻辑散在四处：
 * `io.ts`、`parser.worker.ts`、`sniping/core/telemetry-stream.ts`、`tools/bench-telemetry-io.mjs`。
 * 散着写的代价是真实的：其中一处（`readTelemetryFileAsync`）漏了 zstd 分支，
 * 盘上 4717 个文件全是 `.zst`，默认读路径直接把二进制喂给 `JSON.parse` 报
 * `Unexpected token '('`。所以收成一处，谁要判定都调这里。
 *
 * 三种容器按**魔数**识别，不看后缀（历史文件的后缀不可靠）：
 *
 * ```
 * zstd   28 B5 2F FD
 * gzip   1F 8B
 * 其它   → 明文 JSON
 * ```
 */

export type TelemetryCodec = 'plain' | 'gzip' | 'zstd';

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd] as const;
const GZIP_MAGIC = [0x1f, 0x8b] as const;

/** 按前若干字节判断容器（传进来的 buf 至少要有 4 字节才可能判出 zstd） */
export function sniff(buf: Buffer): TelemetryCodec {
  if (
    buf.length >= 4 &&
    buf[0] === ZSTD_MAGIC[0] &&
    buf[1] === ZSTD_MAGIC[1] &&
    buf[2] === ZSTD_MAGIC[2] &&
    buf[3] === ZSTD_MAGIC[3]
  ) {
    return 'zstd';
  }
  if (buf.length >= 2 && buf[0] === GZIP_MAGIC[0] && buf[1] === GZIP_MAGIC[1]) {
    return 'gzip';
  }
  return 'plain';
}

const ZSTD_SKIPPABLE = [0x50, 0x2a, 0x4d, 0x18] as const;

/**
 * 扫描 zstd 帧结构，确认「整个文件恰好一帧、且帧尾正好是文件尾」。
 *
 * ## 为什么必须做
 *
 * Node 的 `zstdDecompressSync` / `createZstdDecompress` 遇到**多帧拼接**的文件
 * 会**静默只解第一帧**且不报错（实测 `cat a.zst b.zst` 系统 zstd 解出 60.5MB，
 * Node 只出 30.2MB）。截断文件在开了校验和之后会抛 `checksum_wrong`，
 * 但多帧不会 —— 于是「少了一半数据」这件事没有任何信号。
 *
 * 返回值里 `frames` 与 `consumed` 都要看：`frames === 1 && consumed === buf.length`
 * 才算正常。
 */
export function scanZstdFrames(buf: Buffer): {
  frames: number;
  consumed: number;
  reason?: string;
} {
  let off = 0;
  let frames = 0;

  while (off < buf.length) {
    // skippable frame：4 字节魔数 + 4 字节长度 + 内容
    if (
      buf.length - off >= 8 &&
      buf[off] === ZSTD_SKIPPABLE[0] &&
      buf[off + 1] === ZSTD_SKIPPABLE[1] &&
      buf[off + 2] === ZSTD_SKIPPABLE[2] &&
      buf[off + 3] === ZSTD_SKIPPABLE[3]
    ) {
      const size = buf.readUInt32LE(off + 4);
      off += 8 + size;
      if (off > buf.length)
        return { frames, consumed: buf.length, reason: 'skippable frame 越界' };
      continue;
    }

    if (
      buf.length - off < 5 ||
      buf[off] !== ZSTD_MAGIC[0] ||
      buf[off + 1] !== ZSTD_MAGIC[1] ||
      buf[off + 2] !== ZSTD_MAGIC[2] ||
      buf[off + 3] !== ZSTD_MAGIC[3]
    ) {
      return {
        frames,
        consumed: off,
        reason: `偏移 ${off} 处不是 zstd 帧魔数`,
      };
    }

    const fhd = buf[off + 4];
    const fcsFlag = fhd >> 6;
    const singleSegment = (fhd >> 5) & 1;
    const hasChecksum = ((fhd >> 2) & 1) === 1;
    const dictFlag = fhd & 3;

    let p = off + 5;
    if (!singleSegment) p += 1; // Window_Descriptor
    p += dictFlag === 0 ? 0 : dictFlag === 1 ? 1 : dictFlag === 2 ? 2 : 4;
    p +=
      fcsFlag === 0
        ? singleSegment
          ? 1
          : 0
        : fcsFlag === 1
          ? 2
          : fcsFlag === 2
            ? 4
            : 8;

    if (p > buf.length) return { frames, consumed: off, reason: '帧头越界' };

    // 逐块扫描：3 字节块头（last_block 1bit / block_type 2bit / block_size 21bit）
    for (;;) {
      if (p + 3 > buf.length)
        return { frames, consumed: off, reason: '块头越界（文件被截断）' };
      const h = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
      p += 3;
      const last = (h & 1) === 1;
      const type = (h >> 1) & 3;
      const size = h >> 3;
      if (type === 3)
        return { frames, consumed: off, reason: 'block_type=3（保留值）' };
      const payload = type === 1 ? 1 : size; // RLE 只占 1 字节
      p += payload;
      if (p > buf.length)
        return { frames, consumed: off, reason: '块内容越界（文件被截断）' };
      if (last) break;
    }

    if (hasChecksum) {
      p += 4;
      if (p > buf.length)
        return { frames, consumed: off, reason: '校验和越界（文件被截断）' };
    }

    frames++;
    off = p;
  }

  return { frames, consumed: off };
}

/**
 * 读文件头的魔数判断容器（只读前 4 字节）。
 *
 * 流式读取 / 大文件路径不该把整个文件读进内存再 `sniff` —— 这里读头部即可。
 * 读取失败（文件不存在/权限）返回 `null`，由调用方决定降级策略
 * （流式解析默认按明文继续，让上游的 `createReadStream` 抛真实错误）。
 *
 * **唯一实现处**：原来 `telemetry-stream.ts` 自己写了一份 `sniffFile`，
 * 2026-12-16（H6）收敛到这里。
 */
export function sniffFileCodec(filePath: string): TelemetryCodec | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const n = readSync(fd, buf, 0, 4, 0);
    return n > 0 ? sniff(buf.subarray(0, n)) : 'plain';
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * 读取前的容器级校验：zstd 必须是**恰好一帧**且帧尾等于文件尾。
 * gzip / 明文不做额外检查（gzip 自带 CRC，截断会自己抛错）。
 */
export function assertReadableContainer(buf: Buffer): void {
  if (sniff(buf) !== 'zstd') return;
  const r = scanZstdFrames(buf);
  if (r.frames !== 1 || r.consumed !== buf.length) {
    throw new Error(
      `遥测文件不是单个完整 zstd 帧（帧数=${r.frames}，解析到 ${r.consumed}/${buf.length} 字节` +
        `${r.reason ? `，${r.reason}` : ''}）—— 可能是拼接或截断`,
    );
  }
}

/** 同步解压（worker 线程、脚本里用；主线程请用异步版） */
export function decompressSync(buf: Buffer): Buffer {
  const codec = sniff(buf);
  if (codec === 'zstd') return zstdDecompressSync(buf);
  if (codec === 'gzip') return gunzipSync(buf);
  return buf;
}

/** gzip 的流式解压（`telemetry-stream` 用） */
export function gzipStream(): Transform {
  return createGunzip();
}

/** zstd 的流式解压 */
export function zstdStream(): Transform {
  return createZstdDecompress();
}

/**
 * 写入 zstd 时的压缩参数。
 *
 * level 3 是「快 + 够小」的拐点（29.6MB：level 1 42ms/1.61MB、3 58ms/1.58MB、
 * 6 194ms/1.35MB）；`ZSTD_c_checksumFlag` 让每帧带 XXH64 —— 多 4 字节，
 * 换来「文件被截断/篡改时解压直接报错」，而不是悄悄少一截数据。
 */
export function zstdWriteParams(): Record<string, number> {
  const c = zlibConstants as unknown as Record<string, number>;
  return { [c.ZSTD_c_compressionLevel]: 3, [c.ZSTD_c_checksumFlag]: 1 };
}

/** 与 `zstdWriteParams()` 配套：判断新文件的校验和是否开着（测试用） */
export function hasChecksumFlag(frameHeader: Buffer): boolean {
  // 帧头描述符的第 2 位 = Content_Checksum_flag
  return frameHeader.length > 4 && (frameHeader[4] & 0b100) !== 0;
}
