#!/usr/bin/env node
/**
 * 把 state 里的击杀类计数回填到 sniper_suspects 表。
 *
 * 为什么需要：这些计数原本只在内存状态里（档位规则用），
 * 界面上要解释"为什么他在观察档"就必须能读到，否则只能显示一个莫名其妙的档位。
 */
require('dotenv').config();
const zlib = require('zlib');
const { PrismaService } = require('../dist/prisma/prisma.service.js');

(async () => {
  const prisma = new PrismaService();
  await prisma.onModuleInit();

  const targets = await prisma.sniperTarget.findMany({ select: { id: true, nickname: true, stateBlob: true } });
  let total = 0;

  for (const t of targets) {
    if (!t.stateBlob || !t.stateBlob.length) continue;
    const state = JSON.parse(zlib.gunzipSync(t.stateBlob).toString('utf-8'));
    const suspects = state.suspects || {};

    const rows = await prisma.sniperSuspect.findMany({
      where: { targetId: t.id },
      select: { id: true, suspectUserId: true },
    });
    const idByUid = new Map(rows.map((r) => [r.suspectUserId, r.id]));

    const updates = [];
    for (const [uid, st] of Object.entries(suspects)) {
      const id = idByUid.get(uid);
      if (!id) continue;
      const kills = st.kills || 0;
      const farKills = st.farKills || 0;
      const deaths = st.deaths || 0;
      const matches = st.matches || 0;
      updates.push({ id, kills, farKills, deaths, matches });
    }

    console.log(`${t.nickname}: 待更新 ${updates.length} 人`);

    // 分批提交，避免单事务过大
    const BATCH = 1000;
    for (let i = 0; i < updates.length; i += BATCH) {
      const chunk = updates.slice(i, i + BATCH);
      await prisma.$transaction(
        chunk.map((u) =>
          prisma.sniperSuspect.update({
            where: { id: u.id },
            data: { kills: u.kills, farKills: u.farKills, deaths: u.deaths, matches: u.matches },
          }),
        ),
      );
      total += chunk.length;
      if ((i / BATCH) % 10 === 0) console.log(`  …${Math.min(i + BATCH, updates.length)}/${updates.length}`);
    }
  }

  console.log(`\n完成：更新 ${total} 行`);

  const sample = await prisma.sniperSuspect.findMany({
    where: { nickname: { in: ['I-m_twist', 'Light_Jett', 'SB_KuKaFei'] } },
    select: { nickname: true, level: true, matches: true, kills: true, farKills: true, deaths: true },
  });
  for (const s of sample) {
    console.log(`  ${s.nickname.padEnd(14)} ${s.level.padEnd(8)} 同场${String(s.matches).padStart(4)} 击杀${String(s.kills).padStart(3)} 远杀${String(s.farKills).padStart(2)} 被杀${String(s.deaths).padStart(3)}`);
  }
  process.exit(0);
})().catch((e) => {
  console.error('ERR', e);
  process.exit(1);
});
