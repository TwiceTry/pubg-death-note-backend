#!/usr/bin/env node
/**
 * 前端产物路径核对（`docs/player-identity.md` 的「请求用 ID」）。
 *
 * 为什么需要：`vue-tsc` / `vite build` 通过**不能证明**前端真的改用了 ID 路径 ——
 * 2026-12-17 就踩过：`frontend/src/api/death-note.ts` 里 7 个函数早就没有调用方
 * （`/n/` 已迁到 client-uni），改它们毫无效果；产物里自然是 0 处 `/id/`。
 * 只有**从 index.html 找到真正被加载的 js，再 grep 里面的字符串**才算验证。
 *
 * ```bash
 * # 先构建
 * cd frontend && npx vite build && cd ..
 * cd client-uni && npx uni build && cd ..
 * node tools/check-frontend-paths.mjs
 * ```
 *
 * 断言：
 * 1. 管理端产物含 `players/resolve` 与 `tasks/players/`，**不含** `tasks/player/`
 * 2. 客户端产物含 `death-note/id/` 与 `sniping/id/`，**不含** `nickname/`
 * 3. 两个产物文件都真实存在（防止「改了源码但没重建」）
 */
import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failed++;
};

/** 从 index.html 里找出真正加载的 js（不是 glob 所有历史产物） */
function entryJs(htmlPath, assetsDir) {
  if (!existsSync(htmlPath)) return null;
  const html = readFileSync(htmlPath, 'utf8');
  const m = html.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/);
  if (!m) return null;
  const file = path.join(assetsDir, m[1]);
  return existsSync(file) ? file : null;
}

const countOf = (text, needle) => text.split(needle).length - 1;

/** 目录下最新的 mtime（递归），用来判断「改了源码但没重新构建」 */
function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    for (const name of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, name.name);
      if (name.isDirectory()) walk(p);
      else newest = Math.max(newest, statSync(p).mtimeMs);
    }
  };
  if (existsSync(dir)) walk(dir);
  return newest;
}

/**
 * 产物是否比源码旧。
 *
 * 2026-12-18 踩到：`uni build` 输出 `client-uni/dist/`，而服务读 `public/n/`；
 * 只跑 `uni build` 的话 `public/n` 还是旧产物，`check-frontend-paths` 也检查不出
 * 新逻辑有没有生效（旧的产物同样含 players/resolve）。必须比 mtime。
 */
function checkFresh(label, srcDirs, artifact) {
  if (!artifact) return;
  const newest = Math.max(...srcDirs.map(newestMtime));
  const built = statSync(artifact).mtimeMs;
  ok(
    `${label}：产物不比源码旧`,
    built >= newest,
    built >= newest
      ? `产物 ${new Date(built).toISOString().slice(0, 16)}`
      : `产物 ${new Date(built).toISOString().slice(0, 16)} < 源码 ${new Date(newest).toISOString().slice(0, 16)}（请重新构建）`,
  );
}

// ── 管理端（frontend → public/）─────────────────────────────
const adminJs = entryJs(
  path.join(ROOT, 'public/index.html'),
  path.join(ROOT, 'public/assets'),
);
ok('管理端：index.html 引用的 js 存在', !!adminJs, adminJs ?? '未找到（先 vite build）');
checkFresh(
  '管理端',
  [path.join(ROOT, 'frontend/src')],
  adminJs,
);
if (adminJs) {
  const s = readFileSync(adminJs, 'utf8');
  ok('管理端：含 players/resolve（昵称→ID 翻译层）', countOf(s, 'players/resolve') > 0);
  ok('管理端：含 tasks/players/（ID 路径）', countOf(s, 'tasks/players/') > 0, `${countOf(s, 'tasks/players/')} 处`);
  ok('管理端：不再有 tasks/player/（昵称路径）', countOf(s, 'tasks/player/') === 0, `${countOf(s, 'tasks/player/')} 处`);
}

// ── 客户端（client-uni → public/n/）─────────────────────────
const clientJs = entryJs(
  path.join(ROOT, 'public/n/index.html'),
  path.join(ROOT, 'public/n/assets'),
);
ok('客户端：index.html 引用的 js 存在', !!clientJs, clientJs ?? '未找到（先 uni build）');
checkFresh(
  '客户端',
  [path.join(ROOT, 'client-uni/src'), path.join(ROOT, 'client-core/src')],
  clientJs,
);
if (clientJs) {
  const s = readFileSync(clientJs, 'utf8');
  ok('客户端：含 players/resolve', countOf(s, 'players/resolve') > 0);
  ok('客户端：含 death-note/id/', countOf(s, 'death-note/id/') > 0);
  ok('客户端：含 sniping/id/', countOf(s, 'sniping/id/') > 0);
  const nickRefs =
    countOf(s, 'death-note/nickname') + countOf(s, 'sniping/nickname');
  ok('客户端：不再有 nickname/ 路径', nickRefs === 0, `${nickRefs} 处`);
}

console.log(
  failed ? `\n${failed} 项失败` : '\n全部通过（产物与「请求用 ID」一致）',
);
process.exit(failed === 0 ? 0 : 1);