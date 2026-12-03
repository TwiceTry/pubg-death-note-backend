/**
 * 导出一份完整堆快照到文件（CDP `HeapProfiler.takeHeapSnapshot`，边收边写盘）。
 *
 * 用法：node tools/heap-snapshot.js [输出文件] [端口]
 *
 * 之后用 tools/heap-top.js 做统计（按构造名聚合 selfSize/数量）。
 */
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

const OUT = process.argv[2] || path.join(__dirname, '..', 'heap.heapsnapshot');
const PORT = Number(process.argv[3] || 9229);

const getTargets = () =>
  new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => resolve(JSON.parse(raw)));
      })
      .on('error', reject);
  });

(async () => {
  const [target] = await getTargets();
  const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 1024 * 1024 * 1024 });
  const out = fs.createWriteStream(OUT);
  let written = 0;
  let open = false;

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = Math.floor(Math.random() * 1e9);
      const onMsg = (buf) => {
        const m = JSON.parse(buf.toString());
        if (m.id !== id) return;
        ws.off('message', onMsg);
        m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
      };
      ws.on('message', onMsg);
      ws.send(JSON.stringify({ id, method, params }));
    });

  ws.on('message', (buf) => {
    const m = JSON.parse(buf.toString());
    if (m.method === 'HeapProfiler.addHeapSnapshotChunk') {
      out.write(m.params.chunk);
      written += m.params.chunk.length;
      if (!open) {
        open = true;
        console.log('开始接收快照…');
      }
    }
    if (m.method === 'HeapProfiler.reportHeapSnapshotProgress' && m.params.finished) {
      console.log(`快照完成，${(written / 1048576).toFixed(0)}MB`);
    }
  });

  await new Promise((r) => ws.on('open', r));
  await send('HeapProfiler.enable');
  await send('HeapProfiler.takeHeapSnapshot', { reportProgress: true });
  await new Promise((r) => out.end(r));
  console.log('已写入', OUT, (written / 1048576).toFixed(0) + 'MB');
  ws.close();
  process.exit(0);
})();
