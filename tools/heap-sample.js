/**
 * 用 Chrome DevTools Protocol 的「采样堆剖析」找存活对象是谁分配的。
 *
 * 与 heap snapshot 的区别：snapshot 是 1~2GB 的完整转储（解析它还要几 GB 内存），
 * 采样剖析只记录「分配点 → 存活字节」，几 MB 就够，且直接给出调用栈。
 *
 * 用法：node tools/heap-sample.js [采样秒数] [端口]
 */
const WebSocket = require('ws');
const http = require('http');

const SECONDS = Number(process.argv[2] || 180);
const PORT = Number(process.argv[3] || 9229);

function getTargets() {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

(async () => {
  const targets = await getTargets();
  const url = targets[0]?.webSocketDebuggerUrl;
  if (!url) throw new Error('找不到 inspector target');
  const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });

  let id = 0;
  const pending = new Map();
  ws.on('message', (buf) => {
    const msg = JSON.parse(buf.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

  await new Promise((r) => ws.on('open', r));
  console.log(`已连接 ${url.slice(0, 48)}… 采样 ${SECONDS}s`);

  await send('HeapProfiler.enable');
  await send('HeapProfiler.startSampling', {
    samplingInterval: 32768,
    includeObjectsCollectedByMajorGC: false,
    includeObjectsCollectedByMinorGC: false,
  });

  const t0 = Date.now();
  let lastHeap = 0;
  const timer = setInterval(async () => {
    try {
      const m = await send('Runtime.getHeapUsage');
      lastHeap = m.usedSize;
    } catch {}
  }, 10000);

  await new Promise((r) => setTimeout(r, SECONDS * 1000));
  clearInterval(timer);

  // 关键：停止采样前先强制一次 full GC —— 采样默认不记录「已被回收的对象」，
  // 这样拿到的就是**存活集**的构成，而不是「这段时间分配过什么」。
  await send('HeapProfiler.collectGarbage');
  const afterGc = await send('Runtime.getHeapUsage');
  console.log('强制 GC 后 heap used ≈', Math.round(afterGc.usedSize / 1048576), 'MB');

  const { profile } = await send('HeapProfiler.stopSampling');
  console.log('采样结束，heap used ≈', Math.round(lastHeap / 1048576), 'MB');

  // 汇总：按「函数名 @ 文件:行」聚合 selfSize
  const agg = new Map();
  const walk = (node, stack) => {
    const cf = node.callFrame || {};
    const key = `${cf.functionName || '(anonymous)'} @ ${(cf.url || '').split('/').slice(-2).join('/')}:${cf.lineNumber + 1}`;
    const frames = [...stack, key];
    if (node.selfSize > 0) {
      const at = frames[frames.length - 1];
      const prev = agg.get(at) || { self: 0, count: 0 };
      prev.self += node.selfSize;
      prev.count += 1;
      agg.set(at, prev);
    }
    for (const c of node.children || []) walk(c, frames);
  };
  walk(profile.head, []);

  const rows = [...agg.entries()].sort((a, b) => b[1].self - a[1].self).slice(0, 20);
  let total = 0;
  for (const [, v] of agg) total += v.self;
  console.log(`\n存活对象总采样量: ${(total / 1048576).toFixed(1)}MB\n`);
  console.log('占用最大的 20 个分配点：');
  for (const [k, v] of rows) {
    console.log(`  ${(v.self / 1048576).toFixed(1).padStart(7)}MB  ${String(v.count).padStart(6)} 处  ${k}`);
  }
  ws.close();
  process.exit(0);
})();
