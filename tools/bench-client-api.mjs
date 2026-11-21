/**
 * 客户端接口性能基准。
 *
 * 测三种状态：
 *   ① 冷启动   服务刚重启，所有内存缓存为空
 *   ② 命中缓存 立刻重复请求
 *   ③ 缓存满   灌入超过容量上限的不同 key，让 LRU 把目标 key 挤掉后再请求
 *
 * 缓存容量（见 cache.utils.ts / sniping.service.ts）：
 *   SimpleCache   maxEntries=16, maxBytes=32MB, LRU
 *   rangeCache    RANGE_CACHE_MAX=16, MAX_BYTES=32MB, LRU
 *
 * 用法：
 *   node tools/bench-client-api.mjs              # 全流程（会先重启服务）
 *   node tools/bench-client-api.mjs --no-restart # 复用当前进程（不保证真冷启动）
 */
import { execSync } from 'child_process';
import fs from 'fs';

const BASE = 'http://localhost:3000/api/v1';
const TZ = 'Asia/Shanghai'; // 固定时区，否则 cache key 会变
const NICK = 'andySOSOS';
const NO_RESTART = process.argv.includes('--no-restart');

// ─────────────────────────── 工具 ───────────────────────────

/** 单次请求，返回 { ms, bytes, status } */
async function hit(path) {
  const t0 = process.hrtime.bigint();
  const res = await fetch(BASE + path, { headers: { 'X-Timezone': TZ } });
  const body = await res.text();
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { ms, bytes: Buffer.byteLength(body), status: res.status };
}

/** 连续 n 次，返回 { first, min, median, max } */
async function bench(path, n = 5) {
  const runs = [];
  for (let i = 0; i < n; i++) runs.push((await hit(path)).ms);
  const first = runs[0];
  const sorted = runs.slice(1).length ? runs.slice(1).sort((a, b) => a - b) : runs;
  const median = sorted[Math.floor(sorted.length / 2)];
  return { first, min: Math.min(...runs), median, max: Math.max(...runs), runs };
}

function table(rows) {
  const w = [34, 9, 9, 9, 9, 9];
  const line = (cells) => cells.map((c, i) => String(c).padEnd(w[i])).join('');
  console.log('  ' + line(['接口', '冷启动', '命中', '缓存满', '返回', '状态']));
  console.log('  ' + '─'.repeat(w.reduce((a, b) => a + b, 0)));
  for (const r of rows) {
    const fmt = (v) => (v === null || v === undefined ? '—' : v.toFixed(1) + 'ms');
    console.log(
      '  ' +
        line([
          r.name.slice(0, 33),
          fmt(r.cold),
          fmt(r.warm),
          fmt(r.evicted),
          r.bytes ? (r.bytes / 1024).toFixed(0) + 'KB' : '—',
          r.status === 200 ? 'ok' : String(r.status),
        ]),
    );
  }
}

function memory() {
  try {
    const out = execSync(`curl -sS -m 10 "${BASE}/pubg/api/memory" -H "x-admin-token: $(cat .admin-token)"`, {
      encoding: 'utf8',
    });
    const d = JSON.parse(out).data || JSON.parse(out);
    const s = d.sniping || d;
    return { entries: s.rangeCacheEntries ?? s.rangeCache?.entries ?? '?', mb: s.rangeCacheMB ?? '?' };
  } catch {
    return { entries: '?', mb: '?' };
  }
}

/** 重启服务并等到就绪 */
function restart() {
  let pid = '';
  try {
    pid = execSync("ss -ltnp 2>/dev/null | grep ':3000' | grep -oP 'pid=\\K[0-9]+' | head -1", {
      encoding: 'utf8',
    }).trim();
  } catch {
    /* 没在跑 */
  }
  if (pid) {
    try {
      process.kill(Number(pid));
    } catch {
      /* ignore */
    }
  }
  execSync('sleep 4');
  execSync('setsid nohup env MALLOC_ARENA_MAX=2 node dist/main.js > logs/serve.log 2>&1 < /dev/null &', {
    shell: '/bin/bash',
    stdio: 'ignore',
  });
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const log = fs.readFileSync('logs/serve.log', 'utf8');
      if (log.includes('successfully started')) {
        execSync('sleep 2'); // 让 onModuleInit 的 PRAGMA 跑完
        return true;
      }
    } catch {
      /* 日志还没写出来 */
    }
    execSync('sleep 2');
  }
  throw new Error('服务启动超时');
}

// ─────────────────────────── 主流程 ───────────────────────────

const CASES = [
  { name: '死亡笔记·分页（首页）', path: `/death-note/nickname/${NICK}/matches?page=1&size=20` },
  { name: '死亡笔记·可用日期', path: `/death-note/nickname/${NICK}/available-dates` },
  { name: '死亡笔记·单日', path: `/death-note/nickname/${NICK}/matches?date=2026-11-19&page=1&size=20` },
  { name: '死亡笔记·狙击名单', path: `/death-note/nickname/${NICK}/snipers` },
  { name: '狙击·状态（全量区间）', path: `/sniping/nickname/${NICK}/status` },
  { name: '狙击·榜单 alarm', path: `/sniping/nickname/${NICK}/board?level=alarm&limit=20` },
  { name: '狙击·标记 ID', path: `/sniping/nickname/${NICK}/flagged-ids` },
  { name: '狙击·按场列表', path: `/sniping/nickname/${NICK}/matches?limit=20` },
  { name: '狙击·每日占比', path: `/sniping/nickname/${NICK}/daily-ratio` },
  { name: '狙击·档位迁移', path: `/sniping/nickname/${NICK}/transitions?days=30` },
];

