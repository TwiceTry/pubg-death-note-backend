import { apiFetch } from './http'
// 狙击分析接口。与 death-note 的取数风格保持一致（直接 fetch，不引额外库）。

function getApiBase(): string {
  return window.location.origin + '/api/v1'
}

export interface SnipingStatus {
  ready: boolean
  nickname: string
  lastIngestAt?: string | null
  counts?: { alarm: number; watch: number; prelim: number; normal: number }
  /** 分析覆盖的对局数（时间段模式下为 0，看 range） */
  matches?: number
  /** 时间段模式：档位是「这段时间内」独立重算的 */
  range?: { from: string | null; to: string | null } | null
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
  /** 与目标的同场总次数 */
  matches?: number
  /** 击杀目标的场次数 */
  kills?: number
  /** 其中距离 >= 50m 的击杀场次 */
  farKills?: number
  /** 击杀目标时自己在安全区外、目标在圈内的次数 */
  outOfZoneKills?: number
  /** 目标死后 25 秒内、200 米内用武器自杀的次数 */
  suicideAfterTargets?: number
  /** 目标死后 25 秒内、200 米内活着登出的次数 */
  logoutAfterTargets?: number
  /** 单局内与你遭遇 ≥3 次的场次数（分开又重逢） */
  encounter3Matches?: number
  /** 比你晚落地 5–120 秒且落点 200 米内的次数 */
  followLandings?: number
  /** 有落点时间可比的场次数（跟跳的分母） */
  landingSamples?: number
  /** 被目标击杀的场次数 */
  deaths?: number
  /** 曾用名（按时间升序，不含当前昵称） */
  formerNames?: string[]
  firstSeenAt: string | null
  lastSeenAt: string | null
  /** 以下是「按时间段查询」时附带的该段表现（累计档位不变） */
  rangeMatches?: number
  rangeTop1?: number
  rangeDrop?: number
  rangeKills?: number
  /** 本段「我杀了他」的次数（来自 killEvent） */
  rangeDeaths?: number
  rangeDamage?: number
  rangeLast?: string | null
}

export interface SnipingEvidence {
  id: number
  matchId: string
  playedAt: string
  targetSec: number
  medianDist: number | null
  /** 本场与你「独立遭遇」的次数（≤120m、≥20s、间隔 >90s 算一次） */
  encounters?: number
  /** 比你晚落地多少秒（负数 = 他先落） */
  landDelayS?: number | null
  /** 落点距离（米） */
  landDistM?: number | null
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

/**
 * 统一解包 { success, data }。
 *
 * 后端用 Express 中间件把所有响应包成 { success: true, data: <业务数据> }，
 * 这里解出 data，各视图拿到的对象形状与改造前完全一致。
 * 失败时抛错，由调用方的 catch 处理。
 */
async function unwrap<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  const body = await res.json()
  if (body && typeof body === 'object' && typeof body.success === 'boolean') {
    if (!body.success) {
      throw new Error(body.error?.message || body.message || '请求失败')
    }
    // 保留 success 字段：store / 视图里还有 `if (data.success)` 这类判断，
    // 去掉会让它们永远为 false（解包后 data 里就没有 success 了）。
    const inner = ('data' in body ? body.data : body) ?? body
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, success: true } as T
    }
    return inner as T
  }
  return body as T
}

async function get<T>(path: string): Promise<T> {
  return unwrap<T>(await apiFetch(getApiBase() + path))
}

export function fetchSnipingStatus(nickname: string, params: { from?: string; to?: string } = {}) {
  const qs = new URLSearchParams()
  if (params.from) qs.set('from', params.from)
  if (params.to) qs.set('to', params.to)
  const q = qs.toString()
  return get<SnipingStatus>(`/sniping/nickname/${encodeURIComponent(nickname)}/status${q ? '?' + q : ''}`)
}

