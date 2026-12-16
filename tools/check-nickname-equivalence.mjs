#!/usr/bin/env node
/**
 * 昵称写入**等价性**校验：批量路径 vs 逐条路径。
 *
 * ## 为什么需要
 *
 * 2026-12-16 把三套昵称写入（`NicknameService.record()` 单条、
 * `RosterWriterService` 批量、`ScheduledTask` 巡检）合并成同一个内核
 * `planNicknameWrites()`。合并的风险是「批量的 SQL 谓词」与「逐条 upsert」
 * 在边界上行为不同（时间并列、重放老数据、旧名归档）。
 *
 * 本脚本在**临时库**上跑两组等价性实验：
 *
 * ```
 * A. 同一批观测，分别用 recordMany(批量) 和 record(逐条) 写入
 *    → 最终 nickname_history（id 除外）与 users.nickname 必须逐字段一致
 *
 * B. 顺序无关：先写新名再写旧名 vs 反过来
 *    → users.nickname 必须都是新名（重放老比赛不能把当前名改回去）
 * ```
 *
 * 用真库副本的 schema，不碰开发库。
 *
 * ```bash
 * node tools/check-nickname-equivalence.mjs
 * ```
 *
 * 退出码非 0 即失败。
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 与 PrismaService 同口径：相对路径按 prisma/ 目录解析 */
function resolveDbFile() {
  const raw = process.env.DATABASE_URL || 'file:./dev.db';
  const p = raw.startsWith('file:') ? raw.slice(5) : raw;
  if (path.isAbsolute(p)) return p;
  return path.resolve(ROOT, 'prisma', p);
}

const srcDb = resolveDbFile();
if (!existsSync(srcDb)) {
  console.error(`数据库不存在：${srcDb}（先跑一次 migrate:deploy）`);
  process.exit(2);
}

const dir = mkdtempSync(path.join(tmpdir(), 'pdn-nick-'));
const dbFile = path.join(dir, 'test.db');
copyFileSync(srcDb, dbFile);

process.env.DATABASE_URL = `file:${dbFile}`;

const fail = [];
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fail.push(name);
};

const { PrismaClient } = await import('@prisma/client');
const { PrismaBetterSqlite3 } = await import(
  '@prisma/adapter-better-sqlite3'
);

/**
 * 源码 or 构建产物。
 *
 * `NicknameService` 用了 TS 参数属性（`constructor(private readonly x)`），
 * Node 的 strip-only 模式不支持，所以 Node 下只能跑 `dist/`；Bun 直接跑 `src/`。
 * `npm run build` 之后两种都行。
 */
const useSrc = !!process.versions.bun;
/** @param {'src'|'dist'} dir @param {string} name 不带扩展名 */
const imp = (dir, name) =>
  import(path.join(ROOT, dir, 'user', `${name}.${dir === 'src' ? 'ts' : 'js'}`));
const modDir = useSrc ? 'src' : 'dist';
if (!useSrc && !existsSync(path.join(ROOT, 'dist/user/nickname.service.js'))) {
  console.error('Node 下需要先 npm run build（或用 bun 直接跑本脚本）');
  process.exit(2);
}
const { planNicknameWrites } = await imp(modDir, 'nickname-write.util');
const { NicknameService } = await imp(modDir, 'nickname.service');

const adapter = new PrismaBetterSqlite3({ url: `file:${dbFile}` });
const prisma = new PrismaClient({ adapter });

const svc = new NicknameService({ client: prisma });

/** 清掉某个 id 的所有昵称痕迹，保证两组实验互不影响 */
async function reset(ids) {
  await prisma.nicknameHistory.deleteMany({ where: { pubgId: { in: ids } } });
  await prisma.user.deleteMany({ where: { pubgId: { in: ids } } });
}

/** 快照：history 行（按 pubgId+nickname 排序，去掉自增 id）+ users 昵称 */
async function snapshot(ids) {
  const hist = await prisma.nicknameHistory.findMany({
    where: { pubgId: { in: ids } },
    select: { pubgId: true, nickname: true, firstSeenAt: true, lastSeenAt: true },
  });
  hist.sort((a, b) =>
    a.pubgId === b.pubgId
      ? a.nickname < b.nickname
        ? -1
        : 1
      : a.pubgId < b.pubgId
        ? -1
        : 1,
  );
  const users = await prisma.user.findMany({
    where: { pubgId: { in: ids } },
    select: { pubgId: true, nickname: true },
  });
  users.sort((a, b) => (a.pubgId < b.pubgId ? -1 : 1));
  return {
    hist: hist.map((h) => ({
      pubgId: h.pubgId,
      nickname: h.nickname,
      first: h.firstSeenAt.getTime(),
      last: h.lastSeenAt.getTime(),
    })),
    users: users.map((u) => ({ pubgId: u.pubgId, nickname: u.nickname })),
  };
}

const T0 = Date.parse('2026-01-01T00:00:00Z');
const day = (n) => new Date(T0 + n * 86400_000);

