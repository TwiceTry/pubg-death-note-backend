#!/usr/bin/env bun
/**
 * 用户端（小程序 / H5）运行时逻辑回归。
 *
 * ## 为什么要有这个
 *
 * `vue-tsc` 通过、`uni build` 成功、产物里有正确字符串 —— 这些都**不能证明**
 * 用户端能用。2026-12-17 就踩过两次：
 *
 * 1. 客户端 `resolvePubgId` 请求 `/api/v1/players/resolve`，而后端接口当时挂在
 *    `/api/v1/pubg/players/resolve` → 每个页面的第一次请求就 404，
 *    但类型检查、构建、产物字符串核对**全部通过**。
 * 2. `prettyUrlFor` 在 `typeof window === 'undefined'` 时返回 null，
 *    这是对的；但如果测试不提供 window，会误判成 bug。
 *
 * 所以这里**直接执行 client-uni / client-core 的真实 TS 源码**
 * （bun 可直接跑 TS，`@core` alias 由 client-uni/tsconfig.json 提供）：
 *
 * - 地址栏「老链接形状」⇄ 内部路由的双向翻译
 * - `resolvePubgId` 真的打后端（验证路径、公开性、缓存）
 * - **改名后自动纠正**：URL 是旧名时，session 会被换成当前名
 *
 * ```bash
 * cd client-uni && bun scripts/check-runtime.mjs
 * ```
 *
 * 前置：服务已启动（`bun ../src/main.ts`）。
 */
import { createPinia, setActivePinia } from 'pinia';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

// ── H5 环境打桩（url-sync 的 `#ifdef H5` 分支会读 window / history）
const replaced = [];
globalThis.window = {
  location: { pathname: '/', search: '' },
  history: {
    replaceState: (_s, _t, url) => replaced.push(url),
  },
};
globalThis.uni = {
  navigateTo() {},
  redirectTo() {},
  reLaunch() {},
  switchTab() {},
};

const { installClientRuntime, useSessionStore } = await import('@core');
const urlSync = await import('../src/url-sync.ts');

/** `/pages/x?a=b` → { path: '/pages/x', q: { a: 'b' } } */
function parseInternal(u) {
  const [path, qs] = String(u || '').split('?');
  return { path, q: Object.fromEntries(new URLSearchParams(qs || '')) };
}

let failed = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failed++;
};

// ── 运行时（内存 storage，连真后端）
const mem = new Map();
const BASE = process.env.CLIENT_BASE_URL ?? 'http://127.0.0.1:3000';
installClientRuntime({
  platform: {
    name: 'h5-check',
    baseUrl: BASE,
    timezone: () => 'Asia/Shanghai',
    storage: {
      get: (k) => mem.get(k) ?? null,
      set: (k, v) => mem.set(k, v),
      remove: (k) => mem.delete(k),
    },
  },
  mode: 'http',
  // 注意：installClientRuntime 没有 transport 选项（按 mode 自建 http/uni/cloud 通路）。
  // 需要打桩时改 globalThis.fetch（http 通路实时读它），不要在参数里写 transport。
  timeoutMs: 5000,
  retries: 0,
});
setActivePinia(createPinia());
const store = useSessionStore();

// ── 1. 地址栏 ⇄ 内部路由（纯函数，直接跑源码）
{
  const a = parseInternal(urlSync.internalFromPath('/n/andySOSOS', ''));
  ok(
    'internalFromPath：/n/昵称 → 首页',
    a.path === '/pages/index/index',
    a.path,
  );
  ok('internalFromPath：内部路由带 n=玩家', a.q.n === 'andySOSOS', JSON.stringify(a.q));
  const b = parseInternal(urlSync.internalFromPath('/n/andySOSOS/sniping', ''));
  ok('internalFromPath：/n/昵称/sniping → 狙击页', b.path === '/pages/sniping/sniping', b.path);
  const c = parseInternal(urlSync.internalFromPath('/n/andySOSOS/sniping/ranking', ''));
  ok('internalFromPath：/n/昵称/sniping/ranking → 榜单', c.path === '/pages/sniping/ranking', c.path);
  const mapRoute = parseInternal(urlSync.internalFromPath('/n/andySOSOS/map', ''));
  ok(
    'internalFromPath：/n/昵称/map → 地图页',
    mapRoute.path === '/pages/map/map' && mapRoute.q.n === 'andySOSOS',
    mapRoute.path,
  );
  const mapAlias = parseInternal(urlSync.internalFromPath('/n/andySOSOS/map-deaths', ''));
  ok(
    'internalFromPath：/n/昵称/map-deaths 兼容 → 地图页',
    mapAlias.path === '/pages/map/map',
    mapAlias.path,
  );
}
ok(
  'internalFromPath：非老链接 → null',
  urlSync.internalFromPath('/admin/data/players', '') === null,
);

