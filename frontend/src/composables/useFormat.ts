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
      reparse_user: '用户重解析',
      reparse_match: '单场重解析',
      sync_local_matches: '同步本地数据',
    }
    return typeMap[type] || type || '-'
  }

  function formatDateTime(dateStr: string): string {
    if (!dateStr) return '-'
    return new Date(dateStr).toLocaleString('zh-CN', { hour12: false })
  }

  function toDateStr(date: Date): string {
    return (
      date.getFullYear() +
      '-' +
      String(date.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(date.getDate()).padStart(2, '0')
    )
  }

  function isArcadeMode(gameMode: string): boolean {
    const mode = (gameMode || '').toLowerCase()
    return mode.includes('tdm') || mode.includes('war') || mode.includes('arena')
  }

  return { formatDate, formatDistance, isAIPlayer, formatTaskType, formatDateTime, toDateStr, isArcadeMode }
}
