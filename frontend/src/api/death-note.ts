import type {
  DeathNoteResponse,
  AvailableDatesResponse,
  SnipersResponse,
  VictimHistoryResponse,
  GameDataI18nResponse,
} from './types'

function getApiBase(): string {
  return window.location.origin + '/api/v1'
}

export async function fetchMatches(
  nickname: string,
  params: {
    page?: number
    pageSize?: number
    date?: string
    startDate?: string
    endDate?: string
    /** 按天查询时，KPI 是否按全部历史统计（首屏用，避免切换日期时数字乱跳） */
    lifetime?: boolean
  } = {}
): Promise<DeathNoteResponse> {
  const query = new URLSearchParams()
  if (params.page) query.set('page', String(params.page))
  if (params.pageSize) query.set('pageSize', String(params.pageSize))
  if (params.date) query.set('date', params.date)
  if (params.startDate) query.set('startDate', params.startDate)
  if (params.endDate) query.set('endDate', params.endDate)
  if (params.lifetime) query.set('lifetime', '1')

  const qs = query.toString()
  const url = `${getApiBase()}/death-note/nickname/${encodeURIComponent(nickname)}/matches${qs ? '?' + qs : ''}`
  const res = await fetch(url)
  return res.json()
}

export async function fetchAvailableDates(nickname: string): Promise<AvailableDatesResponse> {
  const url = `${getApiBase()}/death-note/nickname/${encodeURIComponent(nickname)}/available-dates`
  const res = await fetch(url)
  return res.json()
}

export async function fetchSnipers(nickname: string): Promise<SnipersResponse> {
  const url = `${getApiBase()}/death-note/nickname/${encodeURIComponent(nickname)}/snipers`
  const res = await fetch(url)
  return res.json()
}

export async function fetchVictimHistory(nickname: string, victimNickname: string): Promise<VictimHistoryResponse> {
  const url = `${getApiBase()}/death-note/nickname/${encodeURIComponent(nickname)}/victim/${encodeURIComponent(victimNickname)}`
  const res = await fetch(url)
  return res.json()
}

export async function fetchKilledBy(nickname: string, killerNickname: string): Promise<VictimHistoryResponse> {
  const url = `${getApiBase()}/death-note/nickname/${encodeURIComponent(nickname)}/killed-by/${encodeURIComponent(killerNickname)}`
  const res = await fetch(url)
  return res.json()
}

export async function fetchGameDataI18n(): Promise<GameDataI18nResponse> {
  const url = `${getApiBase()}/death-note/i18n/game-data`
  const res = await fetch(url)
  return res.json()
}
