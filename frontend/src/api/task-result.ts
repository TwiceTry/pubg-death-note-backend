import { t } from '@/i18n'

/**
 * 任务结果的**展示文案**：后端给 `{ code, params }`，这里按当前语言拼。
 *
 * ## 为什么要改成这样
 *
 * 原来后端直接拼好中文句子（`"管线完成：处理 350 场，失败 0 场"`）塞进
 * `tasks.result.message`，前端只能原样显示。后果：
 *
 * - 语言焊死在后端，换语言就得重新翻译一遍历史数据（**改不回来**）
 * - 前端想从结果里摘一句（列表只显示「处理 350 场」）只能猜字段名
 * - 文案改个措辞要发后端
 *
 * 现在后端额外给 `code` + `params`，文案归前端的 `i18n/zh-CN.ts`：
 *
 * ```
 * { code: 'pipeline.done', params: { processed: 350, skipped: 0, failed: 0 } }
 *   → t('result.pipeline.done', { processed: 350 }) + 省略 0 的部分
 * ```
 *
 * `message` 仍然保留：日志、老任务（历史数据只有 message）、排障时都还要它。
 */

interface TaskResultLike {
  success?: boolean
  message?: string
  code?: string
  params?: Record<string, string | number>
  [key: string]: unknown
}

/** 各结果码 → 生成文案的规则（0/空的部分不显示，避免「，跳过 0 场」这种噪音） */
const COMPOSERS: Record<string, (p: Record<string, string | number>) => string> = {
  'pipeline.done': (p) =>
    t('result.pipeline.done', { processed: Number(p.processed ?? 0) }) +
    (Number(p.skipped) > 0 ? t('result.pipeline.skipped', { skipped: Number(p.skipped) }) : '') +
    (Number(p.failed) > 0 ? t('result.pipeline.failed', { failed: Number(p.failed) }) : ''),
  'pipeline.continued': (p) => t('result.pipeline.continued', { processed: Number(p.processed ?? 0) }),
  'sync.done': (p) =>
    t('result.sync.done', {
      processed: Number(p.processed ?? 0),
      total: Number(p.total ?? 0),
    }) +
    (Number(p.newMatches) > 0 ? t('result.sync.newMatches', { n: Number(p.newMatches) }) : '') +
    (Number(p.updatedMatches) > 0
      ? t('result.sync.updatedMatches', { n: Number(p.updatedMatches) })
      : '') +
    (Number(p.newUserMatches) > 0
      ? t('result.sync.newUserMatches', { n: Number(p.newUserMatches) })
      : '') +
    (Number(p.promoted) > 0 ? t('result.sync.promoted', { n: Number(p.promoted) }) : '') +
    (Number(p.relayed) > 0 ? t('result.sync.relayed') : ''),
  'replay.backfill.done': (p) =>
    t('result.replayBackfill.done', { ok: Number(p.ok ?? 0) }) +
    (Number(p.unavailable) > 0
      ? t('result.replayBackfill.unavailable', { unavailable: Number(p.unavailable) })
      : '') +
    (Number(p.failed) > 0
      ? t('result.replayBackfill.failed', { failed: Number(p.failed) })
      : ''),
}

/**
 * 把任务结果转成一句话。`max` 用于列表里的截断（传 0 表示不截断）。
 *
 * 找不到 `code` 时退回 `message` —— 历史任务只有 message，不能让它显示空白。
 */
export function formatTaskResult(
  result: TaskResultLike | null | undefined,
  opts: { max?: number } = {},
): string {
  if (!result) return ''
  const composer = result.code ? COMPOSERS[result.code] : undefined
  const text = composer && result.params ? composer(result.params) : String(result.message ?? '')
  const max = opts.max ?? 0
  return max > 0 && text.length > max ? `${text.slice(0, max)}…` : text
}
