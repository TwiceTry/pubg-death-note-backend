/**
 * 遥测读取/解析基准（可复跑，用来验证代码里那几十处「实测 xxx ms」）。
 *
 * 为什么需要它：注释里到处写着「gunzipSync 154ms / JSON.parse 372ms / 回传 8ms」，
 * 但没有任何可复跑的脚本 —— 别人无法验证，自己半年后也说不清是在什么条件下测的。
 * 这个脚本就是那批数字的唯一来源。
 *
 * ## 变体
 *
 *   main-gzip        主线程同步：readFileSync + gunzipSync + toString + JSON.parse
 *   worker-gzip      worker：异步 gunzip（**生产现状**）
 *   worker-gzip-sync worker：同步 gunzip（C1 的候选，专用线程里没有别的事可重叠）
 *   main-zstd / worker-zstd / worker-zstd-sync
 *                    同上，但读 .zst —— 需要 `--zstd-dir`（预先转好的样本目录）
 *
 * ## 指标
 *
 *   total / per-match  墙钟
 *   block              主线程阻塞总量与**最长单次停顿**（4ms 定时器迟到量采样）
 *   serialize/deser    端到端 − worker 内部分段（即结构化克隆的代价，D1 争论的就是这个）
 *   peakRss            峰值 RSS（VmHWM）
 *
 * 用法：
 *   node tools/bench-telemetry-io.mjs --variant worker-gzip --matches 12
 *   node tools/bench-telemetry-io.mjs --variant all --matches 12 --json
 *   node tools/bench-telemetry-io.mjs --variant worker-zstd-sync --zstd-dir /path/to/zst
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { PerformanceObserver } from 'node:perf_hooks';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const TELEMETRY_DIR = path.join(ROOT, 'game-data', 'telemetry-data');
const GZIP_MAGIC = [0x1f, 0x8b];
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

const now = () => Number(process.hrtime.bigint()) / 1e6;
const median = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
const sum = (a) => a.reduce((x, y) => x + y, 0);

/* ────────────────────────── worker 侧 ────────────────────────── */

