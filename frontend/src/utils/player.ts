/**
 * 玩家 / 战队 的展示口径（名册页与战队页共用）。
 *
 * 之前这两块在 `views/admin/RosterView.vue` 和 `components/admin/ClanTab.vue`
 * 各有一份逐字相同的实现（`isBanned` / `banLabel` / `changeText`）。
 */

/** 封禁类型取值：`Innocent` = 未封禁（官接口原样透出） */
export function isBanned(banType: string | null | undefined): boolean {
  return !!banType && banType !== 'Innocent';
}

export function banLabel(banType: string | null | undefined): string {
  if (banType === 'PermanentBan') return '永久封禁';
  if (banType === 'TemporaryBan') return '临时封禁';
  return banType || '封禁';
}

export type ChangeMap = Record<
  string,
  { from: string | number | null; to: string | number | null }
>;

const CHANGE_LABELS: Record<string, string> = {
  // 玩家（user_info_history）
  nickname: '昵称',
  clanId: '战队',
  banType: '封禁',
  shardId: '区服',
  // 战队（clan_info_history）
  name: '名称',
  tag: 'tag',
  level: '等级',
  memberCount: '人数',
};

/**
 * 变化明细 → 人话：`昵称 A→B；战队 X→∅`。
 *
 * 空对象返回 `''`（调用方决定显示「首次入库 / 首次查到」还是干脆隐藏）。
 */
export function changeText(changes: ChangeMap | null | undefined): string {
  if (!changes) return '';
  const val = (v: string | number | null) => (v === null ? '∅' : String(v));
  return Object.entries(changes)
    .map(([k, v]) => `${CHANGE_LABELS[k] ?? k} ${val(v.from)}→${val(v.to)}`)
    .join('；');
}