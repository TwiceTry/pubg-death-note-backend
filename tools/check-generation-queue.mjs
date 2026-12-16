#!/usr/bin/env node
/**
 * 生成队列 / 重试 / 续跑的回归脚本（`docs/coexistence-audit.md` H2）。
 *
 * ## 验什么
 *
 * 2026-12-16 把生成流程收敛到「`task_items` 是唯一状态 + 重试走
 * `TaskRunner.retryFailed`」之前，失败重试是在内存里直接调 `processSingleMatch`：
 * 重试成功也不改 `task_items`（仍停在 failed），任务进度 / 续跑 / 管理端统计
 * 三处读数不一致。
 *
 * 本脚本在**全新临时库**上断言：
 *
 * ```
 * A. 失败 → 重试成功：两场最终都是 done，processedCount 正确，队列无 failed
 * B. 永久失败：重试到 MAX_RETRY_COUNT 后仍是 failed，processedCount 不把它算成功
 * C. retryFailed 只重置 failed，不动 skipped（skipped 是主动跳过）
 * D. 续跑：跨任务聚合 done、failed/pending 进 unfinished，且没有 task_items 时不续跑
 * ```
 *
 * ```bash
 * npm run build && node tools/check-generation-queue.mjs
 * ```
 *
 * 退出码非 0 即失败。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(tmpdir(), 'pdn-gen-'));
const dbFile = path.join(dir, 'test.db');
process.env.DATABASE_URL = `file:${dbFile}`;

const fail = [];
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fail.push(name);
};

// 建一个全新库（跑完整迁移链，含 20261216 删旧进度表）
try {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: 'pipe',
  });
} catch (e) {
  console.error('建库失败：', String(e.stderr ?? e.message).slice(0, 800));
  process.exit(2);
}

const { PrismaService } = await import(
  path.join(ROOT, 'dist/prisma/prisma.service.js')
);
const { TaskRunner } = await import(
  path.join(ROOT, 'dist/task/task-runner.service.js')
);
const { DeathNoteGeneratorService } = await import(
  path.join(ROOT, 'dist/death-note/generation/generation.service.js')
);
const { runWithTaskContext } = await import(
  path.join(ROOT, 'dist/task/task.decorator.js')
);
const { DEATH_NOTE } = await import(path.join(ROOT, 'dist/constants.js'));

const prisma = new PrismaService();
const runner = new TaskRunner(prisma, { isGlobalPaused: () => false });
const logger = { log() {}, warn() {}, error() {} };

const gen = new DeathNoteGeneratorService(
  {
    flushAnalysisStates: async () => undefined,
    releaseSnipingCaches: () => undefined,
  },
  {},
  {},
  {},
  {},
  prisma,
  {},
  logger,
  runner,
);

// 本脚本只验状态机，跳过「每批 5 秒冷却」
gen.onBatchBoundary = async () => undefined;

const ctx = (taskId) => ({
  taskId,
  updateProgress: async () => undefined,
  signal: new AbortController().signal,
  checkCancelled: () => undefined,
});

const newTask = (id, type, userId = null) =>
  prisma.client.task.create({
    data: { id, type, status: 'running', userId },
  });

const items = (taskId) =>
  prisma.client.taskItem.findMany({
    where: { taskId },
    orderBy: { seq: 'asc' },
    select: { key: true, status: true, error: true },
  });

try {
  // ══ A. 失败 → 重试成功 ═══════════════════════════════════════
  const taskA = 'test-gen-retry';
  await newTask(taskA, 'death_note_generate');

  const attempts = new Map();
  const forces = new Map();
  gen.processSingleMatch = async (_userId, matchId, forceReparse) => {
    attempts.set(matchId, (attempts.get(matchId) ?? 0) + 1);
    forces.set(matchId, [...(forces.get(matchId) ?? []), forceReparse]);
    if (matchId === 'm2' && attempts.get(matchId) === 1) {
      throw new Error('boom');
    }
  };

  let outA;
  await runWithTaskContext(ctx(taskA), async () => {
    outA = await gen.processMatchesWithRetry('user-a', ['m1', 'm2']);
  });

  const rowsA = await items(taskA);
  ok(
    'A. 失败项重试成功后，两场最终都是 done',
    rowsA.length === 2 && rowsA.every((r) => r.status === 'done'),
    rowsA.map((r) => `${r.key}:${r.status}`).join(', '),
  );
  ok('A. 失败项被重试一次', attempts.get('m2') === 2, `attempts=${attempts.get('m2')}`);
  ok(
    'A. 首轮不强制重下载、重试轮强制（forceReparse）',
    JSON.stringify(forces.get('m2')) === '[false,true]',
    JSON.stringify(forces.get('m2')),
  );
  ok('A. processedCount = 成功数 2', outA?.processedCount === 2, `got=${outA?.processedCount}`);

  const statsA = await runner.stats(taskA);
  ok(
    'A. 队列统计无 failed',
    statsA.failed === 0 && statsA.done === 2,
    JSON.stringify(statsA),
  );

  // ══ B. 永久失败：重试到上限后仍 failed，且不计入 processedCount ══
  const taskB = 'test-gen-fail';
  await newTask(taskB, 'death_note_generate');

  let attemptsB = 0;
  gen.processSingleMatch = async () => {
    attemptsB++;
    throw new Error('always');
  };

  let outB;
  await runWithTaskContext(ctx(taskB), async () => {
    outB = await gen.processMatchesWithRetry('user-b', ['bad']);
  });

  const rowsB = await items(taskB);
  ok('B. 重试到上限后仍是 failed', rowsB[0]?.status === 'failed', rowsB[0]?.status);
  ok(
    'B. 总尝试次数 = 1 + MAX_RETRY_COUNT',
    attemptsB === 1 + DEATH_NOTE.MAX_RETRY_COUNT,
    `attempts=${attemptsB}`,
  );
  ok('B. processedCount 不把失败项算成功', outB?.processedCount === 0, `got=${outB?.processedCount}`);

  // ══ C. retryFailed 只重置 failed，不动 skipped ═══════════════
  const taskC = 'test-retry-skipped';
  await newTask(taskC, 'pipeline_analyze');
  await prisma.client.taskItem.createMany({
    data: [
      { taskId: taskC, seq: 0, key: 'skipped-1', status: 'skipped' },
      { taskId: taskC, seq: 1, key: 'failed-1', status: 'failed' },
    ],
  });
  const reset = await runner.retryFailed(taskC);
  const rowsC = await items(taskC);
  ok(
    'C. retryFailed 只重置 failed（skipped 保持原状）',
    reset === 1 && rowsC.find((r) => r.key === 'skipped-1')?.status === 'skipped',
    `reset=${reset}`,
  );

  // ══ D. 续跑：跨任务聚合 ═════════════════════════════════════
  const resumeUser = 'account.test-resume';
  await prisma.client.user.create({
    data: { pubgId: resumeUser, nickname: 'resume-test' },
  });
  const t1 = 'test-gen-origin';
  const t2 = 'test-gen-resume';
  await newTask(t1, 'death_note_generate', resumeUser);
  await newTask(t2, 'death_note_resume', resumeUser);
  await prisma.client.taskItem.createMany({
    data: [
      { taskId: t1, seq: 0, key: 'd1', status: 'done' },
      { taskId: t1, seq: 1, key: 'f1', status: 'failed' },
      { taskId: t2, seq: 0, key: 'd2', status: 'done' },
      { taskId: t2, seq: 1, key: 'p1', status: 'pending' },
    ],
  });

  ok(
    'D. 有 task_items → hasResumableGeneration = true',
    (await gen.hasResumableGeneration(resumeUser)) === true,
  );

  const state = await gen.collectResumeState(resumeUser);
  ok(
    'D. done 跨任务聚合（d1 + d2）',
    [...state.doneKeys].sort().join(',') === 'd1,d2',
    [...state.doneKeys].join(','),
  );
  ok(
    'D. unfinished 含 failed + pending，且不含 done',
    state.unfinishedKeys.sort().join(',') === 'f1,p1',
    state.unfinishedKeys.join(','),
  );
  ok(
    'D. 没有 task_items 的用户不续跑（刚 init 的玩家）',
    (await gen.hasResumableGeneration('account.nobody')) === false,
  );

  // 清理测试数据（task_items 随 task 级联删）
  await prisma.client.task.deleteMany({
    where: { id: { in: [taskA, taskB, taskC, t1, t2] } },
  });
  await prisma.client.user.deleteMany({ where: { pubgId: resumeUser } });
} finally {
  await prisma.client.$disconnect().catch(() => undefined);
  if (!process.env.KEEP_TMP) rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${fail.length === 0 ? '全部通过' : `${fail.length} 项失败`}`);
process.exit(fail.length === 0 ? 0 : 1);