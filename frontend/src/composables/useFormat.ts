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

const TEAM_NAMES: Record<string, string> = {
  solo: '单排',
  duo: '双排',
  squad: '四排',
}

/** 非战术竞技的特殊玩法（库里实测出现的都已收录） */
const SPECIAL_MODES: Record<string, { label: string; kind: string }> = {
  tdm: { label: '团队竞技 TDM', kind: '团队竞技' },
  'tdm-fpp': { label: '团队竞技 TDM (FPP)', kind: '团队竞技' },
  sdm: { label: '死斗模式 SDM', kind: '团队竞技' },
  'sdm-fpp': { label: '死斗模式 SDM (FPP)', kind: '团队竞技' },
  war: { label: '战争模式', kind: '团队竞技' },
  'war-fpp': { label: '战争模式 (FPP)', kind: '团队竞技' },
  arena: { label: '竞技场', kind: '竞技场' },
  'arena-fpp': { label: '竞技场 (FPP)', kind: '竞技场' },
  zulu_hell: { label: '僵尸围城', kind: '僵尸' },
  'zulu_hell-fpp': { label: '僵尸围城 (FPP)', kind: '僵尸' },
}

/** 对局类型的中文名 */
const TYPE_NAMES: Record<string, string> = {
  official: '普通匹配',
  competitive: '竞技',
  event: '活动',
  arcade: '街机',
  airoyale: '人机局',
  tutorialatoz: '训练场',
  custom: '自定义',
}

export function useFormat() {
  function formatDate(dateStr: string): string {
    if (!dateStr) return '未知'
    const date = new Date(dateStr)
    return date.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  }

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
    const typeMap: Record<string, string> = {
      death_note_generate: '初次生成',
      death_note_incremental_update: '增量更新',
      death_note_force_generate: '强制生成',
      death_note_resume: '断点续传',
      reparse_all: '重解析全部',
      reparse_user: '玩家重解析',
      reparse_match: '单场重解析',
      sync_local_matches: '同步本地数据',
      sniping_rebuild: '重建狙击分析',
      nickname_refresh: '昵称巡检',
      daily_incremental: '每日增量',
    }
    return typeMap[type] || type || '-'
  }

  /**
   * 统一按北京时间显示。
   *
   * 不用浏览器默认时区：后端所有日期分组（比赛目录、按天统计、档位区间）
   * 都是按 Asia/Shanghai 算的，前端跟着用同一个时区，
   * 才不会出现「某场比赛在 11-13 的目录里，但页面显示 11-12 20:00」。
   */
  function formatDateTime(dateStr: string): string {
    if (!dateStr) return '-'
    return new Date(dateStr).toLocaleString('zh-CN', {
      hour12: false,
      timeZone: 'Asia/Shanghai',
    })
  }

  /** Date → YYYY-MM-DD（按北京时间，与后端日期口径一致） */
  function toDateStr(date: Date): string {
    return date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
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
   * 把 gameMode / matchType 拆成可读的结构化信息。
   *
   * 原始值形如 `squad-fpp`、`sdm-fpp`、`zulu_hell-fpp`——直接显示给用户
   * 既看不懂，也丢掉了「队伍规模 / 视角 / 玩法」三个独立维度。
   * 这里统一解析，前端各处（管理端对局列表、用户端比赛卡片）共用一套口径。
   */
  function parseMode(gameMode?: string | null, matchType?: string | null): ModeInfo {
    const raw = (gameMode || '').toLowerCase()
    const type = (matchType || '').toLowerCase()
    const typeName = TYPE_NAMES[type] || type

    const special = SPECIAL_MODES[raw]
    if (special) {
      return {
        team: '—',
        view: raw.endsWith('-fpp') ? 'FPP' : 'TPP',
        kind: special.kind,
        label: special.label,
        detail: `${raw} · ${special.kind} · ${typeName}`,
        raw,
        ranked: false,
      }
    }

    const m = raw.match(/^(solo|duo|squad)(-fpp)?$/)
    if (m) {
      const team = TEAM_NAMES[m[1]] || '—'
      const view = m[2] ? 'FPP' : 'TPP'
      return {
        team,
        view,
        kind: '战术竞技',
        label: `${team} ${view}`,
        detail: `${raw} · ${team} · ${view} · ${typeName}`,
        raw,
        ranked: true,
      }
    }

    // 未知模式：原样显示，但标明不参与分析
    return {
      team: '—',
      view: '—',
      kind: '未收录',
      label: raw || '未知模式',
      detail: `${raw || '(空)'} · 未收录的模式 · ${typeName}`,
      raw,
      ranked: false,
    }
  }

/**
 * YYYY-MM-DD → 「11 月 16 日 周一」
 *
 * 日卡 header 用它。原来直接显示 2026-11-16，和日历上的说法对不上，
 * 用户要在两处做一次心算才知道是不是同一天。
 */
function fmtDayCn(iso: string | null | undefined): string {
  if (!iso || iso === 'unknown') return '未知日期'
  const d = new Date(iso + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return iso
  const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${wd}`
}

  return {
    formatDate,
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