store.setNickname('andySOSOS', 'steam');
ok(
  'prettyUrlFor：首页带昵称 + shard',
  urlSync.prettyUrlFor('/pages/index/index', {}) === '/n/andySOSOS?shard=steam',
  String(urlSync.prettyUrlFor('/pages/index/index', {})),
);
ok(
  'prettyUrlFor：狙击页',
  urlSync.prettyUrlFor('/pages/sniping/sniping', {}) ===
    '/n/andySOSOS/sniping?shard=steam',
);
ok(
  'prettyUrlFor：地图页',
  urlSync.prettyUrlFor('/pages/map/map', {}) === '/n/andySOSOS/map?shard=steam',
  String(urlSync.prettyUrlFor('/pages/map/map', {})),
);

// ── 1.1 嫌疑人页：URL 用昵称，不是 accountId
{
  store.setNickname('andySOSOS', 'steam');
  // 生成：内部 suspect 是 accountId，但有 name → URL 用 name
  const u1 = urlSync.prettyUrlFor('/pages/sniping/suspect', {
    suspect: 'account.b1a0753c8b3a464da64279e4f594379f',
    name: 'BadGuy',
  });
  ok(
    'prettyUrlFor：嫌疑人 URL 用昵称',
    u1 === '/n/andySOSOS/sniping/BadGuy?shard=steam',
    String(u1),
  );
  // 没有 name 时降级用 ID（不阻塞渲染）
  const u2 = urlSync.prettyUrlFor('/pages/sniping/suspect', {
    suspect: 'account.unknown_id',
  });
  ok(
    'prettyUrlFor：缺昵称时降级用 ID',
    u2 === '/n/andySOSOS/sniping/account.unknown_id?shard=steam',
    String(u2),
  );
  // 解析：/n/昵称/sniping/嫌疑人昵称 → 内部路由，suspect 与 name 都是该昵称
  const inner = parseInternal(
    urlSync.internalFromPath('/n/andySOSOS/sniping/BadGuy', ''),
  );
  ok(
    'internalFromPath：嫌疑人昵称进内部路由',
    inner.path === '/pages/sniping/suspect' && inner.q.suspect === 'BadGuy',
    JSON.stringify(inner.q),
  );
  ok(
    'internalFromPath：不再重复带 name（suspect 自己就是昵称）',
    inner.q.name === undefined,
    JSON.stringify(inner.q),
  );
  ok(
    'internalFromPath：嫌疑人路由带 n=玩家（这是谁的嫌疑人）',
    inner.q.n === 'andySOSOS',
    String(inner.q.n),
  );
  // 老链接（ID）仍可用
  const innerOld = parseInternal(
    urlSync.internalFromPath(
      '/n/andySOSOS/sniping/account.b1a0753c8b3a464da64279e4f594379f',
      '',
    ),
  );
  ok(
    'internalFromPath：老的 ID 链接仍可用',
    innerOld.path === '/pages/sniping/suspect' &&
      innerOld.q.suspect === 'account.b1a0753c8b3a464da64279e4f594379f',
    String(innerOld.q.suspect).slice(0, 30),
  );
}

