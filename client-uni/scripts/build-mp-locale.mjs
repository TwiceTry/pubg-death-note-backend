/**
 * 生成「小程序过审版」语言包：`client-core/src/i18n/locales/zh-CN-mp.ts`。
 *
 * ## 为什么是生成而不是手写
 *
 * 小程序（抖音/微信）审核对**定性措辞**敏感：不能出现「跟踪 / 可疑 / 狙击 / 击杀」
 * 这类判定性或血腥表达，也不宜出现第三方游戏商标（PUBG）。这些替换规则是**运营口径**，
 * 会随审核反馈变，所以把它固化成一张对照表 + 一个可重跑的脚本：
 *
 * ```
 * client-core/i18n/文案替换对照表.csv   规则（P0 → P1 → P2 顺序敏感）
 * client-core/src/i18n/locales/zh-CN.ts 真理来源
 *            ↓ node scripts/build-mp-locale.mjs
 * client-core/src/i18n/locales/zh-CN-mp.ts
 * ```
 *
 * 规则表的「必须在 X 之后执行」靠**优先级+行号**保证：先 P0（品牌/整句），
 * 再 P1（术语），最后 P2（兜底单字替换，如 死亡→被击败）——
 * 顺序反了会把「对局记录」再替换坏，CSV 里明确写了这一点。
 *
 * ## 用法
 *
 * ```bash
 * cd client-uni && npm run i18n:mp
 * ```
 *
 * 生成的文件**不要手改**（下次重跑会覆盖）。要改措辞就改 zh-CN 或 CSV。
 */
import { buildSync } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientUni = resolve(here, '..');
const root = resolve(clientUni, '..');
const zhPath = join(root, 'client-core/src/i18n/locales/zh-CN.ts');
const outPath = join(root, 'client-core/src/i18n/locales/zh-CN-mp.ts');
const csvPath = join(root, 'client-core/i18n/文案替换对照表.csv');

/* ---------------------------- 1. 读 zh-CN ---------------------------- */

const bundled = buildSync({
  entryPoints: [zhPath],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  write: false,
  logLevel: 'warning',
}).outputFiles[0].text;

const mod = { exports: {} };
new Function('module', 'exports', bundled)(mod, mod.exports);
const zhCN = mod.exports.zhCN;

/* ---------------------------- 2. 解析 CSV ---------------------------- */

