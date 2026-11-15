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

  return { formatDate, formatDistance, isAIPlayer, formatTaskType, formatDateTime, toDateStr, isArcadeMode }
}