// ── 1.2 启动闪烁：entry-path 先把地址栏设成内部路由（uni-router 需要），
//        必须**立刻**改回漂亮 URL（以前等页面 onLoad，用户会看到 /n/pages/... 闪一下）
{
  const saved = globalThis.window;
  globalThis.window = {
    location: { pathname: '/n/andySOSOS/sniping/vghbj', search: '' },
    history: { replaceState: (_s, _t, url) => replaced.push(url) },
    addEventListener() {},
  };
  const { applyEntryFromPath } = await import('../src/entry-path.ts');
  replaced.length = 0;
  applyEntryFromPath();
  const first = replaced[0] ?? '';
  await new Promise((r) => setTimeout(r, 0));
  const last = replaced[replaced.length - 1] ?? '';
  ok('启动：先设为内部路由（uni-router 能匹配）', first.startsWith('/n/pages/'), first);
  // 带 ?shard=steam 也对：session 里已有 shard，分享链接要带上它才能落到同区服
  ok(
    '启动：立刻改回漂亮 URL（不再闪）',
    last === '/n/andySOSOS/sniping/vghbj' ||
      last === '/n/andySOSOS/sniping/vghbj?shard=steam',
    last,
  );
  globalThis.window = saved;
}

// ── 1.3 focus 双向映射（狙击页「点某一场证据跳过来」）
{
  store.setNickname('andySOSOS', 'steam');
  const u = urlSync.prettyUrlFor('/pages/sniping/sniping', { focus: 'match-abc' });
  ok(
    'prettyUrlFor：狙击页带 focus',
    u === '/n/andySOSOS/sniping?focus=match-abc&shard=steam',
    String(u),
  );
  const i = parseInternal(
    urlSync.internalFromPath('/n/andySOSOS/sniping', 'focus=match-abc'),
  );
  ok(
    'internalFromPath：focus 进内部路由',
    i.path === '/pages/sniping/sniping' && i.q.focus === 'match-abc',
    JSON.stringify(i.q),
  );
}

