/**
 * 对比 listMatchesWithModules 改造前后的一致性。
 *
 * 旧实现是动态拼 SQL，已经删掉了，所以这里按旧代码的逻辑重写一份 raw 版本
 * 作为对照。多组参数组合逐项比对 rows / total / counts / facets。
 *
 * 用法：node tools/verify-user-match.mjs
 */
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

require('dotenv').config({ quiet: true });
const { PrismaService } = require('../dist/prisma/prisma.service.js');
const { UserMatchService } = require('../dist/pubg/user-match.service.js');

const prisma = new PrismaService();

/** 旧实现：拼 SQL。返回和 listMatchesWithModules 同形状 */
async function legacyList(userId, targetId, page, limit, filter, extra) {
  const skip = (Math.max(page, 1) - 1) * limit;
  const conds = ['um.user_id = ?'];
  const params = [userId];
  const dimConds = [];
  const dimParams = [];

  const BJ = 8 * 60 * 60 * 1000;
  const dayStart = (d) => Date.parse(`${d}T00:00:00.000Z`) - BJ;
  if (extra.from) {
    conds.push('m.playedAt >= ?');
    params.push(dayStart(extra.from));
  }
  if (extra.to) {
    conds.push('m.playedAt < ?');
    params.push(dayStart(extra.to) + 86400000);
  }
  if (extra.team) {
    dimConds.push('m.gameMode LIKE ?');
    dimParams.push(`${extra.team}%`);
  }
  if (extra.view === 'fpp') dimConds.push(`m.gameMode LIKE '%-fpp'`);
  else if (extra.view === 'tpp') dimConds.push(`m.gameMode NOT LIKE '%-fpp'`);
  if (extra.type) {
    dimConds.push('m.matchType = ?');
    dimParams.push(extra.type);
  }
  if (extra.onlyWins) dimConds.push('um.won = 1');

  if (filter === 'no-analysis') conds.push('um.analyzedAt IS NULL');
  else if (filter === 'no-meta') conds.push('m.id IS NULL');
  else if (filter === 'no-kills')
    conds.push('NOT EXISTS (SELECT 1 FROM "KillEvent" k WHERE k.matchId = um.match_id)');
  else if (filter === 'no-sniping' && targetId) {
    conds.push('um.analyzedAt IS NOT NULL');
    conds.push(
      'NOT EXISTS (SELECT 1 FROM sniper_match_evidence e WHERE e.matchId = um.match_id AND e.targetId = ?)',
    );
    params.push(targetId);
  } else if (filter === 'job-failed') {
    conds.push(`EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.matchId = um.match_id AND j.status = 'failed')`);
  }

  const baseSql = conds.join(' AND ');
  const baseParams = [...params];
  const whereSql = [...conds, ...dimConds].join(' AND ');
  const allParams = [...params, ...dimParams];

  const raw = await prisma.rawQuery(
    `SELECT um.match_id AS matchId, m.playedAt AS playedAt,
            m.mapName AS mapName, m.gameMode AS gameMode, m.matchType AS matchType,
            um.ranking AS ranking, um.won AS won, um.analyzedAt AS analyzedAt
       FROM user_matches um LEFT JOIN "Match" m ON m.id = um.match_id
      WHERE ${whereSql} ORDER BY m.playedAt DESC LIMIT ? OFFSET ?`,
    ...allParams, limit, skip,
  );
  const totalRow = await prisma.rawQuery(
    `SELECT COUNT(*) AS n FROM user_matches um LEFT JOIN "Match" m ON m.id = um.match_id WHERE ${whereSql}`,
    ...allParams,
  );
  const total = Number(totalRow[0]?.n || 0);
  if (!raw.length) return { rows: [], total };

  const ids = raw.map((r) => r.matchId);
  const ph = ids.map(() => '?').join(',');

  const killRows = await prisma.rawQuery(
    `SELECT matchId, SUM(CASE WHEN killerId=? THEN 1 ELSE 0 END) k,
            SUM(CASE WHEN victimId=? THEN 1 ELSE 0 END) d
       FROM "KillEvent" WHERE matchId IN (${ph}) GROUP BY matchId`,
    userId, userId, ...ids,
  );
  const killBy = new Map(killRows.map((r) => [r.matchId, { k: Number(r.k || 0), d: Number(r.d || 0) }]));

  const evBy = new Map();
  if (targetId) {
    const evRows = await prisma.rawQuery(
      `SELECT e.matchId, COUNT(*) n,
              SUM(CASE WHEN e.top1=1 THEN 1 ELSE 0 END) top1,
              SUM(CASE WHEN e.dropOverlap=1 THEN 1 ELSE 0 END) drops,
              SUM(CASE WHEN e.kill=1 THEN 1 ELSE 0 END) kills,
              SUM(CASE WHEN s.level='alarm' THEN 1 ELSE 0 END) alarm
         FROM sniper_match_evidence e JOIN sniper_suspects s ON s.id=e.suspectId
        WHERE e.targetId=? AND e.matchId IN (${ph}) GROUP BY e.matchId`,
      targetId, ...ids,
    );
    for (const r of evRows)
      evBy.set(r.matchId, {
        n: Number(r.n || 0), follow: Number(r.top1 || 0), drop: Number(r.drops || 0),
        kill: Number(r.kills || 0), alarm: Number(r.alarm || 0),
      });
  }

  const jobRows = await prisma.rawQuery(
    `SELECT matchId, status, COUNT(*) AS n FROM analysis_jobs WHERE matchId IN (${ph}) GROUP BY matchId, status`,
    ...ids,
  );
  const jobBy = new Map();
  for (const r of jobRows) {
    const cur = jobBy.get(r.matchId) || { total: 0, done: 0, failed: 0, pending: 0 };
    const n = Number(r.n || 0);
    cur.total += n;
    if (r.status === 'done') cur.done += n;
    else if (r.status === 'failed') cur.failed += n;
    else cur.pending += n;
    jobBy.set(r.matchId, cur);
  }

  const toDate = (v) => (v == null ? null : typeof v === 'bigint' ? new Date(Number(v)) : new Date(v));
  const rows = raw.map((r) => {
    const k = killBy.get(r.matchId) || { k: 0, d: 0 };
    const e = evBy.get(r.matchId);
    return {
      matchId: r.matchId,
      playedAt: toDate(r.playedAt),
      mapName: r.mapName || null,
      gameMode: r.gameMode || null,
      matchType: r.matchType || null,
      ranking: r.ranking == null ? null : Number(r.ranking),
      won: !!Number(r.won || 0),
      analyzedAt: toDate(r.analyzedAt),
      myKills: k.k,
      myDeaths: k.d,
      modules: {
        meta: !!r.playedAt,
        kills: k.k + k.d,
        sniping: e ? e.n : 0,
        snipingFollow: e ? e.follow : 0,
        snipingDrop: e ? e.drop : 0,
        snipingKill: e ? e.kill : 0,
        snipingAlarm: e ? e.alarm : 0,
        asyncJobs: jobBy.get(r.matchId) || null,
      },
    };
  });

  let counts;
  if (!filter || filter === 'all') {
    const c = async (cond, condParams = []) => {
      const r = await prisma.rawQuery(
        `SELECT COUNT(*) AS n FROM user_matches um LEFT JOIN "Match" m ON m.id = um.match_id
          WHERE ${whereSql} AND ${cond}`,
        ...allParams, ...condParams,
      );
      return Number(r[0]?.n || 0);
    };
    const [noKills, noMeta, jobFailed] = await Promise.all([
      c('NOT EXISTS (SELECT 1 FROM "KillEvent" k WHERE k.matchId = um.match_id)'),
      c('m.id IS NULL'),
      c(`EXISTS (SELECT 1 FROM analysis_jobs j WHERE j.matchId = um.match_id AND j.status = 'failed')`).catch(() => 0),
    ]);
    const noAnalysis = await c('um.analyzedAt IS NULL');
    const noSniping = targetId
      ? await c(
          'NOT EXISTS (SELECT 1 FROM sniper_match_evidence e WHERE e.matchId = um.match_id AND e.targetId = ?)',
          [targetId],
        )
      : 0;
    counts = {
      'no-analysis': noAnalysis, 'no-sniping': noSniping,
      'no-kills': noKills, 'no-meta': noMeta, 'job-failed': jobFailed,
    };
  }

  const facet = async (expr) => {
    const rows2 = await prisma.rawQuery(
      `SELECT ${expr} AS k, COUNT(*) AS n FROM user_matches um
         LEFT JOIN "Match" m ON m.id = um.match_id WHERE ${baseSql} GROUP BY k`,
      ...baseParams,
    );
    const out = {};
    for (const r of rows2) {
      if (r.k === null || r.k === undefined) continue;
      out[String(r.k)] = Number(r.n || 0);
    }
    return out;
  };
  const [team, view, type, winRows] = await Promise.all([
    facet(
      `CASE WHEN m.gameMode LIKE 'solo%' THEN 'solo' WHEN m.gameMode LIKE 'duo%' THEN 'duo'
            WHEN m.gameMode LIKE 'squad%' THEN 'squad' ELSE 'other' END`,
    ),
    facet(`CASE WHEN m.gameMode LIKE '%-fpp' THEN 'fpp' ELSE 'tpp' END`),
    facet('m.matchType'),
    prisma.rawQuery(
      `SELECT SUM(CASE WHEN um.won=1 THEN 1 ELSE 0 END) n, COUNT(*) t
         FROM user_matches um LEFT JOIN "Match" m ON m.id = um.match_id WHERE ${baseSql}`,
      ...baseParams,
    ),
  ]);
  return {
    rows, total, counts,
    facets: { team, view, type, wins: Number(winRows[0]?.n || 0) },
  };
}

