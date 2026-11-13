// 狙击分析接口。与 death-note 的取数风格保持一致（直接 fetch，不引额外库）。

function getApiBase(): string {
  return window.location.origin + '/api/v1'
}

export interface SnipingStatus {
  ready: boolean
  nickname: string
  lastIngestAt?: string | null
  counts?: { alarm: number; watch: number; prelim: number; normal: number }
}

export interface SnipingSuspect {
  id: number
  suspectUserId: string
  nickname: string
  level: 'alarm' | 'watch' | 'prelim' | 'normal'
  llr: number
  /** 判据分解（nats） */
  llrTop1: number
  llrJoint: number
  llrDrop: number
  specMatches: number
  top1Count: number
  jointCount: number
  dropHits: number
  firstSeenAt: string | null
  lastSeenAt: string | null
}

export interface SnipingEvidence {
  id: number
  matchId: string
  playedAt: string
  targetSec: number
  medianDist: number | null
  damage: number
  kill: boolean
  dropOverlap: boolean
  top1: boolean
  joint: boolean
}

export interface SnipingTransition {
  id: number
  nickname: string
  at: string
  from: string
  to: string
  llr: number
  matches: number
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(getApiBase() + path)
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return res.json() as Promise<T>
}

export function fetchSnipingStatus(nickname: string) {
  return get<SnipingStatus>(`/sniping/nickname/${encodeURIComponent(nickname)}/status`)
}

export function fetchSnipingBoard(
  nickname: string,
  params: { level?: string; limit?: number; sort?: string } = {},
) {
  const qs = new URLSearchParams()
  if (params.level) qs.set('level', params.level)
  if (params.limit) qs.set('limit', String(params.limit))
  if (params.sort) qs.set('sort', params.sort)
  const q = qs.toString()
  return get<{ nickname: string; rows: SnipingSuspect[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/board${q ? '?' + q : ''}`,
  )
}

export function fetchSnipingSuspect(nickname: string, suspect: string) {
  return get<SnipingSuspect>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/suspect/${encodeURIComponent(suspect)}`,
  )
}

export function fetchSnipingEvidence(nickname: string, suspect: string, limit = 200) {
  return get<{ suspect: string; rows: SnipingEvidence[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/suspect/${encodeURIComponent(suspect)}/evidence?limit=${limit}`,
  )
}

export function fetchSnipingTransitions(nickname: string, days = 7) {
  return get<{ nickname: string; rows: SnipingTransition[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/transitions?days=${days}`,
  )
}

/** LLR → 该强度区间的历史命中率（人工标签实测标定） */
export function calibBand(llr: number): string {
  if (llr >= 30) return '~73%'
  if (llr >= 20) return '~50%'
  if (llr >= 15) return '~40%'
  if (llr >= 5) return '~17%'
  return '<1%'
}
