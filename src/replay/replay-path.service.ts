import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';

/**
 * 2D 回放（PUBG Bridge web-replay）原始文件的路径解析与读写定位。
 *
 * 目录与另外两种原始数据同构：
 *
 * ```
 * {GAME_DATA_DIR}/
 *   match-data/{YYYY-MM-DD}/{uuid}.json
 *   telemetry-data/{YYYY-MM-DD}/{uuid}.json.zst
 *   replay-data/{YYYY-MM-DD}/{uuid}.json.zst   ← 本服务
 * ```
 *
 * 文件名用 `uuid`（与 `matches.id` / 遥测同口径）；接口要的 canonical
 * matchId（`match.bro.official...`）存在 `matches.replay_canonical_id`。
 * 日期桶是 **UTC 日期**（与 match / telemetry 目录一致，见 `TimeUtil.utcDayKey`）。
 */
@Injectable()
export class ReplayPathService {
  private readonly replayBaseDir: string;

  constructor(configService: ConfigService) {
    const gameDataDir = configService.get<string>(
      'GAME_DATA_DIR',
      './game-data',
    );
    this.replayBaseDir = path.join(gameDataDir, 'replay-data');
  }

  /** 回放文件根目录 */
  get replayDir(): string {
    return this.replayBaseDir;
  }

  /**
   * 某场回放的落盘路径。
   *
   * 写入时传 `.../{uuid}.json`，实际落盘会被压缩成 `.json.zst`
   * （`writeCompressedJsonFile` 的约定，和遥测一致）。
   */
  getReplayPaths(
    matchId: string,
    dateStr?: string,
  ): { replayDir: string; replayFilePath: string; fileName: string } {
    const fileName = `${matchId}.json`;
    if (dateStr) {
      const dir = path.join(this.replayBaseDir, dateStr);
      return {
        replayDir: dir,
        replayFilePath: path.join(dir, fileName),
        fileName,
      };
    }
    return {
      replayDir: this.replayBaseDir,
      replayFilePath: path.join(this.replayBaseDir, fileName),
      fileName,
    };
  }

  /** 确保日期目录存在 */
  ensureReplayDir(dateStr: string): string {
    const dir = path.join(this.replayBaseDir, dateStr);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * 找已落盘的回放文件（不存在返回 null —— 未抓取不是错误）。
   *
   * 主格式 `.json.zst`，兼容 `.json.gz` / `.json`（与遥测读兼容策略一致）。
   */
  resolveReplayFile(matchId: string, dateStr?: string): string | null {
    const dirs: string[] = [];
    if (dateStr) {
      dirs.push(path.join(this.replayBaseDir, dateStr));
    } else if (fs.existsSync(this.replayBaseDir)) {
      // 没给日期：按日期目录从新到旧找（只为 grep/排查用，日详情路径都会带 date）
      const dates = fs
        .readdirSync(this.replayBaseDir)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort()
        .reverse();
      for (const d of dates) dirs.push(path.join(this.replayBaseDir, d));
    }
    const exts = ['.json.zst', '.json.gz', '.json'];
    for (const dir of dirs) {
      for (const ext of exts) {
        const p = path.join(dir, `${matchId}${ext}`);
        if (fs.existsSync(p)) return p;
      }
    }
    return null;
  }
}
