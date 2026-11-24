// src/pubg/pubg-match.service.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { PubgUserService } from '../user/pubg-user.service';
import type { MatchDataResult } from './types';
import type { TelemetryEvent, TelemetryKillEventV2 } from '../telemetry.types';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { TimeUtil } from '../../common/time.util';
import { AnalysisRunnerService } from '../../analysis/analysis-runner.service';
import { writeTelemetryFile } from '../../common/telemetry-io';
import { readFile } from 'fs/promises';
import { SnipingService } from '../../sniping/sniping.service';
import { TaskService } from '../../task/task.service';
import { TaskRunner } from '../../task/task-runner.service';
import { TaskScheduler } from '../../task/task-scheduler.service';
import { TelemetryReaderService } from '../../task/telemetry-reader.service';
import { cache } from '../../common/cache.utils';
import { ExecutableTask, getCurrentTaskContext } from '../../task/task.decorator';
import { DeathNoteGenerationService } from '../shared/death-note-generation.service';
import { UserMatchService } from './user-match.service';
import { MatchPathService } from './match-path.service';
import type { MatchPaths } from './match-path.service';
import { MatchQueryService } from './match-query.service';
import { MatchIngestService } from './match-ingest.service';
import { MatchTaskService } from './match-task.service';

@Injectable()
export class PubgMatchService {
  /** 某天本地文件明细的短期缓存（展开/收起会反复请求） */

  constructor(
    private prisma: PrismaService,
    private pubgApi: PubgApiService,
    private userService: PubgUserService,
    private configService: ConfigService,
    private taskService: TaskService,
    private generationService: DeathNoteGenerationService,
    private userMatchService: UserMatchService,
    private sniping: SnipingService,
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
  ) {
    const gameDataDir = this.configService.get<string>(
      'GAME_DATA_DIR',
      './game-data',
    );
  }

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


















  async getLocalMatchStats(): Promise<
    Array<{
      date: string;
      matchFiles: number;
      telemetryFiles: number;
      inDb: number;
      matchBytes: number;
      telemetryBytes: number;
    }>
  > {
    return this.query.getLocalMatchStats();
  }

  async getLocalMatchDetail(date: string): Promise<
    Array<{
      matchId: string;
      playedAt: string | null;
      mapName: string | null;
      gameMode: string | null;
      playerCount: number;
      inDb: boolean;
    }>
  > {
    return this.query.getLocalMatchDetail(date);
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

  // ══ 单场入库：委托给 MatchIngestService ══════════════════

  async getMatchOriginalData(matchId: string): Promise<MatchDataResult> {
    return this.ingest.getMatchOriginalData(matchId);
  }

  async fetchMatchDataFromApi(matchId: string): Promise<MatchDataResult> {
    return this.ingest.fetchMatchDataFromApi(matchId);
  }

  releaseSnipingCaches(): void {
    return this.ingest.releaseSnipingCaches();
  }

  async finalizeMatchProcessing(
    matchId: string,
    matchData: MatchDataResult,
  ): Promise<void> {
    return this.ingest.finalizeMatchProcessing(matchId, matchData);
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

  async syncLocalMatches(userIds?: string[]): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    newMatches: number;
    updatedMatches: number;
    newUserMatches: number;
    pendingKillEvents: number;
    awaitingParse: number;
  }> {
    return this.task.syncLocalMatches(userIds);
  }

  async reparseMatchTelemetry(
    matchId: string,
    forceRefresh = false,
  ): Promise<{ success: boolean; matchId: string; message: string }> {
    return this.task.reparseMatchTelemetry(matchId, forceRefresh);
  }

  async reparseUserTelemetryWithProgress(userId: string): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
    userId: string;
  }> {
    return this.task.reparseUserTelemetryWithProgress(userId);
  }

  async rebuildSnipingAnalysis(): Promise<{
    targets: number;
    totalMatches: number;
    processed: number;
    failed: number;
  }> {
    return this.task.rebuildSnipingAnalysis();
  }

  async reparseAllTelemetryWithProgress(): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
  }> {
    return this.task.reparseAllTelemetryWithProgress();
  }

  async reparseKillEventsAll(): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
    totalKillEvents: number;
  }> {
    return this.task.reparseKillEventsAll();
  }

}
