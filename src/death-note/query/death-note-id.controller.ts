// src/death-note/query/death-note-id.controller.ts
import {
  Controller,
  Get,
  Param,
  Query,
  HttpStatus,
  HttpException,
} from '@nestjs/common';
import { DeathNoteService } from './death-note.service';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { successResponse } from '../../common/api-response';
import { validateDate } from '../../common/validation.utils';
import { validatePaginationParams } from '../../common/validation.utils';

/**
 * 死亡笔记：**按 pubgId 访问**的接口（P2）。
 *
 * ## 为什么和 `DeathNoteController` 并存
 *
 * 老接口是 `/death-note/nickname/:nickname/...` —— 昵称可变、跨区可能重名，
 * 用它当标识会出现「改名后链接失效」「取到同名的另一个人」。
 * 新接口按 `docs/player-identity.md` 的约定：
 *
 * | 位置 | 用什么 |
 * |---|---|
 * | URL / 页面 / 报错 | 昵称 |
 * | **请求参数 / 存储 / 关联键** | **pubgId** |
 *
 * 所以：
 * - 前端拿到 URL 里的昵称后，先 `GET /players/resolve` 换成 pubgId，
 *   之后所有请求走这里（`/death-note/id/:pubgId/...`）；
 * - 老路由保留，给「直接打开老分享链接」兜底，内部仍按昵称查一次
 *   （`DeathNoteService.loadUser()` 单点识别）。等前端全量切完后可下线。
 *
 * 两个 controller 共享同一个 `DeathNoteService`，业务逻辑只有一份。
 */
@Controller('death-note/id')
export class DeathNoteIdController {
  constructor(
    private readonly deathNoteService: DeathNoteService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  /**
   * 某玩家击杀某人的历史。
   *
   * `GET /api/v1/death-note/id/:pubgId/victim/:victimPubgId`
   */
  @Get(':pubgId/victim/:victimPubgId')
  async getVictimKillHistory(
    @Param('pubgId') pubgId: string,
    @Param('victimPubgId') victimPubgId: string,
  ) {
    try {
      const result = await this.deathNoteService.getVictimKillHistory(
        pubgId,
        victimPubgId,
      );
      // message 用昵称（用户可见），取 service 解析后的当前名
      const me = result.nickname || pubgId;
      const other = result.targetNickname || victimPubgId;
      return successResponse(
        result,
        result.killDetails.length === 0
          ? `${me} has never killed ${other}`
          : `${me} has killed ${other} ${result.killDetails.length} time(s)`,
      );
    } catch (error) {
      this.logger.error(
        `Error getting victim kill history for ${pubgId}:`,
        error,
      );
      throw new HttpException(
        (error as Error)?.message || 'Failed to get victim kill history',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 某人击杀当前玩家的历史。
   *
   * `GET /api/v1/death-note/id/:pubgId/killed-by/:killerPubgId`
   */
  @Get(':pubgId/killed-by/:killerPubgId')
  async getKilledByHistory(
    @Param('pubgId') pubgId: string,
    @Param('killerPubgId') killerPubgId: string,
  ) {
    try {
      const result = await this.deathNoteService.getKilledByHistory(
        pubgId,
        killerPubgId,
      );
      return successResponse(
        result,
        `${result.targetNickname || killerPubgId} 击杀过 ${
          result.nickname || pubgId
        } ${result.killDetails.length} 次`,
      );
    } catch (error) {
      this.logger.error(
        `Error getting killed-by history for ${pubgId}:`,
        error,
      );
      throw new HttpException(
        (error as Error)?.message || 'Failed to get killed-by history',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 找「和我交过手的人」（输入联想）。
   *
   * `GET /api/v1/death-note/id/:pubgId/opponents?q=xxx`
   */
  @Get(':pubgId/opponents')
  async findOpponents(@Param('pubgId') pubgId: string, @Query('q') q?: string) {
    try {
      const items = await this.deathNoteService.findOpponents(pubgId, q ?? '');
      return successResponse({ items });
    } catch (error) {
      this.logger.error(`Error finding opponents for ${pubgId}:`, error);
      throw new HttpException(
        { success: false, message: '查询对手失败' },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 有数据的日期列表（日历绿点）。
   *
   * `GET /api/v1/death-note/id/:pubgId/available-dates`
   */
  @Get(':pubgId/available-dates')
  async getAvailableDates(@Param('pubgId') pubgId: string) {
    try {
      const result = await this.deathNoteService.getAvailableDates(pubgId);
      return successResponse(result);
    } catch (error) {
      this.logger.error(`Error getting available dates for ${pubgId}:`, error);
      throw new HttpException(
        (error as Error)?.message || 'Failed to get available dates',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 狙击互动列表。
   *
   * `GET /api/v1/death-note/id/:pubgId/snipers?target=xxx`
   */
  @Get(':pubgId/snipers')
  async getSniperList(
    @Param('pubgId') pubgId: string,
    @Query('target') target?: string,
  ) {
    try {
      const result = await this.deathNoteService.getSniperList(pubgId, target);
      return successResponse(result);
    } catch (error) {
      this.logger.error(`Error getting sniper list for ${pubgId}:`, error);
      throw new HttpException(
        (error as Error)?.message || 'Failed to get sniper list',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * 单场击杀/死亡明细（按需加载）。
   *
   * `GET /api/v1/death-note/id/:pubgId/match/:matchId/kill-details`
   */
  @Get(':pubgId/match/:matchId/kill-details')
  async matchKillDetails(
    @Param('pubgId') pubgId: string,
    @Param('matchId') matchId: string,
  ) {
    const data = await this.deathNoteService.getMatchKillDetails(
      pubgId,
      matchId,
    );
    return successResponse(data);
  }

  /**
   * 死亡笔记主列表（按天分组 / 单日 / 区间）。
   *
   * `GET /api/v1/death-note/id/:pubgId/matches?page=&date=&startDate=&endDate=&lifetime=`
   */
  @Get(':pubgId/matches')
  async getDeathNoteMatches(
    @Param('pubgId') pubgId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('pageSize') pageSizeLegacy?: string,
    @Query('date') date?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('lifetime') lifetime?: string,
  ) {
    try {
      const pageSize = limit ?? pageSizeLegacy;
      if (date) {
        validateDate(date, 'date');
        const result = await this.deathNoteService.getDeathNoteByDate(
          pubgId,
          date,
          lifetime === '1' || lifetime === 'true',
        );
        return successResponse(result);
      }

      if (startDate && endDate) {
        validateDate(startDate, 'startDate');
        validateDate(endDate, 'endDate');
        const result = await this.deathNoteService.getDeathNoteByDateRange(
          pubgId,
          startDate,
          endDate,
        );
        return successResponse(result);
      }

      // 与老接口同一套分页校验（page 1+，pageSize 1~50）。
      // 原来没有上限：limit=9999 会返回 3.9MB（实测），把响应和内存都拖垮。
      const { page: pageNum, pageSize: pageSizeNum } = validatePaginationParams(
        page,
        pageSize,
      );
      const result = await this.deathNoteService.getDeathNotePaginated(
        pubgId,
        pageNum,
        pageSizeNum,
      );
      return successResponse(result);
    } catch (error) {
      // 参数校验抛的是 400 —— 原样往上抛，别再被包成 500
      if (error instanceof HttpException) throw error;
      this.logger.error(`Error getting death note for ${pubgId}:`, error);
      throw new HttpException(
        (error as Error)?.message || 'Failed to get death note data',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
