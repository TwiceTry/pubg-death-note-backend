import { ref } from 'vue'
import { applyRuntimeTaskLabels, taskTypeLabel } from '@/api/task-types'
import { fetchTaskTypes } from '@/api/admin'
import { useI18nStore } from '@/stores/i18n'

/**
 * 任务类型的中文名。
 *
 * 原来这里写死了一份映射表，结果后端删了 5 个类型、加了 `pipeline_analyze`
 * 之后，前端还在显示已经不存在的 `reparse_all`，新类型则显示原始字符串。
 *
 * 现在改成从 `GET /tasks/types` 拉（后端 `TASK_META` 是唯一来源）。
 *
 * 放在模块级（而不是 `useFormat()` 内部）：整个应用只需要拉一次，
 * 而且 `ref` 被模板依赖，拉到之后会自动重渲染。
 */
const taskTypeLabels = ref<Record<string, string> | null>(null)
let taskTypeLoading: Promise<void> | null = null

function ensureTaskTypeLabels(): Promise<void> {
  if (taskTypeLabels.value) return Promise.resolve()
  if (taskTypeLoading) return taskTypeLoading
  taskTypeLoading = (async () => {
    try {
      const d = await fetchTaskTypes()
      taskTypeLabels.value = Object.fromEntries(d.types.map((t) => [t.type, t.label]))
      // 顺手灌进运行时表：toast / 确认框这些同步上下文也就拿到中文名了
      applyRuntimeTaskLabels(taskTypeLabels.value)
    } catch {
      // 拉不到就一直用原始 type，不阻断页面
      taskTypeLoading = null
    }
  })()
  return taskTypeLoading
}
export interface ModeInfo {
  /** 队伍规模：单排 / 双排 / 四排 / — */
  team: string
  /** 视角：TPP / FPP / — */
  view: string
  /** 玩法：战术竞技 / 团队竞技 / 僵尸 / 未收录 */
  kind: string
  /** 一行摘要，如「四排 FPP」「团队竞技 TDM」 */
  label: string
  /** 悬停用的完整描述 */
  detail: string
  /** 原始 gameMode */
  raw: string
  /** 是否参与狙击分析（战术竞技） */
  ranked: boolean
}

