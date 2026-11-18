#!/usr/bin/env node
/**
 * 校验 docs/api.md 与真实接口的字段一致性。
 *
 * 为什么需要：接口字段统一（rows → items、limit → pageSize）这类改动，
 * 代码改完前端也能跑通，但文档很容易忘同步 —— 而文档正是别人接入的依据。
 *
 * 做法：
 *   1. 从文档里提取 `GET /xxx` 后面紧跟的 json 代码块
 *   2. 把 :param 占位符替换成 SAMPLE 里的真实值
 *   3. 请求真实接口，对比「顶层字段集合」
 *
 * 只看顶层字段，不比对嵌套结构 —— 嵌套变动频繁，逐层比会产生大量噪音。
 *
 * 用法：
 *   node tools/check-api-docs.mjs                # 用默认 token
 *   node tools/check-api-docs.mjs --token=xxx
 *   ADMIN_TOKEN=xxx node tools/check-api-docs.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.API_BASE || 'http://localhost:3000/api/v1';

const argToken = process.argv.find((a) => a.startsWith('--token='));
const TOKEN = argToken ? argToken.slice(8) : process.env.ADMIN_TOKEN || '';

/** 路径里的动态段用这些值替换（挑库里真实存在的数据） */
const SAMPLE = {
  nickname: 'andySOSOS',
  victimNickname: 'SomeGuy',
  killerNickname: 'SomeGuy',
  suspect: 'account.b1a0753c8b3a464da64279e4f594379f',
  matchId: '6d279cea-0000-0000-0000-000000000000',
  date: '2026-11-18',
  taskId: 'none',
  userId: 'none',
  pubgId: 'account.00000000000000000000000000000000',
  type: 'daily_incremental',
  id: '1',
};

/** 已知的「刻意保留语义名」接口，不要求 items */
const KEEP_SEMANTIC = new Set([
  '/death-note/nickname/:nickname/matches', // days
  '/pubg/admin/logs/channels', // channels
  '/sniping/nickname/:nickname/match-badges', // badges
  '/sniping/nickname/:nickname/flagged-ids', // ids
]);

function extractSpecs(md) {
  const specs = [];
  // 只校验 GET：POST/DELETE 的响应依赖库状态（比如「已生成」会返回 400），
  // 用固定示例对比只会产生假阳性。
  const re = /`{3}\n(GET) (\/[^\n]*)\n`{3}/g;
  let m;
  while ((m = re.exec(md))) {
    const rawPath = m[2].trim();
    // json 块必须紧跟在接口行之后（400 字符内），否则会错配到下一个接口的响应示例
    const after = md.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const jm = after.match(/`{3}json\n([\s\S]*?)`{3}/);
    if (!jm) continue;
    specs.push({ method: 'GET', rawPath, json: jm[1] });
  }
  return specs;
}

function fillPath(p) {
  return p.replace(/:([a-zA-Z]+)/g, (_, k) => SAMPLE[k] ?? k);
}

function topKeys(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const inner = 'data' in obj && obj.data && typeof obj.data === 'object' ? obj.data : obj;
  if (Array.isArray(inner)) return ['[array]'];
  return Object.keys(inner).sort();
}

async function main() {
  const mdPath = path.join(process.cwd(), 'docs', 'api.md');
  if (!fs.existsSync(mdPath)) {
    console.error(`找不到 ${mdPath}`);
    process.exit(1);
  }
  const md = fs.readFileSync(mdPath, 'utf8');
  const specs = extractSpecs(md);

  console.log(`从文档提取到 ${specs.length} 个带响应示例的接口\n`);

  let checked = 0;
  let mismatch = 0;
  let unreachable = 0;

  for (const s of specs) {
    const url = BASE + fillPath(s.rawPath);
    let real;
    try {
      const res = await fetch(url, {
        method: s.method,
        headers: TOKEN ? { 'x-admin-token': TOKEN } : {},
      });
      if (res.status >= 400) {
        unreachable++;
        continue;
      }
      real = await res.json();
    } catch {
      unreachable++;
      continue;
    }

    let expectObj;
    try {
      expectObj = JSON.parse(
        s.json.replace(/\/\*[\s\S]*?\*\//g, '').replace(/,(\s*[}\]])/g, '$1'),
      );
    } catch {
      continue;
    }

    const docKeys = topKeys(expectObj);
    const realKeys = topKeys(real);
    if (!docKeys || !realKeys) continue;

    checked++;
    const isList = realKeys.includes('items');
    const keep = KEEP_SEMANTIC.has(s.rawPath);

    // 规则 1：列表接口必须有 items（除保留语义名的）
    if (isList && !docKeys.includes('items')) {
      mismatch++;
      console.log(`  ✗ ${s.rawPath}`);
      console.log(`      实际有 items，文档写的是 ${docKeys.filter((k) => k !== 'success').join(', ')}`);
      continue;
    }
    // 规则 2：分页接口必须有四个字段
    if (isList && realKeys.includes('page')) {
      const missing = ['page', 'pageSize', 'total', 'totalPages'].filter(
        (k) => !docKeys.includes(k),
      );
      if (missing.length) {
        mismatch++;
        console.log(`  ✗ ${s.rawPath}`);
        console.log(`      文档缺分页字段: ${missing.join(', ')}`);
        continue;
      }
    }
    // 规则 3：文档里出现的字段，实际应该都有（排除 known 扩展）
    const ghost = docKeys.filter((k) => k !== 'success' && !realKeys.includes(k));
    if (ghost.length && !keep) {
      mismatch++;
      console.log(`  ✗ ${s.rawPath}`);
      console.log(`      文档写了实际不存在的字段: ${ghost.join(', ')}`);
    }
  }

  console.log(`\n检查 ${checked} 个（跳过 ${unreachable} 个无法访问）`);
  console.log(mismatch ? `\n发现 ${mismatch} 处不一致` : '\n全部一致 ✓');
  process.exit(mismatch ? 1 : 0);
}

main();
