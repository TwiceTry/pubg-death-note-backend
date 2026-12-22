// src/pubg/pubg-match.service.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { UserService } from '../user/user.service';
import type { MatchDataResult } from './types';
import type { FinalizeMatchOpts } from './match-ingest.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { TaskService } from '../task/task.service';
import { TaskRunner } from '../task/task-runner.service';
import { TaskScheduler } from '../task/task-scheduler.service';
import { TelemetryReaderService } from '../telemetry/reader.service';
import { DeathNoteGenerationService } from '../death-note/generation/record.service';
import { UserMatchService } from './user-match.service';
import { MatchPathService } from './match-path.service';
import { MatchQueryService } from './match-query.service';
import { MatchIngestService } from './match-ingest.service';
import { MatchTaskService } from './match-task.service';
import type { SyncRerunOption } from './match-task.service';

@Injectable()
export class MatchService {
  /** 某天本地文件明细的短期缓存（展开/收起会反复请求） */

  constructor(
    private prisma: PrismaService,
    private pubgApi: PubgApiService,
    private userService: UserService,
    private configService: ConfigService,
    private taskService: TaskService,
    private generationService: DeathNoteGenerationService,
    private userMatchService: UserMatchService,
    private logger: DualOutputLoggerService,
    private analysisRunner: AnalysisRunnerService,
    private time: TimeUtil,
    private taskRunner: TaskRunner,
    private scheduler: TaskScheduler,
    private telemetryReader: TelemetryReaderService,
    private paths: MatchPathService,
    private query: MatchQueryService,
    private ingest: MatchIngestService,
    private task: MatchTaskService,
  ) {}

  // ============================================================
  // 公开 API - 数据获取（主入口）
  // ============================================================

  /**
   * 获取比赛原始数据
   *
   * 功能说明：
   * - 优先从本地缓存读取
   * - 本地不存在则调用 PUBG API 获取并缓存
   *
   * @param matchId - 比赛 ID
   * @returns 比赛原始数据
   */
  /** 本地记录：这次 getMatchOriginalData 是否走了 API（走过则分析已完成） */

  async getLocalMatchStats(userId?: string): Promise<
    Array<{
      date: string;
      matchFiles: number;
      telemetryFiles: number;
      replayFiles: number;
      inDb: number;
      matchBytes: number;
      telemetryBytes: number;
      replayBytes: number;
    }>
  > {
    return this.query.getLocalMatchStats(userId);
  }

  async getLocalMatchDetail(
    date: string,
    userId?: string,
  ): Promise<
    Array<{
      matchId: string;
      playedAt: string | null;
      mapName: string | null;
      gameMode: string | null;
      matchType: string | null;
      playerCount: number;
      inDb: boolean;
      hasData: boolean;
      hasTelemetry: boolean;
      hasReplay: boolean;
      excluded: boolean;
      excludeReason: string | null;
    }>
  > {
    return this.query.getLocalMatchDetail(date, userId);
  }

  getLocalMatchFiles(): string[] {
    return this.query.getLocalMatchFiles();
  }

  async existsInDatabase(matchId: string): Promise<boolean> {
    return this.query.existsInDatabase(matchId);
  }

  async getUserMatchHistory(userId: string): Promise<string[]> {
    return this.query.getUserMatchHistory(userId);
  }

  /** 批量拿多个玩家的对局列表（10 个/批，能省 `/players` 的分钟配额） */
  async getPlayersMatchesBatch(
    playerIds: string[],
  ): Promise<Map<string, string[]>> {
    return this.query.getPlayersMatchesBatch(playerIds);
  }

  // ══ 单场入库：委托给 MatchIngestService ══════════════════

  async getMatchOriginalData(matchId: string): Promise<MatchDataResult> {
    return this.ingest.getMatchOriginalData(matchId);
  }

  async fetchMatchDataFromApi(matchId: string): Promise<MatchDataResult> {
    return this.ingest.fetchMatchDataFromApi(matchId);
  }

  async flushAnalysisStates(): Promise<void> {
    return this.ingest.flushAnalysisStates();
  }

  releaseSnipingCaches(): void {
    return this.ingest.releaseSnipingCaches();
  }

  async finalizeMatchProcessing(
    matchId: string,
    matchData: MatchDataResult,
    opts?: FinalizeMatchOpts,
  ): Promise<void> {
    return this.ingest.finalizeMatchProcessing(matchId, matchData, opts);
  }

  extractParticipants(
    matchData: MatchDataResult,
  ): Map<string, { ranking: number; won: boolean }> {
    return this.ingest.extractParticipants(matchData);
  }

  async saveMatch(matchId: string, matchData: MatchDataResult): Promise<any> {
    return this.ingest.saveMatch(matchId, matchData);
  }

  // ══ 批量任务：委托给 MatchTaskService ══════════════════════

  async syncLocalMatches(
    userIds?: string[],
    rerun?: SyncRerunOption,
  ): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    newMatches: number;
    updatedMatches: number;
    newUserMatches: number;
    promoted: number;
    pendingKillEvents: number;
    awaitingParse: number;
    relayTaskId: string | null;
    relayStages: string[];
    relayRebuild: 'none' | 'analysis' | 'all' | null;
    relayError: string | null;
  }> {
    return this.task.syncLocalMatches(userIds, rerun);
  }
}