export function fetchSnipingBoard(
  nickname: string,
  params: { level?: string; limit?: number; sort?: string; from?: string; to?: string } = {},
) {
  const qs = new URLSearchParams()
  if (params.level) qs.set('level', params.level)
  if (params.limit) qs.set('limit', String(params.limit))
  if (params.sort) qs.set('sort', params.sort)
  if (params.from) qs.set('from', params.from)
  if (params.to) qs.set('to', params.to)
  const q = qs.toString()
  return get<{ nickname: string; items: SnipingSuspect[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/board${q ? '?' + q : ''}`,
  )
}

/** 只取可疑 id 列表（打标用，比 board 轻 100 倍） */
export function fetchFlaggedIds(nickname: string): Promise<{ ids: string[] }> {
  return get(`/sniping/nickname/${encodeURIComponent(nickname)}/flagged-ids`)
}

/** 批量取每场的信号计数（列表徽章用，只返回计数） */
export function fetchMatchBadges(
  nickname: string,
  matchIds: string[],
): Promise<{
  badges: Record<
    string,
    { signals: number; top1Count: number; dropCount: number; killCount: number; alarmCount: number }
  >
}> {
  if (!matchIds.length) return Promise.resolve({ badges: {} })
  const qs = new URLSearchParams({ ids: matchIds.slice(0, 200).join(',') })
  return get(`/sniping/nickname/${encodeURIComponent(nickname)}/match-badges?${qs.toString()}`)
}

export interface SnipingMatchSummary {
  matchId: string
  playedAt: string
  mapName?: string | null
  gameMode?: string | null
  /** 对局类型：official / competitive / event / arcade / ... */
  matchType?: string | null
  /** 该场我的排名 */
  ranking?: number | null
  won?: boolean
  /** 我在这一局的击杀 / 死亡 */
  myKills?: number
  myDeaths?: number
  /** 该场产生证据的人数 */
  total: number
  /** 其中有信号（跟随/跳点/击杀）的 */
  signals: number
  top1Count: number
  dropCount: number
  killCount: number
  damage: number
  /** 该场出现的「高度可疑」档人数 */
  alarmCount: number
  watchCount: number
  prelimCount?: number
  normalCount?: number
}

export interface SnipingMatchSuspect {
  /** 点进这个人的详情用 */
  suspectUserId: string
  nickname: string
  /** 历史累计档位 */
  level: string
  llr: number
  /** 其中有贴近的场次 */
  specMatches: number
  /** 总同场次数（卡片上的「累计同场 N 次」用这个） */
  matches?: number
  targetSec: number
  medianDist: number | null
  /** 本场与你「独立遭遇」的次数 */
  encounters?: number
  /** 比你晚落地多少秒（负数 = 他先落） */
  landDelayS?: number | null
  /** 落点距离（米） */
  landDistM?: number | null
  damage: number
  kill: boolean
  dropOverlap: boolean
  top1: boolean
  joint: boolean
  killInfo: { weapon: string; distM: number; headshot: boolean } | null
}

/** 最近 N 场的逐场摘要 */
export function fetchSnipingMatches(
  nickname: string,
  limit = 50,
  from?: string,
  to?: string,
  offset = 0,
) {
  const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (from) qs.set('from', from)
  if (to) qs.set('to', to)
  return get<{ nickname: string; items: SnipingMatchSummary[]; total: number }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/matches?${qs.toString()}`,
  )
}

/** 单场明细：这一场谁盯你、谁跳同点、谁击杀 */
export function fetchSnipingMatchDetail(nickname: string, matchId: string) {
  return get<{
    found: boolean
    matchId: string
    playedAt?: string
    total?: number
    suspects?: SnipingMatchSuspect[]
  }>(`/sniping/nickname/${encodeURIComponent(nickname)}/match/${encodeURIComponent(matchId)}`)
}

export interface SnipingDailyRatio {
  date: string
  total: number
  /** 当天出现「重点监控」档嫌疑人的场次 */
  alarmMatches: number
  /** 当天出现「关注」档嫌疑人的场次 */
  watchMatches: number
}

/**
 * 每日狙击场次占比（日历热力用）。
 *
 * 不用「有证据的场次」是因为落点重合几乎每场都有（总有人跳你附近），
 * 实测 99% 的日期都是 100%，没有区分度。
 */
export function fetchSnipingDailyRatio(nickname: string) {
  return get<{ nickname: string; days: SnipingDailyRatio[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/daily-ratio`,
  )
}

export interface SnipingFindRow {
  id: number
  nickname: string
  suspectUserId: string
  level: string
  llr: number
  specMatches: number
  /** 命中的是曾用名时，这里是那个旧名（当前昵称里已没有它） */
  matchedFormerName?: string
}

/** 按昵称查目标下的嫌疑人（对手查询页跳转用） */
export function fetchSnipingFind(nickname: string, q: string) {
  return get<{ items: SnipingFindRow[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/find?q=${encodeURIComponent(q)}`,
  )
}

export function fetchSnipingSuspect(nickname: string, suspect: string) {
  return get<SnipingSuspect>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/suspect/${encodeURIComponent(suspect)}`,
  )
}

export function fetchSnipingEvidence(nickname: string, suspect: string, limit = 200) {
  return get<{ suspect: string; items: SnipingEvidence[] }>(
    `/sniping/nickname/${encodeURIComponent(nickname)}/suspect/${encodeURIComponent(suspect)}/evidence?limit=${limit}`,
  )
}

export function fetchSnipingTransitions(nickname: string, days = 7) {
  return get<{ nickname: string; items: SnipingTransition[] }>(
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
