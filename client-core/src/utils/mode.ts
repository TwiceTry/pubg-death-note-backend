import { t } from '../i18n';

/**
 * gameMode / matchType → 可读结构。
 *
 * 所有中文名都来自后端下发的 `game-data-i18n.json`（`GET /death-note/i18n/game-data`），
 * 前端只负责「拆维度」：队伍从 solo/duo/squad 前缀取，视角从 `-fpp` 后缀取，
 * 其余全部查字典。这样库里出现新地图/新模式时，改后端 json 一处即可。
 */

/** i18n store 里 parseMode 需要的最小能力集 */
export interface ModeLookup {
  gameModes: Record<string, string>;
  translateMatchType(type: string): string;
  modeKind(modeId: string): string;
  teamName(prefix: string): string;
  isRankedMode(modeId: string): boolean;
}

export interface ModeInfo {
  team: string;
  view: string;
  kind: string;
  /** 一行摘要，如「四排 TPP」「团队竞技 TDM」 */
  label: string;
  /** 详情用的完整描述 */
  detail: string;
  raw: string;
  /** 是否参与遭遇分析（战术竞技） */
  ranked: boolean;
}

export function parseMode(
  lookup: ModeLookup,
  gameMode?: string | null,
  matchType?: string | null,
): ModeInfo {
  const raw = (gameMode || '').toLowerCase();
  const typeZh = lookup.translateMatchType((matchType || '').toLowerCase());

  const zh = lookup.gameModes[raw] || '';
  const kind = lookup.modeKind(raw);
  const view = raw.endsWith('-fpp') ? 'FPP' : raw ? 'TPP' : '—';
  const m = raw.match(/^(solo|duo|squad)(-fpp)?$/) || raw.match(/^(solo|duo|squad)-/);
  const team = m ? lookup.teamName(m[1]) || m[1] : '';

  const label = raw ? (kind === '战术竞技' && team ? `${team} ${view}` : zh || raw) : t('common.unknownMode');

  const parts = [raw || t('common.emptyValue')];
  if (team) parts.push(team);
  if (view && view !== '—') parts.push(view);
  parts.push(kind || t('common.uncatalogued'));
  if (typeZh) parts.push(typeZh);

  return {
    team: team || '—',
    view,
    kind: kind || t('common.uncataloguedShort'),
    label,
    detail: parts.join(' · '),
    raw,
    ranked: lookup.isRankedMode(raw) && !!raw,
  };
}

/** 对局类型标签（普通匹配 official 占 97%，不标） */
export const MATCH_TYPE_TAG: Record<string, string> = {
  competitive: '竞技',
  event: '活动',
  arcade: '街机',
  airoyale: '人机',
  tutorialatoz: '训练',
};

export function matchTypeTag(matchType?: string | null): string {
  return MATCH_TYPE_TAG[(matchType || '').toLowerCase()] || '';
}
