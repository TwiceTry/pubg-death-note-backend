import { apiFetch } from './http'

/**
 * 游戏数据字典（地图 / 武器 / 模式 / 队伍 / 对局类型 / 模式归类）。
 *
 * 这个接口原来挂在 `api/death-note.ts` 里，但**管理端也要用**
 * （`stores/i18n.ts` 的 `maps` / `gameModes`）。
 * 客户端页面搬到 `client-uni/` 之后，字典成了两端唯一的公共接口，
 * 所以单独成文件 —— 别再塞回死亡笔记的 api 里。
 */
export interface GameDataI18nResponse {
  success: boolean
  maps: Record<string, string>
  weapons: Record<string, string>
  gameModes: Record<string, string>
  /** 队伍规模：solo / duo / squad → 中文 */
  teams?: Record<string, string>
  /** 对局类型：official / competitive / ... → 中文 */
  matchTypes?: Record<string, string>
  /** 模式归类：战术竞技 / 团队竞技 / 僵尸 / 竞技场 / 特殊玩法 */
  modeKinds?: Record<string, string>
}

export async function fetchGameDataI18n(): Promise<GameDataI18nResponse> {
  const res = await apiFetch(window.location.origin + '/api/v1/death-note/i18n/game-data')
  const body = await res.json()
  if (body && typeof body === 'object' && typeof body.success === 'boolean') {
    if (!body.success) {
      throw new Error(body.error?.message || body.message || '请求失败')
    }
    // 保留 success：调用方（store）里有 `if (data.success)` 判断
    const inner = ('data' in body ? body.data : body) ?? body
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, success: true } as GameDataI18nResponse
    }
    return inner as GameDataI18nResponse
  }
  return body as GameDataI18nResponse
}
