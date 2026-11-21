import { apiFetch as baseFetch } from './http'
import type {
  TaskListResponse,
  TaskStatusResponse,
  CreateTaskResponse,
  DeathNoteListResponse,
} from './types'

const API_BASE = '/api/v1/pubg'

let adminToken = localStorage.getItem('adminToken') || ''

export function setAdminToken(token: string) {
  adminToken = token
  localStorage.setItem('adminToken', token)
}

export function getAdminToken(): string {
  return adminToken
}

/**
 * 取出 { success, data } 里的业务数据，并保留 success 字段。
 *
 * 后端中间件统一包成 { success: true, data: <业务数据> }，
 * 这里解出 data；同时补回 success —— store 里还有
 * `if (data.success)` 这类判断，丢了会让它们永远为 false。
 */
function pick<T = any>(body: any): T {
  if (!body || typeof body !== 'object') return body as T
  const inner = 'data' in body ? body.data : body
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    return { ...inner, success: body.success !== false } as T
  }
  return inner as T
}

/**
 * 管理端请求：在 baseFetch（已带时区头）之上再加 admin token。
 *
 * 命名注意：本地这个函数也叫 apiFetch，所以上面 import 用了 `as baseFetch`。
 * 里面**必须调 baseFetch** —— 调自己会无限递归（改的时候踩过）。
 */
async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const res = await baseFetch(`${API_BASE}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-token': adminToken,
      ...options.headers,
    },
  })

  if (res.status === 401) {
    throw new Error('鉴权失败，请检查 Admin Token')
  }

  return res
}

// ==================== 概览 ====================

export interface OverviewStats {
  players: number
  matches: number
  targets: number
  levels: { alarm: number; watch: number; prelim: number }
  runningTasks: number
}

export async function fetchOverview(): Promise<{ success: boolean } & OverviewStats> {
  const res = await apiFetch('/tasks/overview')
  return pick(await res.json())
}

// ==================== 分析队列 ====================

const ANALYSIS_BASE = '/api/v1/admin/analysis'

async function analysisFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const res = await apiFetch(`${ANALYSIS_BASE}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-token': adminToken,
      ...options.headers,
    },
  })
  if (res.status === 401) {
    throw new Error('鉴权失败，请检查 Admin Token')
  }
  return res
}

