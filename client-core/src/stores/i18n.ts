import { defineStore } from 'pinia';
import { ref } from 'vue';
import { fetchGameDataI18n } from '../api/death-note';
import { parseMode, type ModeInfo } from '../utils/mode';

/**
 * 游戏数据中文字典（地图 / 武器 / 模式 / 队伍 / 对局类型 / 模式归类）。
 *
 * 唯一来源是后端 `GET /death-note/i18n/game-data`，前端不维护任何字典副本 ——
 * 库里出现新模式时只需要改后端 json。
 */
export const useI18nStore = defineStore('i18n', () => {
  const maps = ref<Record<string, string>>({});
  const weapons = ref<Record<string, string>>({});
  const gameModes = ref<Record<string, string>>({});
  const teams = ref<Record<string, string>>({});
  const matchTypes = ref<Record<string, string>>({});
  const modeKinds = ref<Record<string, string>>({});
  const loaded = ref(false);

  let loading: Promise<void> | null = null;

  /** 幂等加载：多个页面同时 onLoad 时只发一次请求 */
  async function load(): Promise<void> {
    if (loaded.value) return;
    if (loading) return loading;
    loading = (async () => {
      try {
        const data = await fetchGameDataI18n();
        if (data.success) {
          maps.value = data.maps || {};
          weapons.value = data.weapons || {};
          gameModes.value = data.gameModes || {};
          teams.value = data.teams || {};
          matchTypes.value = data.matchTypes || {};
          modeKinds.value = data.modeKinds || {};
          loaded.value = true;
        }
      } catch (e) {
        // 字典拉不到不能阻断页面：各处都有 `|| 原始值` 兜底
        console.warn('[client-core] game-data i18n 加载失败', e);
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  function translateMap(mapName: string): string {
    if (!mapName) return '未知';
    return maps.value[mapName] || prettyTerm(mapName);
  }

  function translateMode(modeName: string): string {
    if (!modeName) return '未知';
    return gameModes.value[modeName] || prettyTerm(modeName);
  }

  function translateWeapon(weaponId: string): string {
    if (!weaponId) return '未知';
    return weapons.value[weaponId] || prettyTerm(weaponId);
  }

  function translateMatchType(type: string): string {
    if (!type) return '';
    return matchTypes.value[type] || type;
  }

  function modeKind(modeId: string): string {
    if (!modeId) return '';
    return modeKinds.value[modeId] || '';
  }

  function teamName(prefix: string): string {
    return teams.value[prefix] || '';
  }

  function isRankedMode(modeId: string): boolean {
    const kind = modeKind(modeId);
    if (!kind) return /^(solo|duo|squad)(-fpp)?$/.test(modeId || '');
    return kind === '战术竞技';
  }

  /** 模板里直接用的一个函数：`modeOf(match.gameMode, match.matchType).label` */
  function modeOf(gameMode?: string | null, matchType?: string | null): ModeInfo {
    return parseMode(
      { gameModes: gameModes.value, translateMatchType, modeKind, teamName, isRankedMode },
      gameMode,
      matchType,
    );
  }

  return {
    maps,
    weapons,
    gameModes,
    teams,
    matchTypes,
    modeKinds,
    loaded,
    load,
    translateMap,
    translateMode,
    translateWeapon,
    translateMatchType,
    modeKind,
    teamName,
    isRankedMode,
    modeOf,
  };
});

/**
 * 未知名词的**美化兜底**（与后端 `game-data-i18n.service.ts` 的 `prettyTerm`
 * 保持等价 —— 改一处要同步另一处）。
 *
 * 地图/武器名是必备显示项：赛季一更新，字典里还没有的 id 就会冒出来，
 * 直接把 `TDM_Savage` / `Erangel_Main` 丢给玩家不可接受。
 *
 * ```
 * TDM_Savage    → Savage      Erangel_Main → Erangel
 * WeapRevo7_C   → Revo7       mordor-fpp   → Mordor Fpp
 * ```
 */
function prettyTerm(id: string): string {
  const raw = (id || '').trim();
  if (!raw) return '未知';

  let s = raw;
  s = s.replace(/^(TDM|BR|CS|DM|FFA|ESports)_/i, '');
  s = s.replace(/^Weap/i, '');
  s = s.replace(/(_M)?_Main$/i, '');
  s = s.replace(/_(C|Baltic|Paranal|TDM|Main)$/i, '');
  s = s.replace(/[_-]+/g, ' ');
  s = s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return raw;

  return s
    .split(' ')
    .map((w) => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}
