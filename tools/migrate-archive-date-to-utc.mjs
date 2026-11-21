/**
 * 把 game-data 下的比赛/遥测文件按 **UTC 日期**重新归档。
 *
 * 背景：这批目录名是按 Asia/Shanghai 算的（旧逻辑）。现在归档口径改成 UTC，
 * 需要把已有文件挪到正确的目录，否则会出现「match-data 是 UTC、
 * telemetry-data 还是上海」这种同场文件分散在两个日期目录的情况。
 *
 * 两个目录的判定方式不同：
 *   · match-data     —— 读文件内的 `data.attributes.createdAt` 算 UTC 日期
 *   · telemetry-data —— 用 match-data 建好的 matchId → UTC 目录 映射
 *                        （telemetry 文件是 18MB 的大 JSON，不适合逐个解析；
 *                         而且用映射能保证两边目录严格一致）
 *
 * 默认 dry-run（只打印计划）。加 --apply 才真正移动。
 * 用 --only=match 或 --only=telemetry 可只处理一个。
 */
import fs from 'fs';
import path from 'path';

const ROOT = process.env.GAME_DATA_DIR || 'game-data';
const MATCH_DIR = path.join(ROOT, 'match-data');
const TELEMETRY_DIR = path.join(ROOT, 'telemetry-data');
const APPLY = process.argv.includes('--apply');
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? onlyArg.split('=')[1] : null;

/** 列出所有日期子目录 */
function dateDirs(base) {
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .filter((d) => {
      try {
        return fs.statSync(path.join(base, d)).isDirectory();
      } catch {
        return false;
      }
    })
    .sort();
}

/** 建 matchId → 该场 createdAt 的 UTC 日期 */
function buildMatchDayIndex() {
  const index = new Map();
  let parsed = 0;
  let skipped = 0;
  for (const dir of dateDirs(MATCH_DIR)) {
    const full = path.join(MATCH_DIR, dir);
    for (const f of fs.readdirSync(full)) {
      if (!f.endsWith('.json')) continue;
      const matchId = f.replace(/\.json$/, '');
      try {
        const o = JSON.parse(fs.readFileSync(path.join(full, f), 'utf8'));
        const ca = o?.data?.attributes?.createdAt;
        if (!ca) {
          skipped++;
          continue;
        }
        index.set(matchId, new Date(ca).toISOString().slice(0, 10));
        parsed++;
      } catch {
        skipped++;
      }
    }
  }
  return { index, parsed, skipped };
}

/** 规划 match-data 的移动 */
function planMatch() {
  const moves = [];
  for (const dir of dateDirs(MATCH_DIR)) {
    const full = path.join(MATCH_DIR, dir);
    for (const f of fs.readdirSync(full)) {
      if (!f.endsWith('.json')) continue;
      let utcDay;
      try {
        const o = JSON.parse(fs.readFileSync(path.join(full, f), 'utf8'));
        const ca = o?.data?.attributes?.createdAt;
        if (!ca) continue;
        utcDay = new Date(ca).toISOString().slice(0, 10);
      } catch {
        continue;
      }
      if (utcDay === dir) continue;
      moves.push({ from: path.join(full, f), to: path.join(MATCH_DIR, utcDay, f), oldDir: dir, utcDay, file: f });
    }
  }
  return moves;
}

/** 规划 telemetry-data 的移动（用 match-data 的映射） */
function planTelemetry(dayIndex) {
  const moves = [];
  let unmapped = 0;
  for (const dir of dateDirs(TELEMETRY_DIR)) {
    const full = path.join(TELEMETRY_DIR, dir);
    for (const f of fs.readdirSync(full)) {
      const m = f.match(/^(.*)\.json(\.gz)?$/);
      if (!m) continue;
      const matchId = m[1];
      const utcDay = dayIndex.get(matchId);
      if (!utcDay) {
        unmapped++;
        continue;
      }
      if (utcDay === dir) continue;
      moves.push({ from: path.join(full, f), to: path.join(TELEMETRY_DIR, utcDay, f), oldDir: dir, utcDay, file: f });
    }
  }
  return { moves, unmapped };
}