// ── 1.3.1 分享状态进 URL：地图/日期范围/对手/榜单筛选
{
  store.setNickname('andySOSOS', 'steam');
  // 地图 + 区间
  const mu = urlSync.prettyUrlFor('/pages/map/map', {
    map: 'Tiger_Main',
    from: '2026-12-01',
    to: '2026-12-31',
  });
  ok(
    'prettyUrlFor：地图页带 map + from/to',
    mu ===
      '/n/andySOSOS/map?map=Tiger_Main&from=2026-12-01&to=2026-12-31&shard=steam',
    String(mu),
  );
  const mi = parseInternal(
    urlSync.internalFromPath(
      '/n/andySOSOS/map',
      'map=Tiger_Main&from=2026-12-01&to=2026-12-31',
    ),
  );
  ok(
    'internalFromPath：地图页 map + 区间进内部路由',
    mi.path === '/pages/map/map' &&
      mi.q.map === 'Tiger_Main' &&
      mi.q.from === '2026-12-01' &&
      mi.q.to === '2026-12-31',
    JSON.stringify(mi.q),
  );
  // 单日 → date=（不写 from/to）
  const ms = urlSync.prettyUrlFor('/pages/map/map', {
    map: 'Baltic_Main',
    from: '2026-12-27',
    to: '2026-12-27',
  });
  ok(
    'prettyUrlFor：地图页单日用 date=',
    ms === '/n/andySOSOS/map?map=Baltic_Main&date=2026-12-27&shard=steam',
    String(ms),
  );
  // 热力图模式：view=heatmap 进地址栏，且能从老链接解析回来
  const hv = urlSync.prettyUrlFor('/pages/map/map', {
    map: 'Tiger_Main',
    view: 'heatmap',
  });
  ok(
    'prettyUrlFor：地图页热力图带 view=heatmap',
    hv === '/n/andySOSOS/map?map=Tiger_Main&view=heatmap&shard=steam',
    String(hv),
  );
  const hi = parseInternal(
    urlSync.internalFromPath(
      '/n/andySOSOS/map',
      'map=Tiger_Main&view=heatmap',
    ),
  );
  ok(
    'internalFromPath：地图页 view=heatmap 进内部路由',
    hi.path === '/pages/map/map' &&
      hi.q.map === 'Tiger_Main' &&
      hi.q.view === 'heatmap',
    JSON.stringify(hi.q),
  );
  // 首页区间
  const iu = urlSync.prettyUrlFor('/pages/index/index', {
    from: '2026-12-01',
    to: '2026-12-31',
  });
  ok(
    'prettyUrlFor：首页带 from/to',
    iu === '/n/andySOSOS?from=2026-12-01&to=2026-12-31&shard=steam',
    String(iu),
  );
  // 交手记录对手
  const vu = urlSync.prettyUrlFor('/pages/victim/victim', { opponent: 'BadGuy' });
  ok(
    'prettyUrlFor：交手记录带 opponent',
    vu === '/n/andySOSOS/victim?opponent=BadGuy&shard=steam',
    String(vu),
  );
  const vi = parseInternal(
    urlSync.internalFromPath('/n/andySOSOS/victim', 'opponent=BadGuy'),
  );
  ok(
    'internalFromPath：交手记录 opponent 进内部路由',
    vi.path === '/pages/victim/victim' && vi.q.opponent === 'BadGuy',
    JSON.stringify(vi.q),
  );
  // 排行榜 level/sort + 日期
  const ru = urlSync.prettyUrlFor('/pages/sniping/ranking', {
    level: 'watch',
    sort: 'rangeMatches',
    from: '2026-12-01',
    to: '2026-12-31',
  });
  ok(
    'prettyUrlFor：排行榜带 level/sort/from/to',
    ru ===
      '/n/andySOSOS/sniping/ranking?level=watch&sort=rangeMatches&from=2026-12-01&to=2026-12-31&shard=steam',
    String(ru),
  );
  const ri = parseInternal(
    urlSync.internalFromPath(
      '/n/andySOSOS/sniping/ranking',
      'level=watch&sort=rangeMatches&date=2026-12-27',
    ),
  );
  ok(
    'internalFromPath：排行榜 level/sort/date 进内部路由',
    ri.path === '/pages/sniping/ranking' &&
      ri.q.level === 'watch' &&
      ri.q.sort === 'rangeMatches' &&
      ri.q.date === '2026-12-27',
    JSON.stringify(ri.q),
  );
  // dateQueryOf：单日/区间/空
  ok(
    'dateQueryOf：单日 → date',
    JSON.stringify(urlSync.dateQueryOf({ from: '2026-12-27', to: '2026-12-27' })) ===
      '{"date":"2026-12-27"}',
    JSON.stringify(urlSync.dateQueryOf({ from: '2026-12-27', to: '2026-12-27' })),
  );
  ok(
    'dateQueryOf：区间 → from/to',
    JSON.stringify(urlSync.dateQueryOf({ from: '2026-12-01', to: '2026-12-31' })) ===
      '{"from":"2026-12-01","to":"2026-12-31"}',
  );
  ok(
    'dateQueryOf：空 → {}',
    JSON.stringify(urlSync.dateQueryOf({})) === '{}',
  );
}

// ── 1.4 内部路由没有 n 且 session 为空 → 回落地页（不再是「无主页面」）
{
  const { withNickQuery } = urlSync;
  store.setNickname('andySOSOS', 'steam');
  ok(
    'withNickQuery：给跳转 url 补 n 与 shard',
    withNickQuery('/pages/victim/victim') ===
      '/pages/victim/victim?n=andySOSOS&shard=steam',
    withNickQuery('/pages/victim/victim'),
  );
  ok(
    'withNickQuery：已有 n 不重复',
    withNickQuery('/pages/index/index?n=x') === '/pages/index/index?n=x',
  );
}

// ── 1.5 审计回归（client-frontend-audit C1）：切玩家必须清全部缓存
{
  const { useDeathNoteStore } = await import('@core');
  const dn = useDeathNoteStore();
  dn.availableDates = ['2026-12-01'];
  dn.winDates = ['2026-12-01'];
  dn.dailyTotals = { '2026-12-01': 3 };
  dn.dailyRatios = { '2026-12-01': 0.2 };
  dn.nickname = 'OLD';
  dn.reset();
  ok(
    'C1：reset 清掉日期 / 吃鸡日 / 每日底色 / 旧昵称',
    dn.availableDates.length === 0 &&
      dn.winDates.length === 0 &&
      Object.keys(dn.dailyTotals).length === 0 &&
      Object.keys(dn.dailyRatios).length === 0 &&
      dn.nickname === '',
    `dates=${dn.availableDates.length} nick=${JSON.stringify(dn.nickname)}`,
  );
}

