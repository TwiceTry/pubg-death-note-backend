#!/usr/bin/env node
/**
 * 补 Light_Jett 在 e9b1731e（119m Kar98k）那场的证据行。
 *
 * 为什么缺：旧代码的证据行只给 `targetSec > 0`（贴近过）的人生成，
 * 他在那场从未进入 100m，所以被跳过。档位已通过重算修正，这里只补"详情页能看到的证据"。
 *
 * 做法：从遥测精确复算该行的每个字段后插入，**不重跑 ingest**（避免 kills 重复累加）。
 */
require('dotenv').config();
const { PrismaService } = require('../dist/prisma/prisma.service.js');
const { computeMatchContacts, p0Top1 } = require('../dist/sniping/core/online.js');
const { extractMatchSignals } = require('../dist/sniping/core/telemetry-stream.js');
const { computeCoAliveSpec } = require('../dist/sniping/core/coalive.js');
const { resolveTelemetryFile, readTelemetryFile } = require('../dist/common/telemetry-io');

const ANDY = 'account.0593fc928a4040e990806e03a898fc13';
const MATCH_ID = 'e9b1731e-0115-4231-b2c0-93fa2259afd7';
const DAY = '2026-11-11';

(async () => {
  const prisma = new PrismaService();
  await prisma.onModuleInit();

  const target = await prisma.sniperTarget.findFirst({ where: { userId: ANDY } });
  if (!target) throw new Error('target 不存在');

  const suspect = await prisma.sniperSuspect.findFirst({
    where: { targetId: target.id, nickname: 'Light_Jett' },
    select: { id: true, suspectUserId: true, nickname: true },
  });
  if (!suspect) throw new Error('Light_Jett 不在 suspects 表');

  const already = await prisma.sniperMatchEvidence.findFirst({
    where: { suspectId: suspect.id, matchId: MATCH_ID },
  });
  if (already) {
    console.log('该场证据行已存在，无需补:', JSON.stringify({ kill: already.kill, damage: already.damage }));
    process.exit(0);
  }

  const file = resolveTelemetryFile(`game-data/telemetry-data/${DAY}/${MATCH_ID}.json`);
  if (!file) throw new Error('遥测文件不存在: ' + MATCH_ID);
  const events = readTelemetryFile(file);

  const sig = await extractMatchSignals({
    matchId: MATCH_ID,
    filePath: file,
    interesting: new Set([ANDY]),
  });
  const spec = computeCoAliveSpec(sig, ANDY, { nearM: 100 });
  const contacts = computeMatchContacts(sig, ANDY);

  const v = spec.get(suspect.suspectUserId);
  const c = contacts.get(suspect.suspectUserId);
  if (!v || !c) throw new Error('spec/contacts 里没有该玩家');

  // 该场落点重合率（零假设基线）
  let near = 0;
  let dropN = 0;
  for (const [pid, vv] of spec) {
    if (vv.targetSec <= 0) continue;
    near += 1;
    if (contacts.get(pid)?.dropOverlap) dropN += 1;
  }
  const dropBaseRate = near > 0 ? dropN / near : 0;

  const md = JSON.parse(require('fs').readFileSync(`game-data/match-data/${DAY}/${MATCH_ID}.json`, 'utf-8'));
  const playedAt = new Date(Date.parse(md.data.attributes.createdAt));

  const row = {
    suspectId: suspect.id,
    matchId: MATCH_ID,
    playedAt,
    targetSec: v.targetSec,
    medianDist: v.d0Median ?? null,
    damage: c.damageToTarget ?? 0,
    kill: !!c.killedTarget,
    dropOverlap: !!c.dropOverlap,
    top1: v.top1,
    joint: v.top1 && (c.damageToTarget ?? 0) >= 50,
    p0Top1: p0Top1(v.neighbours),
    dropBaseRate,
  };

  console.log('复算结果:');
  console.log('  贴近秒数', row.targetSec.toFixed(0), '｜中位距离', row.medianDist === null ? 'null' : Math.round(row.medianDist));
  console.log('  伤害', Math.round(row.damage), '｜击杀', row.kill, '｜落点重合', row.dropOverlap, '｜top1', row.top1);
  console.log('  neighbours', v.neighbours, '｜p0Top1', row.p0Top1.toFixed(4), '｜dropBaseRate', row.dropBaseRate.toFixed(3));
  console.log('  killDistM（击杀距离）', c.killDistM === null ? 'null' : Math.round(c.killDistM) + 'm');

  if (!row.kill) throw new Error('复算结果 kill=false，与 killEvent 不符，停止写入');

  await prisma.sniperMatchEvidence.create({ data: row });
  console.log('\n✓ 已插入证据行 id=' + (await prisma.sniperMatchEvidence.findFirst({ where: { suspectId: suspect.id, matchId: MATCH_ID }, select: { id: true } })).id);

  const all = await prisma.sniperMatchEvidence.findMany({
    where: { suspectId: suspect.id },
    select: { matchId: true, kill: true, damage: true, playedAt: true },
    orderBy: { playedAt: 'asc' },
  });
  console.log('\nLight_Jett 现有证据 ' + all.length + ' 条:');
  for (const e of all) console.log('  ' + e.playedAt.toISOString().slice(0, 16) + '  ' + e.matchId.slice(0, 8) + '  kill=' + e.kill + ' dmg=' + Math.round(e.damage));
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
