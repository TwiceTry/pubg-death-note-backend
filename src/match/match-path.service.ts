import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { readFile } from 'fs/promises';
import { writeTelemetryFile } from '../telemetry/io';
import type { MatchDataResult } from './types';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { TelemetryReaderService } from '../telemetry/reader.service';

/**
 * 本地比赛/遥测文件的**路径解析与读写**。
 *
 * 目录结构：
 *
 * ```
 * {GAME_DATA_DIR}/
 *   match-data/{YYYY-MM-DD}/{matchId}.json
 *   telemetry-data/{YYYY-MM-DD}/{matchId}.json.gz
 * ```
 *
 * ## 为什么单独一层
 *
 * 上层（入库、批量任务、本地统计）都要「按 matchId 找文件」，
 * 而目录是**按日期分桶**的 —— 找文件必须知道日期，或者扫全部日期目录。
 *
 * 这个服务把「路径怎么算」收敛到一处，其他服务只调
 * `readLocalMatchData(matchId)` / `getMatchPaths(...)`。
 */
/**
 * 一场比赛在磁盘上的五个路径（比赛 JSON 三个 + 遥测一个 + 文件名一个）。
 */
export interface MatchPaths {
  matchDir: string;
  telemetryDir: string;
  matchFilePath: string;
  telemetryFilePath: string;
  dataFileName: string;
}

@Injectable()
export class MatchPathService {
  private readonly matchBaseDir: string;
  private readonly telemetryBaseDir: string;

  /**
   * 路径索引：`baseDir -> { at, byName }`，`byName` 是 `文件名 → 完整路径`。
   * 见 `findMatchFile()` 的注释（内存审计 F6.1）。
   */
  private readonly fileIndex = new Map<
    string,
    { at: number; byName: Map<string, string> }
  >();

  /** 索引有效期：60 秒后重建，兜住外部进程对目录的增删 */
  private readonly FILE_INDEX_TTL_MS = 60_000;

  constructor(
    private readonly configService: ConfigService,
    private readonly time: TimeUtil,
    private readonly logger: DualOutputLoggerService,
    private readonly telemetryReader: TelemetryReaderService,
  ) {
    const gameDataDir = this.configService.get<string>(
      'GAME_DATA_DIR',
      './game-data',
    );
    this.matchBaseDir = path.join(gameDataDir, 'match-data');
    this.telemetryBaseDir = path.join(gameDataDir, 'telemetry-data');
  }

  /** 比赛 JSON 根目录 */
  get matchDir(): string {
    return this.matchBaseDir;
  }

  /** 遥测 .json.gz 根目录 */
  get telemetryDir(): string {
    return this.telemetryBaseDir;
  }

  /**
   * 构建比赛文件路径
   *
   * @param matchId - 比赛 ID
   * @param dateStr - 可选，格式 YYYY-MM-DD，用于按日期分目录存储
   * @returns 文件路径对象
   */
  getMatchPaths(matchId: string, dateStr?: string): MatchPaths {
    const dataFileName = `${matchId}.json`;

    if (dateStr) {
      const matchDir = path.join(this.matchBaseDir, dateStr);
      const telemetryDir = path.join(this.telemetryBaseDir, dateStr);
      return {
        matchDir,
        telemetryDir,
        matchFilePath: path.join(matchDir, dataFileName),
        telemetryFilePath: path.join(telemetryDir, dataFileName),
        dataFileName,
      };
    }

    return {
      matchDir: this.matchBaseDir,
      telemetryDir: this.telemetryBaseDir,
      matchFilePath: path.join(this.matchBaseDir, dataFileName),
      telemetryFilePath: path.join(this.telemetryBaseDir, dataFileName),
      dataFileName,
    };
  }

  /**
   * 查找比赛文件
   *
   * 功能说明：
   * - 优先在根目录查找
   * - 再用「文件名 → 完整路径」索引查日期子目录（不再每场扫 179 个日期目录）
   *
   * ## 为什么要索引
   *
   * 文件按日期分桶（`match-data/YYYY-MM-DD/`），每场解析要查 2 个文件
   * （match + telemetry），reparse 还会额外查 2 次。原来的实现每次都
   * `readdirSync(179 个目录) + statSync + 最多 537 次 existsSync`，
   * 4088 场下来是几十万次系统调用，纯属重复劳动而且产生大量短命字符串/数组
   * （内存审计 F6.1）。
   *
   * 现在按 `baseDir` 维护一份 `Map<文件名, 完整路径>`：
   * - 首次查询 / 每 60 秒重建一次（覆盖外部进程新增/删除的文件）；
   * - 本服务 `saveMatchData()` 落盘后立即回填（新下载的比赛不用等 TTL）；
   * - 索引命中的路径仍做一次 `existsSync` 兜底（文件被清理时删掉该项）。
   *
   * @param baseDir - 基础目录
   * @param fileName - 文件名（`<matchId>.json`）
   * @returns 文件路径，不存在返回 null
   */
  findMatchFile(baseDir: string, fileName: string): string | null {
    // 遥测压缩后是 <matchId>.json.zst（2026-12 起）或 .json.gz（更早）；
    // 比赛元数据仍是 <matchId>.json。三种后缀都找，兼容历史文件。
    const names = [fileName, `${fileName}.zst`, `${fileName}.gz`];

    // 根目录直查：3 次 existsSync，比查索引还便宜
    for (const n of names) {
      const directPath = path.join(baseDir, n);
      if (fs.existsSync(directPath)) {
        return directPath;
      }
    }

    const index = this.getFileIndex(baseDir);
    for (const n of names) {
      const filePath = index.get(n);
      if (!filePath) continue;
      if (fs.existsSync(filePath)) {
        return filePath;
      }
      // 文件已被外部删除（清理脚本等）：删掉陈旧项
      index.delete(n);
    }

    return null;
  }

