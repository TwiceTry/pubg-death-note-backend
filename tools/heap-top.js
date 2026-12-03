/**
 * 统计 .heapsnapshot：按「构造名 + 类型」聚合 selfSize 与数量；可对比两份快照。
 *
 * 用法：
 *   node tools/heap-top.js heap.heapsnapshot            # 单份：Top 25
 *   node tools/heap-top.js a.heapsnapshot b.heapsnapshot # 两份：只看增长最多的
 */
const fs = require('fs');

function load(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const meta = raw.snapshot.meta;
  const fields = meta.node_fields;
  const iType = fields.indexOf('type');
  const iName = fields.indexOf('name');
  const iSize = fields.indexOf('self_size');
  const types = meta.node_types[iType];
  const strings = raw.strings;
  const nodes = raw.nodes;
  const stride = fields.length;

  const agg = new Map();
  for (let i = 0; i < nodes.length; i += stride) {
    const type = types[nodes[i + iType]];
    const name = strings[nodes[i + iName]];
    const size = nodes[i + iSize];
    const key = `${type}:${name}`;
    const cur = agg.get(key) || { size: 0, count: 0 };
    cur.size += size;
    cur.count += 1;
    agg.set(key, cur);
  }
  return { agg, total: [...agg.values()].reduce((s, v) => s + v.size, 0) };
}

const [a, b] = process.argv.slice(2);
if (!a) {
  console.log('用法: node tools/heap-top.js <snapshot> [snapshot2]');
  process.exit(1);
}

const A = load(a);
console.log(`\n${a}: 总 ${(A.total / 1048576).toFixed(0)}MB，类型 ${A.agg.size} 种`);
const topA = [...A.agg.entries()].sort((x, y) => y[1].size - x[1].size).slice(0, 25);
for (const [k, v] of topA) {
  console.log(`  ${(v.size / 1048576).toFixed(1).padStart(7)}MB  ${String(v.count).padStart(8)} 个  ${k}`);
}

if (b) {
  const B = load(b);
  console.log(`\n${b}: 总 ${(B.total / 1048576).toFixed(0)}MB`);
  const diff = [];
  for (const [k, v] of B.agg) {
    const before = A.agg.get(k) || { size: 0, count: 0 };
    const dSize = v.size - before.size;
    const dCount = v.count - before.count;
    if (dSize > 0) diff.push([k, dSize, dCount, v.size, v.count]);
  }
  diff.sort((x, y) => y[1] - x[1]);
  console.log('\n增长最多的 25 类：');
  for (const [k, dSize, dCount, size, count] of diff.slice(0, 25)) {
    console.log(
      `  +${(dSize / 1048576).toFixed(1).padStart(7)}MB  +${String(dCount).padStart(8)} 个  ` +
        `(现 ${(size / 1048576).toFixed(1)}MB / ${count} 个)  ${k}`,
    );
  }
}
