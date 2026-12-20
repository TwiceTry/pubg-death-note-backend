#!/usr/bin/env node
/**
 * 探测：2D 回放能补到多早（只读，不写库不落盘）。
 *
 * 抽样策略：每个有比赛的日期取 1 场「还没抓过回放」的 match，
 * 从遥测提取 canonical id → GET bridge 的 web-replay 接口 → 记 ok / 404 / error。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(ROOT, 'prisma/dev.db');
const TELE_DIR = path.join(ROOT, 'game-data/telemetry-data');
const API = 'https://bridge.pubg.com/api/v1/web-replay/replays';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CONCURRENCY = 4;

const db = new Database(DB, { readonly: true });

// 遥测索引：uuid → 文件路径（.json.zst 优先）
function buildTeleIndex() {
  const map = new Map();
  for (const d of fs.readdirSync(TELE_DIR)) {
    const dir = path.join(TELE_DIR, d);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^(.+)\.json(\.zst|\.gz)?$/);
      if (!m) continue;
      const uuid = m[1];
      const full = path.join(dir, f);
      const prev = map.get(uuid);
      if (!prev || f.endsWith('.json.zst')) map.set(uuid, full);
    }
  }
  return map;
}

function extractCanonical(file) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(v);
    };
    const rs = fs.createReadStream(file);
    const dec = file.endsWith('.json.zst')
      ? zlib.createZstdDecompress()
      : file.endsWith('.json.gz')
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
      if (text.length > 4_000_000) finish(null);
    });
    src.on('end', () => {
      const m = text.match(/"MatchId"\s*:\s*"(match\.[^"]+)"/);
      finish(m ? m[1] : null);
    });
    src.on('error', () => finish(null));
  });
}

async function probe(canonical) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 25_000);
  try {
    const res = await fetch(`${API}/${encodeURIComponent(canonical)}`, {
      headers: { accept: 'application/json', 'user-agent': UA },
      signal: ctl.signal,
    });
    // 只要状态码，不读 / 不下载整包
    try {
      res.body?.cancel();
    } catch {}
    return res.status === 200
      ? 'ok'
      : res.status === 404
        ? 'unavailable'
        : `http_${res.status}`;
  } catch (e) {
    return `err:${(e?.name || 'Error').slice(0, 20)}`;
  } finally {
    clearTimeout(t);
  }
}

async function pool(items, n, worker) {
  const out = new Array(items.length);
  let i = 0;
  const run = async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await worker(items[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
  return out;
}

(async () => {
  const tele = buildTeleIndex();
  console.log(`遥测索引: ${tele.size} 个文件`);

  // 每个日期取 1 场（还没抓过的优先；全部都抓过了就取任意一场做抽样）
  const rows = db
    .prepare(
      `SELECT id, date(played_at/1000,'unixepoch') AS d, played_at
       FROM matches WHERE telemetry_status='ok'
       ORDER BY played_at`,
    )
    .all();
  console.log(`候选: ${rows.length} 场，覆盖 ${new Set(rows.map((r) => r.d)).size} 天`);

  const byDay = new Map();
  for (const r of rows) {
    // 同一天取「中间」那一场，避开同一天的前几场（可能有同批抓取特征）
    if (!byDay.has(r.d)) byDay.set(r.d, []);
    byDay.get(r.d).push(r);
  }
  const sample = [...byDay.entries()].map(([d, list]) => ({
    d,
    m: list[Math.floor(list.length / 2)],
  }));
  console.log(`抽样: ${sample.length} 天（每天 1 场）\n`);

  let done = 0;
  const results = await pool(sample, CONCURRENCY, async (s) => {
    const file = tele.get(s.m.id);
    const canonical = file ? await extractCanonical(file) : null;
    let verdict;
    if (!canonical) verdict = 'no_canonical';
    else verdict = await probe(canonical);
    done++;
    if (done % 25 === 0) console.log(`  … ${done}/${sample.length}`);
    return { d: s.d, id: s.m.id, verdict };
  });

  // 汇总：按状态
  const counts = {};
  for (const r of results) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  console.log('\n══ 汇总（按天抽样）');
  for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1]))
    console.log(`  ${k.padEnd(14)} ${v}`);

  // 按月汇总
  const byMonth = {};
  for (const r of results) {
    const ym = r.d.slice(0, 7);
    byMonth[ym] = byMonth[ym] || { ok: 0, other: 0, days: 0 };
    byMonth[ym].days++;
    if (r.verdict === 'ok') byMonth[ym].ok++;
    else byMonth[ym].other++;
  }
  console.log('\n══ 按月');
  console.log('  月份      天数    ok   非ok');
  for (const ym of Object.keys(byMonth).sort()) {
    const m = byMonth[ym];
    console.log(
      `  ${ym}   ${String(m.days).padStart(3)}   ${String(m.ok).padStart(3)}   ${String(m.other).padStart(3)}`,
    );
  }

  // 最早/最晚 ok，以及非 ok 的日期
  const oks = results.filter((r) => r.verdict === 'ok').map((r) => r.d).sort();
  const bad = results
    .filter((r) => r.verdict !== 'ok')
    .sort((a, b) => a.d.localeCompare(b.d));
  console.log('\n══ 边界');
  console.log(`  最早可通过回放: ${oks[0] ?? '（无）'}`);
  console.log(`  最晚可通过回放: ${oks[oks.length - 1] ?? '（无）'}`);
  if (bad.length) {
    console.log(`  非 ok 日期（${bad.length} 天）:`);
    for (const b of bad.slice(0, 30)) console.log(`    ${b.d}  ${b.verdict}`);
  } else console.log('  ✓ 抽样里所有日期都能取到回放');

  db.close();
})();
