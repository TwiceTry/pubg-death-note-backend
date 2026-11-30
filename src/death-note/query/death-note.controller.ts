// src/death-note/death-note.controller.ts
import {
  Controller,
  Get,
  Param,
  Query,
  HttpStatus,
  HttpException,
  Res,
} from '@nestjs/common';
import { DeathNoteService } from './death-note.service';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import {
  validateNickname,
  validatePaginationParams,
} from '../../common/validation.utils';
import { GameDataI18nService } from '../../game-data-i18n/game-data-i18n.service';
import { DeathNoteCoverService } from '../cover/cover.service';

@Controller('death-note')
export class DeathNoteController {
  constructor(
    private readonly deathNoteService: DeathNoteService,
    private readonly logger: DualOutputLoggerService,
    private readonly gameDataI18nService: GameDataI18nService,
    private readonly coverService: DeathNoteCoverService,
  ) {}

  /**
   * 构建成功响应
   * @param data 响应数据
   * @param message 可选的成功消息
   * @returns 标准成功响应对象
   */
  private successResponse(data: Record<string, any>, message?: string) {
    return {
      success: true,
      ...(message && { message }),
      ...data,
    };
  }

  /**
   * 构建错误响应
   * @param message 错误消息
   * @param error 可选的错误详情
   * @returns 标准错误响应对象
   */
  private errorResponse(message: string, error?: any) {
    return {
      success: false,
      message,
      ...(error && { error }),
    };
  }

