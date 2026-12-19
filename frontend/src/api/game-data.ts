import { apiFetch } from './http';
import type { GameDataI18nResponse } from './types';

/**
 * 游戏数据术语的 i18n（地图名 / 模式名 / 武器 id → 显示名）。
 *
 * 后端接口：`GET /api/v1/death-note/i18n/game-data`
 *
 * 为什么单独一个文件：这里原本叫 `api/death-note.ts`，里面还有
 * `fetchMatches` / `fetchAvailableDates` / `fetchSnipers` 等 7 个函数 ——
 * 那是 `/n/` 早期由 web 端渲染时用的，后来 `/n/` 全部迁到 client-uni
 * （`client-core/src/api/death-note.ts`），web 端这 7 个函数**没有任何调用方**。
 * 2026-12-17 清理：只留仍在用的这一个。
 */
export async function fetchGameDataI18n(): Promise<GameDataI18nResponse> {
  const res = await apiFetch(
    `${window.location.origin}/api/v1/death-note/i18n/game-data`,
  );
  const body = await res.json();
  if (body && typeof body === 'object' && typeof body.success === 'boolean') {
    if (!body.success) {
      throw new Error(body.error?.message || body.message || '请求失败');
    }
    const inner = ('data' in body ? body.data : body) ?? body;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, success: true } as GameDataI18nResponse;
    }
    return inner as GameDataI18nResponse;
  }
  return body as GameDataI18nResponse;
}