// ── 1.6 审计回归（C3）：resolve 缓存 key 含 shard —— 切区服要重新解析
{
  const identity = await import('@core/api/identity');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          success: true,
          data: {
            pubgId: `account.s${calls}`,
            nickname: 'DupSame',
            shardId: 'steam',
            matchedBy: 'current',
          },
        }),
      headers: { entries: () => [] },
    };
  };
  identity.clearIdentityCache();
  try {
    store.setNickname('DupSame', 'steam');
    await identity.resolvePubgId('DupSame');
    store.setNickname('DupSame', 'kakao');
    await identity.resolvePubgId('DupSame');
    ok('C3：切区服 → resolve 缓存不串（重新解析）', calls === 2, `calls=${calls}`);
  } finally {
    globalThis.fetch = realFetch;
    store.setNickname('andySOSOS', 'steam');
    identity.clearIdentityCache();
  }
}

// ── 2. 真的打后端（客户端无 admin token，验证公开性）
const { resolvePubgId, clearIdentityCache } = await import('@core/api/identity');
let me;
try {
  me = await resolvePubgId('andySOSOS');
  ok(
    'resolvePubgId 请求成功（公开接口）',
    me.pubgId.startsWith('account.') && me.matchedBy === 'current',
    `${me.nickname} ${me.pubgId.slice(0, 12)}`,
  );
} catch (e) {
  ok('resolvePubgId 请求成功（公开接口）', false, String(e?.message ?? e).slice(0, 80));
}

// ── 2.1 狙击分析页：客户端 api 的**每个**函数都要通
//
// 2026-12-18 踩到：`SnipingIdController` 漏了 `:pubgId/matches`
// （逐场摘要），客户端「按场查看」整个 404 空白。契约脚本当时只测了
// status / board，所以必须把页面用到的函数都过一遍。
if (me) {
  const api = await import('@core/api/sniping');
  const nick = me.nickname;
  const st = await api.fetchSnipingStatus(nick, {});
  ok('狙击 status', st.ready === true && st.matches > 0, `matches=${st.matches}`);
  const rng = await api.fetchSnipingStatus(nick, { from: '2026-11-01', to: '2026-11-30' });
  ok('狙击 status（带范围）', rng.ready === true && !!rng.counts, JSON.stringify(rng.counts));
  const board = await api.fetchSnipingBoard(nick, { level: 'alarm', limit: 3 });
  ok('狙击 board', Array.isArray(board.items), `items=${board.items?.length}`);
  const matches = await api.fetchSnipingMatches(nick, 3);
  ok(
    '狙击 matches（逐场摘要）',
    Array.isArray(matches.items) && typeof matches.total === 'number',
    `items=${matches.items?.length} total=${matches.total}`,
  );
  const trans = await api.fetchSnipingTransitions(nick, 7);
  ok('狙击 transitions', Array.isArray(trans.items), `items=${trans.items?.length}`);
  const ratio = await api.fetchSnipingDailyRatio(nick);
  ok('狙击 daily-ratio', Array.isArray(ratio.days), `days=${ratio.days?.length}`);
  const flagged = await api.fetchFlaggedIds(nick);
  ok('狙击 flagged-ids', Array.isArray(flagged.ids), `ids=${flagged.ids?.length}`);
  const mid = matches.items?.[0]?.matchId;
  if (mid) {
    const md = await api.fetchSnipingMatchDetail(nick, mid);
    ok('狙击 matchDetail', typeof md.found === 'boolean', `found=${md.found}`);
  }
}