(async () => {
  console.log('\n  ══ 客户端接口基准（时区固定 ' + TZ + '）\n');

  if (!NO_RESTART) {
    console.log('  重启服务（清空所有内存缓存）…');
    restart();
    console.log('  ✓ 已就绪\n');
  } else {
    console.log('  ⚠ --no-restart：当前进程缓存可能非空，「冷启动」列不准\n');
  }

  // ── ①② 冷 + 热 ──
  const rows = [];
  for (const c of CASES) {
    const cold = await hit(c.path); // 第一次 = 冷
    const warm = await bench(c.path, 5); // 后续 = 热
    rows.push({
      name: c.name,
      path: c.path,
      cold: cold.ms,
      warm: warm.median,
      evicted: null,
      bytes: cold.bytes,
      status: cold.status,
    });
  }

  const mem0 = memory();
  console.log(`  当前缓存：rangeCache ${mem0.entries} 条 / ${mem0.mb}MB\n`);
  table(rows);

  // ── ③ 灌满缓存 ──
  console.log('\n  灌入不同参数把缓存撑满（上限 16 条）…');
  const fills = [];
  // 用不同的 from/to 组合生产不同 key（rangeCache key 含 from/to/level）
  const days = ['2026-09-01', '2026-08-01', '2026-07-01', '2026-06-20', '2026-10-01', '2026-10-15'];
  const levels = ['alarm', 'watch', 'prelim', null];
  for (const from of days) {
    for (const lv of levels) {
      const q = lv ? `level=${lv}&limit=5` : 'limit=5';
      fills.push(`/sniping/nickname/${NICK}/board?from=${from}&${q}`);
    }
  }
  for (const p of fills) {
    try {
      await hit(p);
    } catch {
      /* 忽略 */
    }
  }
  const mem1 = memory();
  console.log(`  灌完后：rangeCache ${mem1.entries} 条 / ${mem1.mb}MB（应已达上限 16 并被淘汰）\n`);

  // ── 缓存满后重测全部接口 ──
  // 灌入 24 个不同 key 已经超过上限 16，前面那些有缓存的接口现在应该被挤掉了。
  console.log('  缓存已满，重测同一批接口（看被挤掉后的表现）…\n');
  for (const r of rows) {
    const after = await hit(r.path);
    r.evicted = after.ms;
  }
  table(rows);

  // 单独测「被淘汰的 key」：回源 vs 立刻命中
  console.log('\n  被淘汰 key 的回源代价：');
  const victim = fills[0];
  const ev1 = await hit(victim); // 已淘汰 → 回源
  const ev2 = await hit(victim); // 刚写回 → 命中
  console.log(`    ${victim}`);
  console.log(`    淘汰后首次（回源）: ${ev1.ms.toFixed(1)}ms`);
  console.log(`    紧接着（命中）    : ${ev2.ms.toFixed(1)}ms`);
  console.log(`    → 回源比命中慢 ${(ev1.ms / Math.max(ev2.ms, 0.01)).toFixed(1)}×`);

  // ── 汇总 ──
  console.log('  ══ 汇总');
  const coldSum = rows.reduce((a, r) => a + r.cold, 0);
  const warmSum = rows.reduce((a, r) => a + r.warm, 0);
  console.log(`    10 个接口串行一次（冷）: ${coldSum.toFixed(0)}ms`);
  console.log(`    10 个接口串行一次（热）: ${warmSum.toFixed(0)}ms`);
  console.log(`    命中加速比            : ${(coldSum / warmSum).toFixed(1)}×`);
  const slowest = rows.slice().sort((a, b) => b.cold - a.cold)[0];
  console.log(`    最慢接口（冷）        : ${slowest.name} ${slowest.cold.toFixed(0)}ms`);

  // 哪些接口有缓存（热态比冷态快 2 倍以上视为有缓存）
  const cached = rows.filter((r) => r.cold / Math.max(r.warm, 0.01) >= 2);
  const uncached = rows.filter((r) => r.cold / Math.max(r.warm, 0.01) < 2);
  console.log('\n    有缓存的接口（热 ≥2×）:');
  for (const r of cached) console.log(`      ${r.name.padEnd(30)} ${r.cold.toFixed(0)} → ${r.warm.toFixed(1)}ms  (${(r.cold / r.warm).toFixed(1)}×)`);
  console.log('    无缓存的接口（每次现算）:');
  for (const r of uncached) console.log(`      ${r.name.padEnd(30)} ${r.cold.toFixed(0)} → ${r.warm.toFixed(1)}ms  (${(r.cold / Math.max(r.warm,0.01)).toFixed(1)}×)`);
  console.log('');
})();
