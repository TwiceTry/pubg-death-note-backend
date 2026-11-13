#!/usr/bin/env node
/**
 * 每日名单：某一天（或几天）的对局里，谁值得看。
 *
 * 数据来源：game-data/match-data/<日期>/ 下的对局 + sniper_match_evidence 证据表。
 * 日期目录按本地时区（UTC+8）划分，一次对局跨零点会落到次日目录。
 *
 * 用法：
 *   node tools/daily-report.js                        # 昨天
 *   node tools/daily-report.js --dates 2026-11-11     # 指定某天
 *   node tools/daily-report.js --dates 2026-11-11,2026-11-12
 *   node tools/daily-report.js --min-llr 15           # 只看 LLR≥15 的
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { PrismaService } = require('../dist/prisma/prisma.service');

const args = process.argv.slice(2);
const getArg = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const BASE = path.join(__dirname, '..', 'game-data', 'match-data');
const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const yesterday = localDate(new Date(Date.now() - 86400000));
const DATES = (getArg('dates', yesterday) || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const MIN_LLR = Number(getArg('min-llr', 0)) || 0;

(async () => {
  const prisma = new PrismaService();

  // 1) 收集这些日期目录下的对局
  const matches = new Map(); // matchId -> day
  for (const day of DATES) {
    const dir = path.join(BASE, day);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.json')) matches.set(f.replace(/\.json$/, ''), day);
    }
  }
  const ids = [...matches.keys()];
  if (!ids.length) {
    console.log(`日期 ${DATES.join(', ')} 下没有对局数据`);
    process.exit(0);
  }

  const rows = await prisma.match.findMany({
    where: { id: { in: ids } },
    select: { id: true, playedAt: true, gameMode: true },
    orderBy: { playedAt: 'asc' },
  });
  const modeCount = {};
  for (const r of rows) modeCount[r.gameMode] = (modeCount[r.gameMode] || 0) + 1;

  console.log(`\n=== 每日名单 ${DATES.join(' / ')} ===`);
  console.log(
    `对局 ${rows.length} 场（${Object.entries(modeCount).map(([k, v]) => `${k} ${v}`).join('，')}）` +
      `｜时间 ${rows[0]?.playedAt ? new Date(rows[0].playedAt).toLocaleString('zh-CN') : '?'}` +
      ` ~ ${rows.at(-1)?.playedAt ? new Date(rows.at(-1).playedAt).toLocaleString('zh-CN') : '?'}`,
  );

  // 2) 取证据并聚合到人
  const ev = await prisma.sniperMatchEvidence.findMany({
    where: { matchId: { in: ids } },
    include: { suspect: { select: { nickname: true, level: true, llr: true, specMatches: true, top1Count: true, dropHits: true } } },
  });

  const byS = new Map();
  for (const x of ev) {
    let a = byS.get(x.suspectId);
    if (!a) {
      a = {
        nick: x.suspect.nickname,
        level: x.suspect.level,
        llr: x.suspect.llr,
        total: x.suspect.specMatches,
        n: 0,
        top1: 0,
        drop: 0,
        dmg: 0,
        kill: 0,
        sec: 0,
      };
      byS.set(x.suspectId, a);
    }
    a.n++;
    if (x.top1) a.top1++;
    if (x.dropOverlap) a.drop++;
    a.dmg += x.damage;
    if (x.kill) a.kill++;
    a.sec += x.targetSec;
  }

  const all = [...byS.values()];
  // 有信号的人：全场最关注 或 落点重合
  // 有信号的人：全场最关注 / 落点重合 / **击杀过你**
  // 击杀是硬事件，不能因为没有贴近信号就被过滤掉（远距离狙击手正是这种情况）
  const flagged = all
    .filter((a) => a.top1 > 0 || a.drop > 0 || a.kill > 0)
    .filter((a) => a.llr >= MIN_LLR);
  flagged.sort((a, b) => b.llr - a.llr || b.top1 * 3 + b.drop - (a.top1 * 3 + a.drop));

  console.log(
    `\n参战嫌疑人 ${all.length} 人｜有行为信号（最关注或落点）${flagged.length} 人｜` +
      `证据 ${ev.length} 条（最关注 ${ev.filter((x) => x.top1).length}，落点 ${ev.filter((x) => x.dropOverlap).length}）`,
  );

  console.log('\n昵称                本场次 最关注 落点 伤害  击杀 贴近(s)  累计LLR 档位    累计场次');
  for (const a of flagged) {
    console.log(
      '  ' +
        a.nick.padEnd(18) +
        String(a.n).padStart(5) +
        String(a.top1).padStart(6) +
        String(a.drop).padStart(5) +
        String(Math.round(a.dmg)).padStart(5) +
        String(a.kill).padStart(5) +
        String(Math.round(a.sec)).padStart(8) +
        a.llr.toFixed(1).padStart(8) +
        '  ' + a.level.padEnd(6) +
        String(a.total).padStart(6),
    );
  }

  // 3) 已在预警/观察档的人，列出他们出现在哪几场
  const known = flagged.filter((a) => a.level === 'alarm' || a.level === 'watch');
  if (known.length) {
    console.log('\n--- 已在预警/观察档的熟面孔 ---');
    for (const k of known) {
      const mine = ev.filter((x) => x.suspect.nickname === k.nick);
      const ts = mine
        .map((x) => {
          const m = rows.find((r) => r.id === x.matchId);
          return m ? new Date(m.playedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '?';
        })
        .sort();
      console.log(
        `  ${k.nick.padEnd(18)} ${k.level.padEnd(6)} LLR ${k.llr.toFixed(1).padStart(5)}  ` +
          `${mine.length} 场：${ts.join(', ')}` +
          (k.kill === 0 ? '  ← 全程未击杀' : ''),
      );
    }
  }

  process.exit(0);
})().catch((e) => {
  console.error('ERR', e.message);
  process.exit(1);
});