  /**
   * 取（必要时重建）某个 baseDir 的「文件名 → 完整路径」索引。
   *
   * 日期目录按**从新到旧**扫描，同一文件名若出现在多个日期目录取较新的那个
   * （旧实现按 readdir 顺序，通常也是升序，这里语义更明确）。
   */
  private getFileIndex(baseDir: string): Map<string, string> {
    const now = Date.now();
    const cached = this.fileIndex.get(baseDir);
    if (cached && now - cached.at < this.FILE_INDEX_TTL_MS) {
      return cached.byName;
    }

    const byName = new Map<string, string>();
    try {
      if (fs.existsSync(baseDir)) {
        const entries = fs.readdirSync(baseDir, { withFileTypes: true });
        const dateDirs: string[] = [];
        for (const e of entries) {
          if (e.isFile()) {
            byName.set(e.name, path.join(baseDir, e.name));
          } else if (
            e.isDirectory() &&
            /^\d{4}-\d{2}-\d{2}$/.test(e.name)
          ) {
            dateDirs.push(e.name);
          }
        }
        dateDirs.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
        for (const dateDir of dateDirs) {
          const dir = path.join(baseDir, dateDir);
          let names: string[];
          try {
            names = fs.readdirSync(dir);
          } catch {
            continue;
          }
          for (const n of names) {
            if (!byName.has(n)) byName.set(n, path.join(dir, n));
          }
        }
      }
    } catch (error) {
      this.logger.warn(`[路径索引] 构建失败 ${baseDir}:`, error);
    }

    this.fileIndex.set(baseDir, { at: now, byName });
    return byName;
  }

  /** 落盘后把新文件写进索引（不重建；索引未建时会在这里建一次） */
  private rememberFile(baseDir: string, filePath: string): void {
    const index = this.getFileIndex(baseDir);
    index.set(path.basename(filePath), filePath);
  }

  /** 手动让路径索引失效（测试 / 运维脚本批量改目录后用） */
  invalidateFileIndex(): void {
    this.fileIndex.clear();
  }

  /**
   * 确保 match 和 telemetry 目录存在
   *
   * @param paths - 包含 matchDir 和 telemetryDir 的路径对象
   */
  ensureDirectoriesExist(paths: {
    matchDir: string;
    telemetryDir: string;
  }): void {
    if (!fs.existsSync(paths.matchDir)) {
      fs.mkdirSync(paths.matchDir, { recursive: true });
    }
    if (!fs.existsSync(paths.telemetryDir)) {
      fs.mkdirSync(paths.telemetryDir, { recursive: true });
    }
  }

  /**
   * 从比赛数据中提取日期字符串 (YYYY-MM-DD)
   *
   * @param matchData - 比赛原始数据
   * @returns 日期字符串，失败返回空字符串
   */
  extractDateFromMatchData(matchData: any): string {
    try {
      const createdAt = matchData.data?.attributes?.createdAt;
      if (createdAt) {
        // 目录名用 **UTC 日期**，与 `TZ` 配置无关。
        //
        // 曾经用的是「按 TZ 配置的日期」（原 `configService.get('TZ')`，
        // 后来统一到 `TimeUtil.dayKey`）。问题在于：目录名一旦落盘就是
        // 物理事实，而 TZ 是可变配置 —— 改了 TZ，新下载的进新日期目录，
        // 历史目录不会重命名，两边永久对不上；而且「当初用的什么口径」
        // 会变成需要记住的隐性知识。
        //
        // UTC 是唯一不需要记忆的口径：任何机器、任何 TZ 配置下算出来都一样。
        return this.time.utcDayKey(new Date(createdAt));
      }
    } catch (error) {
      this.logger.warn(`Failed to extract date from match data:`, error);
    }
    return '';
  }