function report(name, moves, totalFiles) {
  console.log(`\n  ── ${name}`);
  console.log(`     文件数 ${totalFiles}｜需移动 ${moves.length} (${((moves.length / totalFiles) * 100).toFixed(1)}%)`);
  const byTarget = new Map();
  for (const m of moves) byTarget.set(m.utcDay, (byTarget.get(m.utcDay) ?? 0) + 1);
  const top = [...byTarget.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (top.length) console.log(`     目标分布前 5: ${top.map(([d, n]) => `${d}(${n})`).join('  ')}`);
}

function apply(name, moves) {
  let done = 0;
  let skipped = 0;
  const failed = [];
  fs.mkdirSync('logs', { recursive: true });
  const logPath = path.join('logs', `archive-migrate-${name}-${Date.now()}.log`);
  const log = [];
  for (const m of moves) {
    try {
      fs.mkdirSync(path.dirname(m.to), { recursive: true });
      if (fs.existsSync(m.to)) {
        skipped++;
        log.push(`SKIP ${m.oldDir}/${m.file} (目标已存在)`);
        continue;
      }
      fs.renameSync(m.from, m.to);
      done++;
      log.push(`MOVE ${m.oldDir}/${m.file} → ${m.utcDay}/${m.file}`);
    } catch (e) {
      failed.push({ file: m.file, err: e.message });
      log.push(`FAIL ${m.oldDir}/${m.file} :: ${e.message}`);
    }
  }
  fs.writeFileSync(logPath, log.join('\n'), 'utf8');
  console.log(`     执行: 移动 ${done} / 跳过 ${skipped} / 失败 ${failed.length}`);
  if (failed.length) for (const f of failed.slice(0, 3)) console.log(`       ✗ ${f.file}: ${f.err}`);
  console.log(`     日志: ${logPath}`);
  return failed.length;
}

function cleanupEmpty() {
  let removed = 0;
  for (const base of [MATCH_DIR, TELEMETRY_DIR]) {
    for (const dir of dateDirs(base)) {
      const full = path.join(base, dir);
      try {
        if (fs.readdirSync(full).length === 0) {
          fs.rmdirSync(full);
          removed++;
        }
      } catch {
        /* 忽略 */
      }
    }
  }
  if (removed) console.log(`\n  清理空目录: ${removed} 个`);
}

function main() {
  console.log(`  根目录: ${ROOT}`);
  console.log(`  模式: ${APPLY ? 'APPLY（会真的移动文件）' : 'dry-run（只打印计划）'}`);

  const { index: dayIndex, parsed, skipped } = buildMatchDayIndex();
  console.log(`  match-data 解析: ${parsed} 个（跳过 ${skipped}）`);

  let failCount = 0;

  if (!ONLY || ONLY === 'match') {
    const moves = planMatch();
    const total = dateDirs(MATCH_DIR).length ? countFiles(MATCH_DIR) : 0;
    report('match-data', moves, total);
    if (APPLY && moves.length) failCount += apply('match', moves);
  }

  if (!ONLY || ONLY === 'telemetry') {
    const { moves, unmapped } = planTelemetry(dayIndex);
    const total = countFiles(TELEMETRY_DIR);
    report('telemetry-data', moves, total);
    if (unmapped) console.log(`     ⚠ 无对应 match-data 的文件（不动）: ${unmapped}`);
    if (APPLY && moves.length) failCount += apply('telemetry', moves);
  }

  if (!APPLY) {
    console.log(`\n  这是 dry-run。确认无误后加 --apply 执行。`);
  } else {
    cleanupEmpty();
  }
  if (failCount) process.exit(1);
}

function countFiles(base) {
  let n = 0;
  for (const dir of dateDirs(base)) {
    const full = path.join(base, dir);
    for (const f of fs.readdirSync(full)) {
      if (f.endsWith('.json') || f.endsWith('.json.gz')) n++;
    }
  }
  return n;
}

main();
