#!/usr/bin/env node
/**
 * 删掉 node_modules 里「运行期根本到不了」的包。
 *
 * 为什么需要它（而不是 `npm prune --omit=dev`）：
 *
 *   @prisma/client 对 prisma CLI 声明了 optional peerDependencies
 *   （`peerDependencies: { prisma: "*" }` + `peerDependenciesMeta.optional`），
 *   而 prisma 又在 devDependencies 里。npm 计算 lockfile 的 `dev` 标记时，
 *   把「从生产包经 peer 边可达」也算成生产可达 ⇒ package-lock.json 里
 *   `node_modules/prisma` 是 `dev: false` ⇒ prune 一律保留。
 *   `npm ci --omit=peer` 也拦不住（lock 里已是非 dev，ci 按 lock 装）。
 *
 *   实测被拖进来的有 119 个包 / 约 220~243MB（2026-12 去重 better-sqlite3@12
 *   后复测；早期约 131 个包 / 279MB）：@prisma/studio-core、prisma CLI、effect、
 *   @prisma/engines、@electric-sql/pglite、typescript、@prisma/dev、react-dom、
 *   elkjs…… 全是 `prisma studio` / `prisma dev` 才用得上的东西。
 *
 * 做法：从 package-lock.json 出发，只沿 `dependencies` + `optionalDependencies`
 * 边走（**不走 peer**），得到「运行期可达」的集合，其余目录删掉。
 * 依赖图变了，结果自动跟着变，不需要维护一份手写清单。
 *
 * 用法：
 *   node tools/prune-prod-deps.mjs            # 只报告，不动文件
 *   node tools/prune-prod-deps.mjs --apply    # 真删（Dockerfile 的 prod-deps 层用这个）
 *
 * 注意：在开发机上 `--apply` 会把 devDependencies 删掉，跑完得 `npm ci` 重装。
 */
import {
  accessSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const apply = process.argv.includes('--apply');
const ROOT = process.cwd();

const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const packages = lock.packages ?? {};

/** 从 from（lock 里的包路径）为 name 做 node 风格的向上查找 */
function resolveDep(from, name) {
  let dir = from;
  for (;;) {
    const candidate = (dir ? `${dir}/` : '') + `node_modules/${name}`;
    if (packages[candidate]) return candidate;
    if (!dir) return null;
    const i = dir.lastIndexOf('/node_modules/');
    dir = i < 0 ? '' : dir.slice(0, i);
  }
}

// ---- 1. 运行期可达集合 -------------------------------------------------
const roots = Object.keys(pkg.dependencies ?? {}).map((n) => `node_modules/${n}`);
const keep = new Set();
const queue = [...roots];
while (queue.length > 0) {
  const path = queue.pop();
  if (!path || keep.has(path) || !packages[path]) continue;
  keep.add(path);
  const entry = packages[path];
  const edges = [
    ...Object.keys(entry.dependencies ?? {}),
    ...Object.keys(entry.optionalDependencies ?? {}),
  ];
  for (const name of edges) {
    const dep = resolveDep(path, name);
    if (dep && !keep.has(dep)) queue.push(dep);
  }
}

// ---- 2. 删掉到不了的 ---------------------------------------------------
const removed = [];
for (const key of Object.keys(packages)) {
  if (!key || keep.has(key)) continue;
  const abs = join(ROOT, key);
  if (!existsSync(abs)) continue;
  removed.push({ key, bytes: du(abs) ?? 0 });
  if (apply) rmSync(abs, { recursive: true, force: true });
}

// 删完后可能出现空壳目录（例如 a/node_modules 里的东西全删了）
if (apply) {
  for (const key of Object.keys(packages)) {
    const dir = join(ROOT, key, 'node_modules');
    if (existsSync(dir) && readdirSync(dir).length === 0) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // .bin 里指向已删包的悬空软链
  const binDir = join(ROOT, 'node_modules/.bin');
  if (existsSync(binDir)) {
    for (const name of readdirSync(binDir)) {
      const link = join(binDir, name);
      try {
        if (!lstatSync(link).isSymbolicLink()) continue;
        accessSync(resolve(binDir, readlinkSync(link)));
      } catch {
        unlinkSync(link);
      }
    }
  }
}

// ---- 3. 报告 -----------------------------------------------------------
function du(path) {
  let size = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const abs = join(path, entry.name);
    if (entry.isDirectory()) size += du(abs);
    else if (entry.isFile()) size += lstatSync(abs).size;
  }
  return size;
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const total = removed.reduce((sum, r) => sum + r.bytes, 0);
const top = removed.sort((a, b) => b.bytes - a.bytes).slice(0, 10);

console.log(`运行期可达包: ${keep.size}`);
console.log(`${apply ? '已删除' : '可删除'}包: ${removed.length}（${mb(total)}）`);
for (const { key, bytes } of top) {
  console.log(`  ${mb(bytes).padStart(9)}  ${key.replace('node_modules/', '')}`);
}
const nodeModules = join(ROOT, 'node_modules');
if (existsSync(nodeModules)) console.log(`node_modules 现在: ${mb(du(nodeModules))}`);
if (!apply) console.log('\n（dry-run；加 --apply 才真删）');
