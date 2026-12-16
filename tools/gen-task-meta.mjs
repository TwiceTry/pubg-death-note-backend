#!/usr/bin/env node
/**
 * 由后端 `src/task/task.meta.ts` 生成前端任务元信息，消灭手抄副本。
 *
 * ## 为什么
 *
 * 2026-12-16 的并存审计（`docs/coexistence-audit.md` H4）发现任务 label/hint 有 4 份：
 *
 * ```
 * src/task/task.meta.ts（源）      label/hint         ← 唯一权威
 * frontend/src/api/task-types.ts   手抄 label
 * frontend/src/i18n/terms-fallback.ts  再抄一遍 label/hint
 * 视图/文案里再硬编码
 * ```
 *
 * 改一个名字要改 2~4 处，漏一处就出现「任务列表叫 A、toast 叫 B」。现在 frontend 只保留
 * 一份**生成产物** `frontend/src/i18n/task-meta.generated.ts`；改名字只改后端，然后跑：
 *
 * ```bash
 * node tools/gen-task-meta.mjs            # 重新生成
 * node tools/gen-task-meta.mjs --check    # 只检查是否漂移（CI / check-i18n-terms 用）
 * ```
 *
 * 历史类型（`reparse_*` / `sniping_rebuild`）不在这里 —— 它们已无产生者，
 * 展示兜底集中在 `frontend/src/api/task-types.ts` 的 `LEGACY_TASK_TYPE_LABELS`。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'frontend/src/i18n/task-meta.generated.ts');
const CHECK = process.argv.includes('--check');

/** Node 24 原生支持 TS type stripping；task.meta.ts 只有 type import，可直接 import */
const { TASK_META } = await import(
  path.join(ROOT, 'src/task/task.meta.ts')
);

const entries = Object.entries(TASK_META);
if (!entries.length) {
  console.error('TASK_META 为空，拒绝生成');
  process.exit(2);
}

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

const labelLines = entries
  .map(([type, meta]) => `  ${type}: '${esc(meta.label)}',`)
  .join('\n');
const hintLines = entries
  .map(([type, meta]) => `  ${type}: '${esc(meta.hint ?? '')}',`)
  .join('\n');
const termLines = entries
  .map(
    ([type, meta]) =>
      `  ${type}: { label: '${esc(meta.label)}'${
        meta.hint ? `, hint: '${esc(meta.hint)}'` : ''
      } },`,
  )
  .join('\n');

const content = `/**
 * ⚠️ 自动生成，**不要手改**。
 *
 * 源：src/task/task.meta.ts 的 TASK_META
 * 生成：node tools/gen-task-meta.mjs（--check 只校验不写）
 *
 * 为什么要有生成产物：任务 label/hint 曾经有 4 份手抄副本
 * （后端 meta / 前端 task-types / terms-fallback / 视图硬编码），
 * 改一个名字要改好几处。现在前端只读这份，后端 meta 是唯一权威。
 */
export const TASK_TYPE_LABELS: Record<string, string> = {
${labelLines}
}

/** 一句话说明（按钮 title / 任务列表提示）；没写 hint 的类型是空串 */
export const TASK_TYPE_HINTS: Record<string, string> = {
${hintLines}
}

/** 与术语表的 task 段对齐的词条结构（terms-fallback 直接用） */
export const TASK_TERMS: Record<string, { label: string; hint?: string }> = {
${termLines}
}
`;

if (CHECK) {
  let current = '';
  try {
    current = readFileSync(OUT_FILE, 'utf8');
  } catch {
    console.error(`✗ 缺少生成文件 ${path.relative(ROOT, OUT_FILE)}`);
    process.exit(1);
  }
  if (current !== content) {
    console.error(
      `✗ ${path.relative(ROOT, OUT_FILE)} 与后端 TASK_META 不一致 —— 跑 node tools/gen-task-meta.mjs`,
    );
    process.exit(1);
  }
  console.log(`✓ 任务元信息生成物与后端一致（${entries.length} 个类型）`);
  process.exit(0);
}

writeFileSync(OUT_FILE, content);
console.log(
  `生成 ${path.relative(ROOT, OUT_FILE)}：${entries.length} 个类型`,
);