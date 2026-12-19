#!/usr/bin/env node
/**
 * 一次性回填：把 `matches` 上的三种原始数据状态（data_status / telemetry_status /
 * data_path / replay_*）按磁盘实际文件补齐。
 *
 * 背景：2026-12-19 把原 `match_replays` 表并入 `matches`，并给 match-data / telemetry-data
 * 也加了状态列。迁移只能搬数据库里的数据，**看不到磁盘**；历史 4,973 场的
 * data_status / telemetry_status / data_path 由此脚本按目录实际文件扫描补齐。
 * 以后新下载的场次由 `MatchIngestService.saveMatch()` / `ReplayService` 直接写。
 *
 * 用法：
 * ```bash
 * node tools/backfill-data-status.mjs              # 全量补齐
 * node tools/backfill-data-status.mjs --dry-run    # 只看统计，不写库
 * ```
 *
 * 幂等；退出码非 0 即失败。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRY = process.argv.includes('--dry-run');

function envOf(key) {
  if (process.env[key]) return process.env[key];
  try {
    const txt = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    const m = txt.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'm'));
    return m?.[1]?.trim().replace(/^["']|["']$/g, '');
  } catch {
    return undefined;
  }
}
const dbFile = (() => {
  const p = (envOf('DATABASE_URL') || 'file:./dev.db').replace(/^file:/, '');
  return path.isAbsolute(p) ? p : path.resolve(ROOT, 'prisma', p);
})();
const gameDataDir = (() => {
  const raw = envOf('GAME_DATA_DIR') || './game-data';
  return path.isAbsolute(raw) ? raw : path.resolve(ROOT, raw);
})();
const matchDir = path.join(gameDataDir, 'match-data');
const telemetryDir = path.join(gameDataDir, 'telemetry-data');
const replayDir = path.join(gameDataDir, 'replay-data');

if (!fs.existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}（先 bun tools/migrate-deploy.mjs）`);
  process.exit(2);
}
const db = new Database(dbFile);
const cols = new Set(
  db
    .prepare("PRAGMA table_info('matches')")
    .all()
    .map((c) => c.name),
);
for (const need of ['data_status', 'telemetry_status', 'replay_status']) {
  if (!cols.has(need)) {
    console.error(`matches 缺 ${need} 列：先执行迁移（bun tools/migrate-deploy.mjs）`);
    process.exit(2);
  }
}

/** 扫描某目录，得到 uuid → 相对路径（优先保留 .zst） */
function indexDir(baseDir, exts) {
  const map = new Map();
  if (!fs.existsSync(baseDir)) return map;
  for (const d of fs.readdirSync(baseDir)) {
    const dir = path.join(baseDir, d);
    if (!fs.statSync(dir).isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^(.+?)\.json(?:\.(zst|gz))?$/);
      if (!m) continue;
      const uuid = m[1];
      const rel = `${d}/${f}`;
      const prev = map.get(uuid);
      // 同一 uuid 多个容器：优先 .zst，其次 .gz，最后明文
      const rank = (x) => (x.endsWith('.zst') ? 3 : x.endsWith('.gz') ? 2 : 1);
      if (!prev || rank(rel) > rank(prev)) map.set(uuid, rel);
    }
  }
  return map;
}

const matchIdx = indexDir(matchDir);
const teleIdx = indexDir(telemetryDir);
const replayIdx = indexDir(replayDir);

const update = db.prepare(`
  UPDATE matches SET
    data_path = ?,
    data_status = ?,
    telemetry_status = ?,
    replay_data_path = COALESCE(?, replay_data_path),
    replay_size_bytes = COALESCE(?, replay_size_bytes),
    replay_status = CASE
      WHEN ? IS NOT NULL THEN 'ok'
      WHEN replay_status = 'ok' THEN 'missing'
      ELSE replay_status
    END
  WHERE id = ?
`);

const rows = db.prepare('SELECT id FROM matches').all();
let stats = { total: rows.length, dataOk: 0, telemetryOk: 0, replayOk: 0 };
const tx = db.transaction(() => {
  for (const { id } of rows) {
    const matchRel = matchIdx.get(id) ?? null;
    const teleRel = teleIdx.get(id) ?? null;
    const replayRel = replayIdx.get(id) ?? null;
    let replaySize = null;
    if (replayRel) {
      replaySize = fs.statSync(path.join(replayDir, replayRel)).size;
      stats.replayOk++;
    }
    if (matchRel) stats.dataOk++;
    if (teleRel) stats.telemetryOk++;
    if (!DRY) {
      update.run(
        matchRel,
        matchRel ? 'ok' : 'missing',
        teleRel ? 'ok' : 'missing',
        replayRel,
        replaySize,
        replayRel,
        id,
      );
    }
  }
});
tx();
db.close();
console.log(
  `${DRY ? '[dry-run] ' : ''}共 ${stats.total} 场：match-data ok ${stats.dataOk} / telemetry ok ${stats.telemetryOk} / replay 文件存在 ${stats.replayOk}`,
);
