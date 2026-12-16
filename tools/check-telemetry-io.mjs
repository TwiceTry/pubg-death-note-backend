/**
 * 遥测 IO 的验收脚本（项目没有 jest，用它兜住「改了读路径却没人验」）。
 *
 * 退出码非 0 即失败。断言：
 *   1. 三态可读（zstd / gzip / 明文），且 `readTelemetryFile` 与 `readTelemetryFileAsync` 结果一致
 *   2. 截断的 `.zst` 必须抛错
 *   3. 两个 `.zst` 拼接的文件必须抛错（多帧防护）
 *   4. 写入 → 读回往返一致
 *   5. 新写的文件带 XXH64 校验和
 *
 * ```bash
 * node tools/check-telemetry-io.mjs
 * ```
 *
 * 为什么要它：2026-12 换容器时，`readTelemetryFileAsync` 漏了 zstd 分支 ——
 * 盘上 4717 个文件全是 `.zst`，默认读路径把二进制喂给 `JSON.parse`，
 * 报 `Unexpected token '('`，整条解析链全量失效。这个脚本就是为了让这种
 * 「只改了一处、另一处忘了」的漏改当场红。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

/**
 * 直接 import TS 源码（2026-12-16 起）。
 *
 * 原来读 `dist/telemetry/*.js`，但生产镜像已不再构建 `dist`（Bun 直跑 TS），
 * 于是这个脚本在镜像里根本跑不起来。`io.ts` / `codec.ts` 是纯函数模块
 * （不依赖 Nest DI），Bun 能直接执行 —— 用 `bun tools/check-telemetry-io.mjs`。
 *
 * Node 跑不了 TS，所以下面显式提示。
 */
if (!process.versions.bun) {
  console.error(
    '请用 Bun 运行：bun tools/check-telemetry-io.mjs\n' +
      '（脚本直接 import src/telemetry/*.ts；Node 无法执行 TS 源码）',
  );
  process.exit(2);
}
const io = await import(path.join(ROOT, 'src/telemetry/io.ts'));
const codec = await import(path.join(ROOT, 'src/telemetry/codec.ts'));

const dir = mkdtempSync(path.join(tmpdir(), 'pdn-io-'));
let failed = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failed++;
};

const EVENTS = [
  { _T: 'LogMatchStart', n: 1, s: 'x'.repeat(200) },
  { _T: 'LogPlayerKill', n: 2, s: 'y'.repeat(200) },
];

// ---------- 准备三种容器 ----------
const base = path.join(dir, 'sample.json');
const json = JSON.stringify(EVENTS);
writeFileSync(base, json); // 明文
const gzPath = `${base}.gz`;
writeFileSync(gzPath, zlib.gzipSync(Buffer.from(json)));
const zstPath = `${base}.zst`;
writeFileSync(
  zstPath,
  zlib.zstdCompressSync(Buffer.from(json), {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 },
  }),
);

// ---------- 1. 三态 + 同步/异步一致 ----------
for (const [label, p] of [
  ['明文', base],
  ['gzip', gzPath],
  ['zstd', zstPath],
]) {
  const sync = io.readTelemetryFile(p);
  const async_ = await io.readTelemetryFileAsync(p);
  ok(
    `${label}：同步/异步都读出 ${EVENTS.length} 条且一致`,
    sync.length === EVENTS.length && JSON.stringify(sync) === JSON.stringify(async_),
    `sync=${sync.length} async=${async_.length}`,
  );
}

// ---------- 4. 写入 → 读回 ----------
const writeBase = path.join(dir, 'roundtrip.json');
const w = await io.writeTelemetryFile(writeBase, EVENTS);
const back = io.readTelemetryFile(writeBase);
ok('写入→读回一致（zstd）', JSON.stringify(back) === JSON.stringify(EVENTS), w.path);

// ---------- 5. 校验和 ----------
const frame = readFileSync(w.path).subarray(0, 8);
ok('新文件带 XXH64 校验和', codec.hasChecksumFlag(frame), frame.subarray(0, 5).toString('hex'));

// ---------- 2. 截断必须抛错 ----------
const truncated = path.join(dir, 'trunc.json.zst');
const full = readFileSync(w.path);
writeFileSync(truncated, full.subarray(0, Math.max(8, Math.floor(full.length * 0.6))));
let truncThrew = false;
try {
  io.readTelemetryFile(truncated);
} catch {
  truncThrew = true;
}
ok('截断的 .zst 抛错', truncThrew);

// ---------- 3. 多帧拼接必须抛错 ----------
const multi = path.join(dir, 'multi.json.zst');
writeFileSync(multi, Buffer.concat([full, full]));
let multiThrew = false;
try {
  io.readTelemetryFile(multi);
} catch {
  multiThrew = true;
}
ok('两个 .zst 拼接抛错（多帧防护）', multiThrew);

// ---------- 清理 ----------
if (!process.env.KEEP_TMP) rmSync(dir, { recursive: true, force: true });

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);
