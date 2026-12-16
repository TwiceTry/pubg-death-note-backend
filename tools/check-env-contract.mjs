#!/usr/bin/env node
/**
 * 环境变量契约检查：`env.validation.ts`（Joi schema）/ `.env.example` / 代码裸读
 * 三者的键集合必须互相覆盖。
 *
 * 退出码非 0 即失败。检查三件事：
 *
 *   1. 代码里 `process.env.X` 裸读的键，必须在 Joi schema 或 `.env.example` 里出现
 *      （否则「改了没反应」——历史上删过 7 个假变量，也补过一批漏声明的）
 *   2. `.env.example` 里的键，必须在 Joi schema 里出现（模板不该有孤儿）
 *   3. Joi schema 的**默认值**与代码里的兜底值不一致时告警（Joi 会回写 process.env，
 *      两边不一致等于偷偷改行为）—— 只检查显式列在 `DEFAULT_CHECKS` 里的几项，
 *      自动比对会误报
 *
 * 用法：
 *
 * ```bash
 * bun tools/check-env-contract.mjs           # 或 node
 * bun tools/check-env-contract.mjs --strict  # 把「只在模板里」也算失败
 * ```
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STRICT = process.argv.includes('--strict');

/**
 * 工具专用变量：不进后端 schema（后端不读），但要写在 `.env.example` 或工具 README。
 * 这里列白名单，避免把「工具自己的变量」误判成漏声明。
 */
const TOOL_ONLY = new Set([
  'ADMIN_TOKEN',
  'PROBE_TOKEN',
  'BASE_URL',
  'API_BASE',
  'AUTO_BASELINE',
  'KEEP_TMP',
  'MIGRATE_DEBUG',
]);

/** 运行时/构建注入，不该出现在 .env.example（由 Dockerfile / compose / CI 给） */
const RUNTIME_INJECTED = new Set([
  'NODE_ENV',
  'PORT',
  'TZ',
  'MALLOC_ARENA_MAX',
  'MMAP_THRESHOLD',
  'TRIM_THRESHOLD',
  'PUPPETEER_SKIP_DOWNLOAD',
  'NODE_OPTIONS',
  'NODE_HEAP_MB',
  'NODE_EXPOSE_GC',
  'HOME',
  'PATH',
  'PWD',
  'CI',
]);

/** Joi 默认值 vs 代码兜底，必须一致（Joi 会回写 process.env） */
const DEFAULT_CHECKS = [
  { key: 'PORT', schemaDefault: '3000', codeFile: 'src/main.ts', pattern: /process\.env\.PORT\s*\?\?\s*3000/ },
  { key: 'PRISMA_QUERY_PLAN_CACHE_MAX_SIZE', schemaDefault: '200', codeFile: 'src/prisma/prisma.service.ts', pattern: /return 200/ },
  { key: 'TELEMETRY_WORKERS', schemaDefault: '0', codeFile: 'src/telemetry/worker-pool.service.ts', pattern: /TELEMETRY_WORKERS/ },
];

const fail = [];
const warn = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|mjs|js)$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

// ── 1. Joi schema 的键 ─────────────────────────────────────────────
const schemaSrc = readFileSync(path.join(ROOT, 'src/config/env.validation.ts'), 'utf-8');
const schemaKeys = new Set(
  [...schemaSrc.matchAll(/^\s{2}([A-Z][A-Z0-9_]*)\s*:/gm)].map((m) => m[1]),
);

// ── 2. .env.example 的键 ──────────────────────────────────────────
const envExample = readFileSync(path.join(ROOT, '.env.example'), 'utf-8');
const exampleKeys = new Set(
  envExample
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split('=')[0].trim())
    .filter((k) => /^[A-Z][A-Z0-9_]*$/.test(k)),
);

// ── 3. 代码裸读的键 ───────────────────────────────────────────────
const codeKeys = new Map(); // key -> Set(file)
for (const file of walk(path.join(ROOT, 'src'))) {
  const src = readFileSync(file, 'utf-8');
  for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
    if (!codeKeys.has(m[1])) codeKeys.set(m[1], new Set());
    codeKeys.get(m[1]).add(path.relative(ROOT, file));
  }
}

// ── 检查 A：代码读的键必须在 schema 或模板里 ──────────────────────
for (const [key, files] of codeKeys) {
  if (TOOL_ONLY.has(key) || RUNTIME_INJECTED.has(key)) continue;
  if (schemaKeys.has(key) || exampleKeys.has(key)) continue;
  fail.push(
    `代码裸读 \`${key}\`，但既不在 env.validation.ts 也不在 .env.example（${[...files].slice(0, 2).join(', ')}）`,
  );
}

// ── 检查 B：模板里的键必须在 schema 里 ────────────────────────────
for (const key of exampleKeys) {
  if (schemaKeys.has(key) || RUNTIME_INJECTED.has(key) || TOOL_ONLY.has(key)) continue;
  (STRICT ? fail : warn).push(
    `.env.example 有 \`${key}\`，但 env.validation.ts 没有声明（allowUnknown 会放行，等于没人校验）`,
  );
}

// ── 检查 C：默认值一致性 ──────────────────────────────────────────
for (const c of DEFAULT_CHECKS) {
  const inSchema = new RegExp(
    `\\b${c.key}\\s*:[\\s\\S]{0,200}?\\.default\\(\\s*'?${c.schemaDefault}'?\\s*\\)`,
  ).test(schemaSrc);
  if (!inSchema) {
    fail.push(`${c.key} 的 Joi 默认值不是 ${c.schemaDefault}（Joi 会回写 process.env，必须与代码兜底一致）`);
  }
  let codeSrc = '';
  try {
    codeSrc = readFileSync(path.join(ROOT, c.codeFile), 'utf-8');
  } catch {
    warn.push(`${c.codeFile} 不存在，跳过 ${c.key} 的代码兜底检查`);
    continue;
  }
  if (!c.pattern.test(codeSrc)) {
    warn.push(`${c.key}：${c.codeFile} 里没找到预期的兜底写法，请人工确认默认值仍为 ${c.schemaDefault}`);
  }
}

// ── 输出 ─────────────────────────────────────────────────────────
console.log(
  `schema ${schemaKeys.size} 个键 / .env.example ${exampleKeys.size} 个键 / 代码裸读 ${codeKeys.size} 个键`,
);

for (const w of warn) console.log(`⚠️  ${w}`);
for (const f of fail) console.log(`✗ ${f}`);

if (fail.length) {
  console.log(`\n失败：${fail.length} 项`);
  process.exit(1);
}
console.log(`\n✓ 环境变量契约通过（告警 ${warn.length} 项）`);