export interface AnalysisJob {
  id: string
  matchId: string
  analyzer: string
  status: 'pending' | 'running' | 'done' | 'failed'
  attempts: number
  lastError: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface AnalysisStats {
  counts: { pending: number; running: number; done: number; failed: number }
  total: number
  queue: { pending: number; running: number }
  analyzers: Array<{ name: string; order: number; enabled: boolean; mode: string }>
  byAnalyzer: Array<{ analyzer: string; status: string; count: number }>
}

export async function fetchAnalysisStats(): Promise<AnalysisStats> {
  const res = await analysisFetch('/stats')
  return pick(await res.json())
}

export async function fetchAnalysisJobs(
  params: { status?: string; page?: number; limit?: number } = {},
): Promise<{
  items: AnalysisJob[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}> {
  const qs = new URLSearchParams()
  if (params.status && params.status !== 'all') qs.set('status', params.status)
  if (params.page) qs.set('page', String(params.page))
  if (params.limit) qs.set('limit', String(params.limit))
  const res = await analysisFetch(`/jobs?${qs.toString()}`)
  return pick(await res.json())
}

export async function retryAnalysisJob(id: string): Promise<{ success: boolean; message: string }> {
  const res = await analysisFetch(`/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' })
  return pick(await res.json())
}

export async function retryAllFailedJobs(): Promise<{ success: boolean; count: number; message: string }> {
  const res = await analysisFetch('/retry-failed', { method: 'POST' })
  return pick(await res.json())
}

export async function rebuildSnipingAnalysis(): Promise<{ taskId: string; message?: string }> {
  const res = await apiFetch('/tasks/rebuild-sniping', { method: 'POST' })
  const d = await res.json()
  return pick(d)
}

/** 同步本地数据：可指定玩家（不传则全局） */
export async function syncLocalMatchesForUsers(
  userIds?: string[],
): Promise<{ taskId?: string; message?: string }> {
  const res = await apiFetch('/tasks/sync-local-matches', {
    method: 'POST',
    body: JSON.stringify({ userIds: userIds?.length ? userIds : undefined }),
  })
  const d = await res.json()
  return pick(d)
}

/** 新建玩家：只建记录，不调 API（昵称解析只查本地库） */
export async function initDeathNotePlayer(
  nickname: string,
): Promise<{ success: boolean; message?: string; userId?: string; nickname?: string }> {
  const res = await apiFetch(`/tasks/death-note/${encodeURIComponent(nickname)}/init`, {
    method: 'POST',
  })
  return pick(await res.json())
}

// ==================== PUBG API 监控 ====================

export interface ApiKeySnapshot {
  index: number
  /** 稳定标识（env:N / db:N）。停用、删除用它而不是 index——删中间一个会让后面全错位 */
  keyId?: string
  /** 来源：环境变量 or 管理端添加。env 的只能停用不能删 */
  source?: 'env' | 'manual'
  /** 管理端填的备注 */
  label?: string | null
  masked: string
  disabled: boolean
  disabledReason: string | null
  cooldownMs: number
  usedInWindow: number
  quotaPerMinute: number
  remaining: number
  stats: {
    total: number
    ok: number
    fail: number
    limited: number
    authFail: number
    lastUsedAt: number | null
    lastError: string | null
  }
}

export async function fetchApiKeys(): Promise<{
  total: number
  available: number
  /** 列表字段统一叫 items（原来是 keys） */
  items: ApiKeySnapshot[]
}> {
  const res = await apiFetch('/api/keys')
  const d = await res.json()
  return pick(d)
}

/**
 * 添加 API Key。
 *
 * 后端会写库 + 立刻塞进内存池，不用重启。token 只在这里传一次，
 * 之后接口返回的都是脱敏值。
 */
export async function addApiKey(token: string, label?: string): Promise<{ id: number }> {
  const res = await apiFetch('/api/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, label }),
  })
  if (!res.ok) {
    const e = await res.json().catch(() => ({}))
    throw new Error(e.message || `${res.status} ${res.statusText}`)
  }
  return pick(await res.json())
}

/** 启用 / 停用（停用保留统计，便于判断这个 key 是不是被限流了） */
export async function updateApiKey(id: number, enabled: boolean): Promise<{ id: number; enabled: boolean }> {
  const res = await apiFetch(`/api/keys/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return pick(await res.json())
}

/** 删除（只能删管理端添加的，env 里的不落库） */
export async function deleteApiKey(id: number): Promise<{ id: number; deleted: boolean }> {
  const res = await apiFetch(`/api/keys/${id}`, { method: 'DELETE' })
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`)
  return pick(await res.json())
}

export interface ApiRequestRow {
  id: number
  requestTime: string
  url: string
  method: string
  tokenUsed: string
  responseTime: number
  success: boolean
  error?: string
  responseData?: string
  endpoint: string
}

export async function fetchApiRequests(params: {
  limit?: number
  endpoint?: string
  failed?: boolean
} = {}): Promise<{
  items: ApiRequestRow[]
  capacity: number
  size: number
  memoryBytes: number
}> {
  const q = new URLSearchParams()
  if (params.limit) q.set('limit', String(params.limit))
  if (params.endpoint) q.set('endpoint', params.endpoint)
  if (params.failed) q.set('failed', '1')
  const res = await apiFetch(`/api/requests?${q.toString()}`)
  const d = await res.json()
  return pick(d)
}

export interface ApiEndpointStat {
  endpoint: string
  totalRequests: number
  successCount: number
  failureCount: number
  rateLimitCount: number
  avgResponseTime: number
}

export async function fetchApiStats(): Promise<ApiEndpointStat[]> {
  const res = await apiFetch('/api/stats')
  const body = pick<{ items?: ApiEndpointStat[] }>(await res.json())
  return body.items ?? []
}

// ==================== 日志查看 ====================

export interface LogChannel {
  channel: string
  label: string
  desc: string
  format: 'text' | 'jsonl'
  dates: string[]
  totalBytes: number
  latest: string | null
}

export async function fetchLogChannels(): Promise<LogChannel[]> {
  const res = await apiFetch('/admin/logs/channels')
  const d = await res.json()
  const body = pick<any>(d)
  return body.channels ?? []
}

export interface LogReadResult {
  channel: string
  date: string | null
  size?: number
  format: 'text' | 'jsonl'
  total: number
  totalBeforeFilter: number
  start: number
  end: number
  hasMore: boolean
  lines: string[]
}

export async function readLog(params: {
  channel: string
  date?: string
  limit?: number
  offset?: number
  q?: string
}): Promise<LogReadResult> {
  const q = new URLSearchParams()
  q.set('channel', params.channel)
  if (params.date) q.set('date', params.date)
  if (params.limit) q.set('limit', String(params.limit))
  if (params.offset) q.set('offset', String(params.offset))
  if (params.q) q.set('q', params.q)
  const res = await apiFetch(`/admin/logs/read?${q.toString()}`)
  const d = await res.json()
  return pick(d)
}

// ==================== 玩家名册 ====================

export interface RosterRow {
  pubgId: string
  nickname: string
  namesCount: number
  lastSeenAt: string | null
  lastCheckedAt: string | null
  changeCount: number
}

export async function fetchRoster(params: {
  page?: number
  limit?: number
  search?: string
  changedOnly?: boolean
}): Promise<{
  items: RosterRow[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  ms?: number
}> {
  const qs = new URLSearchParams()
  if (params.page) qs.set('page', String(params.page))
  if (params.limit) qs.set('limit', String(params.limit))
  if (params.search) qs.set('search', params.search)
  if (params.changedOnly) qs.set('changedOnly', 'true')
  const res = await apiFetch(`/tasks/nicknames?${qs.toString()}`)
  return pick(await res.json())
}

export async function fetchNicknameHistory(
  pubgId: string,
): Promise<{ pubgId: string; items: Array<{ nickname: string; firstSeenAt: string; lastSeenAt: string }> }> {
  const res = await apiFetch(`/tasks/nicknames/${encodeURIComponent(pubgId)}/history`)
  const d = await res.json()
  return pick(d)
}

// ==================== 定时任务 ====================

export interface ScheduledTaskConfig {
  type: string
  cron: string
  enabled: boolean
  scopeType: 'all' | 'category' | 'selected'
  /** 玩家类别：death_note | sniper_leveled | roster_all */
  scopeCategory?: string | null
  scopeUsers: string[]
  lastRun: string | null
  running: boolean
}

export interface ScheduledUser {
  userId: string
  nickname: string
}

const SCHEDULED_BASE = '/api/v1/admin/scheduled'

async function scheduledFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const res = await apiFetch(`${SCHEDULED_BASE}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-token': adminToken,
      ...options.headers,
    },
  })
  if (res.status === 401) throw new Error('鉴权失败，请检查 Admin Token')
  return res
}