function parseCsv(text) {
  const rows = [];
  let field = '';
  let row = [];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// CSV 带 BOM，不剥掉的话表头第一列会变成 "\ufeffid"，按列名取值全部落空
const rows = parseCsv(readFileSync(csvPath, 'utf8').replace(/^\ufeff/, ''));
const header = rows.shift();
const col = (name) => header.indexOf(name);
const rules = rows
  .filter((r) => r.length >= 6 && r[col('id')])
  .map((r) => ({
    id: Number(r[col('id')]),
    priority: r[col('优先级')].trim(),
    action: r[col('动作')].trim().toUpperCase(),
    find: r[col('查找')],
    replace: r[col('替换')],
    where: r[col('涉及范围')],
    note: r[col('说明')],
  }))
  .sort((a, b) => {
    const p = (x) => (x === 'P0' ? 0 : x === 'P1' ? 1 : 2);
    return p(a.priority) - p(b.priority) || a.id - b.id;
  });

/**
 * 本仓补充规则：**在 CSV 全部规则之后**再应用一次。
 *
 * 用途只有两类：
 * 1. CSV 的 find 串是照着旧 web 实现写的，和本仓 uni-app 的措辞差一两个字，
 *    替换不到 —— 这里补上（注释里标出对应的 CSV 行号，语义一致）；
 * 2. CSV 没覆盖、但仍属定性/血腥的词（盯、可疑对象、嫌疑人、自杀、PUBG 残留）。
 *
 * 改这些规则前先确认：zh-CN 里没有 → 就不用加。
 */
const EXTRA_RULES = [
  // CSV #21 的意图：谁盯你 = 定性（先替换整句，再兜底单字）
  { find: '谁在盯着你', replace: '谁总和你遇上' },
  { find: '谁最常盯着你', replace: '谁最常和你遇上' },
  { find: '盯着你', replace: '和你遇上' },
  // CSV #37 是「击杀」，口语的「杀过几次」也要一并收掉
  { find: '互相杀过几次', replace: '互相击败过几次' },
  // CSV #19 的意图：把「最关注你」换成客观的共处时长
  { find: '最关注你的人', replace: '与你共处时间最长的人' },
  // 排序项同义：「最关注你」是定性 → 共处口径（本段在前，避免被整词规则拆掉）
  { find: '本段最关注', replace: '本段共处最多' },
  { find: '最关注你', replace: '共处最多' },
  // CSV #27 只覆盖「可疑度」，「可疑对象」在标题里
  { find: '可疑对象', replace: '同场对象' },
  // 嫌疑人 = 定性（CSV 未列）
  { find: '嫌疑人详情', replace: '同场对象详情' },
  // CSV #23：本仓文案是「超过场上任何人」，find 串对不上
  { find: '他和你共处的时间超过场上任何人', replace: '你俩共处时间为全场最高' },
  // CSV #43（MANUAL）指出的 PUBG 残留
  { find: 'PUBG 官方 API', replace: '游戏官方接口' },
  { find: 'PUBG 官方', replace: '游戏官方' },
  { find: 'PUBG ', replace: '游戏 ' },
  // 含「杀」字但 CSV 未列：自杀 → 自我淘汰
  { find: '自杀', replace: '自我淘汰' },
  // 收尾：去掉「在 游戏官方」这种替换后残留的空格（必须放最后）
  { find: '在 游戏官方', replace: '在游戏官方' },
];

/**
 * **前置规则**：在 CSV 之前跑，只为处理「品牌名整词」。
 *
 * 为什么抢在 CSV 前面：CSV 的 `死亡笔记 → 对局记录`（#6）会先把
 * `PUBG 死亡笔记` 拆成 `PUBG 对局记录`，之后怎么替换都拼不回 `对局记录簿`
 * （会和 `shell.brand` 不一致）。整词先换掉最省事。
 */
const PRE_RULES = [
  { find: 'PUBG DEATH NOTE', replace: '对局记录簿' },
  { find: 'PUBG 死亡笔记', replace: '对局记录簿' },
  { find: 'PUBG Death Note', replace: '对局记录簿' },
];

const replaceRules = rules.filter((r) => r.action === 'REPLACE');
const manual = rules.filter((r) => r.action === 'MANUAL');

/* ---------------------------- 3. 应用规则 ---------------------------- */

function applyRules(value) {
  let out = value;
  // 1) 品牌名整词  2) 对照表（P0 → P1 → P2）  3) 本仓补充规则
  for (const r of PRE_RULES) out = out.split(r.find).join(r.replace);
  for (const r of replaceRules) out = out.split(r.find).join(r.replace);
  for (const r of EXTRA_RULES) out = out.split(r.find).join(r.replace);
  return out;
}

const mp = {};
const changedKeys = [];
for (const [key, value] of Object.entries(zhCN)) {
  const next = applyRules(value);
  mp[key] = next;
  if (next !== value) changedKeys.push({ key, before: value, after: next });
}

/* ---------------------------- 4. 写文件 ---------------------------- */

const header2 = `/**
 * 简体中文（小程序过审版）—— **自动生成，不要手改**。
 *
 * 由 \`client-uni/scripts/build-mp-locale.mjs\` 按
 * \`client-core/i18n/文案替换对照表.csv\` 从 zh-CN 生成（npm run i18n:mp）。
 * 改措辞请改 zh-CN 或 CSV，然后重跑脚本。
 *
 * 这一版的口径：
 * - 去第三方商标（PUBG → 对局记录簿）、去「死亡笔记」→「对局记录」
 * - 去定性词（可疑 → 同场频次；跟踪/盯 → 共处、同场）
 * - 弱化血腥表达（击杀 → 击败、死亡 → 被击败、反杀 → 被对方击败）
 * - 保留事实性术语（爆头）
 */
import type { MessageKey } from './zh-CN';

export const zhCNMp: Record<MessageKey, string> = {
`;

const body = Object.entries(mp)
  .map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`)
  .join('\n');

writeFileSync(outPath, `${header2}${body}\n};\n`, 'utf8');

/* ---------------------------- 5. 报告 ---------------------------- */

console.log(`✔ 生成 ${outPath}`);
console.log(`  规则：${replaceRules.length} 条 REPLACE（+ ${EXTRA_RULES.length} 条本地补充）`);
console.log(`  改动：${changedKeys.length} / ${Object.keys(mp).length} 个键`);
for (const c of changedKeys.slice(0, 200)) {
  console.log(`   · ${c.key}\n     ${c.before}\n     → ${c.after}`);
}
if (manual.length) {
  console.log('\n⚠ 需要人工处理的规则（脚本无法自动判定）：');
  for (const m of manual) {
    console.log(`   [#${m.id}] ${m.find || m.replace} —— ${m.where}：${m.note}`);
  }
}
