/**
 * 每 30 秒强制一次 full GC，记录「存活堆」与解析进度，算真实斜率。
 *
 * 用法：node tools/heap-live.js [秒数] [端口] [taskId]
 */
const WebSocket = require('ws');
const http = require('http');
const D = require('better-sqlite3');
const path = require('path');

const SECONDS = Number(process.argv[2] || 600);
const PORT = Number(process.argv[3] || 9229);
const db = new D(path.join(__dirname, '..', 'prisma/dev.db'), { readonly: true });

function getTargets() {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      })
      .on('error', reject);
  });
}

/** 进度：优先用任务自己的 task_items（不依赖 sniping 是否真的产出证据） */
const TASK_ID = process.argv[4];
const analyzed = () =>
  TASK_ID
    ? db
        .prepare("select count(*) c from task_items where task_id=? and status in ('done','failed')")
        .get(TASK_ID).c
    : db.prepare('select count(*) c from sniper_ingested').get().c;

(async () => {
  const [target] = await getTargets();
  const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 256 * 1024 * 1024 });
  let id = 0;
  const pending = new Map();
  ws.on('message', (b) => {
    const m = JSON.parse(b.toString());
    const p = pending.get(m.id);
    if (p) {
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await new Promise((r) => ws.on('open', r));

  const t0 = Date.now();
  const rows = [];
  while ((Date.now() - t0) / 1000 < SECONDS) {
    await send('HeapProfiler.collectGarbage');
    const { usedSize } = await send('Runtime.getHeapUsage');
    const n = analyzed();
    rows.push({ n, mb: usedSize / 1048576 });
    console.log(
      `存活堆 ${(usedSize / 1048576).toFixed(0).padStart(5)}MB | 已入库 ${String(n).padStart(5)} 场`,
    );
    await new Promise((r) => setTimeout(r, 30000));
  }
  if (rows.length > 1) {
    const a = rows[0];
    const b = rows[rows.length - 1];
    const dN = b.n - a.n;
    const dMb = b.mb - a.mb;
    console.log(
      `\n斜率：${dN ? ((dMb * 1024) / dN).toFixed(0) : '?'} KB/场 （${a.mb.toFixed(0)}MB → ${b.mb.toFixed(0)}MB，${dN} 场）`,
    );
  }
  ws.close();
  process.exit(0);
})();
