/**
 * 术语表对账：后端（定义方）与前端兜底（`i18n/terms-fallback.ts`）必须键一致。
 *
 * ```bash
 * node tools/check-i18n-terms.mjs
 * ```
 *
 * 为什么需要它：术语一旦放后端，前端就有一份**兜底**（接口挂了要用）。两份定义必然
 * 有漂移风险 —— 这次抓到的漂移就是「同一个任务三个名字」，其中一个还是已废弃的类型。
 * 脚本把这件事变成可验证的：
 *
 *   1. 后端多出来的键 → 前端兜底缺（首屏/离线时会显示英文 key）
 *   2. 前端兜底多出来的键 → 后端已删（兜底是幽灵）
 *   3. 视图里**硬编码**任务名/档位名 → 以后改名必漏（我们刚吃过的亏）
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE = 'http://localhost:3000/api/v1/pubg';
const token = readFileSync(path.join(ROOT, '.admin-token'), 'utf8').trim();

let failed = 0;
const bad = (msg) => {
  console.log(`✗ ${msg}`);
  failed++;
};

// ---------- 1. 从后端拿 ----------
let remote;
try {
  const res = await fetch(`${BASE}/i18n/terms`, {
    headers: { 'x-admin-token': token },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  remote = (await res.json()).data;
} catch (e) {
  console.log(`! 后端没起来（${e.message}），只做静态检查`);
}

// ---------- 2. 解析前端兜底 ----------
const fallbackSrc = readFileSync(
  path.join(ROOT, 'frontend/src/i18n/terms-fallback.ts'),
  'utf8',
);
/** 粗解析：`task: {` … `},` 之间每个 `    key: {` 就是一条 */
function sectionKeys(src, section) {
  const start = src.indexOf(`  ${section}: {`);
  if (start < 0) return null;
  let depth = 0;
  let i = src.indexOf('{', start);
  const from = i;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  const body = src.slice(from, i);
  return [...body.matchAll(/^ {4}([\w.-]+):\s*\{/gm)].map((m) => m[1]);
}

const local = {};
// task 段是 `task: TASK_TERMS`（生成物），没有可粗解析的字面量 —— 下面单独处理
for (const section of ['stage', 'status', 'level']) {
  local[section] = sectionKeys(fallbackSrc, section) ?? [];
  if (!local[section].length) bad(`前端兜底里没解析出 ${section} 段`);
}

// ---------- 2b. 任务段现在由后端生成，改从生成文件取键 ----------
// `terms-fallback.ts` 里写的是 `task: TASK_TERMS`（不手抄），所以上面的粗解析
// 对 task 段是空的。真正的键在 `task-meta.generated.ts`。
const generatedPath = path.join(
  ROOT,
  'frontend/src/i18n/task-meta.generated.ts',
);
try {
  const genSrc = readFileSync(generatedPath, 'utf8');
  const m = genSrc.match(
    /export const TASK_TYPE_LABELS: Record<string, string> = \{([\s\S]*?)\n\}/,
  );
  const keys = m
    ? [...m[1].matchAll(/^ {2}([\w.-]+):/gm)].map((x) => x[1])
    : [];
  if (!keys.length) {
    bad('任务元信息生成文件里没解析出 TASK_TYPE_LABELS');
  } else {
    local.task = keys;
    console.log(`✓ task 段来自生成文件（${keys.length} 个类型）`);
  }
} catch {
  bad('缺少 frontend/src/i18n/task-meta.generated.ts —— 跑 node tools/gen-task-meta.mjs');
}

// 生成物必须与后端 TASK_META 一致（否则改了后端忘了重新生成）
try {
  execFileSync(process.execPath, [path.join(ROOT, 'tools/gen-task-meta.mjs'), '--check'], {
    stdio: 'pipe',
  });
  console.log('✓ 任务元信息生成物与后端 TASK_META 一致');
} catch (e) {
  bad(
    `任务元信息生成物过期 → 跑 node tools/gen-task-meta.mjs\n${
      String(e.stdout ?? '').trim() || String(e.stderr ?? '').trim()
    }`,
  );
}

if (remote) {
  for (const section of ['task', 'stage', 'status', 'level']) {
    const remoteKeys = Object.keys(remote.terms?.[section] ?? {}).sort();
    const localKeys = [...local[section]].sort();
    const missing = remoteKeys.filter((k) => !localKeys.includes(k));
    const extra = localKeys.filter((k) => !remoteKeys.includes(k));
    if (missing.length) bad(`${section}：后端有、前端兜底缺 → ${missing.join(', ')}`);
    if (extra.length) bad(`${section}：前端兜底有、后端已无 → ${extra.join(', ')}`);
    if (!missing.length && !extra.length) {
      console.log(`✓ ${section}：${remoteKeys.length} 个键一致`);
    }
  }
  console.log(`  后端术语版本 ${remote.version}`);
}

// ---------- 3. 视图里不该硬编码术语 ----------
const LABELS = new Set(
  [
    ...(remote
      ? Object.values(remote.terms.task ?? {}).map((t) => t.label)
      : []),
    '高度可疑',
    '中度可疑',
    '轻度可疑',
    '击杀事件',
    '狙击分析',
    '玩家名册',
  ].filter(Boolean),
);

const ALLOW_DIRS = ['frontend/src/i18n', 'frontend/src/api/task-types.ts', 'frontend/src/stores/terms.ts'];
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(vue|ts)$/.test(f)) out.push(p);
  }
  return out;
}

const hits = [];
for (const file of walk(path.join(ROOT, 'frontend/src'))) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (ALLOW_DIRS.some((d) => rel.startsWith(d))) continue;
  const src = readFileSync(file, 'utf8');
  /**
   * 只匹配**整串就是术语**的字面量（`'狙击分析'`），不匹配包含它的话
   * （`'增量更新完成'`）与注释里的说明 —— 后者是历史消息的兼容映射，误报会让清单失真。
   */
  const lines = src.split('\n');
  for (const label of LABELS) {
    const re = new RegExp(`['"\`]${label}['"\`]`);
    if (
      lines.some((line) => {
        const trimmed = line.trim();
        if (
          trimmed.startsWith('*') ||
          trimmed.startsWith('//') ||
          trimmed.startsWith('/*')
        ) {
          return false;
        }
        return re.test(line);
      })
    ) {
      hits.push(`${rel} → ${label}`);
    }
  }
}
/**
 * 硬编码命中默认只是**警告**（迁移进行中，先把存量列出来当下期清单）；
 * `--strict` 时才失败 —— 全量迁移完成后 CI 就该用 strict。
 */
if (hits.length) {
  const strict = process.argv.includes('--strict');
  const head = `视图里还有 ${hits.length} 处硬编码术语（迁移清单）：`;
  if (strict) bad(`${head}\n   ${hits.slice(0, 12).join('\n   ')}`);
  else console.log(`! ${head}\n   ${hits.slice(0, 8).join('\n   ')}${hits.length > 8 ? '\n   …' : ''}`);
} else {
  console.log('✓ 视图里没有硬编码的任务名/档位名/环节名');
}

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);
