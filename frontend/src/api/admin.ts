import { apiFetch as baseFetch } from './http'
import { ApiError } from './errors'
import { resolvePubgId } from './identity'
import type {
  Task,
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
  // ⚠️ 必须用 Headers 实例 + set()，不能用对象字面量展开。
  //
  // 对象 key 大小写敏感：`'Content-Type'` 和 `'content-type'` 是两个不同的键，
  // 展开后同时存在。`new Headers(obj)` 规范化时按 **append** 语义合并，
  // 最终发出 `content-type: application/json, application/json` ——
  // Express 的 body-parser 认不出这个值，`req.body` 变成 undefined，
  // 所有带 body 的请求都会报「缺少请求体」。
  //
  // 实测踩过一次：`POST /tasks/pipeline` 一直 400，body 明明是对的。
  const headers = new Headers(options.headers)
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  if (adminToken) {
    headers.set('x-admin-token', adminToken)
  }

  const res = await baseFetch(`${API_BASE}${url}`, { ...options, headers })

  if (res.status === 401) {
    throw new ApiError('鉴权失败，请检查 Admin Token', { status: 401, code: 'UNAUTHORIZED' })
  }

  // 非 2xx 一律抛错。原来只处理 401，409 之类会被当成成功往下走，
  // 前端只能靠 `if (!r.success)` 兜 —— 而漏掉一处就会显示「已开始」但其实没开始。
  if (!res.ok) {
    const body: any = await res.json().catch(() => null)
    // 后端两种形态都要兼容：{code,message} 与 {success:false,data:{code,message}}
    const payload = body?.code ? body : (body?.data ?? {})
    throw new ApiError(payload?.message || body?.message || `${res.status} ${res.statusText}`, {
      status: res.status,
      code: payload?.code ?? 'HTTP_ERROR',
      detail: payload?.detail ?? null,
    })
  }

  return res
}

// ==================== 任务中心 ====================

/**
 * 未结束的任务（pending + running）。
 *
 * 管理端的每个写操作都是长任务（同步 40 分钟、重建 20 分钟），
 * 而原来只有「按 taskId 查单个」这一个接口 —— 页面一卸载，那个
 * setInterval 就没了，进度永远看不回来。有了它，任务中心可以跨页面常驻。
 */
export async function fetchActiveTasks(): Promise<{ items: Task[]; count: number }> {
  const res = await apiFetch('/tasks/active')
  return pick(await res.json())
}

