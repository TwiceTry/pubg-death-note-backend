#!/usr/bin/env node
/**
 * 玩家档案（当前战队 / 成员历史 / 封禁）的回归脚本（P4）。
 *
 * ## 验什么
 *
 * 玩家档案现在只写**玩家侧**：
 *
 * ```
 * users.clan_id                当前战队（与 nickname 同构）
 * player_clan_history          成员历史（追加式）
 * users.ban_type               封禁状态
 * clans                        只插占位行（next_check_at=now），不发请求
 * ```
 *
 * A. 只更新已存在的 users（unknown / Monster.* 不建行）
 * B. 封禁状态写入；当前战队写入；成员历史建行
 * C. clans 占位行被创建（next_check_at 已到期、last_checked_at 为空）
 * D. 幂等：同输入第二次 updated=0，历史不重复
 * E. 退队：观测里没有 clanId → users.clan_id 置空，历史保留
 * F. 战队占位行的 shard 会被纠正
 *
 * ```bash
 * bun run build && node tools/check-player-profile.mjs
 * ```
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(tmpdir(), 'pdn-profile-'));
const dbFile = path.join(dir, 'test.db');
process.env.DATABASE_URL = `file:${dbFile}`;

const fail = [];
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fail.push(name);
};

try {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: 'pipe',
  });
} catch (e) {
  console.error('建库失败：', String(e.stderr ?? e.message).slice(0, 800));
  process.exit(2);
}

const { PrismaService } = await import(
  path.join(ROOT, 'dist/prisma/prisma.service.js')
);
const { PlayerProfileService } = await import(
  path.join(ROOT, 'dist/user/player-profile.service.js')
);

const prisma = new PrismaService();
const svc = new PlayerProfileService(prisma);

await prisma.client.user.createMany({
  data: [
    { pubgId: 'account.1', nickname: 'P1', shardId: 'steam' },
    { pubgId: 'account.2', nickname: 'P2', shardId: 'kakao' },
  ],
});

const players = [
  { id: 'account.1', name: 'P1', clanId: 'clan.A', banType: 'Innocent' },
  { id: 'account.2', name: 'P2', clanId: 'clan.B', banType: 'TemporaryBan' },
  { id: 'account.unknown', name: 'Ghost', clanId: 'clan.A' },
];

const first = await svc.applyPlayers(players);
const u1 = await prisma.client.user.findUnique({ where: { pubgId: 'account.1' } });
const u2 = await prisma.client.user.findUnique({ where: { pubgId: 'account.2' } });
const u3 = await prisma.client.user.findUnique({
  where: { pubgId: 'account.unknown' },
});
const h1 = await prisma.client.playerClanHistory.findMany({
  where: { pubgId: 'account.1' },
});
const clanA = await prisma.client.clan.findUnique({ where: { clanId: 'clan.A' } });
const clanB = await prisma.client.clan.findUnique({ where: { clanId: 'clan.B' } });

ok('A. unknown 不建行', u3 === null);
ok('A. 两个已存在账号被更新', first.updated === 2, `updated=${first.updated}`);
ok('B. banType 写入', u1.banType === 'Innocent' && u2.banType === 'TemporaryBan');
ok('B. 当前战队写入', u1.clanId === 'clan.A' && u2.clanId === 'clan.B');
ok('B. 成员历史建行', h1.length === 1 && h1[0].clanId === 'clan.A');
ok('B. 昵称未被改动', u1.nickname === 'P1' && u2.nickname === 'P2');
ok(
  'C. clans 占位行已建（待巡检）',
  !!clanA && !!clanA.nextCheckAt && clanA.lastCheckedAt === null,
);
ok('C. 占位行 shard 取自玩家', clanA.shardId === 'steam' && clanB.shardId === 'kakao');

const second = await svc.applyPlayers(players);
const h2 = await prisma.client.playerClanHistory.findMany({
  where: { pubgId: 'account.1' },
});
ok('D. 幂等：第二次 updated=0', second.updated === 0, `updated=${second.updated}`);
ok('D. 历史不重复', h2.length === 1);

// E. 退队：第二次观测没有 clanId
const third = await svc.applyPlayers([
  { id: 'account.1', name: 'P1', banType: 'Innocent' },
]);
const u1b = await prisma.client.user.findUnique({
  where: { pubgId: 'account.1' },
});
const h3 = await prisma.client.playerClanHistory.findMany({
  where: { pubgId: 'account.1' },
});
ok('E. 退队：users.clan_id 置空', u1b.clanId === null, `updated=${third.updated}`);
ok('E. 退队：历史保留', h3.length === 1);

// F. 战队占位 shard 纠正
await prisma.client.clan.update({
  where: { clanId: 'clan.A' },
  data: { shardId: 'psn' },
});
await svc.applyPlayers([{ id: 'account.1', name: 'P1', clanId: 'clan.A' }]);
const clanA2 = await prisma.client.clan.findUnique({
  where: { clanId: 'clan.A' },
});
ok('F. 战队占位 shard 被纠正', clanA2.shardId === 'steam');

await prisma.$disconnect?.();
rmSync(dir, { recursive: true, force: true });

console.log(`\n${fail.length === 0 ? '全部通过' : `${fail.length} 项失败`}`);
process.exit(fail.length === 0 ? 0 : 1);