try {
  // ══ A. 批量 vs 逐条 ═══════════════════════════════════════════
  const idsA = ['account.test-batch-1', 'account.test-batch-2'];
  await reset(idsA);

  // 观测序列：含「同名不同时间」「改名前后的两个名字」「同一对重复出现」
  const observations = [
    { pubgId: idsA[0], nickname: 'OldName', at: day(10) },
    { pubgId: idsA[0], nickname: 'OldName', at: day(5) }, // 更早 → firstSeen 前移
    { pubgId: idsA[0], nickname: 'NewName', at: day(20) }, // 更新 → 当前名
    { pubgId: idsA[1], nickname: 'Solo', at: day(7) },
    { pubgId: idsA[1], nickname: 'Solo', at: day(9) }, // 更晚 → lastSeen 后移
  ];

  // A1：批量
  await svc.recordMany(observations);
  const batchSnap = await snapshot(idsA);

  // A2：逐条（清空后重放同一序列）
  await reset(idsA);
  for (const o of observations) {
    await svc.record(o.pubgId, o.nickname, o.at);
  }
  const singleSnap = await snapshot(idsA);

  ok(
    'A. 批量与逐条：history 逐字段一致（id 除外）',
    JSON.stringify(batchSnap.hist) === JSON.stringify(singleSnap.hist),
    `${batchSnap.hist.length} 行`,
  );
  ok(
    'A. 批量与逐条：users.nickname 一致',
    JSON.stringify(batchSnap.users) === JSON.stringify(singleSnap.users),
  );

  const cur = batchSnap.users.find((u) => u.pubgId === idsA[0])?.nickname;
  ok('A. 当前名取最晚出现的那个', cur === 'NewName', `got=${cur}`);

  const old = batchSnap.hist.find(
    (h) => h.pubgId === idsA[0] && h.nickname === 'OldName',
  );
  ok(
    'A. firstSeen 只前移（取更早的 day5）',
    old?.first === day(5).getTime(),
    `got=${old ? new Date(old.first).toISOString() : 'null'}`,
  );

  // ══ B. 顺序无关（重放老比赛不能把当前名改回去）════════════════
  const idsB = ['account.test-order-1'];
  await reset(idsB);

  // B1：先新后旧
  await svc.record(idsB[0], 'NewName', day(20));
  await svc.record(idsB[0], 'OldName', day(1));
  const order1 = (await snapshot(idsB)).users[0]?.nickname;

  // B2：先旧后新
  await reset(idsB);
  await svc.record(idsB[0], 'OldName', day(1));
  await svc.record(idsB[0], 'NewName', day(20));
  const order2 = (await snapshot(idsB)).users[0]?.nickname;

  ok('B. 先新后旧 → 当前名仍是 NewName', order1 === 'NewName', `got=${order1}`);
  ok('B. 先旧后新 → 当前名仍是 NewName', order2 === 'NewName', `got=${order2}`);
  ok('B. 两种顺序结果相同', order1 === order2);

  // ══ C. 旧名归档不推进时间（巡检路径）══════════════════════════
  const idsC = ['account.test-archive-1'];
  await reset(idsC);
  // 先让旧名存在，lastSeenAt = day(3)（最后一次用旧名打比赛）
  await svc.record(idsC[0], 'OldName', day(3));
  // 巡检：新名（now）+ 旧名归档（不推进）
  await svc.recordMany([{ pubgId: idsC[0], nickname: 'NewName', at: day(30) }], {
    archiveOnly: [{ pubgId: idsC[0], nickname: 'OldName', at: day(30) }],
  });
  const snapC = await snapshot(idsC);
  const oldC = snapC.hist.find((h) => h.nickname === 'OldName');
  ok(
    'C. 旧名归档不推进 lastSeen（仍是 day3）',
    oldC?.last === day(3).getTime(),
    `got=${oldC ? new Date(oldC.last).toISOString() : 'null'}`,
  );
  ok(
    'C. 巡检后当前名是 NewName',
    snapC.users[0]?.nickname === 'NewName',
    `got=${snapC.users[0]?.nickname}`,
  );

  // ══ D. 纯函数：并列时间戳取 id 更大的 ════════════════════════
  const rows = [
    { id: 1, pubgId: 'x', nickname: 'A', firstSeenAt: day(1), lastSeenAt: day(9) },
    { id: 2, pubgId: 'x', nickname: 'B', firstSeenAt: day(1), lastSeenAt: day(9) },
  ];
  const plan = planNicknameWrites(rows, []);
  ok(
    'D. 时间并列时当前名取 id 更大的（与 SQL 排序一致）',
    plan.currentName.get('x') === 'B',
    `got=${plan.currentName.get('x')}`,
  );

  // 清理测试数据
  await reset([...idsA, ...idsB, ...idsC]);
} finally {
  await prisma.$disconnect();
  if (!process.env.KEEP_TMP) rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${fail.length === 0 ? '全部通过' : `${fail.length} 项失败`}`);
process.exit(fail.length === 0 ? 0 : 1);
