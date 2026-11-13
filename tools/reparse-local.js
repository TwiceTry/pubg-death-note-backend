#!/usr/bin/env node
/**
 * 在独立进程里调用系统自己的重解析流程：
 *   PubgMatchService.reparseUserTelemetryWithProgress(userId)
 *
 * 与 HTTP 接口 POST /api/v1/pubg/tasks/reparse/user/:userId 走的是同一条代码路径
 * （reparseMatchesBatch → reparseMatchTelemetry → 击杀事件入库 + 狙击分析），
 * 区别只是这里没有任务上下文，适合批量补历史。
 *
 * 用法：node tools/reparse-local.js [--user account.xxx]
 */
const path = require('path');
require('dotenv').config();

const { PrismaService } = require('../dist/prisma/prisma.service');
const { SnipingService } = require('../dist/sniping/sniping.service');
const { PubgMatchService } = require('../dist/pubg/pubg-match.service');
const { TaskService } = require('../dist/task/task.service');

const args = process.argv.slice(2);
const getArg = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const USER_ID = getArg('user', 'account.0593fc928a4040e990806e03a898fc13');

(async () => {
  const prisma = new PrismaService();
  await prisma.onModuleInit();
  const sniping = new SnipingService(prisma);
  const logger = {
    log: (m) => console.log('[log]', m),
    debug: () => {},
    warn: (m) => console.log('[warn]', m),
    error: (m) => console.log('[err]', m),
  };
  // @ExecutableTask 装饰器要求类上有 taskService，这里传真实实例（它只用 prisma + logger）
  const taskService = new TaskService(prisma, logger);
  const svc = new PubgMatchService(
    prisma,
    null,
    null,
    { get: (_k, d) => d },
    taskService,
    null,
    null,
    sniping,
    logger,
  );

  const t0 = Date.now();

  // 该用户在本地的全部比赛（已由登记脚本写入 UserMatch）
  const rows = await prisma.userMatch.findMany({ where: { userId: USER_ID }, select: { matchId: true } });
  const matchIds = [...new Set(rows.map((r) => r.matchId))];
  console.log(`待重解析 ${matchIds.length} 场（user=${USER_ID}）`);

  // 直接调用系统的批量重解析（与 reparse/all 接口内部同一个方法）。
  // 不用上层包装是因为它会走 userService/generationService，而这里只需文件+prisma。
  const r = await svc['reparseMatchesBatch'](matchIds);

  const sec = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(
    `\n结果: 成功 ${r.successMatches}/${r.totalMatches} 场，失败 ${r.failedMatches}，耗时 ${sec}s`,
  );

  const [sp, ev, tr] = await Promise.all([
    prisma.sniperSuspect.count(),
    prisma.sniperMatchEvidence.count(),
    prisma.sniperTransition.count(),
  ]);
  console.log(`狙击分析落库：嫌疑人 ${sp} / 证据 ${ev} / 档位变更 ${tr}`);
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e);
  process.exit(1);
});
