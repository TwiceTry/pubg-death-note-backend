import { reactive } from 'vue'

/**
 * 管理端 toast（与客户端的 `useToast` 分开）。
 *
 * ## 为什么不复用客户端那个
 *
 * 客户端的是深色主题（`--c-*` 令牌），而且只有 `info/success/error` 三档、
 * 没有「补充一行提示」的能力。管理端的错误经常需要两行：
 * 第一行是后端原话（排障用），第二行是「下一步该做什么」
 * （`正在跑「增量更新」（42%），等它结束或先去任务中心取消`）。
 *
 * 两端本来就是两套设计系统，连提示层也不该强行共用 —— 共用会让
 * 任何一端的调整都要去兼容另一方。
 *
 * ## 与行内提示的分工
 *
 *   toast（一次性事件）：操作成功/失败、冲突提示、已复制
 *   行内（持续性状态）：任务进度、未配置 Token、空态与加载态
 *
 * 把持续性状态塞进 toast 是错的：3 秒后消失，用户永远看不到"任务还在跑"。
 */

export type AdminToastTone = 'ok' | 'bad' | 'info'

export interface AdminToastItem {
  id: number
  tone: AdminToastTone
  text: string
  /** 第二行：下一步建议 */
  hint?: string
}

const MAX = 4
let seq = 0

export const adminToasts = reactive<AdminToastItem[]>([])

/** 每条 toast 的自动关闭定时器：手动 dismiss 时一并清掉（UX-15） */
const timers = new Map<number, ReturnType<typeof setTimeout>>()

function push(tone: AdminToastTone, text: string, hint?: string) {
  const id = ++seq
  adminToasts.push({ id, tone, text, hint })
  if (adminToasts.length > MAX) adminToasts.shift()
  // 失败信息给人看的时间长一点（要读、要判断、可能要复制）
  timers.set(id, setTimeout(() => dismiss(id), tone === 'bad' ? 6000 : 3000))
  return id
}

export function dismiss(id: number) {
  const timer = timers.get(id)
  if (timer) {
    clearTimeout(timer)
    timers.delete(id)
  }
  const i = adminToasts.findIndex((x) => x.id === id)
  if (i >= 0) adminToasts.splice(i, 1)
}

export const toast = {
  ok: (text: string, hint?: string) => push('ok', text, hint),
  bad: (text: string, hint?: string) => push('bad', text, hint),
  info: (text: string, hint?: string) => push('info', text, hint),
}