export function useFormat() {
  // 所有游戏数据中文名都来自这一份（后端下发的 JSON），前端不再写死
  const i18n = useI18nStore()

  function formatDistance(centimeters: number): string {
    const cm = Number(centimeters)
    if (!isFinite(cm)) return '-'
    const meters = cm / 100
    if (meters >= 1000) return (meters / 1000).toFixed(2) + ' km'
    if (meters >= 100) return Math.round(meters) + ' m'
    if (meters >= 1) return meters.toFixed(1) + ' m'
    return Math.round(cm) + ' cm'
  }

  function isAIPlayer(playerId: string): boolean {
    return !!playerId && playerId.toLowerCase().startsWith('ai')
  }

  function formatTaskType(type: string): string {
    // 懒加载：第一次调用时发起请求，拿到后 `taskTypeLabels` 变化会触发重渲染。
    // **首帧用本地表兜底**：不用等接口，也不会闪一下 `pipeline_analyze`。
    if (!taskTypeLabels.value) void ensureTaskTypeLabels()
    return taskTypeLabel(type)
  }

  /**
   * 显示「时刻」—— 按**浏览器时区**。
   *
   * 时刻是绝对值（后端存 UTC，API 传 ISO 8601），用户应该看到自己所在
   * 时区的本地时间。
   *
   * ⚠️ 但要注意一个必然的观感矛盾：后端的「按天分组」是按**配置时区**
   * 算的（`TimeUtil`，当前 Asia/Shanghai），而这里按浏览器时区渲染。
   * 跨天边界上的比赛会出现「11-19 的分组里显示 11-18 20:34」。
   *
   * 处理办法是 UI 上把两者分开：**分组标题用后端返回的 date 字段
   * （原样显示，不转换）**，条目里只显示时刻、不重复显示日期。
   * 实测该玩家 3461 场里有 35.7% 落在 UTC 16:00 之后，这个矛盾很常见。
   */
  function formatDateTime(dateStr: string): string {
    if (!dateStr) return '—'
    const d = new Date(dateStr)
    if (Number.isNaN(d.getTime())) return '—'
    // 展示审计 F6：统一 `YYYY-MM-DD HH:mm`（原来是 toLocaleString 的斜杠 + 秒）
    const p = (x: number) => String(x).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
  }

  /**
   * Date → YYYY-MM-DD（**业务日期**，按后端的配置时区）。
   *
   * 这不是「时刻的本地化」，而是「后端定义的那一天」——
   * 必须跟后端 `TimeUtil.dayKey` 用同一个时区，否则前端算出来的日期
   * 与后端分组对不上。
   *
   * ⚠️ 改后端 `TZ` 时必须同步改这里（或改成从配置接口读取）。
   */
  const BUSINESS_TZ = 'Asia/Shanghai'
  function toDateStr(date: Date): string {
    return date.toLocaleDateString('sv-SE', { timeZone: BUSINESS_TZ })
  }

  /**
   * 是否街机/非战术竞技模式。
   *
   * 用白名单而不是关键词匹配：原来只认 tdm/war/arena，
   * 漏掉了 sdm（死斗团竞，库里 33 场）和 zulu（僵尸，3 场）。
   * 白名单的好处是新模式默认被排除，不会因为忘了加关键词而漏掉。
   */
  function isArcadeMode(gameMode: string): boolean {
    const mode = (gameMode || '').toLowerCase()
    return !/^(solo|duo|squad)(-fpp)?$/.test(mode)
  }

  /**
   * YYYY-MM-DD → 「11 月 16 日 周一」
   *
   * 日卡 header、日历范围行都用它。原来直接显示 2026-11-16，
   * 和日历上的说法对不上，用户要在两处做一次心算。
   */
  function fmtDayCn(iso: string | null | undefined): string {
    if (!iso || iso === 'unknown') return '未知日期'
    const d = new Date(iso + 'T00:00:00')
    if (Number.isNaN(d.getTime())) return iso
    const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${wd}`
  }

  /**
   * 把 gameMode / matchType 拆成可读的结构化信息。
   *
   * 原始值形如 `squad-fpp`、`sdm-fpp`、`zulu_hell-fpp`——直接显示给用户
   * 既看不懂，也丢掉了「队伍规模 / 视角 / 玩法」三个独立维度。
   * 这里统一解析，前端各处（管理端对局列表、用户端比赛卡片）共用一套口径。
   */
  /**
   * 把 gameMode / matchType 拆成可读的结构化信息。
   *
   * 所有中文名都来自后端下发的 game-data-i18n.json（maps / gameModes /
   * teams / matchTypes / modeKinds），前端不再维护任何字典副本——
   * 之前 useFormat / PlayerDetailView / DataSyncView 各写一份，
   * 库里出现新模式时就各缺各的。
   *
   * 前端只负责「拆维度」这件事：队伍从 solo/duo/squad 前缀取，
   * 视角从 -fpp 后缀取，其余（中文名、玩法归类）全部查字典。
   */
  function parseMode(gameMode?: string | null, matchType?: string | null): ModeInfo {
    const raw = (gameMode || '').toLowerCase()
    const typeZh = i18n.translateMatchType((matchType || '').toLowerCase())

    const zh = i18n.gameModes[raw] || ''
    const kind = i18n.modeKind(raw)
    const view = raw.endsWith('-fpp') ? 'FPP' : raw ? 'TPP' : '—'
    const m = raw.match(/^(solo|duo|squad)(-fpp)?$/) || raw.match(/^(solo|duo|squad)-/)
    const team = m ? i18n.teamName(m[1]) || m[1] : ''

    // 战术竞技：显示「四排 TPP」（队伍 + 视角），其余模式直接用字典里的全称
    const label = raw ? (kind === '战术竞技' && team ? `${team} ${view}` : zh || raw) : '未知模式'

    const parts = [raw || '(空)']
    if (team) parts.push(team)
    if (view && view !== '—') parts.push(view)
    parts.push(kind || '未收录的模式')
    if (typeZh) parts.push(typeZh)

    return {
      team: team || '—',
      view,
      kind: kind || '未收录',
      label,
      detail: parts.join(' · '),
      raw,
      ranked: i18n.isRankedMode(raw) && !!raw,
    }
  }

  return {
    formatDistance,
    isAIPlayer,
    formatTaskType,
    formatDateTime,
    toDateStr,
    fmtDayCn,
    isArcadeMode,
    parseMode,
  }
}
