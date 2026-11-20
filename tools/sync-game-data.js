#!/usr/bin/env node
/**
 * 从只读挂载点同步比赛数据到项目 game-data，并按约定格式落盘：
 *   - match-data：保持与产品 saveMatchData 一致（缩进 JSON，文件小）
 *   - telemetry-data：紧凑 JSON + gzip（体积约为原始 1/19）
 *
 * 特性：
 *   - 断点续传：目标文件已存在则跳过
 *   - 只处理指定日期之后
 *   - 逐场日志，便于观察进度
 *
 * 用法：
 *   node tools/sync-game-data.js [--from 2026-09-01] [--src /mnt/pubg-nas/game-data] [--dst ./game-data]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const args = process.argv.slice(2);
const getArg = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const FROM = getArg('from', '2026-09-01');
const TO = getArg('to', '9999-12-31');
const SRC = getArg('src', '/mnt/pubg-nas/game-data');
const DST = getArg('dst', './game-data');

const srcMatch = path.join(SRC, 'match-data');
const srcTel = path.join(SRC, 'telemetry-data');

let copied = 0;
let skipped = 0;
let failed = 0;
let bytesIn = 0;
let bytesOut = 0;

const days = fs
  .readdirSync(srcMatch)
  .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= FROM && d <= TO)
  .sort();

console.log(`源 ${SRC}\n目标 ${DST}\n区间 ${FROM} ~ ${TO}：${days.length} 天`);

const t0 = Date.now();
let idx = 0;
const total = days.reduce((s, d) => s + fs.readdirSync(path.join(srcMatch, d)).filter((f) => f.endsWith('.json')).length, 0);
console.log(`共 ${total} 场\n`);

for (const day of days) {
  const dstMatchDir = path.join(DST, 'match-data', day);
  const dstTelDir = path.join(DST, 'telemetry-data', day);
  fs.mkdirSync(dstMatchDir, { recursive: true });
  fs.mkdirSync(dstTelDir, { recursive: true });

  const files = fs.readdirSync(path.join(srcMatch, day)).filter((f) => f.endsWith('.json'));
  let dayDone = 0;

  for (const f of files) {
    idx++;
    const mid = f.replace(/\.json$/, '');
    const dstM = path.join(dstMatchDir, f);
    const dstT = path.join(dstTelDir, f + '.gz');   // 遥测存为 <matchId>.json.gz

    // 断点续传：两边都在就跳过（遥测 .json.gz / .json 均认可）
    // 遥测可能已是压缩版(.json.gz)或历史明文(.json)，任一存在即视为已同步
    const telDone = fs.existsSync(dstT) || fs.existsSync(path.join(dstTelDir, f));
    if (fs.existsSync(dstM) && telDone) {
      skipped++;
      continue;
    }

    try {
      // 1) match-data：与产品一致，保留缩进
      if (!fs.existsSync(dstM)) {
        const rawM = fs.readFileSync(path.join(srcMatch, day, f), 'utf-8');
        fs.writeFileSync(dstM, JSON.stringify(JSON.parse(rawM), null, 2));
      }

      // 2) telemetry：紧凑 JSON + gzip
      if (!fs.existsSync(dstT) && !fs.existsSync(path.join(dstTelDir, f))) {
        const srcT = path.join(srcTel, day, f);
        if (!fs.existsSync(srcT)) {
          failed++;
          continue;
        }
        const buf = fs.readFileSync(srcT);
        bytesIn += buf.length;
        const json = JSON.stringify(JSON.parse(buf.toString('utf-8')));
        const gz = zlib.gzipSync(Buffer.from(json, 'utf-8'), { level: 6 });
        bytesOut += gz.length;
        fs.writeFileSync(dstT, gz);
      }

      copied++;
      dayDone++;
    } catch (e) {
      failed++;
      console.log(`  ✗ ${day}/${mid.slice(0, 8)} ${e.message}`);
    }

    if (idx % 25 === 0) {
      const el = (Date.now() - t0) / 1000;
      const rate = idx / el;
      const eta = Math.round((total - idx) / Math.max(rate, 1e-6));
      console.log(
        `[${idx}/${total}] ${day} 新增 ${copied} 跳过 ${skipped} 失败 ${failed} | ` +
          `入 ${(bytesIn / 1073741824).toFixed(1)}G 出 ${(bytesOut / 1073741824).toFixed(2)}G | ` +
          `${rate.toFixed(1)} 场/秒 ETA ${Math.ceil(eta / 60)} 分钟`,
      );
    }
  }
  if (dayDone) console.log(`  ${day}: +${dayDone} 场`);
}

const sec = ((Date.now() - t0) / 1000).toFixed(0);
console.log(
  `\n完成：新增 ${copied} / 跳过 ${skipped} / 失败 ${failed}｜` +
    `读 ${(bytesIn / 1073741824).toFixed(1)}G → 写 ${(bytesOut / 1073741824).toFixed(2)}G｜耗时 ${sec}s`,
);