  /**
   * 查询当前用户是否击杀过指定昵称的玩家
   * GET /api/v1/death-note/nickname/:nickname/victim/:victimNickname
   */
  @Get('nickname/:nickname/victim/:victimNickname')
  async getVictimKillHistory(
    @Param('nickname') nickname: string,
    @Param('victimNickname') victimNickname: string,
  ) {
    try {
      validateNickname(nickname);
      validateNickname(victimNickname);

      const result = await this.deathNoteService.getVictimKillHistory(
        nickname,
        victimNickname,
      );

      if (result.killDetails.length === 0) {
        return this.successResponse(
          result,
          `${nickname} has never killed ${victimNickname}`,
        );
      }

      return this.successResponse(
        result,
        `${nickname} has killed ${victimNickname} ${result.killDetails.length} time(s)`,
      );
    } catch (error) {
      this.logger.error(
        `Error getting victim kill history for ${nickname} -> ${victimNickname}:`,
        error,
      );
      throw new HttpException(
        error.message || 'Failed to get victim kill history',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 查询指定昵称的玩家是否击杀过当前用户
   * GET /api/v1/death-note/nickname/:nickname/killed-by/:killerNickname
   */
  @Get('nickname/:nickname/killed-by/:killerNickname')
  async getKilledByHistory(
    @Param('nickname') nickname: string,
    @Param('killerNickname') killerNickname: string,
  ) {
    try {
      validateNickname(nickname);
      validateNickname(killerNickname);

      const result = await this.deathNoteService.getKilledByHistory(
        nickname,
        killerNickname,
      );

      if (result.killDetails.length === 0) {
        return this.successResponse(
          result,
          `${killerNickname} has never killed ${nickname}`,
        );
      }

      return this.successResponse(
        result,
        `${killerNickname} has killed ${nickname} ${result.killDetails.length} time(s)`,
      );
    } catch (error) {
      this.logger.error(
        `Error getting killed by history for ${nickname} <- ${killerNickname}:`,
        error,
      );
      throw new HttpException(
        error.message || 'Failed to get killed by history',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 找「和我交过手的人」（对手查询页的输入联想）。
   * GET /api/v1/death-note/nickname/:nickname/opponents?q=xxx
   *
   * 不依赖任何插件 —— 数据来自 `kill_events`（我杀的 + 杀我的）。
   */
  @Get('nickname/:nickname/opponents')
  async findOpponents(
    @Param('nickname') nickname: string,
    @Query('q') q?: string,
  ) {
    try {
      validateNickname(nickname);
      const items = await this.deathNoteService.findOpponents(
        nickname,
        q ?? '',
      );
      return this.successResponse({ items });
    } catch (error) {
      this.logger.error(`Error finding opponents for ${nickname}:`, error);
      throw new HttpException(
        {
          success: false,
          message: '查询对手失败',
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 获取有数据的日期列表（轻量级，用于日历绿点显示）
   * GET /api/v1/death-note/nickname/:nickname/available-dates
   */
  @Get('nickname/:nickname/available-dates')
  async getAvailableDates(@Param('nickname') nickname: string) {
    try {
      validateNickname(nickname);
      const result = await this.deathNoteService.getAvailableDates(nickname);
      return this.successResponse(result);
    } catch (error) {
      this.logger.error(
        `Error getting available dates for ${nickname}:`,
        error,
      );
      throw new HttpException(
        error.message || 'Failed to get available dates',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 狙击查询：统计相互击杀互动次数的对局玩家
   * GET /api/v1/death-note/nickname/:nickname/snipers?target=xxx
   */
  @Get('nickname/:nickname/snipers')
  async getSniperList(
    @Param('nickname') nickname: string,
    @Query('target') target?: string,
  ) {
    try {
      validateNickname(nickname);
      const result = await this.deathNoteService.getSniperList(
        nickname,
        target,
      );
      return this.successResponse(result);
    } catch (error) {
      this.logger.error(`Error getting sniper list for ${nickname}:`, error);
      throw new HttpException(
        error.message || 'Failed to get sniper list',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 分页获取死亡笔记数据（按天分组）
   * GET /api/v1/death-note/nickname/:nickname/matches?page=1&pageSize=10
   * GET /api/v1/death-note/nickname/:nickname/matches?date=2024-01-01
   * GET /api/v1/death-note/nickname/:nickname/matches?startDate=2024-01-01&endDate=2024-01-07
   */
  /**
   * 单场击杀/死亡明细（按需加载）。
   *
   * 死亡笔记的区间查询只返回每场摘要（击杀数/死亡数），
   * 明细在这里按场取 —— 一次区间可能几千场，全塞进去响应体会到几 MB。
   *
   * GET /api/v1/death-note/nickname/:nickname/match/:matchId/kill-details
   */
  @Get('nickname/:nickname/match/:matchId/kill-details')
  async matchKillDetails(
    @Param('nickname') nickname: string,
    @Param('matchId') matchId: string,
  ) {
    validateNickname(nickname);
    const data = await this.deathNoteService.getMatchKillDetails(
      nickname,
      matchId,
    );
    return this.successResponse(data);
  }

  @Get('nickname/:nickname/matches')
  async getDeathNoteMatches(
    @Param('nickname') nickname: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    /** 旧参数名，保留兼容（前端传了两年了，一次性改名会静默变成默认值） */
    @Query('pageSize') pageSizeLegacy?: string,
    @Query('date') date?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('lifetime') lifetime?: string,
  ) {
    try {
      validateNickname(nickname);

      if (date) {
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(date)) {
          throw new HttpException(
            'Invalid date format, use YYYY-MM-DD',
            HttpStatus.BAD_REQUEST,
          );
        }
        // lifetime=1：KPI 按全部历史统计，与分页接口口径一致（列表仍只返回这一天）
        const result = await this.deathNoteService.getDeathNoteByDate(
          nickname,
          date,
          lifetime === '1',
        );
        return this.successResponse(result);
      }

      if (startDate && endDate) {
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate) || !dateRegex.test(endDate)) {
          throw new HttpException(
            'Invalid date format, use YYYY-MM-DD',
            HttpStatus.BAD_REQUEST,
          );
        }
        const result = await this.deathNoteService.getDeathNoteByDateRange(
          nickname,
          startDate,
          endDate,
        );
        return this.successResponse(result);
      }

      const { page: pageNum, pageSize: pageSizeNum } = validatePaginationParams(
        page,
        limit ?? pageSizeLegacy,
      );

      const result = await this.deathNoteService.getDeathNotePaginated(
        nickname,
        pageNum,
        pageSizeNum,
      );
      return this.successResponse(result);
    } catch (error) {
      this.logger.error(
        `Error getting death note matches for ${nickname}:`,
        error,
      );
      throw new HttpException(
        error.message || 'Failed to get death note matches',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 获取游戏数据翻译对照表
   * GET /api/v1/death-note/i18n/game-data
   */
  /**
   * 小程序分享卡片封面（PNG，750×600）。
   *
   * GET /api/v1/death-note/nickname/:nickname/cover.png
   *
   * 数据口径 = 这个玩家**最新一天**的战绩（与客户端首页首屏一致）。
   * 卡片里 `imageUrl` 指这里；带 ETag + 10 分钟内存缓存，分享高峰不会重复画。
   */
  @Get(['nickname/:nickname/cover.jpg', 'nickname/:nickname/cover.png'])
  async cover(@Param('nickname') nickname: string, @Res() res: any) {
    validateNickname(nickname);
    const r = await this.coverService.getCover(nickname);
    if (!r) {
      throw new HttpException(
        { code: 'NO_DATA', message: '这个玩家还没有对局数据' },
        HttpStatus.NOT_FOUND,
      );
    }
    // 这张图一天只变一次（当日增量跑完后），所以按天版本化（客户端会带 ?v=日期）
    // + 1 小时缓存：重复分享/同一个人再看都是 304 或直接命中本地缓存。
    // 走 sendFile：Express 会自动带 Last-Modified + ETag 并处理 304，
    // 比手动 res.end(buffer) 省一次全量传输（第二次分享/再看就是 ~200 字节）。
    // 1 小时：当日增量可能还在补数据，过了 TTL 再取新图。
    return res.sendFile(r.file, { maxAge: 3600 * 1000 }, (err: any) => {
      if (err && !res.headersSent) {
        res.setHeader('Content-Type', 'image/jpeg');
        res.end(r.buf);
      }
    });
  }

  /**
   * 落地页推荐位：管理端打星的已生成玩家（死亡笔记首页展示用）
   * GET /api/v1/death-note/featured?limit=8
   */
  @Get('featured')
  async featured(@Query('limit') limit?: string) {
    const n = limit ? parseInt(limit, 10) : 8;
    const items = await this.deathNoteService.getFeaturedPlayers(
      Number.isFinite(n) ? n : 8,
    );
    return this.successResponse({ items });
  }

  @Get('i18n/game-data')
  getGameDataI18n() {
    return this.successResponse(this.gameDataI18nService.getI18nData());
  }
}