export async function fetchScheduledTasks(): Promise<{
  configs: ScheduledTaskConfig[]
  users: ScheduledUser[]
}> {
  const res = await scheduledFetch('/tasks')
  return pick(await res.json())
}

export async function updateScheduledTask(
  type: string,
  patch: {
    cron?: string
    enabled?: boolean
    scopeType?: 'all' | 'category' | 'selected'
    scopeCategory?: string
    scopeUsers?: string[]
  },
): Promise<{ success: boolean; message?: string }> {
  const res = await scheduledFetch(`/tasks/${encodeURIComponent(type)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
  return pick(await res.json())
}

export async function runScheduledTask(
  type: string,
): Promise<{ success: boolean; message: string }> {
  const res = await scheduledFetch(`/tasks/${encodeURIComponent(type)}/run`, {
    method: 'POST',
  })
  return pick(await res.json())
}

// ==================== 任务管理 ====================

/** 单场重解析（走分析管线：分析 → 击杀） */
export async function reparseSingleMatch(matchId: string): Promise<{ success: boolean; taskId?: string }> {
  const res = await apiFetch(`/tasks/telemetry/reparse/match/${encodeURIComponent(matchId)}`, {
    method: 'POST',
  })
  return pick(await res.json())
}

export interface LocalMatchDay {
  date: string
  matchFiles: number
  telemetryFiles: number
  inDb: number
  matchBytes?: number
  telemetryBytes?: number
}

export async function fetchLocalMatches(): Promise<{
  success: boolean
  items: LocalMatchDay[]
  totalDates: number
  totalFiles: number
  totalInDb: number
  totalTelemetry?: number
  totalBytes?: number
  missingDb?: number
  missingTelemetry?: number
  range?: { from: string; to: string } | null
}> {
  const res = await apiFetch('/tasks/local-matches')
  return pick(await res.json())
}

export interface LocalMatchFile {
  matchId: string
  /** 比赛开始时间（UTC ISO） */
  playedAt: string | null
  mapName: string | null
  gameMode: string | null
  /** 参与人数 */
  playerCount: number
  inDb: boolean
}

export async function fetchLocalMatchDetail(date: string): Promise<{
  success: boolean
  date: string
  items: LocalMatchFile[]
}> {
  const res = await apiFetch(`/tasks/local-matches/${encodeURIComponent(date)}`)
  return pick(await res.json())
}

export interface PlayerMatchRow {
  matchId: string
  playedAt: string | null
  mapName: string | null
  gameMode: string | null
  ranking: number | null
  won: boolean
  /** 最后一次跑完分析管线的时间；null = 从未解析 */
  analyzedAt: string | null
  myKills: number
  myDeaths: number
  modules: {
    meta: boolean
    kills: number
    sniping: number
    snipingFollow: number
    snipingDrop: number
    snipingKill: number
    snipingAlarm: number
    asyncJobs: { total: number; done: number; failed: number; pending: number } | null
  }
}

export async function fetchPlayerMatches(
  nickname: string,
  page = 1,
  limit = 30,
  filter = 'all',
  dims: {
    from?: string
    to?: string
    team?: string
    view?: string
    type?: string
    wins?: boolean
  } = {},
) {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit), filter })
  if (dims.from) qs.set('from', dims.from)
  if (dims.to) qs.set('to', dims.to)
  if (dims.team) qs.set('team', dims.team)
  if (dims.view) qs.set('view', dims.view)
  if (dims.type) qs.set('type', dims.type)
  if (dims.wins) qs.set('wins', '1')
  const res = await apiFetch(
    `/tasks/player/${encodeURIComponent(nickname)}/matches?${qs.toString()}`,
  )
  return pick(await res.json()) as Promise<{
    success: boolean
    nickname: string
    userId: string
    items: PlayerMatchRow[]
    page: number
    pageSize: number
    total: number
    totalPages: number
    hasSnipingTarget: boolean
    isGenerated: boolean
    counts?: Record<string, number>
  }>
}

export async function deleteDeathNote(nickname: string): Promise<{ success: boolean; generations: number }> {
  const res = await apiFetch(`/tasks/death-note/${encodeURIComponent(nickname)}`, { method: 'DELETE' })
  return pick(await res.json())
}

export async function fetchTaskList(
  page = 1,
  limit = 20,
  status = 'all',
): Promise<TaskListResponse & { counts?: Record<string, number> }> {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (status && status !== 'all') qs.set('status', status)
  const res = await apiFetch(`/tasks/list?${qs.toString()}`)
  return pick(await res.json())
}

export async function fetchTaskStatus(taskId: string): Promise<TaskStatusResponse> {
  const res = await apiFetch(`/tasks/${taskId}`)
  return pick(await res.json())
}

// ==================== 数据同步 ====================

export async function syncLocalMatches(): Promise<CreateTaskResponse> {
  const res = await apiFetch('/tasks/sync-local-matches', { method: 'POST' })
  return pick(await res.json())
}

export async function reparseMatch(matchId: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/telemetry/reparse/match/${matchId}`, { method: 'POST' })
  return pick(await res.json())
}

export async function reparseAll(): Promise<CreateTaskResponse> {
  const res = await apiFetch('/tasks/reparse/all', { method: 'POST' })
  return pick(await res.json())
}

// ==================== 死亡笔记管理 ====================

export async function generateDeathNote(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/generate/${encodeURIComponent(nickname)}`, { method: 'POST' })
  if (res.status === 400 || res.status === 409) {
    const data = await res.json()
    throw new Error(data.message || data.error || '操作失败')
  }
  return pick(await res.json())
}

export async function incrementalUpdate(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/incremental/${encodeURIComponent(nickname)}`, { method: 'POST' })
  if (res.status === 400 || res.status === 409) {
    const data = await res.json()
    throw new Error(data.message || data.error || '操作失败')
  }
  return pick(await res.json())
}

export async function forceGenerate(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/force-generate/${encodeURIComponent(nickname)}`, { method: 'POST' })
  if (res.status === 400) {
    const data = await res.json()
    throw new Error(data.message || data.error || '操作失败')
  }
  return pick(await res.json())
}

export async function fetchDeathNoteList(): Promise<DeathNoteListResponse> {
  const res = await apiFetch('/tasks/death-note/list')
  return pick(await res.json())
}
