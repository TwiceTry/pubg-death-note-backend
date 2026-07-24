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

async function apiFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${API_BASE}${url}`, {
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

// ==================== 任务管理 ====================

export async function fetchTaskList(page = 1, limit = 20): Promise<TaskListResponse> {
  const res = await apiFetch(`/tasks/list?page=${page}&limit=${limit}`)
  return res.json()
}

export async function fetchTaskStatus(taskId: string): Promise<TaskStatusResponse> {
  const res = await apiFetch(`/tasks/${taskId}`)
  return res.json()
}

// ==================== 数据同步 ====================

export async function syncLocalMatches(): Promise<CreateTaskResponse> {
  const res = await apiFetch('/tasks/sync-local-matches', { method: 'POST' })
  return res.json()
}

export async function reparseMatch(matchId: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/telemetry/reparse/match/${matchId}`, { method: 'POST' })
  return res.json()
}

export async function reparseAll(): Promise<CreateTaskResponse> {
  const res = await apiFetch('/tasks/reparse/all', { method: 'POST' })
  return res.json()
}

// ==================== 死亡笔记管理 ====================

export async function generateDeathNote(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/generate/${encodeURIComponent(nickname)}`, { method: 'POST' })
  if (res.status === 400 || res.status === 409) {
    const data = await res.json()
    throw new Error(data.message || data.error || '操作失败')
  }
  return res.json()
}

export async function incrementalUpdate(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/incremental/${encodeURIComponent(nickname)}`, { method: 'POST' })
  if (res.status === 400 || res.status === 409) {
    const data = await res.json()
    throw new Error(data.message || data.error || '操作失败')
  }
  return res.json()
}

export async function forceGenerate(nickname: string): Promise<CreateTaskResponse> {
  const res = await apiFetch(`/tasks/death-note/force-generate/${encodeURIComponent(nickname)}`, { method: 'POST' })
  if (res.status === 400) {
    const data = await res.json()
    throw new Error(data.message || data.error || '操作失败')
  }
  return res.json()
}

export async function fetchDeathNoteList(): Promise<DeathNoteListResponse> {
  const res = await apiFetch('/tasks/death-note/list')
  return res.json()
}
