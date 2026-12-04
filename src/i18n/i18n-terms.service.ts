import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { TASK_META } from '../task/task.meta';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { TaskStatus } from '../task/task.service';

/**
 * **领域术语表**——后端是这些词的定义方，所以只在这里维护一份。
 *
 * ## 为什么术语不走前端 i18n 文件
 *
 * 任务名、环节名、档位名、任务状态都是**后端逻辑的产物**：`TASK_META.label` 决定任务列表里
 * 叫什么，`analyzer.label` 决定环节叫什么，档位值是后端算出来的。前端抄一份必然漂移 ——
 * 实际发生过：同一个任务在任务列表叫「同步本地对局」、在冲突提示里叫「同步本地数据」，
 * 还夹着 `reparse_all` 这种已废弃的类型名。
 *
 * ## 和界面文案的分工
 *
 * | 类型 | 归属 | 例子 |
 * |---|---|---|
 * | 领域术语（本文件） | 后端 | 重跑分析 / 狙击分析 / 高度可疑 / 已完成 |
 * | 界面文案 | 前端 `i18n/zh-CN.ts` | 按钮、表头、空态、确认框 |
 * | 后端拼好的句子 | 暂不 i18n | `"管线完成：处理 350 场"` |
 *
 * ## 版本号
 *
 * `version` 是内容的 sha1 前 12 位。前端按它做 localStorage 缓存：
 * 术语变了就重新拉，没变就用缓存（省一次往返）。接口挂了用前端内置 fallback
 * —— **首屏永远能渲染**，这是把文案放后端时唯一必须付出的代价。
 */
@Injectable()
export class I18nTermsService {
  constructor(private readonly analysisRunner: AnalysisRunnerService) {}

  /** 支持的语言（目前只有中文；加语言时在这里登记 + 补 label 即可） */
  readonly supportedLanguages = ['zh-CN'] as const;

  build(lang = 'zh-CN'): {
    lang: string;
    version: string;
    terms: Record<string, Record<string, { label: string; hint?: string }>>;
  } {
    const tasks: Record<string, { label: string; hint?: string }> = {};
    for (const [type, meta] of Object.entries(TASK_META)) {
      tasks[type] = { label: meta.label, hint: meta.hint };
    }

    // 环节名来自插件自己声明的 `label` —— 加插件不用改这里
    const stages: Record<string, { label: string }> = {};
    for (const a of this.analysisRunner.listAnalyzers()) {
      stages[a.name] = { label: a.label || a.name };
    }

    const status: Record<string, { label: string }> = {
      [TaskStatus.PENDING]: { label: '等待中' },
      [TaskStatus.RUNNING]: { label: '进行中' },
      [TaskStatus.COMPLETED]: { label: '已完成' },
      [TaskStatus.FAILED]: { label: '失败' },
      [TaskStatus.CANCELLED]: { label: '已取消' },
    };

    /**
     * 档位名。值由后端算出（`sniper_suspects.level`），所以名字放这里 ——
     * 前端原来在 `plugins/sniping/utils.ts` 里 switch 了一份，两处容易改一处忘一处。
     */
    // 只给名字：解释性文字是界面文案（前端 `i18n/zh-CN.ts` 的 `level.*.hint`）
    const level: Record<string, { label: string }> = {
      alarm: { label: '高度可疑' },
      watch: { label: '中度可疑' },
      prelim: { label: '轻度可疑' },
      normal: { label: '正常' },
    };

    const terms = { task: tasks, stage: stages, status, level };
    const version = createHash('sha1')
      .update(JSON.stringify(terms))
      .digest('hex')
      .slice(0, 12);

    return { lang, version, terms };
  }
}
