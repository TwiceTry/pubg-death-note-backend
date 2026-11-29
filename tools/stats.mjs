#!/usr/bin/env node
/**
 * 代码规模统计。
 *
 * ## 为什么要有这个
 *
 * `docs/architecture.md` 原来手抄着「24,248 行 / 96 个文件」——
 * 加了两个插件、几轮契约改动之后就变成 27,829 / 103，**文档立刻过时**。
 *
 * 这类「会随每次提交变化」的数据不该写进文档：
 *
 * ```
 * 该写进文档   分层的理由、依赖方向、为什么这样拆
 * 不该写      行数、文件数、具体类名
 * ```
 *
 * 需要用数字时跑这个，**别手抄**。
 *
 * ```bash
 * npm run stats          # 全部
 * npm run stats -- src   # 只看后端
 * ```
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const EXTS = new Set(['.ts', '.vue']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'coverage']);

const TARGETS = [
  { label: '后端 src', dir: 'src' },
  { label: '前端 src', dir: 'frontend/src' },
];

/** 递归收集某目录下的文件和行数（按一级子目录分组） */
function scan(dir) {
  const groups = new Map(); // 一级子目录（或 '(根)') → { files, lines }
  const add = (key, lines) => {
    const g = groups.get(key) ?? { files: 0, lines: 0 };
    g.files += 1;
    g.lines += lines;
    groups.set(key, g);
  };

  const walk = (abs, key) => {
    for (const ent of readdirSync(abs, { withFileTypes: true })) {
      if (ent.name.startsWith('.') || SKIP_DIRS.has(ent.name)) continue;
      const p = join(abs, ent.name);
      if (ent.isDirectory()) {
        // 只认第一层的目录名作为分组
        walk(p, key ?? ent.name);
      } else {
        const ext = ent.name.slice(ent.name.lastIndexOf('.'));
        if (!EXTS.has(ext)) continue;
        const lines = readFileSync(p, 'utf8').split('\n').length;
        add(key ?? '(根)', lines);
      }
    }
  };

  if (statSync(dir).isDirectory()) walk(join(ROOT, dir), null);
  return groups;
}

const only = process.argv[2];

for (const t of TARGETS) {
  if (only && !t.dir.includes(only)) continue;

  let groups;
  try {
    groups = scan(t.dir);
  } catch {
    continue; // 目录不存在就跳过
  }

  const rows = [...groups.entries()].sort((a, b) => b[1].lines - a[1].lines);
  const total = rows.reduce(
    (acc, [, g]) => ({ files: acc.files + g.files, lines: acc.lines + g.lines }),
    { files: 0, lines: 0 },
  );

  console.log(`\n══ ${t.label}（${total.files} 文件 / ${total.lines} 行）\n`);
  const w = Math.max(...rows.map(([k]) => k.length), 6);
  for (const [name, g] of rows) {
    const pct = ((g.lines / total.lines) * 100).toFixed(1);
    console.log(
      `  ${name.padEnd(w)}  ${String(g.files).padStart(4)} 文件  ${String(g.lines).padStart(6)} 行  ${pct.padStart(5)}%`,
    );
  }
}

// 插件单独列（它们是 src 下的二级目录，上面被归到 analysis 里了）
try {
  const pluginsDir = join(ROOT, 'src/analysis/plugins');
  const plugins = readdirSync(pluginsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const g = scan(relative(ROOT, join(pluginsDir, e.name)));
      const t = [...g.values()].reduce(
        (a, x) => ({ files: a.files + x.files, lines: a.lines + x.lines }),
        { files: 0, lines: 0 },
      );
      return [e.name, t];
    });

  if (plugins.length) {
    console.log('\n══ 插件（src/analysis/plugins/）\n');
    for (const [name, t] of plugins) {
      console.log(
        `  ${name.padEnd(12)}  ${String(t.files).padStart(3)} 文件  ${String(t.lines).padStart(6)} 行`,
      );
    }
  }
} catch {
  /* 没有 plugins 目录就算了 */
}

console.log('');
