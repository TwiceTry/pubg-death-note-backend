#!/usr/bin/env node
/**
 * 战队不变量检查（P4）。
 *
 * ```
 * 1. users.clan_id == player_clan_history 里该 pubgId 按 (last_seen_at DESC, id DESC) 的第一行
 * 2. users.clan_id 非空的账号，必须能在 clans 找到对应战队
 * 3. clans.shard_id 取值合法
 * 4. 成员历史里 first_seen_at <= last_seen_at
 * ```
 *
 * ```bash
 * node tools/check-clan-invariant.mjs
 * ```
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARDS = ['steam', 'kakao', 'psn', 'xbox'];

function resolveDbFile() {
  let raw = process.env.DATABASE_URL;
  if (!raw) {
    try {
      const m = readFileSync(path.join(ROOT, '.env'), 'utf8').match(
        /^\s*DATABASE_URL\s*=\s*(.+)$/m,
      );
      raw = m?.[1]?.trim().replace(/^["']|["']$/g, '');
    } catch {
      /* 默认 */
    }
  }
  const p = (raw || 'file:./dev.db').replace(/^file:/, '');
  return path.isAbsolute(p) ? p : path.resolve(ROOT, 'prisma', p);
}

const dbFile = resolveDbFile();
if (!existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}`);
  process.exit(2);
}

const prisma = new PrismaClient({
  adapter: new PrismaBetterSqlite3({ url: `file:${dbFile}` }),
});

const fail = [];
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fail.push(name);
};

// 1) users.clan_id 与历史最新值一致
const mismatched = await prisma.$queryRawUnsafe(`
  SELECT u.pubg_id, u.clan_id, (
    SELECT h.clan_id FROM player_clan_history h
    WHERE h.pubg_id = u.pubg_id
    ORDER BY h.last_seen_at DESC, h.id DESC LIMIT 1
  ) AS latest
  FROM users u
  WHERE u.clan_id IS NOT NULL
`);
const bad = mismatched.filter((r) => r.clan_id !== r.latest);
ok(
  '1. users.clan_id == 历史最新值',
  bad.length === 0,
  bad.slice(0, 3).map((r) => `${r.pubg_id}: ${r.clan_id} != ${r.latest}`).join('; '),
);

// 2) 当前战队必须存在于 clans
const orphans = await prisma.$queryRawUnsafe(`
  SELECT COUNT(*) n FROM users u
  LEFT JOIN clans c ON c.clan_id = u.clan_id
  WHERE u.clan_id IS NOT NULL AND c.clan_id IS NULL
`);
const orphanN = Number(orphans[0]?.n ?? 0);
ok('2. 当前战队都能在 clans 找到', orphanN === 0, `孤儿 ${orphanN}`);

// 3) clans.shard_id 合法
const badShard = await prisma.$queryRawUnsafe(
  `SELECT shard_id, COUNT(*) n FROM clans
   WHERE shard_id NOT IN (${SHARDS.map((s) => `'${s}'`).join(', ')})
   GROUP BY shard_id`,
);
ok(
  '3. clans.shard_id 取值合法',
  badShard.length === 0,
  badShard.map((r) => `${r.shard_id}=${r.n}`).join(','),
);

// 4) 时间窗
const badWindow = await prisma.$queryRawUnsafe(
  `SELECT COUNT(*) n FROM player_clan_history WHERE first_seen_at > last_seen_at`,
);
const bw = Number(badWindow[0]?.n ?? 0);
ok('4. first_seen_at <= last_seen_at', bw === 0, `异常 ${bw}`);

const stats = await prisma.$queryRawUnsafe(`
  SELECT (SELECT COUNT(*) FROM clans) c,
         (SELECT COUNT(*) FROM player_clan_history) h,
         (SELECT COUNT(*) FROM users WHERE clan_id IS NOT NULL) u
`);
console.log(
  `\nclans=${stats[0].c} / player_clan_history=${stats[0].h} / users 有战队=${stats[0].u}`,
);

await prisma.$disconnect();
console.log(`\n${fail.length === 0 ? '全部通过' : `${fail.length} 项失败`}`);
process.exit(fail.length === 0 ? 0 : 1);