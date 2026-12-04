import { defineStore } from 'pinia'
import { ref } from 'vue'
import { fetchTerms } from '@/api/admin'
import { applyRuntimeTaskLabels, LEGACY_TASK_TYPE_LABELS } from '@/api/task-types'
import { TERMS_FALLBACK, type TermItem, type TermsShape } from '@/i18n/terms-fallback'

/**
 * 领域术语表（任务名 / 环节名 / 档位名 / 任务状态）。
 *
 * ## 数据流
 *
 * ```
 * 后端 GET /pubg/i18n/terms  → { lang, version, terms }
 *        ↓ 版本变了才覆盖
 * localStorage（admin.terms）→ 下次启动先用缓存渲染，后台再校验版本
 *        ↓ 接口失败
 * TERMS_FALLBACK（打包内置）→ 永远能渲染
 * ```
 *
 * ## 为什么要缓存
 *
 * 术语几乎不变，但每次打开后台都拉一次纯属浪费。按 `version` 判断：
 * 命中就不覆盖，避免「同一份数据触发所有依赖重渲染」。
 */
const STORAGE_KEY = 'admin.terms'

interface Cached {
  version: string
  terms: TermsShape
}

function readCache(): Cached | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Cached
    return parsed?.version && parsed?.terms ? parsed : null
  } catch {
    return null
  }
}

export const useTermsStore = defineStore('terms', () => {
  const cached = readCache()
  const terms = ref<TermsShape>(cached?.terms ?? TERMS_FALLBACK)
  const version = ref<string>(cached?.version ?? '')
  const loaded = ref(false)
  /** 接口失败时为 true —— 界面上可以显示「术语表用的是内置版本」 */
  const degraded = ref(false)

  /** 在飞的请求：并发调用（main.ts 启动 + 页面 onMounted）只发一次 */
  let inflight: Promise<void> | null = null

  /** 拉术语表。`force` 用于「清缓存」按钮那种场景 */
  async function load(force = false): Promise<void> {
    if (loaded.value && !force) return
    if (inflight) return inflight
    inflight = (async () => {
    try {
      const payload = await fetchTerms()
      if (!payload?.terms) throw new Error('术语表格式不对')
      // 版本没变就别覆盖：省掉一批无谓的重渲染
      if (!force && payload.version === version.value) {
        loaded.value = true
        return
      }
      version.value = payload.version
      terms.value = payload.terms
      degraded.value = false
      applyRuntimeTaskLabels(toLabelMap(payload.terms.task))
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ version: payload.version, terms: payload.terms }),
        )
      } catch {
        /* 存不下不影响功能 */
      }
    } catch {
      degraded.value = true
      // 已有缓存就不动它；没有就用内置兜底
      if (!cached) terms.value = TERMS_FALLBACK
      applyRuntimeTaskLabels(toLabelMap(terms.value.task))
    } finally {
      loaded.value = true
      inflight = null
    }
    })()
    return inflight
  }

  // 启动即把本地已知的任务名交给 `taskTypeLabel`（同步上下文也能用中文）
  applyRuntimeTaskLabels(toLabelMap(terms.value.task))

  function get(section: keyof TermsShape, key?: string | null): TermItem | null {
    if (!key) return null
    return terms.value[section][key] ?? null
  }

  function taskLabel(type?: string | null): string {
    if (!type) return '-'
    return (
      terms.value.task[type]?.label ??
      LEGACY_TASK_TYPE_LABELS[type] ??
      type
    )
  }

  function taskHint(type?: string | null): string {
    if (!type) return ''
    return terms.value.task[type]?.hint ?? ''
  }

  const stageLabel = (name?: string | null): string =>
    name ? (terms.value.stage[name]?.label ?? name) : '-'

  const statusLabel = (status?: string | null): string =>
    status ? (terms.value.status[status]?.label ?? status) : '-'

  const levelLabel = (level?: string | null): string =>
    level ? (terms.value.level[level]?.label ?? level) : '-'

  const levelHint = (level?: string | null): string =>
    level ? (terms.value.level[level]?.hint ?? '') : ''

  return {
    terms,
    version,
    loaded,
    degraded,
    load,
    get,
    taskLabel,
    taskHint,
    stageLabel,
    statusLabel,
    levelLabel,
    levelHint,
  }
})

function toLabelMap(map: Record<string, TermItem>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(map ?? {})) out[k] = v?.label ?? k
  return out
}
