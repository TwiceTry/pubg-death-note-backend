#!/usr/bin/env node
/**
 * 新旧控制器路由对照：`/id/:pubgId/*` 必须覆盖 `/nickname/:nickname/*` 的每个子路径。
 *
 * ## 为什么要有这个
 *
 * 2026-12-18 踩到：`SnipingIdController` 漏了 `:pubgId/matches`（逐场摘要），
 * 客户端「按场查看」标签页整个 404、空白。类型检查、构建、契约脚本都没报错 ——
 * 因为契约脚本只测了 status / board，没人保证「老的每个路由都有新版本」。
 *
 * 这里做静态对照（不启动服务）：
 * - 从 `*IdController` 抽出 `@Get(':pubgId/...')` 的相对路径
 * - 从原 controller 抽出 `@Get('nickname/:nickname/...')` 的相对路径
 * - 断言前者**覆盖**后者（老的每一条，新的都要有）
 *
 * ```bash
 * node tools/check-route-parity.mjs
 * ```
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 控制器对：老（昵称前缀）→ 新（pubgId 前缀） */
const PAIRS = [
  {
    name: '死亡笔记',
    legacy: 'src/death-note/query/death-note.controller.ts',
    modern: 'src/death-note/query/death-note-id.controller.ts',
  },
  {
    name: '狙击',
    legacy: 'src/analysis/plugins/sniping/sniping.controller.ts',
    modern: 'src/analysis/plugins/sniping/sniping-id.controller.ts',
  },
];

let failed = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failed++;
};

/** 抽出 `@Get('xxx')` 里的路径 */
function routes(file) {
  const src = readFileSync(path.join(ROOT, file), 'utf8');
  const out = [];
  const re = /@Get\(\s*['"`]([^'"`]+)['"`]\s*\)/g;
  let m;
  while ((m = re.exec(src))) out.push(m[1]);
  // 参数名归一化：`victim/:victimNickname` 与 `victim/:victimPubgId` 是同一个路由
  // （只是参数改名成 pubgId），对照时视为等价
  return out.map((r) => r.replace(/:[A-Za-z0-9_]+/g, ':param'));
}

for (const pair of PAIRS) {
  const legacy = routes(pair.legacy)
    // 只关心 `nickname/:nickname/...` 前缀的（其余如 featured / i18n 不涉及玩家标识）
    .filter((r) => r.startsWith('nickname/:param/'))
    .map((r) => r.slice('nickname/:param/'.length));
  const modern = routes(pair.modern)
    .filter((r) => r.startsWith(':param/'))
    .map((r) => r.slice(':param/'.length));

  const missing = legacy.filter((r) => !modern.includes(r));
  const extra = modern.filter((r) => !legacy.includes(r));

  ok(
    `${pair.name}：/id 覆盖 /nickname 的全部子路径`,
    missing.length === 0,
    missing.length
      ? `缺 ${missing.join(', ')}`
      : `共 ${legacy.length} 条`,
  );
  if (extra.length) {
    console.log(`  · 新增（老接口没有）：${extra.join(', ')}`);
  }
}

console.log(failed ? `\n${failed} 项失败` : '\n全部通过');
process.exit(failed === 0 ? 0 : 1);