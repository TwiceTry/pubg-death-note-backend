/**
 * 把 game-data/match-data 下的比赛文件按 **UTC 日期**重新归档。
 *
 * 背景：这批目录名是按 Asia/Shanghai 算的（旧逻辑）。现在改成 UTC，
 * 需要把已有文件挪到正确的目录，否则「目录口径」会出现新旧两套。
 *
 * 默认 dry-run（只打印计划）。加 --apply 才真正移动。
 *
 * 安全性：
 *   · 文件名是 matchId.json，全局唯一 —— 合并目录不会冲突（已实测 0 重名）
 *   · 同分区 rename 是元数据操作，4000 个文件约 1-2 秒
 *   · 移动前会校验目标不存在，遇到冲突就跳过并记录
 */
import fs from 'fs';
import path from 'path';

const BASE = process.env.GAME_DATA_DIR
  ? path.join(process.env.GAME_DATA_DIR, 'match-data')
  : 'game-data/match-data';
const APPLY = process.argv.includes('--apply');

function main() {
  if (!fs.existsSync(BASE)) {
    console.error(`  ✗ 目录不存在: ${BASE}`);
    process.exit(1);
  }

  const dirs = fs.readdirSync(BASE).filter((d) => {
    try {
      return fs.statSync(path.join(BASE, d)).isDirectory();
    } catch {
      return false;
    }
  });

  /** @type {Array<{from:string,to:string,file:string,utcDay:string,oldDir:string}>} */
  const moves = [];
  let total = 0;
  let noCreatedAt = 0;
  let parseError = 0;

  for (const dir of dirs) {
    const full = path.join(BASE, dir);
    for (const f of fs.readdirSync(full)) {
      if (!f.endsWith('.json')) continue;
      total++;
      let createdAt;
      try {
        const o = JSON.parse(fs.readFileSync(path.join(full, f), 'utf8'));
        createdAt = o?.data?.attributes?.createdAt;
      } catch {
        parseError++;
        continue;
      }
      if (!createdAt) {
        noCreatedAt++;
        continue;
      }
      const utcDay = new Date(createdAt).toISOString().slice(0, 10);
      if (utcDay === dir) continue; // 已在正确的目录
      moves.push({
        from: path.join(full, f),
        to: path.join(BASE, utcDay, f),
        file: f,
        utcDay,
        oldDir: dir,
      });
    }
  }

  console.log(`  扫描目录: ${BASE}`);
  console.log(`  日期目录: ${dirs.length} 个`);
  console.log(`  json 文件: ${total} 个`);
  if (parseError) console.log(`  ⚠ 解析失败: ${parseError}`);
  if (noCreatedAt) console.log(`  ⚠ 缺 createdAt: ${noCreatedAt}`);
  console.log(`  需要移动: ${moves.length} 个 (${((moves.length / total) * 100).toFixed(1)}%)`);

  // 按目标目录汇总
  const byTarget = new Map();
  for (const m of moves) byTarget.set(m.utcDay, (byTarget.get(m.utcDay) ?? 0) + 1);
  console.log(`\n  目标目录分布（前 10）:`);
  for (const [d, n] of [...byTarget.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    console.log(`    ${d}  ←  ${n} 个`);
  }

  if (!APPLY) {
    console.log(`\n  这是 dry-run。确认无误后加 --apply 执行。`);
    console.log(`  样例（前 5）:`);
    for (const m of moves.slice(0, 5)) {
      console.log(`    ${m.oldDir}/${m.file.slice(0, 8)}…  →  ${m.utcDay}/`);
    }
    return;
  }

  // ---- 执行 ----
  let done = 0;
  let skipped = 0;
  const failed = [];
  const logPath = path.join('logs', `archive-migrate-${Date.now()}.log`);
  fs.mkdirSync('logs', { recursive: true });
  const log = [];

  for (const m of moves) {
    try {
      fs.mkdirSync(path.dirname(m.to), { recursive: true });
      if (fs.existsSync(m.to)) {
        skipped++;
        log.push(`SKIP ${m.oldDir}/${m.file} → ${m.utcDay}/${m.file} (目标已存在)`);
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
  console.log(`\n  移动完成: ${done} 个 / 跳过 ${skipped} / 失败 ${failed.length}`);
  if (failed.length) for (const f of failed.slice(0, 5)) console.log(`    ✗ ${f.file}: ${f.err}`);
  console.log(`  回滚日志: ${logPath}`);

  // 清理空目录（只删完全空的）
  let removed = 0;
  for (const dir of dirs) {
    const full = path.join(BASE, dir);
    try {
      if (fs.existsSync(full) && fs.readdirSync(full).length === 0) {
        fs.rmdirSync(full);
        removed++;
      }
    } catch {
      /* 忽略 */
    }
  }
  if (removed) console.log(`  清理空目录: ${removed} 个`);
}

main();