// ── 3. 改名后自动纠正（需要写库：造一次改名 → 用旧名解析 → session 被换成新名）
const dbFile = path.join(ROOT, 'prisma/dev.db');
if (!existsSync(dbFile)) {
  console.log('· 跳过「改名纠正」：找不到 prisma/dev.db');
} else if (me) {
  const { PrismaService } = await import(`${ROOT}/dist/prisma/prisma.service.js`);
  const { NicknameService } = await import(`${ROOT}/dist/user/nickname.service.js`);
  const prisma = new PrismaService();
  const nickname = new NicknameService(prisma);
  const OLD = me.nickname;
  const NEW = `ZZ_runtime_check_${Date.now().toString(36)}`;

  try {
    await nickname.recordMany(
      [{ pubgId: me.pubgId, nickname: NEW, at: new Date() }],
      { source: 'scan' },
    );
    // 关键：先清缓存 —— 模拟「用户下次打开」
    //
    // resolve 有 5 分钟 TTL，同一次会话里刚 resolve 过旧名的话，改名后
    // 仍会命中旧缓存（这是 TTL 语义，不是 bug）。老链接被纠正发生在
    // **新会话 / 缓存过期后**，测试必须还原这个前提。
    clearIdentityCache();
    store.setNickname(OLD, 'steam');
    const internal = urlSync.internalFromPath(
      `/n/${encodeURIComponent(OLD)}`,
      '',
    );
    ok(
      '旧名 URL 仍能进首页（不 404）',
      parseInternal(internal).path === '/pages/index/index',
      String(internal),
    );

    // canonicalizeNickname 是 fire-and-forget，后端 /players/resolve 实测约 0.5~0.8s，
    // 固定 sleep 800ms 在慢查询时会偶发失败：改为轮询等待状态到位（最多 5s）。
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (
        store.nickname === NEW &&
        urlSync.prettyUrlFor('/pages/index/index', {}) ===
          `/n/${NEW}?shard=steam`
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    ok('session 被纠正成当前名', store.nickname === NEW, `session=${store.nickname}`);
    ok('shard 保留', store.shard === 'steam', `shard=${store.shard}`);
    ok(
      '地址栏随后用新名',
      urlSync.prettyUrlFor('/pages/index/index', {}) === `/n/${NEW}?shard=steam`,
    );
  } finally {
    await nickname
      .recordMany([{ pubgId: me.pubgId, nickname: OLD, at: new Date() }], {
        source: 'scan',
      })
      .catch(() => {});
    await prisma.client.userInfoHistory
      .deleteMany({ where: { pubgId: me.pubgId, source: 'scan' } })
      .catch(() => {});
    await prisma.client.user
      .updateMany({ where: { pubgId: me.pubgId }, data: { nicknameChanges: 0 } })
      .catch(() => {});
    const u = await prisma.client.user
      .findUnique({ where: { pubgId: me.pubgId }, select: { nickname: true } })
      .catch(() => null);
    console.log(`· 已还原 users.nickname=${u?.nickname ?? '?'}`);
  }
}

// ── 4. 同名多人：注入 chooser 后 resolvePubgId 返回用户选中的候选
//     （mock fetch，不依赖库里真有重名数据）
{
  const identity = await import('@core/api/identity');
  const realFetch = globalThis.fetch;
  let asked = 0;
  identity.setCandidateChooser(async (cands) => {
    asked = cands.length;
    return cands[1];
  });
  globalThis.fetch = async () => ({
    status: 200,
    text: async () =>
      JSON.stringify({
        success: true,
        data: {
          ambiguous: true,
          candidates: [
            { pubgId: 'account.aaa', nickname: 'DupA', shardId: 'steam', matchedBy: 'current' },
            { pubgId: 'account.bbb', nickname: 'DupB', shardId: 'steam', matchedBy: 'history' },
          ],
        },
      }),
    headers: { entries: () => [] },
  });
  identity.clearIdentityCache();
  try {
    const r = await identity.resolvePubgId('dup-name-mock');
    ok('同名多人：chooser 被调用（2 个候选）', asked === 2, `asked=${asked}`);
    ok(
      '同名多人：resolve 返回用户选中的候选',
      r.pubgId === 'account.bbb' && r.matchedBy === 'history',
      `${r.pubgId} ${r.matchedBy}`,
    );

    // 用户取消 → 抛错，错误上仍带 candidates（调用方可兜底）
    identity.clearIdentityCache();
    identity.setCandidateChooser(async () => null);
    try {
      await identity.resolvePubgId('dup-name-mock2');
      ok('同名多人：取消选择应抛错', false);
    } catch (e) {
      ok(
        '同名多人：取消选择 → 抛错且带 candidates',
        Array.isArray(e?.candidates) && e.candidates.length === 2,
        `candidates=${e?.candidates?.length}`,
      );
    }
  } finally {
    globalThis.fetch = realFetch;
    identity.setCandidateChooser(null);
    identity.clearIdentityCache();
  }
}

// ── 5. 并发 resolve 去重：一页并发多个接口时只发一次 /players/resolve
{
  const identity = await import('@core/api/identity');
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          success: true,
          data: {
            pubgId: 'account.ccc',
            nickname: 'Same',
            shardId: 'steam',
            matchedBy: 'current',
          },
        }),
      headers: { entries: () => [] },
    };
  };
  identity.clearIdentityCache();
  try {
    const [a, b, c] = await Promise.all([
      identity.resolvePubgId('same-nick'),
      identity.resolvePubgId('same-nick'),
      identity.resolvePubgId('same-nick'),
    ]);
    ok('并发 resolve 只发 1 次请求', calls === 1, `calls=${calls}`);
    ok('并发 resolve 结果一致', a.pubgId === 'account.ccc' && b.pubgId === a.pubgId && c.pubgId === a.pubgId);
  } finally {
    globalThis.fetch = realFetch;
    identity.clearIdentityCache();
  }
}

