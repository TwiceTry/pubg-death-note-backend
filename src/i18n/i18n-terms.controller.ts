import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { I18nTermsService } from './i18n-terms.service';
import {
  GLOSSARY_CATEGORIES,
  GameDataI18nService,
  type GlossaryCategory,
} from '../game-data-i18n/game-data-i18n.service';

/**
 * 领域术语表（任务名 / 环节名 / 档位名 / 任务状态）。
 *
 * `GET /api/v1/pubg/i18n/terms?lang=zh-CN`
 *
 * 前端启动拉一次、按 `version` 缓存到 localStorage；接口不可用时用内置 fallback
 * —— 管理端永远能渲染，不会因为术语接口挂了变成空白页。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/i18n')
export class I18nTermsController {
  constructor(
    private readonly terms: I18nTermsService,
    private readonly glossary: GameDataI18nService,
  ) {}

  @Get('terms')
  getTerms(@Query('lang') lang?: string) {
    const use = this.terms.supportedLanguages.includes(
      (lang ?? 'zh-CN') as 'zh-CN',
    )
      ? (lang ?? 'zh-CN')
      : 'zh-CN';
    return this.terms.build(use);
  }

  /**
   * 游戏名词对照（地图 / 模式 / 武器 / 队伍 / 对局类型 / 模式归类）。
   *
   * ## 为什么这几个词不放在代码里
   *
   * 它们随赛季、版本、联动天天变。写进代码意味着「加一个地图名」要重新构建镜像、
   * 发版、部署 —— 运营改词不该走发布流程。所以搬进 `game_glossary` 表：
   * 运行时权威在 DB，内置 JSON 只当种子与兜底（DB 里没有的键仍可翻）。
   *
   * `GET /api/v1/pubg/i18n/game-dict`
   */
  @Get('game-dict')
  getGameDict() {
    return {
      version: this.glossary.getVersion(),
      categories: GLOSSARY_CATEGORIES,
      counts: this.glossary.stats(),
      data: this.glossary.getI18nData(),
    };
  }

  /**
   * 「库里出现过、字典里没收」的值 —— 发现新词的入口。
   *
   * `GET /api/v1/pubg/i18n/game-dict/missing`
   *
   * 赛季更新后地图/模式/武器串会变，界面就会显示原始 id（`TDM_Savage`）。
   * 直接从 `matches` / `kill_events` group by 一遍，比肉眼翻几千场靠谱。
   */
  @Get('game-dict/missing')
  async getGameDictMissing(@Query('limit') limit?: string) {
    const n = Math.min(Math.max(Number(limit) || 20, 1), 100);
    return { missing: await this.glossary.missingKeys(n) };
  }

  /**
   * 保存一个分类（整类替换，值为空串 = 删除该键）。
   *
   * `PUT /api/v1/pubg/i18n/game-dict`  { category: 'maps', entries: { Erangel: '艾伦格' } }
   *
   * 写完立即重建内存字典 —— **不用重启、不用发版**，客户端下次请求就是新文案。
   */
  @Put('game-dict')
  async updateGameDict(
    @Body() body: { category?: string; entries?: Record<string, string> },
  ) {
    const category = body?.category;
    if (
      !category ||
      !(GLOSSARY_CATEGORIES as readonly string[]).includes(category)
    ) {
      throw new BadRequestException(
        `category 必须是 ${GLOSSARY_CATEGORIES.join(' / ')} 之一`,
      );
    }
    if (!body?.entries || typeof body.entries !== 'object') {
      throw new BadRequestException('entries 必须是 { 原值: 中文名 } 对象');
    }

    const result = await this.glossary.replaceCategory(
      category as GlossaryCategory,
      body.entries,
    );
    return { category, ...result, version: this.glossary.getVersion() };
  }
}
