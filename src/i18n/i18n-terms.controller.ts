import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { I18nTermsService } from './i18n-terms.service';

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
  constructor(private readonly terms: I18nTermsService) {}

  @Get('terms')
  getTerms(@Query('lang') lang?: string) {
    const use = this.terms.supportedLanguages.includes(
      (lang ?? 'zh-CN') as 'zh-CN',
    )
      ? (lang ?? 'zh-CN')
      : 'zh-CN';
    return this.terms.build(use);
  }
}