if (!isMainThread && workerData?.__bench) {
  const mode = workerData.mode; // 'gzip' | 'gzip-sync' | 'zstd' | 'zstd-sync'
  const t = () => Number(process.hrtime.bigint()) / 1e6;

  parentPort.on('message', async ({ id, filePath }) => {
    const p = { t0: t() };
    const buf = await readFile(filePath);
    p.t1 = t();

    const head = buf.subarray(0, 4);
    const isZst = head[0] === ZSTD_MAGIC[0] && head[1] === ZSTD_MAGIC[1];
    const isGz = head[0] === GZIP_MAGIC[0] && head[1] === GZIP_MAGIC[1];
    const sync = mode.endsWith('-sync');
    let raw;
    if (isZst) {
      raw = sync
        ? zlib.zstdDecompressSync(buf)
        : await new Promise((res, rej) =>
            zlib.zstdDecompress(buf, (e, r) => (e ? rej(e) : res(r))),
          );
    } else if (isGz) {
      raw = sync
        ? zlib.gunzipSync(buf)
        : await new Promise((res, rej) =>
            zlib.gunzip(buf, (e, r) => (e ? rej(e) : res(r))),
          );
    } else {
      raw = buf;
    }
    p.t2 = t();

    const text = raw.toString('utf-8');
    p.t3 = t();

    const events = JSON.parse(text);
    p.t4 = t();

    // t5 由「主线程收到消息」的时刻回填不了，所以这里只发内部分段；
    // 序列化耗时由主线程用「端到端 − 内部分段」反推（见 runWorker）。
    const inner = {
      read: p.t1 - p.t0,
      decomp: p.t2 - p.t1,
      str: p.t3 - p.t2,
      parse: p.t4 - p.t3,
    };

    // chunked 变体：把一次 30MB 的整块克隆拆成多条消息。
    // 每个 postMessage 之间的空档，主线程可以跑定时器 / 处理 HTTP。
    if (mode.startsWith('chunkack')) {
      const size = Number(workerData.chunkSize ?? 5000);
      const send = (payload) =>
        new Promise((resolve) => {
          const onAck = (m) => {
            if (m && m.ack === payloadSeq) {
              parentPort.off('message', onAck);
              resolve();
            }
          };
          parentPort.on('message', onAck);
          parentPort.postMessage(payload);
        });
      let payloadSeq = 0;
      for (let i = 0; i < events.length; i += size) {
        payloadSeq = i / size + 1;
        await send({ id, chunk: events.slice(i, i + size), bytes: raw.length, inner, seq: payloadSeq });
      }
      payloadSeq = -1;
      await send({ id, chunk: null, bytes: raw.length, inner, done: true, seq: -1 });
      return;
    }

    if (mode.startsWith('chunk')) {
      const size = Number(workerData.chunkSize ?? 5000);
      for (let i = 0; i < events.length; i += size) {
        parentPort.postMessage({
          id,
          chunk: events.slice(i, i + size),
          bytes: raw.length,
          inner,
        });
      }
      parentPort.postMessage({ id, chunk: null, bytes: raw.length, inner, done: true });
      return;
    }

    parentPort.postMessage({ id, ok: true, events, bytes: raw.length, inner });
  });
  // 让 worker 常驻等消息
} else {
  /* ────────────────────────── 主线程 ────────────────────────── */

  const argv = process.argv.slice(2);
  const arg = (name, def) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : def;
  };
  const has = (name) => argv.includes(`--${name}`);

  const variantArg = arg('variant', 'worker-gzip');
  const nMatches = Number(arg('matches', 12));
  let zstdDir = arg('zstd-dir', null);
  const asJson = has('json');

  /** 按日期目录排序后取前 N 个 .gz —— 固定样本，保证可复跑 */
  function pickFiles() {
    const out = [];
    for (const day of readdirSync(TELEMETRY_DIR).sort()) {
      const dir = path.join(TELEMETRY_DIR, day);
      if (!statSync(dir).isDirectory()) continue;
      for (const f of readdirSync(dir).sort()) {
        if (f.endsWith('.gz')) out.push(path.join(dir, f));
      }
      if (out.length >= nMatches) break;
    }
    return out.slice(0, nMatches);
  }

  const gzFiles = pickFiles();
  /**
   * zstd 变体要有 .zst 样本。没给 `--zstd-dir` 就自己在临时目录里转一份 ——
   * A/B 必须用**同一批源文件**，否则测出来的差异里混着「文件不同」的噪声
   * （这个坑当场踩过：先在某天目录里原地转，结果 gzip 组取到了别的目录的文件）。
   */
  const filesFor = (variant) => {
    if (!variant.includes('zstd')) return gzFiles;
    const dir = zstdDir ?? path.join(os.tmpdir(), 'pdn-zst-bench');
    if (!zstdDir) zstdDir = dir;
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    return gzFiles.map((src) => {
      const out = path.join(dir, path.basename(src).replace(/\.gz$/, '.zst'));
      if (!existsSync(out)) {
        const raw = zlib.gunzipSync(readFileSync(src));
        writeFileSync(
          out,
          zlib.zstdCompressSync(raw, {
            params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 },
          }),
        );
      }
      return out;
    });
  };

  /** GC 观测：很多人把「主线程卡住」归给 JSON.parse，其实是 GC */
  function startGcSampler() {
    const entries = [];
    const obs = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) entries.push(e.duration);
    });
    obs.observe({ entryTypes: ['gc'] });
    return {
      stop() {
        obs.disconnect();
        return {
          gcCount: entries.length,
          gcTotalMs: Math.round(sum(entries)),
          gcMaxMs: Math.round(Math.max(0, ...entries)),
        };
      },
    };
  }

  /** 主线程阻塞采样：4ms 定时器的迟到量 ≈ 事件循环被占用时间 */
  function startLagSampler() {
    const samples = [];
    let expect = now() + 4;
    let on = true;
    const tick = () => {
      if (!on) return;
      const t = now();
      samples.push(Math.max(0, t - expect));
      expect = t + 4;
      setTimeout(tick, 4);
    };
    setTimeout(tick, 4);
    return {
      stop() {
        on = false;
        return {
          blockedMs: Math.round(sum(samples)),
          maxStallMs: Math.round(Math.max(0, ...samples)),
          samples: samples.length,
        };
      },
    };
  }

  const peakRssMb = () => {
    const m = /VmHWM:\s+(\d+) kB/.exec(readFileSync('/proc/self/status', 'utf8'));
    return m ? Math.round(Number(m[1]) / 1024) : 0;
  };

  function runMain(files, useZstd) {
    const per = [];
    for (const f of files) {
      const t0 = now();
      const buf = readFileSync(f);
      let raw;
      if (useZstd) raw = zlib.zstdDecompressSync(buf);
      else if (buf[0] === GZIP_MAGIC[0] && buf[1] === GZIP_MAGIC[1]) raw = zlib.gunzipSync(buf);
      else raw = buf;
      JSON.parse(raw.toString('utf-8'));
      per.push(now() - t0);
    }
    return { per, inner: null, ser: [], deser: [] };
  }

  async function runWorker(files, mode) {
    const w = new Worker(SELF, { workerData: { __bench: true, mode } });
    const per = [];
    const ser = [];
    const deser = [];
    const inner = [];
    let seq = 0;
    let id = 0;
    const waiters = new Map();

    const buffers = new Map(); // id → 已收到的分片
    let maxHandlerMs = 0;
    w.on('message', (msg) => {
      const handlerStart = now();
      try {
      const arrived = now();
      const w0 = waiters.get(msg.id);
      if (!w0) return;

      // chunked：先把分片攒起来，收齐（done）再结算
      if ('chunk' in msg) {
        if (msg.chunk) {
          if (!buffers.has(msg.id)) buffers.set(msg.id, []);
          buffers.get(msg.id).push(msg.chunk);
          // 背压：告诉 worker 可以发下一片了（worker 侧按 seq 匹配）
          w.postMessage({ ack: msg.seq });
          return;
        }
        const chunkList = buffers.get(msg.id) ?? [];
        buffers.delete(msg.id);
        waiters.delete(msg.id);
        const events = [];
        for (const c of chunkList) for (const e of c) events.push(e);
        const cloneMs = arrived - w0.sentAt - sum(Object.values(msg.inner));
        deser.push(cloneMs);
        inner.push(msg.inner);
        per.push(arrived - w0.sentAt);
        w0.resolve(events);
        return;
      }

      waiters.delete(msg.id);
      // 端到端 − 内部分段 = 序列化(worker 内) + IPC + 反序列化(主线程)
      const cloneMs = arrived - w0.sentAt - sum(Object.values(msg.inner));
      deser.push(cloneMs);
      inner.push(msg.inner);
      per.push(arrived - w0.sentAt);
      w0.resolve(msg.events);
      } finally {
        maxHandlerMs = Math.max(maxHandlerMs, now() - handlerStart);
      }
    });

    for (const f of files) {
      const sentAt = now();
      const events = await new Promise((resolve, reject) => {
        const mid = ++seq;
        waiters.set(mid, { sentAt, resolve, reject });
        w.postMessage({ id: mid, filePath: f });
        id = mid;
      });
      if (!Array.isArray(events)) throw new Error(`bad events for ${f}`);
    }
    await w.terminate();
    return { per, inner, ser, deser, maxHandlerMs, handlerCount: per.length };
  }

  function summarize(variant, label, res, lag, gc = {}) {
    const n = res.per.length;
    const total = sum(res.per);
    const inner = res.inner
      ? {
          read: Math.round(median(res.inner.map((x) => x.read))),
          decomp: Math.round(median(res.inner.map((x) => x.decomp))),
          str: Math.round(median(res.inner.map((x) => x.str))),
          parse: Math.round(median(res.inner.map((x) => x.parse))),
        }
      : null;
    return {
      variant,
      label,
      matches: n,
      totalMs: Math.round(total),
      perMatchMs: Math.round(total / n),
      p50Ms: Math.round(median(res.per)),
      inner,
      cloneMs: res.deser.length ? Math.round(median(res.deser)) : null,
      blockedMs: lag.blockedMs,
      maxStallMs: lag.maxStallMs,
      peakRssMb: peakRssMb(),
      maxHandlerMs: res.maxHandlerMs ? Math.round(res.maxHandlerMs) : null,
      gcCount: gc.gcCount ?? 0,
      gcTotalMs: gc.gcTotalMs ?? 0,
      gcMaxMs: gc.gcMaxMs ?? 0,
    };
  }

  async function bench(variant) {
    const files = filesFor(variant);
    if (!files) return { variant, skipped: '需要 --zstd-dir' };
    const missing = files.filter((f) => {
      try {
        statSync(f);
        return false;
      } catch {
        return true;
      }
    });
    if (missing.length) return { variant, skipped: `${missing.length} 个文件不存在` };

    const useZstd = variant.includes('zstd');
    const lag = startLagSampler();
    const gcSampler = startGcSampler();
    const t0 = now();
    const res = variant.startsWith('main-')
      ? runMain(files, useZstd)
      : await runWorker(files, variant.replace('worker-', ''));
    const lagRes = lag.stop();
    const gcRes = gcSampler.stop();
    // 主线程同步变体：整个循环是一段连续阻塞，4ms 定时器根本得不到执行，
    // 采样值必然是 0 —— 此时「阻塞总量 = 墙钟总量」才是真话。
    if (variant.startsWith('main-')) {
      const total = sum(res.per);
      lagRes.blockedMs = Math.round(total);
      lagRes.maxStallMs = Math.round(Math.max(...res.per));
      lagRes.note = '整段同步，阻塞=墙钟';
    }
    const label = `${variant}（${files.length} 场，${Math.round((now() - t0) / 1000)}s）`;
    return summarize(variant, label, res, lagRes, gcRes);
  }

  const all = [
    'main-gzip',
    'worker-gzip',
    'worker-gzip-sync',
    'main-zstd',
    'worker-zstd',
    'worker-zstd-sync',
    'worker-gzip-sync-chunk',
    'worker-gzip-sync-chunkack',
    'worker-zstd-sync-chunk',
  ];
  const list = variantArg === 'all' ? all : [variantArg];

  const results = [];
  for (const v of list) results.push(await bench(v));

  if (asJson) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    console.log(`\n遥测读取/解析基准（样本：${gzFiles.length} 个 .gz，固定取每个日期目录前几个）\n`);
    console.log('| 变体 | 墙钟/场 | 主线程阻塞总量 | 最长单次停顿 | GC 总量/最长 | 克隆开销/场 | 峰值 RSS |');
    console.log('|---|---:|---:|---:|---:|---:|---:|');
    for (const r of results) {
      if (r.skipped) {
        console.log(`| ${r.variant} | — | — | — | — | — (${r.skipped}) |`);
        continue;
      }
      console.log(
        `| ${r.variant} | ${r.perMatchMs}ms | ${r.blockedMs}ms | ${r.maxStallMs}ms | ` +
          `${r.gcTotalMs}/${r.gcMaxMs}ms | ` +
          `${r.cloneMs ?? '—'}${r.cloneMs ? 'ms' : ''} | ${r.peakRssMb}MB |`,
      );
    }
    for (const r of results) {
      if (r.skipped) continue;
      console.log(
        `  ${r.variant}: 单条消息回调最长 ${r.maxHandlerMs ?? '—'}ms` +
          ` | GC ${r.gcTotalMs}ms（最长 ${r.gcMaxMs}ms）` +
          (r.cloneMs ? ` | 克隆合计 ${r.cloneMs}ms` : ''),
      );
    }
    const w = results.find((r) => r.variant === 'worker-gzip');
    if (w?.inner) {
      console.log(
        `\nworker 内部分段（中位）：读盘 ${w.inner.read}ms · 解压 ${w.inner.decomp}ms · ` +
          `toString ${w.inner.str}ms · JSON.parse ${w.inner.parse}ms`,
      );
      console.log(
        `端到端 ${w.perMatchMs}ms − 内部分段 ${sum(Object.values(w.inner))}ms = ` +
          `**${w.cloneMs}ms 属于「序列化 + IPC + 反序列化」**（D1 讨论的那块，不是 8ms）`,
      );
    }
  }
  process.exit(0);
}