// ── 6. 批量换名（渲染时收集 → 合并请求 → 批量更新）
{
  const nb = await import('@core/api/name-batch');
  const realFetch = globalThis.fetch;
  let calls = 0;
  let lastIds = [];
  globalThis.fetch = async (_url, opts) => {
    calls++;
    const body = JSON.parse(String(opts?.body ?? '{}'));
    lastIds = body.ids ?? [];
    const items = {};
    for (const id of lastIds) {
      items[id] = { nickname: `N_${id.slice(-2)}`, shardId: 'steam' };
    }
    return {
      status: 200,
      text: async () => JSON.stringify({ success: true, data: { items } }),
      headers: { entries: () => [] },
    };
  };
  nb.clearNameCache();
  try {
    const ids = ['account.aa', 'account.ab', 'account.ac', 'account.ad', 'account.ae'];
    // 同一 tick 里「渲染」5 个 id
    const shown = ids.map((id) => nb.playerName(id));
    ok(
      '批量换名：未缓存时先返回占位（不是昵称）',
      shown.every((s) => s.startsWith('account.')),
      shown[0],
    );
    await new Promise((r) => setTimeout(r, 30));
    ok('批量换名：5 个 id 合并成 1 次请求', calls === 1, `calls=${calls}`);
    ok('批量换名：请求里带齐 5 个 id', lastIds.length === 5, `ids=${lastIds.length}`);
    ok(
      '批量换名：拿到昵称后 playerName 返回昵称',
      nb.playerName('account.aa') === 'N_aa',
      nb.playerName('account.aa'),
    );
    ok('批量换名：已缓存不再请求', (() => {
      nb.playerName('account.aa');
      return calls === 1;
    })());
    ok(
      '批量换名：lookupName 命中/未命中',
      nb.lookupName('account.aa') === 'N_aa' && nb.lookupName('account.zz') === null,
    );

    // 超过单次上限（200）要分块
    nb.clearNameCache();
    calls = 0;
    const many = Array.from({ length: 250 }, (_, i) => `account.m${i}`);
    await nb.ensureNames(many);
    ok('批量换名：250 个 id → 分 2 次请求（≤200/次）', calls === 2, `calls=${calls}`);
  } finally {
    globalThis.fetch = realFetch;
    nb.clearNameCache();
  }
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed === 0 ? 0 : 1);