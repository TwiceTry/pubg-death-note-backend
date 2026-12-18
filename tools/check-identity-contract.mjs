#!/usr/bin/env node
/**
 * 「昵称 ↔ pubgId」契约回归（`docs/player-identity.md`）。
 *
 * 守的是这条边界：
 *
 * ```
 * URL / 页面文案 / 日志 / 报错  →  昵称（人看得懂）
 * 请求参数 / 存储 / 关联键      →  pubgId（稳定、唯一）
 * ```
 *
 * 所以必须有**一个**翻译点：`GET /players/resolve`（昵称→ID）、
 * `POST /players/names`（ID→昵称，批量）。
 * 本脚本自己造一次改名，验证「曾用名也能解析回当前账号」——
 * 这条能力决定了「改名后老分享链接不 404」。
 *
 * 前置：服务已启动（`bun src/main.ts`）+ 仓库根有 `.admin-token`。
 *
 * ```bash
 * node tools/check-identity-contract.mjs
 * ```
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PREFIX = process.env.API_PREFIX ?? 'http://127.0.0.1:3000/api/v1';

const tokenFile = path.join(ROOT, '.admin-token');
if (!existsSync(tokenFile)) {
  console.error('缺少 .admin-token，无法调用管理端接口');
  process.exit(2);
}
const token = readFileSync(tokenFile, 'utf8').trim();
const headers = { 'x-admin-token': token, 'content-type': 'application/json' };

let failed = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failed++;
};

const { PrismaService } = await import(
  path.join(ROOT, 'dist/prisma/prisma.service.js')
);
const { NicknameService } = await import(
  path.join(ROOT, 'dist/user/nickname.service.js')
);
const prisma = new PrismaService();
const nickname = new NicknameService(prisma);

const probeName = `ZZ_identity_check_${Date.now().toString(36)}`;
let probeUser = null;
let originalName = null;

try {
  // ── 0. 新旧路由返回必须一致（死亡笔记 ID 版 vs 昵称版）
  {
    const u = await prisma.client.user.findFirst({
      select: { pubgId: true, nickname: true },
    });
    const [a, b] = await Promise.all([
      fetch(
        `${PREFIX}/death-note/nickname/${encodeURIComponent(u.nickname)}/available-dates`,
        { headers },
      ).then((r) => r.json()),
      fetch(`${PREFIX}/death-note/id/${u.pubgId}/available-dates`, {
        headers,
      }).then((r) => r.json()),
    ]);
    const da = a?.data?.dates ?? [];
    const db = b?.data?.dates ?? [];
    ok(
      '死亡笔记：/id/:pubgId 与 /nickname/:nickname 结果一致',
      da.length > 0 && da.length === db.length,
      `nickname=${da.length} id=${db.length}`,
    );
  }

  // ── 准备：拿一个真实账号，改成探针名（制造「曾用名」）
  probeUser = await prisma.client.user.findFirst({
    select: { pubgId: true, nickname: true },
  });
  if (!probeUser) {
    console.error('库里没有 users，无法测试');
    process.exit(2);
  }
  originalName = probeUser.nickname;
  await nickname.recordMany(
    [{ pubgId: probeUser.pubgId, nickname: probeName, at: new Date() }],
    { source: 'scan' },
  );

  // ── 0.1 狙击：/id/:pubgId 与 /nickname/:nickname 一致
  {
    // 必须挑一个**真有狙击数据**的 target，否则两边都是 ready=false，等于没验证
    const t = await prisma.client.sniperTarget.findFirst({
      select: { userId: true, nickname: true },
      where: { processedMatches: { gt: 0 } },
    });
    const u = t ? { pubgId: t.userId, nickname: t.nickname } : null;
    if (!u) {
      ok('狙击：/id/:pubgId 与 /nickname/:nickname 结果一致', false, '库里没有已分析的 target');
      throw new Error('skip');
    }
    const [a, b] = await Promise.all([
      fetch(
        `${PREFIX}/sniping/nickname/${encodeURIComponent(u.nickname)}/status`,
        { headers },
      ).then((r) => r.json()),
      fetch(`${PREFIX}/sniping/id/${u.pubgId}/status`, { headers }).then((r) =>
        r.json(),
      ),
    ]);
    const da = a?.data ?? a;
    const db = b?.data ?? b;
    ok(
      '狙击：/id/:pubgId 与 /nickname/:nickname 结果一致',
      !!da?.ready === !!db?.ready && da?.matches === db?.matches,
      `nickname(matches=${da?.matches}) id(matches=${db?.matches})`,
    );
  }

  // ── 0.2 管理端读接口：players/:pubgId 与 player/:nickname 一致
  {
    const u = await prisma.client.user.findFirst({
      select: { pubgId: true, nickname: true },
    });
    const j = (r) => r.json();
    const [a, b] = await Promise.all([
      fetch(
        `${PREFIX}/pubg/tasks/player/${encodeURIComponent(u.nickname)}/matches?limit=2`,
        { headers },
      ).then(j),
      fetch(`${PREFIX}/pubg/tasks/players/${u.pubgId}/matches?limit=2`, {
        headers,
      }).then(j),
    ]);
    const da = a?.data ?? {};
    const db = b?.data ?? {};
    ok(
      '管理端对局列表：/players/:pubgId 与 /player/:nickname 一致',
      da.total === db.total && db.total > 0,
      `nickname(total=${da.total}) id(total=${db.total})`,
    );

    const [c, d] = await Promise.all([
      fetch(
        `${PREFIX}/pubg/tasks/player/${encodeURIComponent(u.nickname)}/stages`,
        { headers },
      ).then(j),
      fetch(`${PREFIX}/pubg/tasks/players/${u.pubgId}/stages`, {
        headers,
      }).then(j),
    ]);
    ok(
      '管理端插件开关：/players/:pubgId 与 /player/:nickname 一致',
      (c?.data?.stages ?? []).length === (d?.data?.stages ?? []).length,
      `nickname=${(c?.data?.stages ?? []).length} id=${(d?.data?.stages ?? []).length}`,
    );
  }

  // ── 1. 当前名 → current
  {
    const res = await fetch(
      `${PREFIX}/players/resolve?nickname=${encodeURIComponent(probeName)}`,
      { headers },
    );
    const body = await res.json();
    const d = body?.data ?? {};
    ok(
      '当前名解析 → matchedBy=current',
      res.ok && d.matchedBy === 'current' && d.pubgId === probeUser.pubgId,
      `pubgId=${d.pubgId?.slice(0, 16)} matchedBy=${d.matchedBy}`,
    );
  }

  // ── 2. 曾用名 → history，且返回**当前**昵称（老链接不 404）
  {
    const res = await fetch(
      `${PREFIX}/players/resolve?nickname=${encodeURIComponent(originalName)}`,
      { headers },
    );
    const body = await res.json();
    const d = body?.data ?? {};
    ok(
      '曾用名解析 → matchedBy=history 且返回当前名',
      res.ok &&
        d.matchedBy === 'history' &&
        d.pubgId === probeUser.pubgId &&
        d.nickname === probeName,
      `nickname=${d.nickname} matchedBy=${d.matchedBy}`,
    );
  }

  // ── 3. 不存在 → 404，且报错文案用昵称（不是 accountId）
  {
    const name = `ZZ_no_such_${Date.now().toString(36)}`;
    const res = await fetch(
      `${PREFIX}/players/resolve?nickname=${encodeURIComponent(name)}`,
      { headers },
    );
    const body = await res.json();
    const msg = String(body?.message ?? '');
    ok(
      '未知昵称 → 404 且报错里是昵称',
      res.status === 404 && msg.includes(name) && !msg.includes('account.'),
      `HTTP ${res.status} message=${msg.slice(0, 40)}`,
    );
  }

  // ── 4. 批量换名：命中 + missing 分别返回
  {
    const res = await fetch(`${PREFIX}/players/names`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ids: [probeUser.pubgId, 'account.this_does_not_exist'],
      }),
    });
    const body = await res.json();
    const d = body?.data ?? {};
    const hit = d.items?.[probeUser.pubgId]?.nickname;
    ok(
      '批量换名 → 命中返回昵称、未知 id 进 missing',
      res.ok && hit === probeName && (d.missing ?? []).includes('account.this_does_not_exist'),
      `hit=${hit} missing=${(d.missing ?? []).length}`,
    );
  }

  // ── 5. 超过上限时明确拒绝（不静默截断）
  {
    const res = await fetch(`${PREFIX}/players/names`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ids: Array.from({ length: 201 }, (_, i) => `account.fake_${i}`),
      }),
    });
    const body = await res.json();
    ok(
      '批量换名超过 200 个 → 明确提示',
      res.ok && String(body?.data?.message ?? '').includes('最多'),
      String(body?.data?.message ?? '').slice(0, 40),
    );
  }
  // ── 6. 历史重名：当前名 + 曾用名同时命中（昵称被复用）
  //     带 scene → 选「该场景有数据」的那个；不带 → candidates 留给用户选
  {
    let A = null;
    let B = null;
    const gen = await prisma.client.deathNoteGeneration.findFirst({
      select: { userId: true },
    });
    if (gen) {
      A = await prisma.client.user.findUnique({
        where: { pubgId: gen.userId },
        select: { pubgId: true, nickname: true },
      });
      if (A) {
        for (const u of await prisma.client.user.findMany({
          where: { pubgId: { not: A.pubgId } },
          select: { pubgId: true, nickname: true },
          take: 8,
          orderBy: { pubgId: 'desc' },
        })) {
          const g = await prisma.client.deathNoteGeneration.findUnique({
            where: { userId: u.pubgId },
          });
          const sn = await prisma.client.sniperTarget.findUnique({
            where: { userId: u.pubgId },
          });
          if (!g && !sn) {
            B = u;
            break;
          }
        }
      }
    }
    if (!A || !B) {
      console.log('· 跳过「历史重名」用例：找不到合适的账号对');
    } else {
      const dupName = `ZZ_dup_${Date.now().toString(36)}`;
      const saved = await prisma.client.user.findMany({
        where: { pubgId: { in: [A.pubgId, B.pubgId] } },
        select: { pubgId: true, nickname: true, nicknameChanges: true },
      });
      // A：造一条「曾用名 = dupName」的历史（比现在早 30 天）
      const oldRow = await prisma.client.userInfoHistory.create({
        data: {
          pubgId: A.pubgId,
          nickname: dupName,
          clanId: null,
          banType: null,
          shardId: null,
          observedAt: new Date(Date.now() - 30 * 86400_000),
          source: 'match',
        },
      });
      // B：当前名改成 dupName（走内核，保持不变量）
      await nickname.recordMany(
        [{ pubgId: B.pubgId, nickname: dupName, at: new Date() }],
        { source: 'match' },
      );
      try {
        const r1 = await fetch(
          `${PREFIX}/players/resolve?nickname=${encodeURIComponent(dupName)}`,
        ).then((r) => r.json());
        const cs = r1?.data?.candidates ?? [];
        ok(
          '历史重名：不带 scene → candidates（current + history）',
          r1?.data?.ambiguous === true &&
            cs.length === 2 &&
            cs.some((c) => c.matchedBy === 'current' && c.pubgId === B.pubgId) &&
            cs.some((c) => c.matchedBy === 'history' && c.pubgId === A.pubgId),
          cs.map((c) => `${c.pubgId.slice(0, 12)}:${c.matchedBy}`).join(' '),
        );

        const r2 = await fetch(
          `${PREFIX}/players/resolve?nickname=${encodeURIComponent(dupName)}&scene=death-note`,
        ).then((r) => r.json());
        ok(
          '历史重名：scene=death-note 选「有死亡笔记数据」的 A',
          r2?.data?.pubgId === A.pubgId && r2?.data?.matchedBy === 'history',
          `${(r2?.data?.pubgId ?? '').slice(0, 12)}:${r2?.data?.matchedBy}`,
        );

        const r3 = await fetch(
          `${PREFIX}/players/resolve?nickname=${encodeURIComponent(dupName)}&scene=sniping`,
        ).then((r) => r.json());
        ok(
          '历史重名：scene=sniping 选「有狙击数据」的 A',
          r3?.data?.pubgId === A.pubgId,
          (r3?.data?.pubgId ?? '').slice(0, 12),
        );
      } finally {
        await prisma.client.userInfoHistory
          .delete({ where: { id: oldRow.id } })
          .catch(() => {});
        await nickname
          .recordMany(
            [{ pubgId: B.pubgId, nickname: saved.find((x) => x.pubgId === B.pubgId)?.nickname ?? B.nickname, at: new Date() }],
            { source: 'match' },
          )
          .catch(() => {});
        await prisma.client.userInfoHistory
          .deleteMany({
            where: {
              pubgId: { in: [A.pubgId, B.pubgId] },
              nickname: dupName,
              source: 'match',
            },
          })
          .catch(() => {});
        for (const row of saved) {
          await prisma.client.user
            .updateMany({
              where: { pubgId: row.pubgId },
              data: { nicknameChanges: row.nicknameChanges },
            })
            .catch(() => {});
        }
      }
    }
  }

} finally {
  // ── 还原：把探针昵称改回原名，并删掉探针历史行
  if (probeUser && originalName) {
    await nickname
      .recordMany(
        [{ pubgId: probeUser.pubgId, nickname: originalName, at: new Date() }],
        { source: 'scan' },
      )
      .catch(() => {});
  }
  if (probeUser) {
    for (const name of [probeName, originalName]) {
      await prisma.client.userInfoHistory
        .deleteMany({
          where: { pubgId: probeUser.pubgId, nickname: name, source: 'scan' },
        })
        .catch(() => {});
    }
    // 探针不该在库里留下「改过名」的痕迹
    await prisma.client.user
      .updateMany({
        where: { pubgId: probeUser.pubgId },
        data: { nicknameChanges: 0 },
      })
      .catch(() => {});
  }
  await prisma.$disconnect?.();
}

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);