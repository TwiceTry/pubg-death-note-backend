#!/usr/bin/env node
/**
 * 本地回填解析：把 game-data 里已有的比赛重新解析一遍（不联网、不删文件）。
 *
 * 为什么不用系统的 reparse 接口：
 *   `reparseMatchTelemetry()` 的实现是 **先 unlink 本地文件，再走 getMatchOriginalData 重新下载**。
 *   对 9~10 月这种已超出官方 API 保留期的数据，删了就补不回来（实测会整批失败）。
 *   所以历史回填要用这里的做法：直接读本地（支持 gzip）+ 调用系统自己的解析函数：
 *       parseAndSaveKillEvents()   → 击杀事件入库
 *       ingestSnipingForMatch()    → 狙击行为分析（本项目新增）
 *
 * 用法：node tools/backfill-local-parse.js [--from 2026-09-01] [--limit N]
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const { PrismaService } = require('../dist/prisma/prisma.service');
const { SnipingService } = require('../dist/sniping/sniping.service');
const { PubgMatchService } = require('../dist/pubg/pubg-match.service');
const { readTelemetryFile, resolveTelemetryFile } = require('../dist/common/telemetry-io');

const args = process.argv.slice(2);
const getArg = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const FROM = getArg('from', '2026-09-01');
const LIMIT = Number(getArg('limit', '0')) || 0;
const DATA_DIR = getArg('dir', './game-data');
const matchDir = path.join(DATA_DIR, 'match-data');
const telDir = path.join(DATA_DIR, 'telemetry-data');

(async () => {
  const prisma = new PrismaService();
  await prisma.onModuleInit();
  const sniping = new SnipingService(prisma);
  // 批量模式：跳过每场 stateBlob 落盘（否则状态越大越慢，实测 2.5→0.7 场/秒）
  sniping.setBatchMode(true);
  const logger = { log: () => {}, debug: () => {}, warn: (m) => console.log('[warn]', m), error: () => {} };
  const svc = new PubgMatchService(prisma, null, null, { get: (_k, d) => d }, null, null, null, sniping, logger);

  const days = fs
    .readdirSync(matchDir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= FROM)
    .sort();

  const jobs = [];
  for (const day of days) {
    for (const f of fs.readdirSync(path.join(matchDir, day))) {
      if (!f.endsWith('.json')) continue;
      jobs.push({ day, file: f, matchId: f.replace(/\.json$/, '') });
    }
  }
  const list = LIMIT ? jobs.slice(0, LIMIT) : jobs;
  console.log(`待回填 ${list.length} 场（${days.length} 天，从 ${FROM}）`);

  const t0 = Date.now();
  let ok = 0;
  let noTel = 0;
  let failed = 0;

  for (let i = 0; i < list.length; i++) {
    const { day, file, matchId } = list[i];
    try {
      const matchData = JSON.parse(fs.readFileSync(path.join(matchDir, day, file), 'utf-8'));
      // 遥测可能是 .json.gz 或历史明文 .json
      const telPath = resolveTelemetryFile(path.join(telDir, day, file));
      if (!telPath) {
        noTel++;
        continue;
      }
      const events = readTelemetryFile(telPath);
      if (!events || !events.length) {
        noTel++;
        continue;
      }

      // 顺序很重要：必须先做狙击分析，再跑系统的击杀解析。
      // 反过来时（击杀解析的交互式事务之后），狙击写入会静默不生效（实测）。
      await svc.ingestSnipingForMatch(matchData, events);
      await svc.parseAndSaveKillEvents(matchId, events);
      ok++;
    } catch (e) {
      failed++;
      if (failed <= 5) console.log(`  ✗ ${day}/${matchId.slice(0, 8)} ${e.message}`);
    }

    // 每 50 场把内存状态落盘一次（批量模式）
    if ((i + 1) % 50 === 0) {
      const tg = await prisma.sniperTarget.findFirst({ select: { id: true } });
      if (tg) await sniping.flushState(tg.id);
    }

    if ((i + 1) % 25 === 0) {
      const el = (Date.now() - t0) / 1000;
      const rate = (i + 1) / el;
      const eta = Math.round((list.length - i - 1) / Math.max(rate, 1e-6));
      const [sp, evn] = await Promise.all([prisma.sniperSuspect.count(), prisma.sniperMatchEvidence.count()]);
      console.log(
        `[${i + 1}/${list.length}] ${day} ok ${ok} 无遥测 ${noTel} 失败 ${failed} | ` +
          `嫌疑人 ${sp} 证据 ${evn} | ${rate.toFixed(2)} 场/秒 ETA ${Math.ceil(eta / 60)} 分钟`,
      );
    }
  }

  // 循环结束后强制落盘一次：批量模式下最后不足 50 场的部分否则会丢，
  // 导致下次重跑时这些场次被重复 ingest（击杀/远杀计数会翻倍）。
  {
    const tg = await prisma.sniperTarget.findFirst({ select: { id: true } });
    if (tg) await sniping.flushState(tg.id);
  }

  const sec = ((Date.now() - t0) / 1000).toFixed(0);
  const [sp, ev, tr] = await Promise.all([
    prisma.sniperSuspect.count(),
    prisma.sniperMatchEvidence.count(),
    prisma.sniperTransition.count(),
  ]);
  console.log(`\n完成：成功 ${ok} / 无遥测 ${noTel} / 失败 ${failed}｜耗时 ${sec}s`);
  console.log(`狙击分析落库：嫌疑人 ${sp} / 证据 ${ev} / 档位变更 ${tr}`);
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e);
  process.exit(1);
});
