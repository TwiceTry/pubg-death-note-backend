#!/usr/bin/env node
/**
 * 把本地已存在的比赛文件登记进数据库（Match / UserMatch），**不做任何解析**。
 *
 * 用途：数据已从别处同步到 game-data 后，让系统的"重新解析"接口能看见它们
 *      （reparse/all 只处理 Match 表里登记过、且属于死亡笔记用户的比赛）。
 *
 * 登记完请调用系统接口重解析：
 *   POST /api/v1/pubg/tasks/reparse/all   （需 x-admin-token）
 *
 * 用法：node tools/register-local-matches.js [--user account.xxx]
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const { PrismaService } = require('../dist/prisma/prisma.service');
const { PubgMatchService } = require('../dist/pubg/pubg-match.service');
const { UserMatchService } = require('../dist/pubg/user-match.service');

const args = process.argv.slice(2);
const getArg = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

// andySOSOS 的 accountId（与死亡笔记用户一致）
const USER_ID = getArg('user', 'account.0593fc928a4040e990806e03a898fc13');
const DATA_DIR = getArg('dir', './game-data');
const matchDir = path.join(DATA_DIR, 'match-data');

(async () => {
  const prisma = new PrismaService();
  // 只用到 prisma 的依赖，其余依赖在本脚本里传 null 即可（saveMatch 只用 prisma）
  const matchSvc = new PubgMatchService(prisma, null, null, { get: (_k, d) => d }, null, null, null, null, {
    log: () => {},
    debug: () => {},
    warn: (m) => console.log('[warn]', m),
    error: () => {},
  });
  const userMatchSvc = new UserMatchService(prisma);

  const days = fs
    .readdirSync(matchDir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();

  let registered = 0;
  let linked = 0;
  let skipped = 0;
  let failed = 0;
  const t0 = Date.now();

  for (const day of days) {
    const files = fs.readdirSync(path.join(matchDir, day)).filter((f) => f.endsWith('.json'));
    for (const f of files) {
      const matchId = f.replace(/\.json$/, '');
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(matchDir, day, f), 'utf-8'));
        const attr = raw?.data?.attributes;
        if (!attr) {
          skipped++;
          continue;
        }

        await matchSvc.saveMatch(matchId, {
          attributes: attr,
          included: raw.included,
          telemetryEvents: [],
          dataPath: '',
        });
        registered++;

        // 该用户在这场的名次（用于死亡笔记的排名/吃鸡统计）
        const me = (raw.included || []).find(
          (x) => x?.type === 'participant' && x?.attributes?.stats?.playerId === USER_ID,
        );
        if (me) {
          const rank = Number(me.attributes?.stats?.winPlace) || 0;
          await userMatchSvc.upsert(USER_ID, matchId, rank, rank === 1);
          linked++;
        }
      } catch (e) {
        failed++;
        if (failed <= 5) console.log(`  ✗ ${day}/${matchId.slice(0, 8)} ${e.message}`);
      }
    }
    if (files.length) {
      const el = ((Date.now() - t0) / 1000).toFixed(0);
      console.log(`${day}: ${files.length} 场 | 累计登记 ${registered} 关联 ${linked} 失败 ${failed} | ${el}s`);
    }
  }

  const [m, u] = await Promise.all([prisma.match.count(), prisma.userMatch.count()]);
  console.log(
    `\n完成：登记 ${registered} / 关联 ${linked} / 跳过 ${skipped} / 失败 ${failed}｜` +
      `Match 表 ${m} 行，UserMatch 表 ${u} 行`,
  );
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e);
  process.exit(1);
});
