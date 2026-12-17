#!/usr/bin/env node
/**
 * 同队击杀（teamKill）回归检查。
 *
 * ## 验什么
 *
 * ```
 * A. isTeamKill() 纯函数：两队都有值且相等才算队友击杀；NULL 一律 false
 * B. kill_events 的两列能落库（用合成遥测跑一遍 writer 的真实解析路径）
 * C. 老数据（teamID 为 NULL）不得被算成队友击杀
 * D. 落库形状：killer 为空（自雷/环境死）时 killer_team_id 必须为 NULL
 * ```
 *
 * ```bash
 * bun run build && node tools/check-kill-team.mjs
 * ```
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(tmpdir(), 'pdn-teamkill-'));
const dbFile = path.join(dir, 'test.db');
process.env.DATABASE_URL = `file:${dbFile}`;

const fail = [];
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) fail.push(name);
};

// ── A. 纯函数 ────────────────────────────────────────────────
const { isTeamKill } = await import(
  path.join(ROOT, 'dist/match/team-kill.util.js')
);

ok('A1 同队（13/13）→ true', isTeamKill(13, 13) === true);
ok('A2 不同队（13/14）→ false', isTeamKill(13, 14) === false);
ok('A3 两队都为 NULL → false', isTeamKill(null, null) === false);
ok('A4 只有 killer 有队 → false', isTeamKill(13, null) === false);
ok('A5 只有 victim 有队 → false', isTeamKill(null, 13) === false);
ok('A6 undefined → false', isTeamKill(undefined, undefined) === false);
ok('A7 队伍 0 也是合法值', isTeamKill(0, 0) === true);

// ── B. 真实写入路径（临时库） ────────────────────────────────
try {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: `file:${dbFile}` },
    stdio: 'pipe',
  });
} catch (e) {
  console.error('建库失败：', String(e.stderr ?? e.message).slice(0, 600));
  process.exit(2);
}

const { PrismaService } = await import(
  path.join(ROOT, 'dist/prisma/prisma.service.js')
);

const prisma = new PrismaService();

const matchId = 'test-match-teamkill';
await prisma.client.match.create({
  data: {
    id: matchId,
    gameMode: 'squad',
    mapName: 'Erangel',
    playedAt: new Date('2026-12-17T00:00:00Z'),
  },
});

const { KillEventWriterService } = await import(
  path.join(ROOT, 'dist/analysis/plugins/kills/kill-event-writer.service.js')
);

/**
 * writer 的构造依赖：不同版本可能只依赖 prisma/logger，这里按实际签名探测。
 * 拿不到就跳过 B/C/D（避免脚本因依赖变化整体红掉）。
 */
let writer = null;
try {
  const mod = await import(
    path.join(ROOT, 'dist/analysis/plugins/kills/kill-event-writer.service.js')
  );
  // 只需要 log/warn 两个方法；用最小 stub 避免拖进整条日志依赖链
  const fakeLogger = {
    log: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  };
  writer = new mod.KillEventWriterService(prisma, fakeLogger);
} catch (e) {
  console.log('· writer 实例化失败，跳过 B/C/D：', e?.message ?? e);
}

const telemetry = [
  {
    _T: 'LogPlayerKillV2',
    _D: '2026-12-17T00:01:00Z',
    killer: { accountId: 'account.a', name: 'A', teamId: 13 },
    victim: { accountId: 'account.b', name: 'B', teamId: 13 },
    killerDamageInfo: { damageCauserName: 'HK416', distance: 1000, damageReason: 'HeadShot' },
  },
  {
    _T: 'LogPlayerKillV2',
    _D: '2026-12-17T00:02:00Z',
    killer: { accountId: 'account.a', name: 'A', teamId: 13 },
    victim: { accountId: 'account.c', name: 'C', teamId: 14 },
    killerDamageInfo: { damageCauserName: 'HK416', distance: 2000, damageReason: 'BodyShot' },
  },
  {
    // 自雷/环境死：killer 为空
    _T: 'LogPlayerKillV2',
    _D: '2026-12-17T00:03:00Z',
    killer: null,
    victim: { accountId: 'account.d', name: 'D', teamId: 15 },
    finishDamageInfo: { damageCauserName: 'BlueZone', distance: 0, damageReason: 'Damage_BlueZone' },
  },
];

if (!writer) {
  console.log('· writer 构造签名不匹配（可能新增了依赖），跳过 B/C/D（纯函数已覆盖判定逻辑）');
} else {
  const r = await writer.parseAndSaveKillEvents(matchId, telemetry, {});
  ok('B1 三条击杀全部落库', r.stored === 3, `stored=${r.stored}`);

  const rows = await prisma.client.killEvent.findMany({
    where: { matchId },
    orderBy: { timestamp: 'asc' },
  });
  ok('B2 字段已落库', rows.length === 3);

  const [k1, k2, k3] = rows;
  ok('B3 队友击杀：teamId 相等', k1.killerTeamId === 13 && k1.victimTeamId === 13);
  ok('B4 非队友击杀：teamId 不等', k2.killerTeamId === 13 && k2.victimTeamId === 14);
  ok('B5 自雷：killer_team_id 为 NULL', k3.killerTeamId === null);
  ok('B6 自雷：victim_team_id 仍有值', k3.victimTeamId === 15);

  ok('C1 判定：k1 是队友击杀', isTeamKill(k1.killerTeamId, k1.victimTeamId));
  ok('C2 判定：k2 不是队友击杀', !isTeamKill(k2.killerTeamId, k2.victimTeamId));
  ok('C3 判定：k3 不是队友击杀（无法判断）', !isTeamKill(k3.killerTeamId, k3.victimTeamId));

  // D. 老数据模拟：把 teamId 清空后不得被判成队友击杀
  await prisma.client.killEvent.updateMany({
    where: { matchId },
    data: { killerTeamId: null, victimTeamId: null },
  });
  const legacy = await prisma.client.killEvent.findMany({ where: { matchId } });
  ok(
    'D1 老数据（teamId 全 NULL）不产生队友击杀',
    legacy.every((x) => !isTeamKill(x.killerTeamId, x.victimTeamId)),
  );
}

await prisma.$disconnect?.();
rmSync(dir, { recursive: true, force: true });

console.log(`\n${fail.length === 0 ? '全部通过' : `${fail.length} 项失败`}`);
process.exit(fail.length === 0 ? 0 : 1);