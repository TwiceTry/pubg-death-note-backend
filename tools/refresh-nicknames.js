#!/usr/bin/env node
/**
 * 刷新狙击对象的当前昵称（按 accountId 反查）。
 *
 * 为什么需要：`sniper_suspects.nickname` 只在"他再次和你同场"时才会被覆盖。
 * 如果对方改名后不再出现在你的对局里，库里会一直停在旧名；而按 ID 反查
 * 可以发现改名并把旧名写进 `nickname_history`。
 *
 * 用法：
 *   node tools/refresh-nicknames.js                 # 刷所有 alarm/watch 档
 *   node tools/refresh-nicknames.js --all           # 刷该 target 下所有人（很慢）
 *   node tools/refresh-nicknames.js --limit 200     # 只刷前 200 个
 *   node tools/refresh-nicknames.js --dry-run       # 只看差异不写库
 */
require('dotenv').config();
const { NestFactory } = require('@nestjs/core');
const { AppModule } = require('../dist/app.module');
const { PrismaService } = require('../dist/prisma/prisma.service');
const { PubgApiService } = require('../dist/pubg/pubg-api.service');

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const DRY = flag('--dry-run');
const SCAN_ALL = flag('--all');
const LIMIT = Number(opt('--limit', '0')) || 0;
const BATCH = 10;

(async () => {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const prisma = app.get(PrismaService);
  const api = app.get(PubgApiService);

  const target = await prisma.sniperTarget.findFirst({ select: { id: true, nickname: true } });
  if (!target) {
    console.log('没有 sniper_target，先跑一次分析');
    await app.close();
    return;
  }

  const where = SCAN_ALL ? { targetId: target.id } : { targetId: target.id, level: { in: ['alarm', 'watch'] } };
  const rows = await prisma.sniperSuspect.findMany({
    where,
    select: { id: true, suspectUserId: true, nickname: true, level: true },
    orderBy: [{ level: 'asc' }, { llr: 'desc' }],
    ...(LIMIT ? { take: LIMIT } : {}),
  });

  console.log(`目标 ${target.nickname}｜待刷新 ${rows.length} 人${DRY ? '（dry-run）' : ''}`);

  let changed = 0;
  let same = 0;
  let missing = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    let players = [];
    try {
      players = await api.getPlayersByAccountIds(batch.map((r) => r.suspectUserId));
    } catch (e) {
      failed += batch.length;
      console.log(`  批次 ${i / BATCH + 1} 失败: ${e.message}`);
      continue;
    }
    const byId = new Map(players.map((p) => [p.id, p.name]));

    for (const r of batch) {
      const cur = byId.get(r.suspectUserId);
      if (!cur) {
        // API 没返回：账号可能被封/删/换区
        missing++;
        continue;
      }
      if (cur === r.nickname) {
        same++;
        continue;
      }
      changed++;
      console.log(`  改名  ${r.nickname}  →  ${cur}   [${r.level}]`);
      if (DRY) continue;

      // 三个动作必须一起：旧名入历史（否则改名后就再也找不回）、当前昵称更新、新名入历史
      await prisma.$transaction([
        prisma.nicknameHistory.upsert({
          where: { pubgId_nickname: { pubgId: r.suspectUserId, nickname: r.nickname } },
          create: { pubgId: r.suspectUserId, nickname: r.nickname },
          update: { lastSeenAt: new Date() },
        }),
        prisma.sniperSuspect.update({ where: { id: r.id }, data: { nickname: cur } }),
        prisma.nicknameHistory.upsert({
          where: { pubgId_nickname: { pubgId: r.suspectUserId, nickname: cur } },
          create: { pubgId: r.suspectUserId, nickname: cur },
          update: { lastSeenAt: new Date() },
        }),
      ]);
    }
    const done = Math.min(i + BATCH, rows.length);
    process.stdout.write(`\r  进度 ${done}/${rows.length}`);
  }

  console.log('');
  console.log(`完成：改名 ${changed}｜未变 ${same}｜查不到 ${missing}｜失败 ${failed}`);
  await app.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