  /**
   * 只读「比赛元数据」（`match-data/*.json`，约 150KB），**不碰遥测**。
   *
   * ## 为什么需要它
   *
   * `readLocalMatchData()` 会连遥测一起解压 + parse —— 每场 gz 约 1.8MB、
   * 解开后 30MB。但「同步入库」只需要 `attributes` + `included`
   * （参与者名单、地图、时间），根本用不到遥测。
   *
   * 实测账：4676 场 × 30MB ≈ 9GB 的解压 + JSON.parse，换来一个
   * 只用来显示的「待解析击杀数」。同步 25 分钟里有 95% 花在这儿。
   *
   * @returns 遥测字段为空数组（调用方若要遥测，得用 `readLocalMatchData`）
   */
  async readLocalMatchMeta(
    matchId: string,
    paths: MatchPaths,
  ): Promise<MatchDataResult | null> {
    try {
      const matchFile = this.findMatchFile(
        this.matchBaseDir,
        paths.dataFileName,
      );
      if (!matchFile) return null;

      const raw = JSON.parse(await readFile(matchFile, 'utf-8'));
      return {
        attributes: raw.data.attributes,
        included: raw.included,
        telemetryEvents: [],
        dataPath: matchFile,
      };
    } catch (error) {
      this.logger.warn(
        `Failed to read local match meta for ${matchId}:`,
        error,
      );
      return null;
    }
  }

  /**
   * 读取本地缓存的比赛数据（**含遥测**）
   *
   * @param matchId - 比赛 ID
   * @param paths - 文件路径对象
   * @returns 存在则返回 MatchDataResult，不存在返回 null
   */
  async readLocalMatchData(
    matchId: string,
    paths: MatchPaths,
  ): Promise<MatchDataResult | null> {
    try {
      const matchFile = this.findMatchFile(
        this.matchBaseDir,
        paths.dataFileName,
      );
      const telemetryFile = this.findMatchFile(
        this.telemetryBaseDir,
        paths.dataFileName,
      );

      if (matchFile && telemetryFile) {
        // 异步读取：`gunzip` 走 libuv 线程池，不占主线程。
        // 遥测解压 + JSON.parse 挪进 worker：主线程阻塞从 611ms 降到 10ms
        // （详见 TelemetryReaderService 的注释）。
        const prof = process.env.READ_PROFILE === '1';
        const p0 = Date.now();
        const matchData = JSON.parse(await readFile(matchFile, 'utf-8'));
        const p1 = Date.now();
        const tele = await this.telemetryReader.read(telemetryFile);
        const p2 = Date.now();
        const telemetryEvents = tele.events as any[];
        if (prof) {
          this.logger.log(
            `[读取计时] ${matchId.slice(0, 8)} 元数据 ${p1 - p0}ms | 遥测 ${p2 - p1}ms（via=${tele.via}, 内部 ${tele.ms}ms）| 合计 ${p2 - p0}ms`,
          );
        }

        return {
          attributes: matchData.data.attributes,
          included: matchData.included,
          telemetryEvents,
          dataPath: matchFile,
        };
      }
      return null;
    } catch (error) {
      this.logger.warn(
        `Failed to read local match data for ${matchId}:`,
        error,
      );
      return null;
    }
  }

  /**
   * 保存比赛数据和遥测数据到本地 JSON 文件
   *
   * @param matchData - 比赛原始数据
   * @param telemetryEvents - 遥测事件数组
   * @param paths - 文件路径对象
   */
  async saveMatchData(
    matchData: any,
    telemetryEvents: any[],
    paths: MatchPaths,
  ): Promise<void> {
    // 比赛元数据很小（约 150KB），保持可读的缩进格式便于排查
    // 原子写（tmp + rename）：与遥测同理，避免中途被 kill 留下半截 JSON
    const tmpMatch = `${paths.matchFilePath}.tmp`;
    fs.writeFileSync(tmpMatch, JSON.stringify(matchData, null, 2));
    fs.renameSync(tmpMatch, paths.matchFilePath);

    // 遥测是唯一的长期证据（官方只保留 14~30 天），必须永久保存。
    // 转为「紧凑 JSON + gzip」：实测体积约为原来的 1/8~1/10，文件名不变。
    const {
      raw,
      stored,
      path: writtenPath,
    } = await writeTelemetryFile(paths.telemetryFilePath, telemetryEvents);

    // 新文件立即进索引（下载路径通常来自 API，之后马上会被解析/查询）
    this.rememberFile(this.matchBaseDir, paths.matchFilePath);
    this.rememberFile(this.telemetryBaseDir, writtenPath);

    this.logger.debug(
      `遥测已压缩落盘 ${writtenPath}: ${(raw / 1048576).toFixed(1)}MB → ${(stored / 1048576).toFixed(1)}MB（${((stored / Math.max(raw, 1)) * 100).toFixed(1)}%）`,
    );
  }
}
