#!/usr/bin/env node
/**
 * 昵称不变量校验。
 *
 * ## 不变量（唯一权威定义）
 *
 * ```
 * users.nickname  ==  nickname_history 里该 pubgId 的
 *                     ORDER BY last_seen_at DESC, id DESC 第一行的 nickname
 * ```
 *
 * 以及：
 *
 * ```
 * 每条历史行 first_seen_at <= last_seen_at          （时间轴方向）
 * users 里不能有 `Monster.*`                          （AI 怪物不是玩家）
 * ```
 *
 * 这三条是 `src/user/nickname-write.util.ts` 的 `planNicknameWrites()` 保证的；
 * 本脚本用 SQL 独立复算一遍，用来在改动昵称写入路径后确认「三套写入合并成一套
 * 内核」没有引入偏差（2026-12-16 coexistence-audit H1）。
 *
 * 用法：
 *
 * ```bash
 * bun tools/check-nickname-invariant.mjs              # 全库
 * bun tools/check-nickname-invariant.mjs --limit 2000 # 只查前 2000 个账号
 * bun tools/check-nickname-invariant.mjs --sample 50  # 打印若干不一致样例
 * ```
 *
 * 退出码非 0 即失败。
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
const LIMIT = argVal('--limit', 0);
const SAMPLE = argVal('--sample', 10);

/** 用 better-sqlite3 直连（与运行时同一个 native binding） */
const dbFile = resolveDbFile();
if (!existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}`);
  process.exit(2);
}
const { default: Database } = await import('better-sqlite3');
const db = new Database(dbFile, { readonly: true });

function resolveDbFile() {
  const raw = process.env.DATABASE_URL || 'file:./dev.db';
  const p = raw.startsWith('file:') ? raw.slice(5) : raw;
  if (path.isAbsolute(p)) return p;
  // 与 PrismaService 同口径：相对路径按 prisma/ 目录解析
  return path.resolve(ROOT, 'prisma', p);
}

const fail = [];
const warn = [];

console.log(`数据库 ${dbFile}`);

// ── 1. users.nickname 必须等于历史里 (lastSeenAt desc, id desc) 第一行 ──
const limitSql = LIMIT > 0 ? `LIMIT ${LIMIT}` : '';
const mismatched = db
  .prepare(
    `WITH ranked AS (
       SELECT pubg_id, nickname,
              ROW_NUMBER() OVER (PARTITION BY pubg_id ORDER BY last_seen_at DESC, id DESC) AS rn
         FROM nickname_history
     )
     SELECT u.pubg_id AS pubgId, u.nickname AS usersName, r.nickname AS historyName
       FROM users u
       JOIN ranked r ON r.pubg_id = u.pubg_id AND r.rn = 1
      WHERE u.nickname IS NOT r.nickname
      ${limitSql}`,
  )
  .all();

if (mismatched.length) {
  fail.push(
    `users.nickname 与历史最新名不一致：${mismatched.length} 行`,
  );
  for (const m of mismatched.slice(0, SAMPLE)) {
    console.log(
      `  ✗ ${m.pubgId}  users=${JSON.stringify(m.usersName)}  history=${JSON.stringify(m.historyName)}`,
    );
  }
}

// ── 2. users 里不该有 Monster.* ────────────────────────────────────
const bots = db
  .prepare(`SELECT pubg_id FROM users WHERE pubg_id LIKE 'Monster.%'`)
  .all();
if (bots.length) {
  fail.push(`users 里有 ${bots.length} 个 AI 怪物（Monster.*）`);
  for (const b of bots.slice(0, SAMPLE)) console.log(`  ✗ ${b.pubg_id}`);
}

// ── 3. first_seen_at 必须 <= last_seen_at ─────────────────────────
const reversed = db
  .prepare(
    `SELECT pubg_id, nickname, first_seen_at, last_seen_at
       FROM nickname_history
      WHERE first_seen_at > last_seen_at
      LIMIT ${SAMPLE}`,
  )
  .all();
const reversedCount = db
  .prepare(
    `SELECT COUNT(*) AS n FROM nickname_history WHERE first_seen_at > last_seen_at`,
  )
  .get().n;
if (reversedCount > 0) {
  fail.push(`first_seen_at > last_seen_at 的历史行：${reversedCount} 行`);
  for (const r of reversed) {
    console.log(`  ✗ ${r.pubg_id} / ${r.nickname}  ${r.first_seen_at} > ${r.last_seen_at}`);
  }
}

// ── 4. users 有行但历史完全没有（写入路径漏了 history）─────────────
const orphan = db
  .prepare(
    `SELECT u.pubg_id FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM nickname_history h WHERE h.pubg_id = u.pubg_id)
      LIMIT ${SAMPLE}`,
  )
  .all();
const orphanCount = db
  .prepare(
    `SELECT COUNT(*) AS n FROM users u
      WHERE NOT EXISTS (SELECT 1 FROM nickname_history h WHERE h.pubg_id = u.pubg_id)`,
  )
  .get().n;
if (orphanCount > 0) {
  // 老库里可能有历史表上线前的 users 行，属于受控遗留 → 只告警
  warn.push(`users 有行但 nickname_history 无记录：${orphanCount} 个账号`);
  for (const o of orphan) console.log(`  ⚠️ ${o.pubg_id}`);
}

// ── 汇总 ─────────────────────────────────────────────────────────
const stats = {
  users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
  history: db.prepare('SELECT COUNT(*) AS n FROM nickname_history').get().n,
  accounts: db.prepare('SELECT COUNT(DISTINCT pubg_id) AS n FROM nickname_history').get().n,
};
console.log(
  `\nusers ${stats.users} 行 / nickname_history ${stats.history} 行 / ${stats.accounts} 个账号`,
);

for (const w of warn) console.log(`⚠️  ${w}`);
for (const f of fail) console.log(`✗ ${f}`);

db.close();

if (fail.length) {
  console.log(`\n失败：${fail.length} 项`);
  process.exit(1);
}
console.log(`\n✓ 昵称不变量通过（告警 ${warn.length} 项）`);
