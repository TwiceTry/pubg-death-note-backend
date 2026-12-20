#!/usr/bin/env node
/**
 * 历史场次 2D 回放回填（PUBG Bridge web-replay）。
 *
 * 新抓的对局在入库时就会顺带抓回放（`MatchIngestService.fetchMatchDataFromApi`），
 * 这个脚本只负责**已经入库的历史场次**：
 *
 * ```
 * matches.replay_status 为空 / error 的 uuid
 *   ↓ 从遥测里取 canonical matchId（LogMatchDefinition.MatchId；接口只认它）
 *   ↓ GET https://bridge.pubg.com/api/v1/web-replay/replays/{canonical}
 *   ↓ replayData(base64) → gzip 解压 → JSON
 *   ↓ 落盘 game-data/replay-data/{UTC 日期}/{uuid}.json.zst
 *   ↓ 更新 matches 的 replay_* 列（状态 / 大小 / 玩家数 / 击杀数 / 时长）
 * ```
 *
 * 用法：
 *
 * ```bash
 * node tools/backfill-replays.mjs --dry-run          # 只看有多少待补、遥测能不能找到 canonical
 * node tools/backfill-replays.mjs --limit=5          # 先跑 5 场试试
 * node tools/backfill-replays.mjs                    # 全量（默认 2 并发、逐场 ~1.1s）
 * node tools/backfill-replays.mjs --force            # 已 ok 的也重抓
 * node tools/backfill-replays.mjs --retry-unavailable # 连之前 404 的也重试
 * ```
 *
 * 参数：`--dry-run` `--limit=N` `--concurrency=2` `--gap=200`（每场之间间隔 ms）
 * `--force` `--retry-unavailable` `--only=<uuid[,uuid]>`。
 *
 * 幂等：默认跳过 `status=ok` 且文件仍在的场次；中断后可重跑（错误场会自动重试）。
 * 失败不影响其他场；最后打印 ok / skipped / unavailable / error 计数。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPLAY_API = 'https://bridge.pubg.com/api/v1/web-replay/replays';
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 20_000;

/**
 * Bridge web-replay 不提供回放的对局类型（2026-12-20 实测）：
 *   arcade / event → HTTP 502 "External API error"；tutorialatoz → HTTP 404。
 * 命中这些类型直接标 unavailable，**不再请求接口**（与 ReplayService 同口径）。
 */
const UNSUPPORTED_REPLAY_MATCH_TYPES = new Set(['arcade', 'event', 'tutorialatoz']);