/** 递归排序对象的键（facets 的键顺序由 SQL 扫描顺序决定，不该参与比对） */
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

/** 归一化，便于比对（Date → ms，NaN → null，对象键排序） */
function norm(v) {
  const plain = JSON.parse(
    JSON.stringify(v, (_k, val) => {
      if (val instanceof Date) return val.getTime();
      if (typeof val === 'bigint') return Number(val);
      if (typeof val === 'number' && Number.isNaN(val)) return null;
      return val;
    }),
  );
  return sortKeys(plain);
}

(async () => {
  const svc = new UserMatchService(prisma);
  const target = await prisma.rawQuery(`SELECT id, userId FROM sniper_targets ORDER BY id LIMIT 1`);
  const { id: targetId, userId } = target[0];

  const cases = [
    { label: '默认（filter=all）', args: [userId, targetId, 1, 30, 'all', {}] },
    { label: '第 2 页', args: [userId, targetId, 2, 30, 'all', {}] },
    { label: '日期范围 30 天', args: [userId, targetId, 1, 30, 'all', { from: '2026-10-20', to: '2026-11-19' }] },
    { label: 'team=squad', args: [userId, targetId, 1, 30, 'all', { team: 'squad' }] },
    { label: 'view=fpp', args: [userId, targetId, 1, 30, 'all', { view: 'fpp' }] },
    { label: 'view=tpp', args: [userId, targetId, 1, 30, 'all', { view: 'tpp' }] },
    { label: 'type=official', args: [userId, targetId, 1, 30, 'all', { type: 'official' }] },
    { label: 'onlyWins', args: [userId, targetId, 1, 30, 'all', { onlyWins: true }] },
    { label: '组合：日期+squad+fpp', args: [userId, targetId, 1, 30, 'all', { from: '2026-09-01', to: '2026-11-19', team: 'squad', view: 'fpp' }] },
    { label: 'filter=no-analysis', args: [userId, targetId, 1, 30, 'no-analysis', {}] },
    { label: 'filter=no-kills', args: [userId, targetId, 1, 30, 'no-kills', {}] },
    { label: 'filter=no-sniping', args: [userId, targetId, 1, 30, 'no-sniping', {}] },
    { label: 'filter=job-failed', args: [userId, targetId, 1, 30, 'job-failed', {}] },
    { label: 'filter=no-meta', args: [userId, targetId, 1, 30, 'no-meta', {}] },
    { label: 'targetId=null', args: [userId, null, 1, 30, 'all', {}] },
    { label: 'limit=100', args: [userId, targetId, 1, 100, 'all', {}] },
  ];

  let pass = 0;
  let fail = 0;
  for (const c of cases) {
    const [u, t, pg, lim, flt, ex] = c.args;
    const oldRes = norm(await legacyList(u, t, pg, lim, flt, ex));
    const newRes = norm(await svc.listMatchesWithModules(u, t, pg, lim, flt, ex));
    const same = JSON.stringify(oldRes) === JSON.stringify(newRes);
    if (same) {
      pass++;
      process.stdout.write(`  ✓ ${c.label}\n`);
    } else {
      fail++;
      process.stdout.write(`  ✗ ${c.label}\n`);
      // 逐项定位
      for (const k of ['total', 'counts', 'facets']) {
        const a = JSON.stringify(oldRes[k]);
        const b = JSON.stringify(newRes[k]);
        if (a !== b) process.stdout.write(`       ${k}: 旧=${a} 新=${b}\n`);
      }
      if (JSON.stringify(oldRes.rows) !== JSON.stringify(newRes.rows)) {
        process.stdout.write(`       rows: 旧 ${oldRes.rows.length} 条 / 新 ${newRes.rows.length} 条\n`);
        const n = Math.min(oldRes.rows.length, newRes.rows.length);
        for (let i = 0; i < n; i++) {
          const a = JSON.stringify(oldRes.rows[i]);
          const b = JSON.stringify(newRes.rows[i]);
          if (a !== b) {
            process.stdout.write(`       首个差异行 #${i}:\n         旧=${a.slice(0, 260)}\n         新=${b.slice(0, 260)}\n`);
            break;
          }
        }
      }
    }
  }
  console.log(`\n  通过 ${pass} / ${cases.length}${fail ? `（失败 ${fail}）` : '  全部一致 ✓'}`);
  process.exit(fail ? 1 : 0);
})();
