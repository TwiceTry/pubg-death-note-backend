#!/usr/bin/env node
/**
 * 把遗留的明文遥测（<matchId>.json）转成压缩格式（<matchId>.json.gz）。
 *
 * 安全策略：**先压缩 → 读回逐字节校验 → 校验通过才删除原件**。
 * 任何一步失败都保留原件，不会造成数据丢失。
 *
 * 用法：
 *   node tools/compress-legacy-telemetry.js           # 实际执行
 *   node tools/compress-legacy-telemetry.js --dry-run # 只统计，不动文件
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const BASE = path.join(__dirname, '..', 'game-data', 'telemetry-data');

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

let converted = 0;
let skipped = 0;
let failed = 0;
let bytesBefore = 0;
let bytesAfter = 0;

const days = fs.readdirSync(BASE).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
console.log(`扫描 ${days.length} 天${DRY ? '（干跑，不修改文件）' : ''}`);

const t0 = Date.now();
for (const day of days) {
  const dir = path.join(BASE, day);
  let dayDone = 0;

  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.json')) continue; // 只处理明文；.json.gz 不在匹配内
    const src = path.join(dir, f);
    const dst = src + '.gz';

    // 已有压缩版：说明已转换过，跳过（保守：不比较内容，直接跳过原件不动）
    if (fs.existsSync(dst)) {
      skipped++;
      continue;
    }

    try {
      const raw = fs.readFileSync(src);
      // 已经是 gzip 的文件不要重复压缩（历史遗留的命名错误）
      if (raw[0] === 0x1f && raw[1] === 0x8b) {
        skipped++;
        continue;
      }

      const events = JSON.parse(raw.toString('utf-8'));
      const compact = JSON.stringify(events);
      const expectSha = sha(Buffer.from(compact, 'utf-8'));

      if (DRY) {
        const est = zlib.gzipSync(Buffer.from(compact, 'utf-8'), { level: 6 }).length;
        bytesBefore += raw.length;
        bytesAfter += est;
        dayDone++;
        continue;
      }

      const packed = zlib.gzipSync(Buffer.from(compact, 'utf-8'), { level: 6 });
      fs.writeFileSync(dst, packed);

      // 读回校验：解压后内容必须与原始完全一致
      const back = JSON.parse(zlib.gunzipSync(fs.readFileSync(dst)).toString('utf-8'));
      const gotSha = sha(Buffer.from(JSON.stringify(back), 'utf-8'));
      if (gotSha !== expectSha) {
        fs.unlinkSync(dst); // 校验失败：删掉坏的新文件，保留原件
        throw new Error(`校验失败 ${expectSha.slice(0, 8)} != ${gotSha.slice(0, 8)}`);
      }

      fs.unlinkSync(src); // 校验通过才删原件
      bytesBefore += raw.length;
      bytesAfter += packed.length;
      converted++;
      dayDone++;
    } catch (e) {
      failed++;
      console.log(`  ✗ ${day}/${f.slice(0, 8)} ${e.message}`);
    }
  }
  if (dayDone) console.log(`  ${day}: ${dayDone} 个`);
}

const sec = ((Date.now() - t0) / 1000).toFixed(0);
console.log(
  `\n完成：转换 ${converted} / 跳过 ${skipped} / 失败 ${failed}｜` +
    `${(bytesBefore / 1073741824).toFixed(2)}GB → ${(bytesAfter / 1073741824).toFixed(2)}GB｜${sec}s`,
);
