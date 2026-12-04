/**
 * 把历史遥测重写一遍，让每个 zstd 帧带上 **XXH64 校验和**。
 *
 * 为什么：`zstdWriteParams()` 从 2026-12 起给新文件开校验和（+4 字节），
 * 但盘上 4717 个历史文件是之前写的、没有校验和 —— 截断时只能靠帧扫描发现，
 * 块级数据损坏（位翻转）则没有信号。重写一遍补上。
 *
 * ```bash
 * node tools/rewrite-telemetry-checksum.mjs --dry-run --limit 20   # 看看体积变化
 * node tools/rewrite-telemetry-checksum.mjs --limit 20             # 真写 20 个
 * node tools/rewrite-telemetry-checksum.mjs                        # 全量
 * ```
 *
 * 安全约束：
 * 1. 解压 → 重压 → **再解压比对 sha256**，一致才 rename（不一致立即中止，不覆盖原文件）
 * 2. 原子写（`.tmp` + `rename`）
 * 3. 串行（2 核机器，避免和线上任务抢 CPU）
 * 4. 已经带校验和的文件跳过（幂等，可中断重跑）
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'game-data', 'telemetry-data');
const LEVEL = 3;

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const dryRun = has('dry-run');
const limit = Number(arg('limit', Number.MAX_SAFE_INTEGER));

const sha = (b) => createHash('sha256').update(b).digest('hex');
/** 帧头描述符第 2 位 = Content_Checksum_flag（见 spec） */
const hasChecksum = (buf) => buf.length > 4 && (buf[4] & 0b100) !== 0;

let n = 0;
let skipped = 0;
let failed = 0;
let before = 0;
let after = 0;
const t0 = Date.now();

for (const day of readdirSync(DATA).sort()) {
  const dir = path.join(DATA, day);
  let st;
  try {
    st = statSync(dir);
  } catch {
    continue;
  }
  if (!st.isDirectory()) continue;

  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.zst') || n >= limit) continue;
    const p = path.join(dir, f);
    try {
      const buf = readFileSync(p);
      if (hasChecksum(buf)) {
        skipped++;
        continue;
      }
      const raw = zlib.zstdDecompressSync(buf);
      const srcHash = sha(raw);
      const packed = zlib.zstdCompressSync(raw, {
        params: {
          [zlib.constants.ZSTD_c_compressionLevel]: LEVEL,
          [zlib.constants.ZSTD_c_checksumFlag]: 1,
        },
      });
      // 自校验：重压后解压回来必须逐字节一致，否则不覆盖原文件
      if (sha(zlib.zstdDecompressSync(packed)) !== srcHash) {
        throw new Error('重写后内容不一致，已跳过');
      }
      before += buf.length;
      after += packed.length;
      if (!dryRun) {
        const tmp = `${p}.tmp`;
        writeFileSync(tmp, packed);
        renameSync(tmp, p); // 原子
      }
      n++;
      if (n % 200 === 0) console.log(`  …${n} 个（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
    } catch (e) {
      failed++;
      if (failed <= 5) console.log(`  失败 ${f}: ${e.message}`);
    }
  }
  if (n >= limit) break;
}

console.log(
  `\n${dryRun ? '可重写（dry-run）' : '已重写'}：${n} 个 | 已有校验和跳过 ${skipped} | 失败 ${failed}` +
    `\n体积：${(before / 1048576).toFixed(1)}MB → ${(after / 1048576).toFixed(1)}MB` +
    `（每个 +4 字节校验和）\n耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`,
);
