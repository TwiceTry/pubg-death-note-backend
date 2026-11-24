#!/usr/bin/env node
/**
 * 狙击分析的**黄金样本**工具。
 *
 * ## 为什么需要它
 *
 * `sniping` 是累积算法：档位由 LLR 跨场累积得出，状态以
 * `stateBlob`（gzip JSON）跨场传递。拆服务时如果把状态切散、
 * 或把某个累加顺序改掉，**榜单会静默漂移** ——
 * `tsc` 通过、接口 200、契约 58/58，但数字已经不对了。
 *
 * 契约测试只能证明「接口形状没变」，证明不了「算出来的数没变」。
 * 这个脚本就是补这一块。
 *
 * ## 用法
 *
 * ```bash
 * # 1. 复制生产库（脚本只在副本上改，不碰 dev.db）
 * cp prisma/dev.db /tmp/golden/base.db
 *
 * # 2. 采集基准
 * node tools/golden-sniping.cjs --db /tmp/golden/base.db \
 *      --target 661 --matches 20 --out /tmp/golden/before.json
 *
 * # 3. 改完代码（重新 build）后，换一个新副本再采集
 * cp prisma/dev.db /tmp/golden/after.db
 * node tools/golden-sniping.cjs --db /tmp/golden/after.db \
 *      --target 661 --matches 20 --out /tmp/golden/after.json
 *
 * # 4. 比对
 * node tools/golden-sniping.cjs --diff /tmp/golden/before.json /tmp/golden/after.json
 * ```
 *
 * ## 为什么每次都要新副本
 *
 * 脚本会**清空该 target 的所有派生数据**再重跑，以保证从零状态开始累积 ——
 * 否则第二次跑时状态已经推进过，结果必然不同，比对就没意义了。
 *
 * ## 稳定性前提
 *
 * 同样的输入必须得到同样的输出。脚本里所有 dump 都按主键排序，
 * 且不走任何带随机/时间戳的字段。如果跑两遍自己都对不上，
 * 说明算法本身有不稳定因素，那要先把那个问题解决再谈重构。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// ── 参数 ──────────────────────────────────────────────────────
function argv(name, def) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

// ── 副本准备（一致性备份）──────────────────────────────────────
//
// **不要用 `cp dev.db`**——SQLite 是 WAL 模式，主文件 + `-wal` 才是一份完整数据。
// 实测：生产库主文件 747MB、WAL 314MB，`cp` 只拿到主文件，
// 且每次 cp 命中的 checkpoint 还可能不同 —— 同一份代码跑出的结果会漂移
// （第一次 processedMatches=132，后面几次 112，排查了很久）。
//
// better-sqlite3 的 backup() 走 SQLite 在线备份 API，产出的副本是
// 单一一致的快照，不需要停服务。

if (argv('prepare', null)) {
  const rest = process.argv.slice(process.argv.indexOf('--prepare') + 1).filter((x) => !x.startsWith('--'));
  const [src, dst] = rest;
  if (!src || !dst) {
    console.error('  用法: --prepare <源库> <目标库>');
    process.exit(1);
  }
  const Database = require(path.join(ROOT, 'node_modules/better-sqlite3'));
  const db = new Database(src, { readonly: true });
  db.backup(dst)
    .then(() => {
      const mb = (f) => (fs.statSync(f).size / 1048576).toFixed(0);
      console.log(`  一致性副本: ${dst}  (${mb(dst)}MB)`);
      console.log(`  源库主文件 ${mb(src)}MB，已合并 WAL`);
      db.close();
      process.exit(0);
    })
    .catch((e) => {
      console.error('  备份失败:', e.message);
      process.exit(1);
    });
  return;
}

// ── 比对模式 ──────────────────────────────────────────────────
function diff(a, b) {
  const A = JSON.parse(fs.readFileSync(a, 'utf8'));
  const B = JSON.parse(fs.readFileSync(b, 'utf8'));
  const problems = [];

  for (const key of ['suspects', 'evidence', 'transitions', 'summary']) {
    const x = JSON.stringify(A[key]);
    const y = JSON.stringify(B[key]);
    if (x === y) {
      console.log(`  ${key.padEnd(12)} ✓ 一致`);
      continue;
    }
    problems.push(key);
    // 找出第一处不同的条目
    const xa = Array.isArray(A[key]) ? A[key] : [A[key]];
    const ya = Array.isArray(B[key]) ? B[key] : [B[key]];
    console.log(`  ${key.padEnd(12)} ✗ 不一致（${xa.length} vs ${ya.length} 条）`);
    for (let i = 0; i < Math.max(xa.length, ya.length); i++) {
      const sa = JSON.stringify(xa[i]);
      const sb = JSON.stringify(ya[i]);
      if (sa !== sb) {
        console.log(`      第一条差异 @${i}:`);
        console.log(`        before: ${String(sa).slice(0, 200)}`);
        console.log(`        after : ${String(sb).slice(0, 200)}`);
        break;
      }
    }
  }
  console.log();
  if (problems.length === 0) {
    console.log('  ✅ 完全一致 —— 重构没有改变算法结果');
    process.exit(0);
  }
  console.log(`  ❌ ${problems.length} 组不一致：${problems.join(', ')}`);
  process.exit(1);
}

if (argv('diff', null)) {
  const rest = process.argv.slice(process.argv.indexOf('--diff') + 1).filter((x) => !x.startsWith('--'));
  diff(rest[0], rest[1]);
  return;
}

// ── 采集模式 ──────────────────────────────────────────────────
const DB = String(argv('db', '/tmp/golden/base.db'));
const TARGET_ID = Number(argv('target', 0));
const N = Number(argv('matches', 20));
const OUT = String(argv('out', '/tmp/golden/snapshot.json'));

if (!TARGET_ID) {
  console.error('  必须指定 --target <id>');
  process.exit(1);
}
if (!fs.existsSync(DB)) {
  console.error(`  数据库不存在: ${DB}`);
  console.error(`  先执行: node tools/golden-sniping.cjs --prepare prisma/dev.db ${DB}`);
  process.exit(1);
}
// 副本旁边如果躺着 -wal，说明它不是一致性快照
if (fs.existsSync(`${DB}-wal`)) {
  console.error(`  ⚠️  ${DB}-wal 存在 —— 这个副本可能不是一致快照`);
  console.error(`  用 --prepare 重新生成，否则每次结果可能不同`);
  process.exit(1);
}
for (const f of ['dist/prisma/prisma.service.js', 'dist/sniping/sniping.service.js']) {
  if (!fs.existsSync(path.join(ROOT, f))) {
    console.error(`  缺少 ${f} —— 先 npm run build`);
    process.exit(1);
  }
}

// PrismaService 从 DATABASE_URL 读路径，指到副本上
process.env.DATABASE_URL = `file:${DB}`;

const { PrismaService } = require(path.join(ROOT, 'dist/prisma/prisma.service.js'));
// 注意：SnipingService 拆成了 4 个类（P1 重构），手工构造时要按顺序把所有
// 依赖传进去。构造函数一变这个脚本就会静默失败（表现是所有数据都是 0），
// 所以下面用一行 try 兜住并明确报错。
const { SnipingService } = require(path.join(ROOT, 'dist/sniping/sniping.service.js'));
const { SnipingMatchViewService } = require(path.join(ROOT, 'dist/sniping/sniping-match-view.service.js'));
const { SnipingQueryService } = require(path.join(ROOT, 'dist/sniping/sniping-query.service.js'));
const { SnipingIngestService } = require(path.join(ROOT, 'dist/sniping/sniping-ingest.service.js'));
const { TimeUtil } = require(path.join(ROOT, 'dist/common/time.util.js'));
const { readTelemetryFile } = require(path.join(ROOT, 'dist/common/telemetry-io.js'));

const TELEMETRY_BASE = path.join(ROOT, 'game-data/telemetry-data');

/** 按 matchId 在 158 个日期目录里找遥测文件（目录列表只扫一次） */
let dateDirs = null;
function findTelemetry(matchId) {
  if (!dateDirs) {
    dateDirs = fs
      .readdirSync(TELEMETRY_BASE)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  }
  for (const d of dateDirs) {
    const p = path.join(TELEMETRY_BASE, d, `${matchId}.json.gz`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

(async () => {
  const prisma = new PrismaService();
  await prisma.onModuleInit();
  const c = prisma.client;
  const timeUtil = new TimeUtil();
  const view = new SnipingMatchViewService(prisma, timeUtil);
  const query = new SnipingQueryService(prisma, timeUtil, view);
  const ingest = new SnipingIngestService(prisma);
  const svc = new SnipingService(prisma, timeUtil, view, query, ingest);

  // 自检：任何依赖没接上都会让下游静默返回 0，这里提前报出来
  if (typeof svc.ingestMatch !== 'function') {
    throw new Error('SnipingService 构造失败：ingestMatch 不可用（依赖注入顺序变了？）');
  }

  const target = await c.sniperTarget.findUnique({ where: { id: TARGET_ID } });
  if (!target) throw new Error(`target ${TARGET_ID} 不存在`);

  console.log(`\n  target  ${target.nickname} (id=${target.id})`);
  console.log(`  库      ${DB}`);

  // ── 1. 清空派生数据（从零状态开始，保证可复现）────────────
  const del = async (m, label) => {
    const r = await c[m].deleteMany({ where: { targetId: TARGET_ID } });
    if (r.count) console.log(`  清空 ${label}: ${r.count} 行`);
  };
  await del('sniperMatchEvidence', 'evidence');
  await del('sniperSuspect', 'suspects');
  await del('sniperTransition', 'transitions');
  await del('sniperSuspectState', 'state');
  await del('sniperIngested', 'ingested');
  await del('sniperIngestRun', 'ingestRun');
  await c.sniperTarget.update({
    where: { id: TARGET_ID },
    data: { processedMatches: 0, lastIngestAt: null, stateBlob: null },
  });
  console.log('  已重置 target 状态\n');

  // ── 2. 取场次：该玩家参与过的，按 playedAt 升序 ────────────
  // Prisma 7 不支持 `{ not: null }`，改成多取一些再过滤
  const raw = await c.userMatch.findMany({
    where: { userId: target.userId },
    orderBy: { match: { playedAt: 'asc' } },
    take: N * 3,
    select: { matchId: true, match: { select: { playedAt: true } } },
  });
  const rows = raw.filter((r) => r.match && r.match.playedAt).slice(0, N);
  if (!rows.length) throw new Error('该玩家没有可用的对局');

  console.log(`  取 ${rows.length} 场（按 playedAt 升序）`);

  // ── 3. 逐场 ingest ────────────────────────────────────────
  let ok = 0,
    skip = 0,
    fail = 0;
  for (const r of rows) {
    const file = findTelemetry(r.matchId);
    if (!file) {
      skip++;
      continue;
    }
    const events = readTelemetryFile(file);
    try {
      const res = await svc.ingestMatch({
        userId: target.userId,
        nickname: target.nickname,
        matchId: r.matchId,
        telemetryEvents: events,
        playedAt: r.match.playedAt ? r.match.playedAt.getTime() : null,
      });
      if (res.processed) ok++;
      else skip++;
    } catch (e) {
      fail++;
      console.error(`  失败 ${r.matchId.slice(0, 8)}: ${(e && e.message) || e}`);
    }
  }
  console.log(`  ingest 完成: 计入 ${ok} / 跳过 ${skip} / 失败 ${fail}\n`);

  // ── 4. dump（全部按主键排序，保证可比）────────────────────
  const suspects = await c.sniperSuspect.findMany({
    where: { targetId: TARGET_ID },
    orderBy: { suspectUserId: 'asc' },
    select: {
      suspectUserId: true,
      nickname: true,
      level: true,
      llr: true,
      llrTop1: true,
      llrJoint: true,
      llrDrop: true,
      specMatches: true,
      top1Count: true,
      jointCount: true,
      dropHits: true,
      kills: true,
      farKills: true,
      outOfZoneKills: true,
      suicideAfterTargets: true,
      logoutAfterTargets: true,
      encounter3Matches: true,
      followLandings: true,
      landingSamples: true,
      deaths: true,
      matches: true,
    },
  });

  // 注意：**不能**用 suspectId 比对 —— 它是 sniper_suspects 的自增主键，
  // 两次跑插入顺序不同就会变（实测 1440956 vs 1440116）。
  // 业务上等价的键是 suspectUserId 组合 matchId。
  const evidence = await c.sniperMatchEvidence.findMany({
    where: { targetId: TARGET_ID },
    orderBy: [{ matchId: 'asc' }, { suspect: { suspectUserId: 'asc' } }],
    select: {
      matchId: true,
      suspect: { select: { suspectUserId: true } },
      targetSec: true,
      medianDist: true,
      encounters: true,
      landDelayS: true,
      landDistM: true,
      damage: true,
      kill: true,
      dropOverlap: true,
      top1: true,
      joint: true,
      p0Top1: true,
      dropBaseRate: true,
    },
  });

  const transitions = await c.sniperTransition.findMany({
    where: { targetId: TARGET_ID },
    orderBy: [{ at: 'asc' }, { nickname: 'asc' }],
    select: { nickname: true, from: true, to: true, llr: true, matches: true },
  });

  const after = await c.sniperTarget.findUnique({
    where: { id: TARGET_ID },
    select: { processedMatches: true, stateVersion: true },
  });

  // 浮点归一：避免 1e-16 级差异造成假阳性（保留 6 位）
  const round = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v);
  const norm = (arr) =>
    arr.map((o) => {
      const flat = { ...o };
      if (flat.suspect && flat.suspect.suspectUserId) {
        flat.suspectUserId = flat.suspect.suspectUserId;
        delete flat.suspect;
      }
      const out = {};
      for (const k of Object.keys(flat).sort()) out[k] = round(flat[k]);
      return out;
    });

  const snapshot = {
    meta: {
      target: target.nickname,
      targetId: TARGET_ID,
      matchesRequested: rows.length,
      ingested: ok,
      skipped: skip,
      failed: fail,
    },
    summary: {
      suspects: suspects.length,
      evidence: evidence.length,
      transitions: transitions.length,
      processedMatches: after ? after.processedMatches : null,
      byLevel: suspects.reduce((acc, s) => {
        acc[s.level] = (acc[s.level] || 0) + 1;
        return acc;
      }, {}),
    },
    suspects: norm(suspects),
    evidence: norm(evidence),
    transitions: norm(transitions),
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(snapshot, null, 1));
  console.log(`  快照: ${OUT}`);
  console.log(`   suspects=${snapshot.summary.suspects} evidence=${snapshot.summary.evidence} ` +
    `transitions=${snapshot.summary.transitions} processed=${snapshot.summary.processedMatches}`);
  console.log(`   档位分布: ${JSON.stringify(snapshot.summary.byLevel)}`);

  await prisma.onModuleDestroy();
  process.exit(0);
})().catch((e) => {
  console.error('  ERR', (e && e.stack) || e);
  process.exit(1);
});
