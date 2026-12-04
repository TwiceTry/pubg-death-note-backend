/**
 * 把历史 `.json.gz` 遥测转成 `.json.zst`（可选：转完删掉原文件）。
 *
 * 默认 **dry-run**，只统计不落盘。真转要显式 `--apply`。
 *
 * ```bash
 * node tools/backfill-telemetry-zstd.mjs                    # 只统计
 * node tools/backfill-telemetry-zstd.mjs --apply --limit 50 # 先转 50 个试试
 * node tools/backfill-telemetry-zstd.mjs --apply            # 全量
 * ```
 *
 * 安全约束（缺一不可）：
 * 1. 解压 → 重新压缩 → **再解压回来比对 sha256**，一致才 rename
 * 2. 原子写（`.tmp` + `rename`），与被替换的实现同一套
 * 3. 删除原 `.gz` 必须显式 `--apply`，且只在比对通过之后
 * 4. 可中断：逐个文件处理，随时 Ctrl-C 不会留下半截文件
 *
 * 注意：不转也能跑 —— 读取侧按魔数三态识别（zstd / gzip / 明文）。这个脚本
 * 只为了「把磁盘从 8.6GB 压到 5.9GB」，不是功能前提。
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'game-data', 'telemetry-data');
const LEVEL = 3;

const argv = process.argv.slice(2);
const apply = argv.includes('--apply');
/**
 * `--keep-source`：转换但不删原 `.gz`。
 *
 * 需要它的场景：演练/受限环境里删除操作有闸门（一次 500 个就要人工确认），
 * 那就不如「先全量转出 .zst，再分批删源」，避免一半成功一半失败。
 */
const keepSource = argv.includes('--keep-source');
const limitArg = argv.indexOf('--limit');
const limit = limitArg >= 0 ? Number(argv[limitArg + 1]) : Infinity;

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const mb = (n) => (n / 1048576).toFixed(1);

function* telemetryFiles(dir) {
  for (const day of readdirSync(dir).sort()) {
    const sub = path.join(dir, day);
    let st;
    try {
      st = statSync(sub);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    for (const f of readdirSync(sub).sort()) {
      if (f.endsWith('.gz')) yield path.join(sub, f);
    }
  }
}

let n = 0,
  skipped = 0,
  failed = 0,
  before = 0,
  after = 0;
const t0 = Date.now();

for (const gzPath of telemetryFiles(DATA)) {
  if (n >= limit) break;
  const zstPath = gzPath.replace(/\.gz$/, '.zst');
  try {
    // 已经有 zst 就跳过（幂等：重复执行不会重复转换）
    try {
      statSync(zstPath);
      skipped++;
      continue;
    } catch {
      /* 没转过 */
    }

    const gzBuf = readFileSync(gzPath);
    const raw = zlib.gunzipSync(gzBuf);
    const packed = zlib.zstdCompressSync(raw, {
      params: { [zlib.constants.ZSTD_c_compressionLevel]: LEVEL },
    });

    // 回读校验：解压回来必须逐字节一致
    const back = zlib.zstdDecompressSync(packed);
    if (sha(back) !== sha(raw)) {
      throw new Error('回读不一致，跳过');
    }
    if (raw.length !== back.length) {
      throw new Error(`长度不一致 ${raw.length} vs ${back.length}`);
    }

    before += gzBuf.length;
    after += packed.length;

    if (apply) {
      const tmp = `${zstPath}.tmp`;
      writeFileSync(tmp, packed);
      renameSync(tmp, zstPath); // 原子
      if (!keepSource) unlinkSync(gzPath); // 只有校验通过才删原文件
    }
    n++;
    if (n % 200 === 0) {
      console.log(`  …${n} 个（${((Date.now() - t0) / 1000).toFixed(0)}s）`);
    }
  } catch (e) {
    failed++;
    if (failed <= 5) console.log(`  失败 ${path.basename(gzPath)}: ${e.message}`);
  }
}

console.log(
  `\n${apply ? '已转换' : '可转换（dry-run）'}：${n} 个 | 已有 zst 跳过 ${skipped} | 失败 ${failed}` +
    `\n体积：${mb(before)}MB → ${mb(after)}MB（${before ? ((1 - after / before) * 100).toFixed(1) : 0}% 更小）` +
    `\n耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s` +
    (apply ? '' : '\n\n加 --apply 才会真正写盘并删除原 .gz'),
);
