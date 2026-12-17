#!/usr/bin/env node
/**
 * 玩家 / 战队「快照式历史」校验。
 *
 * ## 不变量（唯一权威定义）
 *
 * ```
 * 1. users.nickname   == 该 pubgId 最新一行 user_info_history 的 nickname
 * 2. users.clan_id    == 该 pubgId 最新一行 user_info_history 的 clan_id
 * 3. users.ban_type   == 该 pubgId 最新一行 user_info_history 的 ban_type
 * 4. 每个 users 行至少有一条历史（首次入库必写基线）
 * 5. clans 的每个非空 clan_id 都能在 user_info_history.clan_id 里找到（无孤儿）
 * 6. 历史行 changes 必须是合法 JSON；基线行必须是 '{}'
 * 7. 内核纯函数：planPlayerHistory / planClanHistory 的边界行为
 * ```
 *
 * 这些由 `src/user/info-history.util.ts` 的 `planPlayerHistory()` /
 * `planClanHistory()` 保证；本脚本用 SQL 独立复算一遍。
 *
 * 旧脚本 `check-nickname-invariant` / `check-clan-invariant` /
 * `check-player-profile` / `check-nickname-equivalence` 已合并到这里
 * （2026-12-17 换模型时删除：前两个的「区间」断言在新模型下不再成立，
 *  后两个分别依赖已删除的 `player_clan_history` 与 `nickname-write.util`）。
 *
 * ```bash
 * bun run build && node tools/check-info-history.mjs
 * node tools/check-info-history.mjs --sample 20
 * ```
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : dflt;
};
const SAMPLE = argVal('--sample', 10);

const fail = [];
const warn = [];
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fail.push(name);
};

// ── A. 内核纯函数（不需要数据库）────────────────────────────────
const { planPlayerHistory, planClanHistory, renderChanges } = await import(
  path.join(ROOT, 'dist/user/info-history.util.js')
);

const p = (o) => ({
  nickname: 'A',
  clanId: null,
  banType: null,
  shardId: null,
  ...o,
});

ok('A1 首次（prev=null）→ 基线行', (() => {
  const r = planPlayerHistory(null, p({}));
  return r && r.isBaseline === true && r.changes === '{}';
})());

ok('A2 完全没变 → null（不写历史）', planPlayerHistory(p({}), p({})) === null);

ok('A3 改名 → changes 含 from/to', (() => {
  const r = planPlayerHistory(p({}), p({ nickname: 'B' }));
  const c = JSON.parse(r.changes);
  return r.changedFields.length === 1 && c.nickname.from === 'A' && c.nickname.to === 'B';
})());

ok('A4 昵称+战队同时变 → 一行两字段', (() => {
  const r = planPlayerHistory(p({}), p({ nickname: 'B', clanId: 'clan.x' }));
  return r.changedFields.length === 2;
})());

ok('A5 退队（clanId → null）也记变化', (() => {
  const r = planPlayerHistory(p({ clanId: 'clan.x' }), p({ clanId: null }));
  const c = JSON.parse(r.changes);
  return c.clanId.from === 'clan.x' && c.clanId.to === null;
})());

ok('A6 空串与 null 等价（不反复判成变化）', (() => {
  return planPlayerHistory(p({ clanId: null }), p({ clanId: '  ' })) === null;
})());

ok('A7 战队：人数变化记一行', (() => {
  const prev = { name: 'N', tag: 'T', level: 1, memberCount: 10 };
  const r = planClanHistory(prev, { ...prev, memberCount: 12 });
  return r && r.changedFields.length === 1 && JSON.parse(r.changes).memberCount.to === 12;
})());

ok('A8 renderChanges 可读', (() => {
  const r = planPlayerHistory(p({}), p({ nickname: 'B' }));
  return renderChanges(r.changes).includes('A→B');
})());

// ── B. 数据库不变量 ────────────────────────────────────────────
function resolveDbFile() {
  const raw = process.env.DATABASE_URL || 'file:./dev.db';
  const p0 = raw.startsWith('file:') ? raw.slice(5) : raw;
  if (path.isAbsolute(p0)) return p0;
  return path.resolve(ROOT, 'prisma', p0);
}

const dbFile = resolveDbFile();
if (!existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}`);
  process.exit(2);
}
const { default: Database } = await import('better-sqlite3');
const db = new Database(dbFile, { readonly: true });

const latest = `
  WITH ranked AS (
    SELECT pubg_id, nickname, clan_id, ban_type, shard_id, changes,
           ROW_NUMBER() OVER (PARTITION BY pubg_id ORDER BY observed_at DESC, id DESC) AS rn
      FROM user_info_history
  )
`;

// B1 昵称
const nickMis = db
  .prepare(
    `${latest}
     SELECT u.pubg_id AS id, u.nickname AS cur, r.nickname AS hist
       FROM users u JOIN ranked r ON r.pubg_id = u.pubg_id AND r.rn = 1
      WHERE u.nickname IS NOT r.nickname`,
  )
  .all();
ok('B1 users.nickname == 最新快照', nickMis.length === 0, `${nickMis.length} 行不一致`);
for (const m of nickMis.slice(0, SAMPLE)) console.log(`    ✗ ${m.id} 当前=${m.cur} 快照=${m.hist}`);

// B2 战队
const clanMis = db
  .prepare(
    `${latest}
     SELECT u.pubg_id AS id, u.clan_id AS cur, r.clan_id AS hist
       FROM users u JOIN ranked r ON r.pubg_id = u.pubg_id AND r.rn = 1
      WHERE IFNULL(u.clan_id,'') IS NOT IFNULL(r.clan_id,'')`,
  )
  .all();
ok('B2 users.clan_id == 最新快照', clanMis.length === 0, `${clanMis.length} 行不一致`);
for (const m of clanMis.slice(0, SAMPLE)) console.log(`    ✗ ${m.id} 当前=${m.cur} 快照=${m.hist}`);

// B3 封禁
const banMis = db
  .prepare(
    `${latest}
     SELECT u.pubg_id AS id, u.ban_type AS cur, r.ban_type AS hist
       FROM users u JOIN ranked r ON r.pubg_id = u.pubg_id AND r.rn = 1
      WHERE IFNULL(u.ban_type,'') IS NOT IFNULL(r.ban_type,'')`,
  )
  .all();
ok('B3 users.ban_type == 最新快照', banMis.length === 0, `${banMis.length} 行不一致`);

// B4 无孤儿：users 必须有历史
const orphan = db
  .prepare(
    `SELECT COUNT(*) AS n FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM user_info_history h WHERE h.pubg_id = u.pubg_id)`,
  )
  .get().n;
ok('B4 每个 users 至少一条历史', orphan === 0, `${orphan} 个账号缺历史`);

// B5 战队无孤儿：所有非空 clan_id 都在历史里出现过
const clanOrphan = db
  .prepare(
    `SELECT COUNT(*) AS n FROM users u
      WHERE u.clan_id IS NOT NULL AND u.clan_id <> ''
        AND NOT EXISTS (SELECT 1 FROM user_info_history h
                        WHERE h.pubg_id = u.pubg_id AND h.clan_id = u.clan_id)`,
  )
  .get().n;
ok('B5 clan_id 都能在历史里找到', clanOrphan === 0, `${clanOrphan} 行孤儿`);

// B6 changes 是合法 JSON；基线是 {}
const badJson = db
  .prepare(
    `SELECT COUNT(*) AS n FROM user_info_history
      WHERE json_valid(changes) = 0`,
  )
  .get().n;
const badBaseline = db
  .prepare(
    `SELECT COUNT(*) AS n FROM user_info_history
      WHERE changes = '{}'
        AND (SELECT COUNT(*) FROM json_each(changes)) > 0`,
  )
  .get().n;
ok('B6 changes 均为合法 JSON', badJson === 0, `${badJson} 行非法`);
ok('B7 基线行 changes 是 {}', badBaseline === 0);

// B8 每个 pubgId 恰有一条基线（第一条历史必须是 '{}'）
const noBaseline = db
  .prepare(
    `WITH first AS (
       SELECT pubg_id, changes,
              ROW_NUMBER() OVER (PARTITION BY pubg_id ORDER BY observed_at ASC, id ASC) AS rn
         FROM user_info_history
     )
     SELECT COUNT(*) AS n FROM first WHERE rn = 1 AND changes <> '{}'`,
  )
  .get().n;
ok('B8 每个账号的首行是基线', noBaseline === 0, `${noBaseline} 个账号首行非基线`);

// ── 汇总 ───────────────────────────────────────────────────
const stats = {
  users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
  hist: db.prepare('SELECT COUNT(*) AS n FROM user_info_history').get().n,
  changed: db
    .prepare(`SELECT COUNT(*) AS n FROM user_info_history WHERE changes <> '{}'`)
    .get().n,
  clans: db.prepare('SELECT COUNT(*) AS n FROM clans').get().n,
  clanHist: db.prepare('SELECT COUNT(*) AS n FROM clan_info_history').get().n,
  state: db.prepare('SELECT COUNT(*) AS n FROM player_check_state').get().n,
};
console.log(
  `\nusers ${stats.users} / user_info_history ${stats.hist}（变更 ${stats.changed}）` +
    ` / clans ${stats.clans}（历史 ${stats.clanHist}） / 巡检游标 ${stats.state}`,
);

for (const w of warn) console.log(`⚠️  ${w}`);
db.close();

if (fail.length) {
  console.log(`\n${fail.length} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');