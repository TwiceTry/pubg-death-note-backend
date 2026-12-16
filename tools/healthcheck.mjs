#!/usr/bin/env node
/**
 * 服务健康检查。
 *
 * ## 为什么需要它
 *
 * 有些 bug **不会让任何接口失败**，只会让服务「悄悄变慢」或「静默降级」：
 *
 *  - 遥测 worker 脚本路径失效 → 每场降级到主线程解析（功能正常，慢 60 倍）
 *  - `progress` 算出 NaN → 定时任务每小时 failed 一次，但没人看日志
 *  - `database is locked` → 偶发，接口重试就过了，但说明有并发写问题
 *
 * 这些契约和冒烟都跑不出来（它们只验证「接口返回什么」）。所以单独做
 * 一个日志层的检查。
 *
 * ## 用法
 *
 * ```bash
 * node tools/healthcheck.mjs                  # 扫最近 5 分钟
 * node tools/healthcheck.mjs --since 60       # 扫最近 60 分钟
 * node tools/healthcheck.mjs --strict         # 有任何 ERROR 就退出码 1
 * ```
 *
 * 退出码：0 = 健康，1 = 有问题（可接 CI）
 */
import { readFileSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = resolve(ROOT, 'logs/serve.log');
/**
 * 工具变量统一（2026-12-16）：优先读与后端一致的 `ADMIN_API_TOKEN` / `API_BASE`，
 * 兼容旧的 `ADMIN_TOKEN` / `BASE_URL` 并打 deprecation 提示。
 */
const BASE = process.env.API_BASE ?? process.env.BASE_URL ?? 'http://localhost:3000';
const ADMIN_TOKEN = process.env.ADMIN_API_TOKEN ?? process.env.ADMIN_TOKEN ?? '';
if (!process.env.API_BASE && process.env.BASE_URL) {
  console.warn('[deprecated] BASE_URL → 请改用 API_BASE');
}
if (!process.env.ADMIN_API_TOKEN && process.env.ADMIN_TOKEN) {
  console.warn('[deprecated] ADMIN_TOKEN → 请改用 ADMIN_API_TOKEN');
}

const args = process.argv.slice(2);
const sinceMin = Number(args[args.indexOf('--since') + 1]) || 5;
const strict = args.includes('--strict');

/**
 * 默认忽略的模式：测试/探针自己产生的错误。
 *
 * 冒烟测试会用 `NoSuchGuy98765` 这类假昵称验证 404 路径 —— 后端在返回 404
 * 之前会先打一条 `[ERROR] Error getting user by nickname ...`（API 层重试日志）。
 * 这些是**预期内**的，不该让健康检查报红。
 *
 * 加 `--ignore <正则>` 可以追加。被忽略的仍然计数，只是不算失败。
 */
const IGNORE = [
  /Error getting user by nickname NoSuch/i,
  /NoSuchGuy/i,
  /ECONNREFUSED 127\.0\.0\.1/,
];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--ignore' && args[i + 1]) IGNORE.push(new RegExp(args[i + 1]));
}
const isIgnored = (s) => IGNORE.some((re) => re.test(s));

/**
 * 已知问题模式。命中就单独列出来，并给出「怎么修」。
 *
 * 每条都是真实踩过的 —— 不是通用规则，而是这个项目特有的坑。
 */
const KNOWN = [
  {
    re: /Cannot find module .*\.worker\.js/,
    name: 'worker 脚本路径失效',
    hint: '检查 src/telemetry/worker-pool.service.ts 里的文件名是否和 src/telemetry/*.worker.ts 一致',
  },
  {
    re: /worker 解析失败，降级主线程/,
    name: '遥测解析降级到主线程',
    hint: 'worker 池没起来。功能正常但每场阻塞 600ms，必须修',
  },
  {
    re: /Argument `(\w+)` is missing/,
    name: 'Prisma 必填字段缺失',
    hint: '通常是算出了 NaN/undefined 传给不可空列（JSON 会把它变成 null）',
  },
  {
    re: /database is locked/i,
    name: 'SQLite 写锁冲突',
    hint: '有并发写事务。检查是否把该合并的写拆成了多个 $transaction',
  },
  {
    re: /JavaScript heap out of memory|Allocation failed|Out of memory/i,
    name: '堆内存耗尽',
    hint: '查 query plan cache / 数组累积；确认 GC 可用（Bun 内建 Bun.gc；Node 需 --expose-gc）',
  },
];

