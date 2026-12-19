import { onBeforeUnmount, reactive, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

/**
 * 把筛选/分页状态同步到 URL query。
 *
 * ## 为什么必须进 URL
 *
 * 这几个页面的筛选都是「看一组数据」的上下文：
 *   · 任务页：只看失败
 *   · 名册：搜 `Jiang` 且只看改过名
 *   · 玩家对局：11 月 + 四排 + 只看吃鸡
 *
 * 之前它们全是组件内 `ref`：
 *   · 刷新就没了（列表回到第 1 页、筛选全清）
 *   · 「返回」直接离开页面，而不是回到上一个筛选结果
 *   · 想把手上的这一屏发给同事，只能截图
 *   · 排查问题时「我看的是失败任务」这句话没法复现
 *
 * 进 URL 之后这些都自动成立，而且**筛选变化会留下历史记录**，
 * 后退键的语义终于对了。
 *
 * ## 实现要点
 *
 * 1. 值等于默认值时不写进 URL（`?search=` 这种空参数没有意义）
 * 2. 不污染别的参数（`?task=xxx` 这类和筛选无关的键原样保留）
 * 3. `router.replace` 而不是 `push`：筛选不是「页面跳转」，
 *    不该在历史里堆十条；分页同理（但页码变化是用户在翻，见下）
 * 4. 防抖 200ms：搜索框逐字输入不该每一击都改 URL
 * 5. 监听 route.query 反向同步，浏览器前进/后退时 state 跟着变
 */

const WRITE_DEBOUNCE_MS = 200

export function useQueryFilters<T extends Record<string, string>>(defaults: T): T {
  const route = useRoute()
  const router = useRouter()
  const keys = Object.keys(defaults) as Array<keyof T & string>

  const state = reactive({ ...defaults }) as T

  // 首次进入：URL 里有的就用 URL 的
  for (const k of keys) {
    const v = route.query[k]
    if (typeof v === 'string' && v !== '') state[k] = v as T[typeof k]
  }

  let writing = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let resetTimer: ReturnType<typeof setTimeout> | null = null

  watch(
    state,
    () => {
      if (writing) return
      // 记下发起时所在页面：200ms 内用户可能已经切页（审计 A1）
      const startedPath = router.currentRoute.value.path
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        // 已离开页面 → 不写：否则旧筛选会被拼到新页面的 URL 上
        if (router.currentRoute.value.path !== startedPath) return
        const query = { ...router.currentRoute.value.query }
        let changed = false
        for (const k of keys) {
          const v = state[k] as string
          const cur = query[k]
          if (!v || v === defaults[k]) {
            if (cur !== undefined) {
              delete query[k]
              changed = true
            }
          } else if (cur !== v) {
            query[k] = v
            changed = true
          }
        }
        if (!changed) return
        void router.replace({ path: startedPath, query })
      }, WRITE_DEBOUNCE_MS)
    },
    { deep: true },
  )

  // 浏览器前进/后退、或别处改了 query
  watch(
    () => route.query,
    (q) => {
      writing = true
      for (const k of keys) {
        const raw = q[k]
        const v = typeof raw === 'string' && raw !== '' ? raw : defaults[k]
        if (state[k] !== v) state[k] = v as T[typeof k]
      }
      // 让上面的 watch 跳过这一轮同步
      if (resetTimer) clearTimeout(resetTimer)
      resetTimer = setTimeout(() => {
        writing = false
        resetTimer = null
      }, 0)
    },
    { deep: true },
  )

  // 卸载时清掉未触发的定时器（原来没清 → 离页后仍可能执行，审计 A1）
  onBeforeUnmount(() => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
  })

  return state
}
