#!/usr/bin/env node
/**
 * 删掉 node_modules 里「运行期根本到不了」的包。
 *
 * ## 为什么需要它（而不是 `npm prune --omit=dev` / `bun install --production`）
 *
 * `@prisma/client` 对 prisma CLI 声明了 optional peerDependencies
 * （`peerDependencies: { prisma: "*" }` + `peerDependenciesMeta.optional`），
 * 而 prisma 在 devDependencies 里。npm 计算 lockfile 的 dev 标记时，把
 * 「从生产包经 peer 边可达」也算成生产可达 ⇒ `node_modules/prisma` 被判成非 dev
 * ⇒ `npm ci --omit=dev` / prune 都会保留它。Bun 的 `--production` 同理（peer 边）。
 *
 * 实测多带 119 个包 / 约 220~243MB：@prisma/studio-core、prisma CLI、effect、
 * @prisma/engines、@electric-sql/pglite、typescript、@prisma/dev、react-dom、elkjs……
 * 全是 `prisma studio` / `prisma dev` 才用得上的。
 *
 * ## 做法：直接遍历**已安装的目录树**，不看锁文件
 *
 * ```
 * 根 package.json 的 dependencies（不含 dev）
 *   → 沿 dependencies + optionalDependencies 边（**不走 peer**）在 node_modules 里解析
 *   → 得到「运行期可达」的真实路径集合
 *   → 其余目录删掉
 * ```
 *
 * 2026-12-16 从「解析 package-lock.json」改成目录遍历：
 * 后端包管理器已切到 Bun（`bun.lock`），若继续绑死 npm lock，
 * 换包管理器就会静默失效。目录遍历对 npm / bun / pnpm 的 hoisting 都成立，
 * 也不依赖 lock 格式。
 *
 * 用法：
 *   node tools/prune-prod-deps.mjs            # 只报告，不动文件
 *   node tools/prune-prod-deps.mjs --apply    # 真删（Dockerfile 的 prod-deps 层用这个）
 *
 * 注意：在开发机上 `--apply` 会把 devDependencies 删掉，跑完得重新 `bun install`。
 */
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const apply = process.argv.includes('--apply');
const ROOT = process.cwd();
const NODE_MODULES = join(ROOT, 'node_modules');

if (!existsSync(NODE_MODULES)) {
  console.error(`找不到 ${NODE_MODULES} —— 先在项目根安装依赖`);
  process.exit(2);
}

const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/** 读某个包目录的 package.json（读不到就当空包） */
function readPkg(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 按 Node 的解析规则，从 `fromDir` 向上找 `node_modules/<name>`。
 *
 * 从 `/app/node_modules/a` 找 `b` 时依次看：
 * `/app/node_modules/a/node_modules/b` → `/app/node_modules/node_modules/b`
 * → `/app/node_modules/b`。
 */
function resolveFrom(fromDir, name) {
  let dir = resolve(fromDir);
  const stop = resolve(ROOT);
  for (;;) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === stop) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// ---- 1. 运行期可达集合（真实路径，兼容 symlink） ------------------------
const keep = new Set();
const queue = Object.keys(rootPkg.dependencies ?? {})
  .map((name) => resolveFrom(ROOT, name))
  .filter(Boolean);

while (queue.length > 0) {
  const dir = queue.pop();
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    continue; // 并发被删/断链：跳过即可
  }
  if (keep.has(real)) continue;
  keep.add(real);

  const pkg = readPkg(dir);
  const edges = [
    ...Object.keys(pkg?.dependencies ?? {}),
    ...Object.keys(pkg?.optionalDependencies ?? {}),
  ];
  for (const name of edges) {
    const dep = resolveFrom(dir, name);
    if (!dep) continue;
    try {
      if (!keep.has(realpathSync(dep))) queue.push(dep);
    } catch {
      /* 断链：忽略 */
    }
  }
}

/**
 * 列出所有「包目录」。
 *
 * - 跳过点开头目录：`.bin`（软链）、`.cache`、`.prisma`（生成的 client，必须留）
 * - `@scope/name` 展开一层
 * - 递归进每个包的 `node_modules`（版本冲突时会有嵌套副本）
 */
function listPackageDirs(nmDir, out = []) {
  let entries;
  try {
    entries = readdirSync(nmDir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

    if (entry.name.startsWith('@')) {
      const scopeDir = join(nmDir, entry.name);
      for (const sub of readdirSync(scopeDir)) {
        const pkgDir = join(scopeDir, sub);
        if (!existsSync(join(pkgDir, 'package.json'))) continue;
        out.push(pkgDir);
        listPackageDirs(join(pkgDir, 'node_modules'), out);
      }
      continue;
    }

    const pkgDir = join(nmDir, entry.name);
    if (!existsSync(join(pkgDir, 'package.json'))) continue;
    out.push(pkgDir);
    listPackageDirs(join(pkgDir, 'node_modules'), out);
  }
  return out;
}

function dirBytes(dir) {
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += dirBytes(p);
      else total += statSync(p).size;
    } catch {
      /* 忽略断链/权限 */
    }
  }
  return total;
}

// ---- 2. 删除不可达的包 -------------------------------------------------
// 先按深度倒序：先删深层嵌套，再删顶层，避免「删了父目录、子路径已不存在」
const all = listPackageDirs(NODE_MODULES).sort(
  (a, b) => b.split(/[\\/]/).length - a.split(/[\\/]/).length,
);

const removed = [];
let removedBytes = 0;
for (const dir of all) {
  let real;
  try {
    real = realpathSync(dir);
  } catch {
    continue; // 已被父级删除
  }
  if (keep.has(real)) continue;
  const bytes = dirBytes(dir);
  if (apply) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      console.warn(`跳过无法删除的 ${dir}：${e?.message ?? e}`);
      continue;
    }
  }
  removed.push({ dir, bytes });
  removedBytes += bytes;
}

const mb = (n) => (n / 1024 / 1024).toFixed(1);

// ---- 3. 报告 -----------------------------------------------------------
removed.sort((a, b) => b.bytes - a.bytes);
const top = removed.slice(0, 15);

console.log(
  `运行期可达：${keep.size} 个包；可删除：${removed.length} 个（${mb(removedBytes)} MB）\n`,
);
for (const r of top) {
  const name = r.dir.slice(NODE_MODULES.length + 1);
  console.log(`  ${mb(r.bytes).padStart(5)} MB  ${name}`);
}
if (removed.length > top.length) {
  console.log(`  … 其余 ${removed.length - top.length} 个`);
}

const before = dirBytes(NODE_MODULES);
console.log(`\nnode_modules 现在: ${mb(before)} MB`);

if (!apply) {
  console.log('\n（dry-run；加 --apply 才真删）');
} else {
  console.log(`\n已删除 ${removed.length} 个包，释放 ${mb(removedBytes)} MB`);
}