// ── 参数 ────────────────────────────────────────────────────
const argVal = (k, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
};
const hasFlag = (k) => process.argv.includes(`--${k}`);
if (hasFlag('help')) {
  console.log(
    '用法: node tools/backfill-replays.mjs [--dry-run] [--limit=N] [--concurrency=2] [--gap=200] [--force] [--retry-unavailable] [--only=<uuid,...>]',
  );
  process.exit(0);
}
const DRY = hasFlag('dry-run');
const FORCE = hasFlag('force');
const RETRY_UNAVAILABLE = hasFlag('retry-unavailable');
const LIMIT = Math.max(0, Number(argVal('limit', '0')) || 0);
const CONCURRENCY = Math.max(1, Number(argVal('concurrency', '2')) || 2);
const GAP_MS = Math.max(0, Number(argVal('gap', '200')) || 0);
const ONLY = argVal('only', '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);

// ── 环境（DATABASE_URL / GAME_DATA_DIR，先 env 再 .env）─────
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
const telemetryDir = path.join(gameDataDir, 'telemetry-data');
const replayDir = path.join(gameDataDir, 'replay-data');

if (!fs.existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}（先 bun tools/migrate-deploy.mjs）`);
  process.exit(2);
}
if (!fs.existsSync(telemetryDir)) {
  console.error(`遥测目录不存在：${telemetryDir}`);
  process.exit(2);
}

const db = new Database(dbFile);
const matchCols = new Set(
  db
    .prepare("PRAGMA table_info('matches')")
    .all()
    .map((c) => c.name),
);
if (!matchCols.has('replay_status')) {
  console.error('matches 缺 replay_status 列：先执行迁移（bun tools/migrate-deploy.mjs）');
  process.exit(2);
}

// ── 遥测文件索引：uuid → 路径（.json.zst 优先）──────────────
function buildTelemetryIndex() {
  const map = new Map();
  for (const d of fs.readdirSync(telemetryDir)) {
    const dir = path.join(telemetryDir, d);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^(.+)\.json(\.zst|\.gz)?$/);
      if (!m) continue;
      const uuid = m[1];
      const full = path.join(dir, f);
      const prev = map.get(uuid);
      // 同一 uuid 多个容器时优先 .json.zst
      if (!prev || f.endsWith('.json.zst')) map.set(uuid, full);
    }
  }
  return map;
}

/** 从遥测里只解压前几 MB 找 `LogMatchDefinition.MatchId`（canonical id） */
function extractCanonical(filePath) {
  return new Promise((resolve) => {
    const ext = filePath.endsWith('.json.zst')
      ? 'zst'
      : filePath.endsWith('.json.gz')
        ? 'gz'
        : 'plain';
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(v);
    };
    const rs = fs.createReadStream(filePath);
    const dec =
      ext === 'zst'
        ? zlib.createZstdDecompress()
        : ext === 'gz'
          ? zlib.createGunzip()
          : null;
    const src = dec ? rs.pipe(dec) : rs;
    let text = '';
    const cleanup = () => {
      rs.destroy();
      if (dec) dec.destroy();
    };
    src.on('data', (chunk) => {
      text += chunk.toString('utf8');
      const m = text.match(/"MatchId"\s*:\s*"(match\.[^"]+)"/);
      if (m) return finish(m[1]);
      if (text.length > 4_000_000) finish(null); // 4MB 还没找到就放弃（异常文件）
    });
    src.on('end', () => {
      const m = text.match(/"MatchId"\s*:\s*"(match\.[^"]+)"/);
      finish(m ? m[1] : null);
    });
    src.on('error', () => finish(null));
    rs.on('error', () => finish(null));
  });
}

/** 拉一场回放；返回 { status, data?, error? } */
async function fetchReplay(canonical) {
  let lastErr = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(
        `${REPLAY_API}/${encodeURIComponent(canonical)}`,
        {
          headers: { accept: 'application/json', 'user-agent': BROWSER_UA },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        },
      );
      if (res.status === 404) return { status: 'unavailable', error: 'HTTP 404' };
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        if (res.status < 500 && res.status !== 429) break;
        continue;
      }
      const body = await res.json();
      const b64 = body?.replayData;
      if (typeof b64 !== 'string' || !b64) {
        lastErr = 'replayData missing';
        break;
      }
      const jsonText = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8');
      const data = JSON.parse(jsonText);
      if (!data || typeof data !== 'object' || !Array.isArray(data.p)) {
        lastErr = 'replay JSON has no players[]';
        break;
      }
      return { status: 'ok', data };
    } catch (e) {
      lastErr = String(e?.message ?? e);
    }
  }
  return { status: 'error', error: lastErr.slice(0, 300) };
}

function summarize(data) {
  let max = 0;
  const push = (v) => {
    const n = Number(v);
    if (Number.isFinite(n) && n > max) max = n;
  };
  if (Array.isArray(data.f)) for (const e of data.f) push(e?.t);
  if (Array.isArray(data.p)) {
    for (const pl of data.p) {
      if (Array.isArray(pl?.t) && pl.t.length) push(pl.t[pl.t.length - 1]);
    }
  }
  return {
    players: Array.isArray(data.p) ? data.p.length : null,
    kills: Array.isArray(data.f) ? data.f.length : null,
    matchSeconds: max > 0 ? Math.round(max) : null,
  };
}

const update = db.prepare(`
  UPDATE matches SET
    replay_canonical_id = ?,
    replay_status = ?,
    replay_data_path = ?,
    replay_size_bytes = ?,
    replay_players = ?,
    replay_kills = ?,
    replay_seconds = ?,
    replay_fetched_at = ?,
    replay_last_error = ?
  WHERE id = ?
`);
function record(matchId, r) {
  update.run(
    r.canonicalId ?? null,
    r.status,
    r.dataPath ?? null,
    r.sizeBytes ?? null,
    r.players ?? null,
    r.kills ?? null,
    r.matchSeconds ?? null,
    Date.now(),
    r.lastError ?? null,
    matchId,
  );
}

function replayFileExists(uuid, dateStr) {
  if (!dateStr) return false;
  for (const ext of ['.json.zst', '.json.gz', '.json']) {
    if (fs.existsSync(path.join(replayDir, dateStr, `${uuid}${ext}`))) return true;
  }
  return false;
}

// ── 待补清单 ────────────────────────────────────────────────
const allRows = db
  .prepare(
    `SELECT id, played_at AS playedAt, replay_status AS status,
            match_type AS matchType, replay_canonical_id AS canonicalId
       FROM matches
      ORDER BY played_at ASC`,
  )
  .all();

// 不支持的模式（TDM/SDM/教程）：旧数据里是 error 的自动标成 unavailable，
// 之后每次运行都不再请求（除非手动改常量）。
const unsupportedToMark = allRows.filter(
  (r) =>
    UNSUPPORTED_REPLAY_MATCH_TYPES.has(r.matchType || '') &&
    r.status !== 'ok' &&
    r.status !== 'unavailable',
);
if (!DRY && unsupportedToMark.length) {
  for (const r of unsupportedToMark) {
    record(r.id, {
      canonicalId: r.canonicalId ?? null,
      status: 'unavailable',
      lastError: `mode ${r.matchType} 无 2D 回放（Bridge 不提供）`,
    });
  }
  console.log(
    `已标注 ${unsupportedToMark.length} 场不支持模式为 unavailable（之后不再请求）`,
  );
}

const rows = allRows.filter((r) => {
  // 已知 Bridge 不提供回放的模式：永不请求
  if (UNSUPPORTED_REPLAY_MATCH_TYPES.has(r.matchType || '')) return false;
  if (ONLY.length && !ONLY.includes(r.id)) return false;
  if (FORCE) return true;
  const date = r.playedAt ? new Date(Number(r.playedAt)).toISOString().slice(0, 10) : '';
  if (!r.status) return true; // 还没抓过
  if (r.status === 'ok') return !replayFileExists(r.id, date); // ok 但文件没了 → 重抓
  if (r.status === 'error') return true; // 错误自动重试
  if (r.status === 'unavailable') return RETRY_UNAVAILABLE;
  return false;
});
const todo = LIMIT > 0 ? rows.slice(0, LIMIT) : rows;

console.log(
  `待补 ${todo.length} 场（共 ${rows.length} 场候选；concurrency=${CONCURRENCY}${DRY ? '，dry-run' : ''}）`,
);

const teleIndex = buildTelemetryIndex();
const counts = { ok: 0, skipped: 0, unavailable: 0, error: 0, noTelemetry: 0, noCanonical: 0 };

if (DRY) {
  let noT = 0;
  let withT = 0;
  let sampleCanonical = '';
  for (const r of todo) {
    const f = teleIndex.get(r.id);
    if (!f) noT++;
    else {
      withT++;
      if (!sampleCanonical) {
        const c = await extractCanonical(f);
        if (c) sampleCanonical = `${r.id} → ${c}`;
      }
    }
  }
  console.log(
    `dry-run：遥测文件存在 ${withT} / 缺遥测 ${noT}${sampleCanonical ? `；示例 canonical：${sampleCanonical}` : ''}`,
  );
  db.close();
  process.exit(0);
}

// ── 并发执行 ────────────────────────────────────────────────
let cursor = 0;
let done = 0;
async function worker() {
  while (true) {
    const i = cursor++;
    if (i >= todo.length) return;
    const r = todo[i];
    done++;
    const dateStr = r.playedAt
      ? new Date(Number(r.playedAt)).toISOString().slice(0, 10)
      : '';

    const tele = teleIndex.get(r.id);
    if (!tele) {
      counts.noTelemetry++;
      record(r.id, { status: 'error', lastError: 'no_telemetry_file' });
      continue;
    }
    const canonical = await extractCanonical(tele);
    if (!canonical) {
      counts.noCanonical++;
      record(r.id, { status: 'error', lastError: 'no_canonical_match_id' });
      continue;
    }

    const got = await fetchReplay(canonical);
    if (got.status !== 'ok') {
      if (got.status === 'unavailable') counts.unavailable++;
      else counts.error++;
      record(r.id, {
        canonicalId: canonical,
        status: got.status,
        lastError: got.error ?? null,
      });
    } else {
      const data = got.data;
      const dir = path.join(replayDir, dateStr || 'unknown');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `${r.id}.json.zst`);
      const buf = Buffer.from(JSON.stringify(data), 'utf8');
      const packed = zlib.zstdCompressSync(buf, {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 },
      });
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, packed);
      fs.renameSync(tmp, target);
      const sum = summarize(data);
      record(r.id, {
        canonicalId: canonical,
        status: 'ok',
        dataPath: path.join(dateStr || 'unknown', `${r.id}.json.zst`),
        sizeBytes: packed.length,
        ...sum,
      });
      counts.ok++;
    }

    if (done % 25 === 0 || done === todo.length) {
      console.log(
        `[${done}/${todo.length}] ok=${counts.ok} unavailable=${counts.unavailable} error=${counts.error} noTelemetry=${counts.noTelemetry} noCanonical=${counts.noCanonical}`,
      );
    }
    if (GAP_MS > 0) await new Promise((res) => setTimeout(res, GAP_MS));
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length || 1) }, () => worker()));
console.log(
  `完成：ok=${counts.ok} unavailable=${counts.unavailable} error=${counts.error} noTelemetry=${counts.noTelemetry} noCanonical=${counts.noCanonical}`,
);
db.close();