/** 取消任务（协作式：库里立刻 cancelled，执行侧在下一个检查点停） */
export async function cancelTask(taskId: string): Promise<{ task: Task }> {
  const res = await apiFetch(`/tasks/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' })
  return pick(await res.json())
}

/** 暂停任务（可逆，当前这一项跑完后停止） */
export async function pauseTask(taskId: string): Promise<{ task: Task }> {
  const res = await apiFetch(`/tasks/${encodeURIComponent(taskId)}/pause`, { method: 'POST' })
  return pick(await res.json())
}

/** 继续已暂停的任务 */
export async function resumeTask(taskId: string): Promise<{ task: Task }> {
  const res = await apiFetch(`/tasks/${encodeURIComponent(taskId)}/resume`, { method: 'POST' })
  return pick(await res.json())
}

/**
 * 任务类型元信息。
 *
 * 只有这四个字段 —— 后端 `TASK_META` 就返回这些。
 * `chunked` / `exclusive` / `params` 曾经在这里，但后端从来不返回、
 * 前端也从来不读，属于「声明了但没人用」的死字段。
 */
export interface TaskCapability {
  type: string
  label: string
  hint?: string
  resource: 'cpu' | 'db' | 'io'
}

export async function fetchTaskTypes(): Promise<{
  types: TaskCapability[]
  scheduler: Record<string, { running: number; limit: number; waiting: number }>
  globalPaused: boolean
}> {
  const res = await apiFetch('/tasks/types')
  return pick(await res.json())
}

/** 全局暂停/恢复 */
export async function setGlobalPause(paused: boolean): Promise<{ globalPaused: boolean }> {
  const res = await apiFetch('/tasks/pause-all', {
    method: 'POST',
    body: JSON.stringify({ paused }),
  })
  return pick(await res.json())
}

/** 客户端接口缓存（死亡笔记查询结果）的占用 */
export interface CacheStats {
  entries: number
  bytes: number
  maxEntries: number
  maxBytes: number
}

export async function fetchClientCacheStats(): Promise<CacheStats> {
  const res = await apiFetch('/cache/client')
  return pick(await res.json())
}

/** 清空客户端接口缓存（下一次查询回源） */
export async function clearClientCache(): Promise<{ cleared: number; clearedBytes: number; after: CacheStats }> {
  const res = await apiFetch('/cache/client', { method: 'DELETE' })
  return pick(await res.json())
}

// ==================== 游戏词表（地图/模式/武器…） ====================

/** 六个分类（与后端 `GLOSSARY_CATEGORIES` 一致） */
export type GlossaryCategory =
  | 'maps'
  | 'gameModes'
  | 'weapons'
  | 'teams'
  | 'matchTypes'
  | 'modeKinds'

export interface GameDictPayload {
  version: string
  categories: GlossaryCategory[]
  counts: Record<string, number>
  data: Record<GlossaryCategory, Record<string, string>>
}

/** 整份游戏词表（含版本号；改完保存会变） */
export async function fetchGameGlossary(): Promise<GameDictPayload> {
  const res = await apiFetch('/i18n/game-dict')
  return pick(await res.json())
}

/** 库里出现过、字典里没有的值 —— 发现新地图/新模式/新武器的入口 */
export async function fetchGameGlossaryMissing(): Promise<{
  missing: Record<string, Array<{ key: string; count: number; lastSeenAt?: string }>>
}> {
  const res = await apiFetch('/i18n/game-dict/missing')
  return pick(await res.json())
}

/**
 * 保存一个分类（整类替换；值为空串 = 删除该键）。
 *
 * 后端写完会重建内存字典 —— 不用重启、不用发版，客户端下次请求就是新文案。
 */
export async function saveGameGlossary(
  category: GlossaryCategory,
  entries: Record<string, string>,
): Promise<{ category: string; added: number; updated: number; removed: number; version: string }> {
  const res = await apiFetch('/i18n/game-dict', {
    method: 'PUT',
    body: JSON.stringify({ category, entries }),
  })
  return pick(await res.json())
}

// ==================== 领域术语表 ====================

/** 术语表结构（与 `i18n/terms-fallback.ts` 同形） */
export interface TermsPayload {
  lang: string
  version: string
  terms: {
    task: Record<string, { label: string; hint?: string }>
    stage: Record<string, { label: string }>
    status: Record<string, { label: string }>
    level: Record<string, { label: string; hint?: string }>
  }
}

/** 拉领域术语表（任务名 / 环节名 / 档位名 / 任务状态）—— 后端是定义方 */
export async function fetchTerms(): Promise<TermsPayload> {
  const res = await apiFetch('/i18n/terms')
  return pick(await res.json())
}

// ==================== 插件总览 ====================

/** 一个指标（插件自己决定说哪些数，前端只负责摆成卡片） */
export interface PluginMetric {
  key: string
  label: string
  value: string | number
  hint?: string
}

/**
 * 一个「死亡笔记用户」在这个插件下的产出摘要。
 *
 * 形状是通用的（`metrics` 由插件给）：狙击说「判定/高危/证据」，击杀说
 * 「他击杀/他被杀/涉及场次」。硬套一组公共字段只会逼出大量空值。
 */
export interface PluginTargetStat {
  /** pubg accountId */
  userId: string
  nickname: string
  hasNote: boolean
  /**
   * 与 `overview.stats` **同一组 key / 同一顺序 / 同一含义**，只是口径不同。
   * 这样切换用户时卡片不增不减、位置不变。
   */
  stats: PluginMetric[]
}

export interface PluginOverview {
  name: string
  label: string
  description?: string
  enabled: boolean
  core: boolean
  schedulable: boolean
  /** 能不能点「重新解析」（内部虚拟条目如 match_ingest 为 false） */
  canReanalyze?: boolean
  costPerMatch?: number
  /** global 全场一份 / target 按死亡笔记用户分片 */
  outputScope: 'global' | 'target'
  /** 汇总口径的指标（管理端视角）；与 targets[].stats 同 key */
  stats: PluginMetric[]
  coverage: { totalMatches: number; analyzedMatches: number; ratio: number }
  lastTask: {
    id: string
    status: string
    progress: number
    completedAt: string | null
    message: string
  } | null
  /** 仅 outputScope === 'target' */
  targets?: PluginTargetStat[]
}

/**
 * 重新解析**某一个插件**（插件页的「重跑」按钮）。
 *
 * 页面只说「哪个插件」「哪个用户」，`stages` / `rebuild` 的默认值由后端按插件性质定
 * （见 `POST /pubg/plugins/:name/reanalyze` 的注释）——狙击是累积算法，
 * 不清空就什么都不做；击杀本身按场覆盖写，不需要清全库。
 */
export async function reanalyzePlugin(
  name: string,
  params: { user?: string; rebuild?: 'none' | 'all' } = {},
): Promise<{
  taskId?: string
  plugin: string
  label: string
  user: string | null
  rebuild: string
  /** 本次实际运行的插件（含依赖），按管线顺序 */
  stages?: string[]
  /** 自动补齐的依赖插件 */
  dependencies?: Array<{ name: string; label: string }>
}> {
  const res = await apiFetch(`/plugins/${encodeURIComponent(name)}/reanalyze`, {
    method: 'POST',
    body: JSON.stringify(params),
  })
  return pick(await res.json())
}

/** 插件数据页首屏的总览（表行数 / 覆盖 / 最近任务 / 按用户明细） */
export async function fetchPluginOverview(name: string): Promise<PluginOverview> {
  const res = await apiFetch(`/plugins/${encodeURIComponent(name)}/overview`)
  return pick(await res.json())
}

// ==================== 运行期开关（解析性能） ====================

export interface TelemetryPoolStats {
  size: number
  alive: number
  idle: number
  waiting: number
  inflight: number
  crashes: number
  maxOldMb: number
  /** 运行时是否执行 worker resourceLimits（Bun 下为 false） */
  limitsEnforced: boolean
}

export interface TelemetrySetting {
  workerEnabled: boolean
  pool: TelemetryPoolStats
  /** 降级到主线程的次数（启用 worker 后一直涨 = worker 在失败） */
  fallbacks: number
  settings: Record<string, string>
}

/** 遥测解析当前配置：要不要走 worker 线程 */
export async function fetchTelemetrySetting(): Promise<TelemetrySetting> {
  const res = await apiFetch('/settings/telemetry')
  return pick(await res.json())
}

/** 切换「走不走 worker」—— 立即生效，重启后保留 */
export async function setTelemetryWorker(workerEnabled: boolean): Promise<TelemetrySetting & { ok: boolean }> {
  const res = await apiFetch('/settings/telemetry', {
    method: 'PUT',
    body: JSON.stringify({ workerEnabled, by: 'admin-ui' }),
  })
  return pick(await res.json())
}

// ==================== 概览 ====================

/** 一个档位的两个数：判定记录数 vs 不同账号数（唯一键是 target+suspect，会重复计数） */
export interface LevelCount {
  /** 判定记录数（同一账号在多个 target 下算多条） */
  rows: number
  /** 不同账号数（去重后的真实人数） */
  accounts: number
}

export interface OverviewStats {
  players: number
  matches: number
  targets: number
  levels: { alarm: LevelCount; watch: LevelCount; prelim: LevelCount }
  runningTasks: number
}

/** 嫌疑人针对某一个死亡笔记玩家的关系（同一账号可有多条） */
export interface SuspectTargetRef {
  /** `sniper_suspects.id`（关系行主键） */
  suspectId: number
  targetId: number
  targetNickname: string
  level: string
  llr: number
  matches: number
  kills: number
  farKills: number
  lastSeenAt: string | null
}

/**
 * 嫌疑人下钻列表的一行 —— **按账号聚合**。
 *
 * 同一个狙击仔可能同时盯多个死亡笔记玩家；接口按 `suspectUserId` 合并成一行，
 * `targets` 保留每条关系（在「在盯谁」列/详情抽屉里展示）；档位取最严重关系，
 * llr 取最严重关系中最高值，matches/kills/farKills 为各关系合计（同场同遇多人按关系计）。
 */
export interface SuspectRow {
  suspectUserId: string
  nickname: string
  /** 账号最严重档位（alarm > watch > prelim） */
  level: string
  /** 最严重关系中的最高 LLR */
  llr: number
  /** 各关系合计（同场同遇多人按关系重复计） */
  matches: number
  kills: number
  farKills: number
  lastSeenAt: string | null
  /** 涉及多少个死亡笔记玩家 */
  targetCount: number
  targets: SuspectTargetRef[]
  /** 兼容旧字段（最严重关系的 suspectId / targetId / targetNickname） */
  id: number
  targetId: number
  targetNickname: string
}

export interface SuspectListResult {
  /** 按用户过滤时回显该昵称；解析不到时为 null（前端要区分「他没数据」与「没这个人」） */
  target?: string | null
  items: SuspectRow[]
  page: number
  pageSize: number
  /** 当前筛选下的账号数（列表行数） */
  total: number
  /** 总页数（与其它分页接口统一） */
  totalPages?: number
  /** 同 total（保留旧字段名） */
  totalAccounts: number
  /** 当前筛选下这些账号的 target 关系总数（>total 说明有人盯多个对象） */
  totalPairs?: number
}

export async function fetchOverview(): Promise<{ success: boolean } & OverviewStats> {
  const res = await apiFetch('/tasks/overview')
  return pick(await res.json())
}

/**
 * 续跑：接着消费这条任务剩下的 pending 工作项。
 *
 * 与 `/resume` 的区别：那个是「解除暂停」（任务还在跑，让循环继续取下一个）；
 * 这个是「任务已 failed（进程重启/被中断），把剩下的队列接着跑完」。
 */
export async function continueTask(taskId: string): Promise<{ result?: { message?: string } }> {
  const res = await apiFetch(`/tasks/${encodeURIComponent(taskId)}/continue`, { method: 'POST' })
  return pick(await res.json())
}

/**
 * 跨 target 的嫌疑人列表（管理端下钻用）。
 *
 * 每行带 `targetNickname` —— 不标明归属的话，「这个账号为什么被判定」
 * 就没有答案，因为同一账号在不同 target 下是两条独立记录。
 */
export async function fetchSuspects(params: {
  level?: string
  page?: number
  limit?: number
  /** 只看向某个死亡笔记用户的名单（昵称）。不传 = 跨用户汇总 */
  target?: string
  /** 关键词：嫌疑人昵称 / 账号 ID / 在盯谁（target 昵称） */
  search?: string
} = {}): Promise<{ success: boolean } & SuspectListResult> {
  const q = new URLSearchParams()
  if (params.level) q.set('level', params.level)
  if (params.page) q.set('page', String(params.page))
  if (params.limit) q.set('limit', String(params.limit))
  if (params.target) q.set('target', params.target)
  if (params.search) q.set('search', params.search)
  const res = await apiFetch(`/tasks/suspects?${q.toString()}`)
  return pick(await res.json())
}

/** 嫌疑人逐场证据（管理端详情接口，带对局元信息） */
export interface SuspectEvidenceRow {
  id: number
  suspectId: number
  targetId: number
  matchId: string
  playedAt: string
  targetSec: number
  medianDist: number | null
  encounters: number
  landDelayS: number | null
  landDistM: number | null
  damage: number
  kill: boolean
  dropOverlap: boolean
  top1: boolean
  joint: boolean
  p0Top1: number
  dropBaseRate: number
  /** 来自 matches 表（只读展示用，可能为空） */
  mapName: string | null
  gameMode: string | null
  matchType: string | null
}

/** 单个（账号 → 死亡笔记玩家）关系的完整详情字段 */
export interface SuspectTargetDetail {
  id: number
  targetId: number
  targetNickname: string
  targetPubgId: string
  level: string
  llr: number
  llrTop1: number
  llrJoint: number
  llrDrop: number
  specMatches: number
  top1Count: number
  jointCount: number
  dropHits: number
  kills: number
  farKills: number
  outOfZoneKills: number
  suicideAfterTargets: number
  logoutAfterTargets: number
  encounter3Matches: number
  followLandings: number
  landingSamples: number
  deaths: number
  matches: number
  firstSeenAt: string | null
  lastSeenAt: string | null
  createdAt: string
  updatedAt: string
}

export interface SuspectAccountSummary {
  targetCount: number
  worstLevel: string
  maxLlr: number
  /** 各关系合计（同一场同时遇到多个对象按关系重复计） */
  totalMatches: number
  totalKills: number
  totalFarKills: number
  firstSeenAt: string | null
  lastSeenAt: string | null
}

/** 嫌疑人账号详情（跨 target 汇总 + 当前选中对象的逐场证据） */
export interface SuspectDetail {
  /**
   * 当前选中对象的完整字段 + 账号身份/对象数（顶层兼容旧字段，切换对象即整块更新）。
   */
  suspect: SuspectTargetDetail & {
    suspectUserId: string
    nickname: string
    formerNames?: string[]
    targetCount: number
  }
  summary: SuspectAccountSummary
  targets: SuspectTargetDetail[]
  selectedTargetId: number
  evidence: SuspectEvidenceRow[]
  evidenceTotal: number
}

/**
 * 嫌疑人（账号）详情 + 指定对象的逐场证据（管理端鉴权接口）。
 *
 * 一个狙击仔可能盯多个死亡笔记玩家：响应里 `targets` 给全部关系，`summary`
 * 给跨 target 汇总；`targetId` 不传时返回最严重档位中 LLR 最高那条关系的证据，
 * 传了则切换到对应对象的证据。
 */
export async function fetchSuspectDetail(
  suspectUserId: string,
  opts: { targetId?: number; limit?: number } = {},
): Promise<{ success: boolean } & SuspectDetail> {
  const q = new URLSearchParams()
  if (opts.targetId != null) q.set('targetId', String(opts.targetId))
  q.set('limit', String(opts.limit ?? 200))
  const res = await apiFetch(
    `/tasks/suspects/account/${encodeURIComponent(suspectUserId)}?${q.toString()}`,
  )
  return pick(await res.json())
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
  shard?: string,
): Promise<{
  success: boolean
  message?: string
  userId?: string
  nickname?: string
  shard?: string
  corrected?: boolean
}> {
  const qs = shard ? `?shard=${encodeURIComponent(shard)}` : ''
  const res = await apiFetch(
    `/tasks/death-note/${encodeURIComponent(nickname)}/init${qs}`,
    { method: 'POST' },
  )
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
  requestId?: string
  traceId?: string
  requestTime: string
  url: string
  method: string
  tokenUsed: string
  responseTime: number
  success: boolean
  error?: string
  responseData?: string
  responseSize?: number
  responseTruncated?: boolean
  responseStatus?: number
  rateLimited?: boolean
  endpoint: string
  attempt?: number
  maxAttempts?: number
  params?: Record<string, string>
  requestBody?: string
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
  /** 日志页只展示纯文本频道（app / error / task）；API 请求明细在 API 页 */
  format: 'text'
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
  format: 'text'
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
  lastCheckedAt: string | null
  changeCount: number
  /** 战队（官方 players 接口 + clans 接口，由昵称巡检顺带刷新） */
  clanId: string | null
  clanName: string | null
  clanTag: string | null
  clanLevel: number | null
  clanMemberCount: number | null
  /** Innocent / TemporaryBan / PermanentBan；null = 还没巡检到 */
  banType: string | null
  /** 所在区服（steam / kakao / psn / xbox） */
  shardId: string | null
  profileUpdatedAt: string | null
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

export interface ClanRow {
  clanId: string
  name: string | null
  tag: string | null
  level: number | null
  memberCount: number | null
  shardId: string
  players: number
  lastCheckedAt: string | null
  nextCheckAt: string | null
  failCount: number
  lastError: string | null
}

export interface ClanPlayerRow {
  pubgId: string
  nickname: string
  shardId: string | null
  banType: string | null
  profileUpdatedAt: string | null
}

export interface ClanListCounts {
  all: number
  synced: number
  pending: number
  failed: number
}

export async function fetchClans(params: {
  page?: number
  limit?: number
  search?: string
  filter?: 'all' | 'synced' | 'pending' | 'failed'
}): Promise<{
  items: ClanRow[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  counts: ClanListCounts
}> {
  const qs = new URLSearchParams()
  if (params.page) qs.set('page', String(params.page))
  if (params.limit) qs.set('limit', String(params.limit))
  if (params.search) qs.set('search', params.search)
  if (params.filter && params.filter !== 'all') qs.set('filter', params.filter)
  const res = await apiFetch(`/tasks/clans?${qs.toString()}`)
  return pick(await res.json())
}

export interface ClanHistoryItem {
  name: string | null
  tag: string | null
  level: number | null
  memberCount: number | null
  changes: Record<string, { from: string | number | null; to: string | number | null }>
  observedAt: string | null
  source: string
}

/** 战队资料变更历史（每次改名/升级/人数变化一行） */
export async function fetchClanHistory(
  clanId: string,
  limit = 20,
): Promise<{ clanId: string; items: ClanHistoryItem[] }> {
  const res = await apiFetch(
    `/tasks/clans/${encodeURIComponent(clanId)}/history?limit=${limit}`,
  )
  return pick(await res.json())
}

export async function fetchClanPlayers(
  clanId: string,
  limit = 50,
): Promise<{ items: ClanPlayerRow[]; total: number }> {
  const res = await apiFetch(
    `/tasks/clans/${encodeURIComponent(clanId)}/players?limit=${limit}`,
  )
  return pick(await res.json())
}

export interface InfoHistoryItem {
  /** 变化后的完整快照 */
  nickname: string
  clanId: string | null
  banType: string | null
  shardId: string | null
  /** 本次变化明细（后端读取时重算）；基线/无变化为 {} */
  changes: Record<string, { from: string | number | null; to: string | number | null }>
  isCurrent: boolean
  observedAt: string
  source: string
}

export async function fetchNicknameHistory(
  pubgId: string,
): Promise<{ pubgId: string; items: InfoHistoryItem[] }> {
  const res = await apiFetch(`/tasks/nicknames/${encodeURIComponent(pubgId)}/history`)
  const d = await res.json()
  return pick(d)
}

// ==================== 定时任务 ====================

export interface ScheduledTaskConfig {
  /** 主键。同一 type 可以有多条配置，靠它区分 */
  id: string
  type: string
  /** 自定义名称，为空时界面显示「类型 + 作用范围」 */
  name?: string | null
  cron: string
  enabled: boolean
  /**
   * 作用范围 —— **整体定义，不是名单**。
   *   all       当前全部目标
   *   category  当前属于 scopeCategories 的人（可多选，取并集）
   * 两者都是每次执行时现查的，玩家增删自动适配。
   */
  scopeType: 'all' | 'category'
  /**
   * 玩家类别（可多选）：death_note | sniper_leveled | roster_all
   * 后端返回数组；按类别的范围才有值（否则 null）。
   */
  scopeCategories?: string[] | null
  /** `type: 'stage_run'` 时跑哪个插件（name） */
  stage?: string | null
  /** 只分析最近 N 天（null = 全部）；仅 user 级插件有意义 */
  recentDays?: number | null
  lastRun: string | null
  /** 后端现算：停用或非法 cron 时为 null */
  nextRun: string | null
  running: boolean
  /** 这次实际会覆盖多少人（后端现算） */
  scopeCount: number
  /** 最近一次产生的任务（按 tasks.config_id 反查）；旧任务/未执行过为 null */
  lastTask?: Task | null
}

export interface ScheduledUser {
  userId: string
  nickname: string
}

/** 定时任务类型元信息（后端 SCHEDULED_TYPE_META 下发，管理端表单/列表唯一来源） */
export interface ScheduledTaskType {
  type: string
  label: string
  description: string
  taskType: string
  categories: string[]
  scopeMode: 'players' | 'none' | 'stage'
  userSelectable: boolean
  supportsStage: boolean
  supportsRecentDays: boolean
  defaultCron: string
  defaultScopeType: 'all' | 'category'
  defaultCategories: string[]
}

/** 管理端定时任务表单草稿（新建/编辑共用） */
export interface ScheduledTaskDraft {
  id: string
  type: string
  name: string
  cron: string
  scopeType: 'all' | 'category'
  scopeCategories: string[]
  stage: string
  recentDays: string
}

const SCHEDULED_BASE = '/api/v1/admin/scheduled'

/**
 * 定时任务接口的请求。
 *
 * **必须用 `baseFetch` 而不是本地 `apiFetch`**：后者会拼上
 * `API_BASE = '/api/v1/pubg'`，而 `SCHEDULED_BASE` 本身已经是
 * `/api/v1/admin/scheduled` —— 用 `apiFetch` 会得到
 * `/api/v1/pubg/api/v1/admin/scheduled/tasks`（404）。
 */
async function scheduledFetch(url: string, options: RequestInit = {}): Promise<Response> {
  // 和 apiFetch 同样的原因用 Headers 实例：对象字面量合并时
  // 'Content-Type' 和 'content-type' 是两个不同的键，会拼成
  // `application/json, application/json`，body-parser 认不出。
  const headers = new Headers(options.headers)
  if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  if (adminToken) headers.set('x-admin-token', adminToken)

  const res = await baseFetch(`${SCHEDULED_BASE}${url}`, { ...options, headers })
  if (res.status === 401) {
    throw new ApiError('鉴权失败，请检查 Admin Token', { status: 401, code: 'UNAUTHORIZED' })
  }
  if (!res.ok) {
    const body: any = await res.json().catch(() => null)
    const payload = body?.code ? body : (body?.data ?? {})
    throw new ApiError(payload?.message || body?.message || `${res.status} ${res.statusText}`, {
      status: res.status,
      code: payload?.code ?? 'HTTP_ERROR',
      detail: payload?.detail ?? null,
    })
  }
  return res
}

export async function fetchScheduledTasks(): Promise<{
  configs: ScheduledTaskConfig[]
  users: ScheduledUser[]
  categories?: Record<string, number>
  taskTypes?: ScheduledTaskType[]
  taskScopes?: Record<string, { categories: string[]; userSelectable: boolean }>
}> {
  const res = await scheduledFetch('/tasks')
  return pick(await res.json())
}

export interface ScheduledTaskInput {
  type: string
  cron: string
  name?: string
  enabled?: boolean
  scopeType?: 'all' | 'category'
  /** 多选：类别数组（scopeType=category 时至少一个） */
  scopeCategories?: string[] | null
  /** `type: 'stage_run'` 时必填；只接受声明了 schedulable 的插件 */
  stage?: string | null
  /** 只分析最近 N 天（不填 = 全部） */
  recentDays?: number | null
}

/** 新建一条定时任务（同一 type 可多条，靠作用范围和 cron 区分） */
export async function createScheduledTask(
  input: ScheduledTaskInput,
): Promise<{ success: boolean; config: ScheduledTaskConfig }> {
  const res = await scheduledFetch('/tasks', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return pick(await res.json())
}

export async function updateScheduledTask(
  id: string,
  patch: {
    name?: string | null
    type?: string
    cron?: string
    enabled?: boolean
    scopeType?: 'all' | 'category'
    /** 多选：类别数组（scopeType=category 时至少一个） */
    scopeCategories?: string[] | null
    /** 换阶段任务时指定跑哪个插件；换回其他类型时传 null */
    stage?: string | null
    /** 时间窗（天）；null = 全部 */
    recentDays?: number | null
  },
): Promise<{ success: boolean; config: ScheduledTaskConfig }> {
  const res = await scheduledFetch(`/tasks/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
  return pick(await res.json())
}

export async function deleteScheduledTask(
  id: string,
): Promise<{ success: boolean; deleted: string }> {
  const res = await scheduledFetch(`/tasks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  return pick(await res.json())
}

export async function runScheduledTask(
  id: string,
): Promise<{ success: boolean; message: string }> {
  const res = await scheduledFetch(`/tasks/${encodeURIComponent(id)}/run`, {
    method: 'POST',
  })
  return pick(await res.json())
}

// ==================== 任务管理 ====================

export interface LocalMatchDay {
  date: string
  /** 对局数据（match-data/*.json）文件数 */
  matchFiles: number
  /** 遥测数据（telemetry-data/*.json.zst）文件数 */
  telemetryFiles: number
  /** 2D 回放文件数（game-data/replay-data/{日期}/） */
  replayFiles: number
  /** 已入库的 match 行数 */
  inDb: number
  /** 默认剔除的场次数（非 BR 模式无回放 / 缺数据等） */
  excluded?: number
  matchBytes?: number
  telemetryBytes?: number
  replayBytes?: number
}

export async function fetchLocalMatches(userId?: string): Promise<{
  success: boolean
  items: LocalMatchDay[]
  totalDates: number
  totalFiles: number
  totalInDb: number
  totalTelemetry?: number
  totalReplay?: number
  /** 默认剔除的场次总数 */
  totalExcluded?: number
  totalBytes?: number
  missingDb?: number
  missingTelemetry?: number
  missingReplay?: number
  range?: { from: string; to: string } | null
}> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : ''
  const res = await apiFetch(`/tasks/local-matches${q}`)
  return pick(await res.json())
}

export interface LocalMatchFile {
  matchId: string
  /** 比赛开始时间（UTC ISO） */
  playedAt: string | null
  mapName: string | null
  gameMode: string | null
  matchType?: string | null
  /** 参与人数 */
  playerCount: number
  inDb: boolean
  /** 三种原始数据是否落盘（数据页「三项展示」） */
  hasData?: boolean
  hasTelemetry?: boolean
  /** 这场有没有落盘的 2D 回放（replay-data/{日期}/） */
  hasReplay: boolean
  /** 默认剔除标记 + 原因（记录保留但标注「已剔除」） */
  excluded?: boolean
  excludeReason?: string | null
}

export async function fetchLocalMatchDetail(date: string, userId?: string): Promise<{
  success: boolean
  date: string
  items: LocalMatchFile[]
}> {
  const q = userId ? `?userId=${encodeURIComponent(userId)}` : ''
  const res = await apiFetch(
    `/tasks/local-matches/${encodeURIComponent(date)}${q}`,
  )
  return pick(await res.json())
}

// ==================== 补充历史 2D 回放 ====================

export interface ReplayBackfillActiveTask {
  id: string
  status: string
  progress: number
  phase?: string
  done?: number
  total?: number
  createdAt?: string
}

export interface ReplayBackfillPreview {
  total: number
  ok: number
  unavailable: number
  failed: number
  unknown: number
  excluded: number
  /** 本次待补充场次（缺失 / error，以及开启 retryUnavailable 时的 unavailable） */
  pending: number
  /** 待补里非 BR 模式（Bridge 不提供回放，会直接标 unavailable） */
  unsupported: number
  estimatedSeconds: number
  activeTask: ReplayBackfillActiveTask | null
}

/** 历史对局补充 2D 回放：统计待补数量与正在运行的任务 */
export async function fetchReplayBackfillPreview(): Promise<ReplayBackfillPreview> {
  const res = await apiFetch('/replay-backfill/preview')
  return pick(await res.json())
}

/** 创建「补充 2D 回放」后台任务（已有任务运行时返回已有 taskId） */
export async function startReplayBackfill(
  params: { retryUnavailable?: boolean; limit?: number } = {},
): Promise<{
  taskId: string | null
  alreadyRunning?: boolean
  message?: string
}> {
  const res = await apiFetch('/replay-backfill/run', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  return pick(await res.json())
}

export interface PlayerMatchRow {
  matchId: string
  playedAt: string | null
  mapName: string | null
  gameMode: string | null
  matchType?: string | null
  /** 默认剔除（非 BR 模式无回放 / 缺数据）—— 记录保留，管理端标注「已剔除」 */
  excluded?: boolean
  excludeReason?: string | null
  ranking: number | null
  won: boolean
  /** 最后一次跑完分析管线的时间；null = 从未解析 */
  analyzedAt: string | null
  myKills: number
  myDeaths: number
  /** 比赛元数据入库了没（不是插件产物，所以单独一个布尔） */
  meta: boolean
  /**
   * 每场各 stage 的产出摘要。
   *
   * 长度和顺序跟着 `/pipeline/stages` 走（过滤掉 `summary: 'none'` 的）——
   * 加插件时这里自动多一项，前端不需要改类型。
   */
  analysis: Array<{
    stage: string
    /** 这个 stage 在这场比赛里跑过没有 */
    ran: boolean
    /** 产出条数（`summary: 'flag'` 的插件恒为 0） */
    count: number
    /** 需要高亮的条数（狙击分析用来放 alarm 档证据数） */
    alert: number
    /**
     * 明细，用于悬浮提示。
     *
     * 插件自己决定给不给：狙击分析给「跟随 / 同落点 / 击杀」三项，
     * 不给也不会出错，只是 tooltip 退化成「N 条」。
     */
    detail?: Array<{ label: string; n: number }>
  }>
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
    search?: string
  } = {},
) {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit), filter })
  if (dims.from) qs.set('from', dims.from)
  if (dims.to) qs.set('to', dims.to)
  if (dims.team) qs.set('team', dims.team)
  if (dims.view) qs.set('view', dims.view)
  if (dims.type) qs.set('type', dims.type)
  if (dims.wins) qs.set('wins', '1')
  if (dims.search) qs.set('search', dims.search)
  // 请求参数用 pubgId（昵称只出现在 URL / 展示层），见 docs/player-identity.md
  const { pubgId } = await resolvePubgId(nickname, 'death-note')
  const res = await apiFetch(
    `/tasks/players/${encodeURIComponent(pubgId)}/matches?${qs.toString()}`,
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
    /**
     * 这个玩家启用的插件（全局默认 − 他关掉的），用于渲染「分析」列。
     *
     * 关掉 sniping 的人就只有 kills 一列 —— 列数跟着走，前端不用再判断。
     */
    stages?: PipelineStage[]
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
  /** 逗号分隔会拼成 `type=a,b`；空数组/undefined 表示不筛 */
  types?: string[],
  /** true 时连已归档的一起返回（默认只看未归档） */
  includeArchived = false,
  /** 触发来源筛选：manual / scheduled / auto / resume（all/空 = 不筛） */
  trigger?: string,
  /** 定时配置 id 筛选（定时页跳过来时只看这个配置的任务） */
  configId?: string,
): Promise<TaskListResponse & { counts?: Record<string, number> }> {
  const qs = new URLSearchParams({ page: String(page), limit: String(limit) })
  if (status && status !== 'all') qs.set('status', status)
  if (types?.length) qs.set('type', types.join(','))
  if (includeArchived) qs.set('archived', '1')
  if (trigger && trigger !== 'all') qs.set('trigger', trigger)
  if (configId) qs.set('configId', configId)
  const res = await apiFetch(`/tasks/list?${qs.toString()}`)
  return pick(await res.json())
}

/**
 * 任务详情（含 children）。
 *
 * 分组任务的子任务清单只有这个接口返回 —— 列表接口为了避免「一次定时增量
 * 多出 3 行」默认只给顶层。所以展开时才懒加载。
 */
export interface TaskDetailResponse {
  task: Task & {
    children?: Task[]
    phase?: string
    done?: number
    total?: number
    queue?: { total: number; done: number; failed: number; pending: number }
  }
}

export async function fetchTaskDetail(
  taskId: string,
): Promise<TaskDetailResponse> {
  const res = await apiFetch(`/tasks/${encodeURIComponent(taskId)}`)
  return pick(await res.json())
}

export async function fetchTaskStatus(taskId: string): Promise<TaskStatusResponse> {
  const res = await apiFetch(`/tasks/${taskId}`)
  return pick(await res.json())
}

// ==================== 解析管线 ====================

/** 管线阶段（后端 `GET /tasks/pipeline/stages`）。
 *
 * 新增一个分析插件后这里会自动多一项，前端不用改。
 */
export interface PipelineStage {
  name: string
  /** 中文名，由插件自己声明（后端 `/pipeline/stages` 返回） */
  label: string
  order: number
  enabled: boolean
  /** 依赖的前置阶段。只传 `stages` 时后端会自动补齐 */
  requires?: string[]
  /** 在「玩家详情 · 每场分析」里怎么呈现；`none` = 不占列 */
  summary: 'count' | 'flag' | 'none'
  /** 在这些模式类别下不适用（目前只有 `'arcade'`），前端显示「不适用」 */
  skipIn?: string[]
  /** 为什么跳过，拼进悬浮提示 */
  skipReason?: string

  // ── 能力声明 ──
  /** 一句话说明（它解决什么问题） */
  description?: string
  /**
   * 客户端 tab。只声明元信息 —— 渲染哪个组件由前端 `PLUGIN_ROUTES[key]` 决定。
   * 没写映射的 key 会被跳过（避免点进去 404）。
   */
  clientTab?: { key: string; label: string; order?: number }
  /** 能不能单独注册成定时任务 */
  schedulable?: boolean
  /**
   * 是否自动进入每场管线（默认 true）。
   *
   * false = 不随每场比赛自动跑，只能由定时任务或手动重解析显式指定。
   */
  autoRun?: boolean
  /**
   * 运行粒度（默认 match）。
   *
   * - `match`      每场比赛跑一次（看全场事实）
   * - `match_user` 每场比赛 × 每个关注玩家一次（看「这场比赛里关于这个人的事」）
   * - `user`       一个玩家跑一次（跨场次统计，拿不到遥测）
   */
  scope?: 'match' | 'match_user' | 'user'
  /** 单场大概耗时（秒），给 preview 估时用 */
  costPerMatch?: number
  /** 这个插件写哪些表（SQL 表名） */
  tables?: string[]
  /** 有没有实现 purge()（没实现就不显示「清空数据」） */
  canPurge?: boolean
  /**
   * 核心能力，**不可关闭**。
   *
   * 包括 `player_profile` / `kills` / `glossary` 以及内部虚拟条目
   * `match_ingest`（比赛拉取）。前端的开关会 disabled，服务端也会过滤掉
   * 「试图关它」的请求。
   */
  core?: boolean
  /** 内部虚拟条目（比赛拉取）：不是分析插件，不能重跑/没有分析入口 */
  internal?: boolean
}

export async function fetchPipelineStages(): Promise<{ stages: PipelineStage[] }> {
  const res = await apiFetch('/tasks/pipeline/stages')
  return pick(await res.json())
}

/**
 * 清空某个插件写的数据。
 *
 * **不可逆**。服务端要求显式 `{ confirm: true }` —— 前端调用这里之前
 * 必须先过 `confirmDialog`。
 */
export async function purgePluginData(
  name: string,
): Promise<{ plugin: string; deleted: number }> {
  const res = await apiFetch(
    `/tasks/pipeline/plugins/${encodeURIComponent(name)}/purge`,
    { method: 'POST', body: JSON.stringify({ confirm: true }) },
  )
  return pick(await res.json())
}

// ==================== 插件开关 ====================

/**
 * 全局插件开关。
 *
 * `stages` 是全部注册的插件（自描述），`enabledStages` 是当前启用的。
 * 前端渲染成一组复选框 —— 加插件不需要改这里。
 */
export async function fetchPipelineConfig(): Promise<{
  stages: PipelineStage[]
  enabledStages: string[]
  /** 每个插件被多少个玩家单独关掉了 */
  disabledBy: Record<string, number>
}> {
  const res = await apiFetch('/tasks/pipeline/config')
  return pick(await res.json())
}

/** 保存全局插件开关。只影响「以后跑哪些」，不删已有数据。 */
export async function setPipelineConfig(
  enabledStages: string[],
): Promise<{ enabledStages: string[] }> {
  const res = await apiFetch('/tasks/pipeline/config', {
    method: 'PUT',
    body: JSON.stringify({ enabledStages }),
  })
  return pick(await res.json())
}

/**
 * 单个玩家关掉哪些插件。
 *
 * **只能减不能加** —— 全局关掉的插件这里加不回来（服务端会过滤掉）。
 */
/** 这个玩家的插件开关状态（只含全局启用的插件） */
export async function fetchPlayerStages(nickname: string): Promise<{
  stages: PipelineStage[]
  disabledStages: string[]
}> {
  const { pubgId } = await resolvePubgId(nickname, 'death-note')
  const res = await apiFetch(
    `/tasks/players/${encodeURIComponent(pubgId)}/stages`,
  )
  return pick(await res.json())
}

export async function setPlayerStages(
  nickname: string,
  disabledStages: string[],
): Promise<{ disabledStages: string[] }> {
  const { pubgId } = await resolvePubgId(nickname, 'death-note')
  const res = await apiFetch(
    `/tasks/players/${encodeURIComponent(pubgId)}/stages`,
    { method: 'PUT', body: JSON.stringify({ disabledStages }) },
  )
  return pick(await res.json())
}

export interface PipelineParams {
  /** 跑哪些场次 */
  scope: 'all' | 'user' | 'match'
  /**
   * scope=user 时，`targetId` 和 `nickname` 二选一。
   *
   * 玩家页只有昵称（路由参数），传 nickname 后端会自己解析成 target，
   * 省一次查询。
   */
  targetId?: number
  /** scope=user 时与 targetId 二选一 */
  nickname?: string
  /** scope=match 时必填 */
  matchIds?: string[]
  /** 只跑这些阶段，省略 = 全部 */
  stages?: string[]
  /** 跳过这些阶段 */
  skip?: string[]
  /**
   * 重跑档位
   * · none  不清（已分析过的会被跳过，增量解析）
   * · all   清空所选插件旧结果（证据/嫌疑人/状态/ingested/档位变更历史），从零重算
   *
   * 历史参数值 `analysis` 已并入 `all`（后端仍兼容识别并归一化为 `all`）。
   */
  rebuild?: 'none' | 'all'
}

/**
 * 创建管线任务。
 *
 * 统一的「重解析」入口 —— 取代原来的 reparse/all、reparse/user、
 * reparse/match、kill-events/reparse、rebuild-sniping 五个接口。
 */
/**
 * 预览一次管线执行的影响范围（不建任务、不写库）。
 *
 * `rebuild` 不可逆，确认框必须能说清「要清掉多少」——
 * 只写「该模式会先清空已有分析结果」等于没说。
 */
export interface PipelinePreview {
  scope: 'all' | 'user' | 'match'
  rebuild: 'none' | 'all'
  stages: string[] | null
  skip: string[] | null
  targets: Array<{ id: number; nickname: string }>
  matchCount: number
  willClear: { suspects: number; evidence: number; transitions: number }
  willKeep: { transitions: number }
  estimatedSeconds: number
}

export async function fetchPipelinePreview(
  params: PipelineParams,
): Promise<PipelinePreview> {
  const res = await apiFetch('/tasks/pipeline/preview', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  const body = await res.json()
  return body?.data ?? body
}

export async function runPipeline(params: PipelineParams): Promise<CreateTaskResponse> {
  const res = await apiFetch('/tasks/pipeline', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  return pick(await res.json())
}

// ==================== 数据同步 / 同步并重跑 ====================

/** 同步完成后是否接力解析，以及接力方式（与后端 SyncRerunOption 对应） */
export type SyncRerunOption =
  | false
  | {
      stages?: string[]
      rebuild?: 'none' | 'all'
    }

/**
 * 同步本地数据。可选在同步完成后接力一个管线任务：
 * - 省略 rerun：旧行为（有新增/变更场次时自动增量接力）
 * - `false`：只同步
 * - `{ stages?, rebuild? }`：同步后按指定插件/重跑方式接力（页面「同步并重跑」）
 */
export async function syncLocalMatches(
  rerun?: SyncRerunOption,
): Promise<CreateTaskResponse> {
  const res = await apiFetch('/tasks/sync-local-matches', {
    method: 'POST',
    body: JSON.stringify(rerun === undefined ? {} : { rerun }),
  })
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

/**
 * 刷新官方接口最新返回的场次并重算（保留本地旧场次）。
 *
 * 2026-12-16 由 `forceGenerate`（`/force-generate`）更名 —— 旧路由仍在服务端
 * 保留一版（带 `Deprecation` 头），但新代码走新路径。
 */
export async function refreshLatestMatches(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/refresh-latest/${encodeURIComponent(nickname)}`, { method: 'POST' })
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

// ==================== 首页推荐位 ====================

/**
 * 首页推荐位开关（客户端落地页 `/n/` 展示哪些玩家）。
 *
 * POST /api/v1/pubg/death-note/:nickname/featured
 *
 * 只改 `death_note_generations` 上的标记 —— 不做批量，因为「上首页」
 * 是个位数的运营决定，一次一个反而清楚。
 */
export async function setPlayerFeatured(
  nickname: string,
  featured: boolean,
  order?: number,
): Promise<{ userId: string; featured: boolean; featuredOrder: number }> {
  // 注意前缀：`admin/task-data.controller.ts` 的 @Controller 是 `pubg/tasks`，
  // 所以这里的路径要带 `/tasks` —— 漏了会 404（这条路踩过一次）。
  const res = await apiFetch(
    `/tasks/death-note/${encodeURIComponent(nickname)}/featured`,
    { method: 'POST', body: JSON.stringify({ featured, order }) },
  )
  const body = await res.json().catch(() => ({}))
  return pick(body)
}

// ==================== 地图死亡记录（map_deaths 插件） ====================

export interface MapDeathPlayerInfo {
  userId: string
  nickname: string
  deaths: number
}

export interface MapDeathPlayersResult {
  players: MapDeathPlayerInfo[]
  totalDeaths: number
}

export interface MapDeathMapInfo {
  mapName: string
  label: string
  imageUrl: string | null
  worldSize: number
  deaths: number
  matches: number
}

export interface MapDeathMapsResult {
  maps: MapDeathMapInfo[]
  totalDeaths: number
  totalMatches: number
}

export interface MapDeathMatchInfo {
  id: string
  mapName: string
  mapLabel: string
  playedAt: string | null
  gameMode: string | null
  matchType: string | null
  deathCount: number
}

export interface MapDeathMatchesResult {
  matches: MapDeathMatchInfo[]
  total: number
}

export interface MapDeathPoint {
  id: number
  matchId: string
  mapName: string
  mapLabel: string
  victimId: string
  victimName: string
  killerId: string | null
  killerName: string | null
  weaponId: string | null
  damageReason: string | null
  distance: number | null
  distanceM: number | null
  x: number
  y: number
  z: number | null
  xNorm: number
  yNorm: number
  isSuicide: boolean
  isTeamKill: boolean
  isHeadshot: boolean
  timestamp: string
  source: string
}

export interface MapDeathPointsResult {
  mapName: string
  mapLabel: string
  imageUrl: string | null
  worldSize: number
  hasImage: boolean
  total: number
  returned: number
  truncated: boolean
  deaths: MapDeathPoint[]
}

export async function fetchMapDeathPlayers(): Promise<MapDeathPlayersResult> {
  const res = await apiFetch('/map-deaths/players')
  return pick(await res.json())
}

export async function fetchMapDeathMaps(params: {
  playerId?: string
} = {}): Promise<MapDeathMapsResult> {
  const qs = new URLSearchParams()
  if (params.playerId) qs.set('playerId', params.playerId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const res = await apiFetch(`/map-deaths/maps${suffix}`)
  return pick(await res.json())
}

export async function fetchMapDeathMatches(params: {
  mapName?: string
  playerId?: string
  search?: string
  limit?: number
} = {}): Promise<MapDeathMatchesResult> {
  const qs = new URLSearchParams()
  if (params.mapName) qs.set('mapName', params.mapName)
  if (params.playerId) qs.set('playerId', params.playerId)
  if (params.search) qs.set('search', params.search)
  if (params.limit) qs.set('limit', String(params.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const res = await apiFetch(`/map-deaths/matches${suffix}`)
  return pick(await res.json())
}

export async function fetchMapDeathPoints(params: {
  mapName?: string
  matchId?: string
  playerId?: string
  search?: string
  from?: string
  to?: string
  limit?: number
} = {}): Promise<MapDeathPointsResult> {
  const qs = new URLSearchParams()
  if (params.mapName) qs.set('mapName', params.mapName)
  if (params.matchId) qs.set('matchId', params.matchId)
  if (params.playerId) qs.set('playerId', params.playerId)
  if (params.search) qs.set('search', params.search)
  if (params.from) qs.set('from', params.from)
  if (params.to) qs.set('to', params.to)
  if (params.limit) qs.set('limit', String(params.limit))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const res = await apiFetch(`/map-deaths/points${suffix}`)
  return pick(await res.json())
}

// ==================== 官方战绩（player_stats 插件） ====================

export interface PlayerStatsSnapshotMeta {
  status: string
  error: string | null
  fetchedAt: string | null
  checkedAt: string | null
  expiresAt: string | null
  stale: boolean
  hasData: boolean
  seasonId?: string | null
}

export interface PlayerStatsPlayerRow {
  userId: string
  nickname: string
  shardId: string | null
  season: PlayerStatsSnapshotMeta | null
  seasonCount: number
  lifetime: PlayerStatsSnapshotMeta | null
  refreshing: boolean
}

export interface PlayerStatsPlayersResult {
  seasonId: string | null
  ttl: {
    seasonMinutes: number
    historyMinutes: number
    lifetimeMinutes: number
    errorRetryMinutes: number
  }
  players: PlayerStatsPlayerRow[]
  generatedAt: string
}

export interface PlayerModeStats {
  roundsPlayed?: number
  wins?: number
  losses?: number
  top10s?: number
  kills?: number
  assists?: number
  dBNOs?: number
  damageDealt?: number
  headshotKills?: number
  longestKill?: number
  roundMostKills?: number
  maxKillStreaks?: number
  timeSurvived?: number
  longestTimeSurvived?: number
  heals?: number
  boosts?: number
  revives?: number
  walkDistance?: number
  rideDistance?: number
  swimDistance?: number
  weaponsAcquired?: number
  vehicleDestroys?: number
  roadKills?: number
  teamKills?: number
  suicides?: number
  [key: string]: number | string | null | undefined
}

export interface PlayerStatsSnapshot extends PlayerStatsSnapshotMeta {
  seasonId?: string | null
  gameModeStats: Record<string, PlayerModeStats>
}

export interface PlayerStatsSeasonOption {
  id: string
  isCurrent: boolean
  cached: boolean
  hasData: boolean
  stale: boolean
  fetchedAt: string | null
  gameModeStats?: Record<string, PlayerModeStats>
}

export interface PlayerStatsOverview {
  ready: boolean
  pubgId: string
  nickname: string | null
  shardId: string | null
  hasNote: boolean
  seasonId: string | null
  season: PlayerStatsSnapshot | null
  seasons: PlayerStatsSeasonOption[]
  selectedSeasonId: string | null
  selectedSeason: PlayerStatsSnapshot | null
  lifetime: PlayerStatsSnapshot | null
  refreshing: boolean
  serverTime: string
}

export interface PlayerKindRefreshResult {
  action: string
  status: string
  error?: string | null
}

export interface PlayerRefreshResult {
  pubgId: string
  nickname: string
  ok: boolean
  seasonId?: string | null
  season?: PlayerKindRefreshResult
  lifetime?: PlayerKindRefreshResult
  error?: string
}

export interface PlayerStatsRefreshResponse {
  total: number
  results: PlayerRefreshResult[]
  message?: string
}

/** 已生成死亡笔记玩家的官方战绩快照列表（只读本地快照，不调 API） */
export async function fetchPlayerStatsPlayers(): Promise<PlayerStatsPlayersResult> {
  const res = await apiFetch('/player-stats/players')
  return pick(await res.json())
}

/** 某个玩家的官方战绩缓存详情（只读本地快照，不调 API；可指定历史赛季） */
export async function fetchPlayerStatsData(
  pubgId: string,
  seasonId?: string,
): Promise<PlayerStatsOverview> {
  const qs = new URLSearchParams({ pubgId })
  if (seasonId) qs.set('seasonId', seasonId)
  const res = await apiFetch(`/player-stats/data?${qs.toString()}`)
  return pick(await res.json())
}

/**
 * 刷新官方战绩快照。
 *
 * 传 `pubgId` 只刷一个人；`force: true` 才跳过 TTL 强制请求官方接口。
 * 不传 `pubgId` 遍历已生成玩家（默认遵守 TTL，只补缺失/过期）。
 */
export async function refreshPlayerStats(
  params: { pubgId?: string; force?: boolean; seasonId?: string } = {},
): Promise<PlayerStatsRefreshResponse> {
  const res = await apiFetch('/player-stats/refresh', {
    method: 'POST',
    body: JSON.stringify(params),
  })
  return pick(await res.json())
}
