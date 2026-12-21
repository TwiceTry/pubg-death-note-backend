/**
 * 内存实时监控。
 *
 * 每 5 秒采一次，写 `mem.log`（`*.log` 在 .gitignore 里，不会进仓库）：
 *
 *   时间 | RSS | HWM | heapUsed/heapTotal | external | arrayBuffers | 缓存 | 插件缓存 | 库内进度 | 当前任务
 *
 * 用法：
 *   node tools/mem-monitor.js                 # 默认 3 小时
 *   node tools/mem-monitor.js 600             # 只跑 600 秒
 *   touch stop-mem                            # 提前结束
 *
 * 为什么要有它：解析任务跑一场要读 30MB 遥测，RSS 会长时间停在 2.4GB 上下，
 * 单看一个数字分不清「GC 没回收」和「真的有东西在累积」。这里的采样带上了
 * heap/进度，配合 `GET /pubg/api/memory` 能区分：
 *
 *   批量边界 GC 之后的 heapUsed 单调上升 → 真累积
 *   只在两者之间锯齿、回落后回到同一水平   → 只是 GC 节奏
 *
 * HWM = /proc/<pid>/status 的 VmHWM（进程历史峰值 RSS，单调递增）：
 * Bun 下 process.memoryUsage().rss 会低估峰值，看峰值以 HWM 为准。
 *
 * 实测结论见 `docs/architecture.md §8.5`。
 */
const fs = require('fs');
const path = require('path');
const D = require('better-sqlite3');

/** 仓库根：脚本在 tools/ 下，产物统一落在根目录（mem.log 已被 .gitignore 覆盖） */
const ROOT = path.join(__dirname, '..');
const { execSync } = require('node:child_process');

const db = new D(path.join(ROOT, 'prisma/dev.db'), { readonly: true });
db.pragma('busy_timeout = 5000');
const token = fs.readFileSync(path.join(ROOT, '.admin-token'), 'utf8').trim();
const out = fs.createWriteStream(path.join(ROOT, 'mem.log'), { flags: 'a' });

const maxSec = Number(process.argv[2] || 3 * 3600);
const t0 = Date.now();

const pad = (s, n) => String(s).padStart(n);

function pidAndRss() {
  try {
    const pid = execSync("ss -ltnp 2>/dev/null | grep ':3000' | grep -oP 'pid=\\K[0-9]+' | head -1")
      .toString()
      .trim();
    if (!pid) return { pid: '-', rssMb: 0, hwmMb: 0 };
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const rss = status.match(/VmRSS:\s+(\d+) kB/);
    const hwm = status.match(/VmHWM:\s+(\d+) kB/);
    return {
      pid,
      rssMb: rss ? Math.round(Number(rss[1]) / 1024) : 0,
      hwmMb: hwm ? Math.round(Number(hwm[1]) / 1024) : 0,
    };
  } catch {
    return { pid: '-', rssMb: 0, hwmMb: 0 };
  }
}

function mem() {
  try {
    const r = execSync(
      `curl -s -m 5 -H "x-admin-token: ${token}" http://localhost:3000/api/v1/pubg/api/memory`,
    ).toString();
    return JSON.parse(r)?.data ?? JSON.parse(r);
  } catch {
    return null;
  }
}

function dbCounts() {
  const g = (s) => {
    try {
      return db.prepare(s).get().c;
    } catch {
      return 0;
    }
  };
  return {
    matches: g('select count(*) c from matches'),
    um: g('select count(*) c from user_matches'),
    ke: g('select count(*) c from kill_events'),
    users: g('select count(*) c from users'),
    evidence: g('select count(*) c from sniper_match_evidence'),
  };
}

function runningTasks() {
  try {
    return db
      .prepare("select type, progress from tasks where status='running' limit 3")
      .all()
      .map((t) => `${t.type}:${t.progress}%`)
      .join(',');
  } catch {
    return '';
  }
}

let i = 0;
const timer = setInterval(() => {
  if (fs.existsSync(path.join(ROOT, 'stop-mem')) || (Date.now() - t0) / 1000 > maxSec) {
    clearInterval(timer);
    out.write(`--- 监控结束（${Math.round((Date.now() - t0) / 1000)}s）---\n`);
    out.end();
    console.log('监控结束');
    return;
  }

  const p = pidAndRss();
  const m = mem();
  const c = dbCounts();
  const proc = m?.process ?? {};
  const cache = m?.cache ?? {};
  const plugins = Array.isArray(m?.plugins) ? m.plugins : [];

  const line =
    `${new Date().toISOString().slice(11, 19)} | ` +
    `RSS ${pad(p.rssMb, 5)}MB | HWM ${pad(p.hwmMb, 5)}MB | heap ${pad(proc.heapUsed ?? '?', 6)}/${pad(proc.heapTotal ?? '?', 6)} | ` +
    `ext ${pad(proc.external ?? '?', 5)} | ab ${pad(proc.arrayBuffers ?? '?', 5)} | ` +
    `cache ${pad(cache.bytesMB ?? '?', 5)}MB | ` +
    `插件 ${plugins.map((x) => `${x.name ?? '?'}:${x.mb ?? 0}`).join(' ') || '-'} | ` +
    `matches ${c.matches} um ${c.um} ke ${c.ke} ev ${c.evidence} users ${c.users} | ` +
    runningTasks();

  out.write(line + '\n');
  if (i % 6 === 0) console.log(line); // 每 30 秒往标准输出打一行
  i += 1;
}, 5000);

console.log('内存监控已启动（每 5 秒采样，写入 mem.log）');