function parseTime(line) {
  const m = line.match(/^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\]/);
  return m ? new Date(m[1]).getTime() : null;
}

async function probe() {
  try {
    const res = await fetch(`${BASE}/api/v1/pubg/tasks/types`, {
      headers: { 'x-admin-token': ADMIN_TOKEN },
      signal: AbortSignal.timeout(5000),
    });
    // 401 也算「服务活着」—— 说明路由和鉴权中间件都在跑
    return { ok: res.status < 500, status: res.status };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function scanLog() {
  if (!existsSync(LOG)) return { error: `日志不存在：${LOG}` };

  const lines = readFileSync(LOG, 'utf8').split('\n');
  const cutoff = Date.now() - sinceMin * 60_000;

  const errors = [];
  const warns = [];
  const known = new Map(); // name → { count, sample, hint }

  // 把「带时间戳的日志行 + 其后的续行」拼成块再匹配。
  //
  // 必须这样：Prisma 的错误是多行的 ——
  //
  //   [12:00:00] [ERROR] Invalid `this.prisma.task.update()` invocation
  //       Argument `progress` is missing.        ← 关键信息在这一行
  //
  // 逐行扫的话第二行没有 [ERROR] 标记，会被跳过，已知问题就永远命中不了。
  const blocks = [];
  let cur = null;
  for (const line of lines) {
    const isNew = /^\[\d{4}-\d{2}-\d{2}T/.test(line);
    if (isNew) {
      if (cur) blocks.push(cur);
      cur = { head: line, body: line };
    } else if (cur && line.trim()) {
      cur.body += '\n' + line;
    }
  }
  if (cur) blocks.push(cur);

  for (const b of blocks) {
    if (!b.head.includes('[ERROR]') && !b.head.includes('[WARN]')) continue;
    const t = parseTime(b.head);
    if (t && t < cutoff) continue;

    if (isIgnored(b.body)) continue; // 测试/探针产生的预期错误，不算失败
    if (b.head.includes('[ERROR]')) errors.push(b.head);
    else warns.push(b.head);

    for (const k of KNOWN) {
      if (k.re.test(b.body)) {
        const e = known.get(k.name) ?? { count: 0, sample: b.body, hint: k.hint };
        e.count++;
        known.set(k.name, e);
      }
    }
  }
  return { errors, warns, known };
}

(async () => {
  console.log(`\n  健康检查  ${new Date().toLocaleString('zh-CN', { hour12: false })}`);
  console.log(`  日志窗口  最近 ${sinceMin} 分钟`);
  console.log('  ' + '─'.repeat(64));

  let failed = false;

  // ── ① 探活 ────────────────────────────────────────────
  const p = await probe();
  if (p.ok) {
    console.log(`  ✓ 服务探活      HTTP ${p.status}`);
  } else {
    console.log(`  ✗ 服务探活      连不上：${p.error ?? 'status ' + p.status}`);
    failed = true;
  }

  const log = scanLog();
  if (log.error) {
    console.log(`  ✗ 日志读取      ${log.error}`);
    failed = true;
  } else {
    // ── ② 错误/警告计数 ────────────────────────────────
    const ec = log.errors.length;
    const wc = log.warns.length;
    console.log(
      `  ${ec === 0 ? '✓' : '✗'} 错误          ${ec} 条${ec ? `（警告 ${wc} 条）` : ''}`,
    );
    if (ec > 0) failed = true;

    // ── ③ 已知问题模式 ─────────────────────────────────
    if (log.known.size) {
      console.log('\n  ── 命中的已知问题');
      for (const [name, info] of log.known) {
        console.log(`  ✗ ${name}  ×${info.count}`);
        console.log(`     ${info.sample.replace(/^\S+\s+/, '').slice(0, 110)}`);
        console.log(`     → ${info.hint}`);
      }
    }

    // ── ④ 错误样本（最多 5 条）────────────────────────
    if (ec > 0) {
      console.log('\n  ── 错误样本');
      for (const line of log.errors.slice(-5)) {
        console.log('    ' + line.replace(/^\S+\s+/, '').slice(0, 140));
      }
    }
  }

  console.log('  ' + '─'.repeat(64));
  if (failed) {
    console.log('  结论：有问题\n');
    process.exit(strict ? 1 : 0);
  } else {
    console.log('  结论：健康\n');
  }
})();
