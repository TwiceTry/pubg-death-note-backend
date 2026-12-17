#!/usr/bin/env node
/**
 * 区服一致性检查（P3）。
 *
 * ## 验什么
 *
 * ```
 * A. users.shard_id 只能是 steam / kakao / psn / xbox（或 NULL 的存量）
 * B. matches.shard_id 只能同上（比赛自带真实归属）
 * C. 已生成死亡笔记的玩家必须有区服（不能 NULL）——否则读路径只能按默认区服猜
 * D. NULL 区服只允许出现在「未生成」的存量账号上，且数量应随巡检递减
 * ```
 *
 * ```bash
 * node tools/check-shard-consistency.mjs
 * ```
 *
 * 退出码非 0 即失败。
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
      /* 没 .env 走默认 */
    }
  }
  const p = (raw || 'file:./dev.db').replace(/^file:/, '');
  return path.isAbsolute(p) ? p : path.resolve(ROOT, 'prisma', p);
}

const dbFile = resolveDbFile();
if (!existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}（先 bun tools/migrate-deploy.mjs）`);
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

const list = SHARDS.map((s) => `'${s}'`).join(', ');

const badUsers = await prisma.$queryRawUnsafe(
  `SELECT shard_id, COUNT(*) n FROM users WHERE shard_id IS NOT NULL AND shard_id NOT IN (${list}) GROUP BY shard_id`,
);
ok(
  'A. users.shard_id 取值合法',
  badUsers.length === 0,
  badUsers.map((r) => `${r.shard_id}=${r.n}`).join(','),
);

const badMatches = await prisma.$queryRawUnsafe(
  `SELECT shard_id, COUNT(*) n FROM matches WHERE shard_id IS NOT NULL AND shard_id NOT IN (${list}) GROUP BY shard_id`,
);
ok(
  'B. matches.shard_id 取值合法',
  badMatches.length === 0,
  badMatches.map((r) => `${r.shard_id}=${r.n}`).join(','),
);

const missingGenerated = await prisma.$queryRawUnsafe(
  `SELECT COUNT(*) n FROM death_note_generations g
   JOIN users u ON u.pubg_id = g.user_id
   WHERE g.is_generated = 1 AND u.shard_id IS NULL`,
);
const missing = Number(missingGenerated[0]?.n ?? 0);
ok('C. 已生成死亡笔记的玩家都有区服', missing === 0, `缺失 ${missing}`);

const nullUsers = await prisma.$queryRawUnsafe(
  `SELECT COUNT(*) n FROM users WHERE shard_id IS NULL`,
);
const nullN = Number(nullUsers[0]?.n ?? 0);
console.log(
  nullN === 0
    ? '✓ D. 没有 NULL 区服的账号'
    : `· D. 仍有 ${nullN} 个存量账号 shard_id 为 NULL（未生成笔记，读取时按默认区服处理）`,
);

await prisma.$disconnect();
console.log(`\n${fail.length === 0 ? '全部通过' : `${fail.length} 项失败`}`);
process.exit(fail.length === 0 ? 0 : 1);