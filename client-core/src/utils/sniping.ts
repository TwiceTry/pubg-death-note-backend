/**
 * 遭遇分析的「翻译层」：把内部统计量翻成玩家能读懂的话。
 *
 * 内部术语（LLR / top1 / joint / drop）是模型的语言，不是用户的语言。
 * 这里统一转换，页面只负责排版。**两端共用这一份**（web 端删掉自己的
 * `plugins/sniping/utils.ts` 之后，就是这里）。
 */

/** 档位 → 中文名 */
export function levelLabel(level: string): string {
  switch (level) {
    case 'alarm':
      return '高度可疑';
    case 'watch':
      return '中度可疑';
    case 'prelim':
      return '轻度可疑';
    default:
      return '正常';
  }
}

/** 档位 → 一句话解释 */
export function levelHint(level: string): string {
  switch (level) {
    case 'alarm':
      return '行为模式高度疑似长期跟踪：同场多、贴得久、反复同点';
    case 'watch':
      return '有较强的重复接触或反复击败，需要留意';
    case 'prelim':
      return '只有一次同点证据，强度较弱，可能只是巧合';
    default:
      return '没有明显异常';
  }
}

/**
 * 档位 → 色带名（对应 CSS 类名后缀 / 主题 token）。
 *
 * 小程序里不能拿 `var(--c-alarm)` 直接拼进 :style（部分平台的
 * 内联样式不支持 CSS 变量），所以只回传语义名，由组件映射到具体颜色。
 */
export function levelTone(level: string): 'alarm' | 'watch' | 'prelim' | 'normal' {
  if (level === 'alarm' || level === 'watch' || level === 'prelim') return level;
  return 'normal';
}

/** 档位 → 具体色值（页面上画色条 / 标签描边时用；色带名见 levelTone） */
export function levelColor(level: string): string {
  switch (level) {
    case 'alarm':
      return '#ff5c5c';
    case 'watch':
      return '#f5b942';
    case 'prelim':
      return '#4aa8d8';
    default:
      return '#9a9a9a';
  }
}

/**
 * LLR（对数似然比）→ 0-100 可疑度。
 *
 * 为什么不直接显示 LLR：nats 是模型内部量，玩家看到 155.5 只会困惑。
 * 指数映射压到 0-100，既保留单调性，又不让「很高/很高」之间的差异被淹没。
 */
export function suspectScore(llr: number): number {
  if (!Number.isFinite(llr) || llr <= 0) return 0;
  return Math.min(100, Math.round(100 * (1 - Math.exp(-llr / 20))));
}

/** 可疑度 → 三档文字（阈值与 scoreTone 严格对应） */
export function scoreBand(score: number): string {
  if (score >= 78) return '极高';
  if (score >= 53) return '较高';
  if (score >= 30) return '中等';
  return '较低';
}

/**
 * 可疑度 → 色阶名。与 scoreBand 同一套阈值，也和档位色同一套颜色 ——
 * 否则会出现「分数是红、标签是蓝」这种自相矛盾的卡片。
 */
export function scoreTone(score: number): 'alarm' | 'watch' | 'prelim' | 'muted' {
  if (score >= 78) return 'alarm';
  if (score >= 53) return 'watch';
  if (score >= 30) return 'prelim';
  return 'muted';
}

/**
 * 「平均每几场出现一次」。
 *
 * 不要写成「每 N 场 {count} 次」—— 分母已经是「多少场一次」，
 * 再拼次数会出现「每 5 场 23 次」这种自相矛盾的句子。
 */
export function freqText(count: number, total: number): string {
  if (!total || !count) return '';
  const every = total / count;
  if (every < 1.5) return '几乎每场都有';
  if (every < 2.5) return '大约每 2 场 1 次';
  return `平均每 ${Math.round(every)} 场 1 次`;
}

export interface SnipingFactsInput {
  matches?: number;
  specMatches?: number;
  dropHits: number;
  top1Count: number;
  kills?: number;
  deaths?: number;
  rangeMatches?: number;
  rangeDrop?: number;
  rangeTop1?: number;
  rangeKills?: number;
  rangeDeaths?: number;
}

/**
 * 累计行为事实（只列非零项）。
 *
 * 口径：`matches` 是「总同场」，`specMatches` 是「其中有贴近的场次」。
 * 两者差的是「同场但从没靠近过」的场次 —— 统一用 matches，避免同一张卡片
 * 上同时出现 138 和 121 看起来像数据错了。
 */
export function cumulativeFacts(s: SnipingFactsInput): string[] {
  const out: string[] = [];
  const matches = s.matches || s.specMatches || 0;
  if (matches > 0) out.push(`同场 ${matches} 场`);
  if (s.dropHits > 0) out.push(`同落点 ${s.dropHits}`);
  if (s.top1Count > 0) out.push(`跟随 ${s.top1Count}`);
  if ((s.kills ?? 0) > 0) out.push(`击败 ${s.kills}`);
  if ((s.deaths ?? 0) > 0) out.push(`他击败你 ${s.deaths}`);
  return out;
}

/** 所选时间段内的表现（只列非零项）；没有时间段数据时返回空数组 */
export function rangeFacts(s: SnipingFactsInput): string[] {
  const out: string[] = [];
  if (!s.rangeMatches) return out;
  out.push(`${s.rangeMatches} 场`);
  if (s.rangeDrop) out.push(`同落点 ${s.rangeDrop}`);
  if (s.rangeTop1) out.push(`跟随 ${s.rangeTop1}`);
  if (s.rangeKills) out.push(`击败 ${s.rangeKills}`);
  if (s.rangeDeaths) out.push(`他击败你 ${s.rangeDeaths}`);
  return out;
}

/** 触发档位的「主因」，用于卡片左侧色条的说明（累计口径） */
export function mainReason(s: SnipingFactsInput & {
  farKills?: number;
  outOfZoneKills?: number;
}): string {
  const kills = s.kills ?? 0;
  const farKills = s.farKills ?? 0;

  if ((s.outOfZoneKills ?? 0) >= 1) {
    return '曾在安全区外击败你（为了击败你不惜掉血）';
  }
  if (farKills >= 2) return `在 ${farKills} 场里远距离击败你`;
  if (kills >= 2) return `反复击败你 ${kills} 次`;
  if (s.top1Count >= 2 && s.dropHits >= 2) return '既总在你附近，又常与你同落点';
  if (s.top1Count >= 2) return `在 ${s.top1Count} 场里他和你共处的时间超过场上任何人`;
  if (s.dropHits >= 2) return `与你在 ${s.dropHits} 场里落点重合`;
  if (s.dropHits === 1) return '有一场落点重合（证据较弱）';
  return '接触次数偏多';
}

/**
 * 本段主因：只用「这段日期内」的证据下结论。
 *
 * 选 7 天时不能说三个月前的战绩 —— 那会让「本段」这一栏名不副实。
 */
export function mainReasonRange(s: SnipingFactsInput): string {
  if (!s.rangeMatches) return '';
  const rk = s.rangeKills ?? 0;
  const rt = s.rangeTop1 ?? 0;
  const rd = s.rangeDrop ?? 0;

  if (rk >= 3) return `这段里击败你 ${rk} 次`;
  if (rk >= 1 && rt >= 2) return `这段里击败你 ${rk} 次，另有 ${rt} 场最关注你`;
  if (rk >= 1) return `这段里击败你 ${rk} 次`;
  if (rt >= 2 && rd >= 2) return '这段里既总在你附近，又常与你同落点';
  if (rt >= 2) return `这段里 ${rt} 场他和你共处的时间超过场上任何人`;
  if (rd >= 2) return `这段里与你在 ${rd} 场落点重合`;
  if (rd === 1) return '这段里有一场落点重合（证据较弱）';
  return `这段里同场 ${s.rangeMatches} 场，没有明显信号`;
}

/** 日期：只留月-日，跨年时补年份 */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() === now.getFullYear()
    ? `${mm}-${dd}`
    : `${d.getFullYear()}-${mm}-${dd}`;
}

/** 时长：秒 → "412 秒" / "6.9 分钟"（超过 300 秒用分钟更好懂） */
export function durText(sec: number): string {
  if (!sec) return '—';
  return sec >= 300 ? `${(sec / 60).toFixed(1)} 分钟` : `${Math.round(sec)} 秒`;
}

/**
 * 三个核心迹象的文案（详情页 / 榜单图例共用）。
 *
 * `top1` = 100 米内共处时间全场第一；`joint` = 贴身且在 100 米内造成伤害；
 * `drop` = 跳伞落点重合（排除热门点）。
 */
export const SIGNAL_META = {
  top1: {
    title: '100 米内最关注你',
    note: '这一场他和你共处的时间，比场上其他任何人都长',
  },
  joint: {
    title: '贴身并打中你',
    note: '既是最关注你的人，又同时在 100 米内对你造成 50 点以上伤害',
  },
  drop: {
    title: '与你同落点',
    note: '跳伞落点与你重合（同一片区域），不算精确落点',
  },
} as const;

/** 榜单图例：可疑度是排序分，不是判定结论 */
export const SCORE_LEGEND =
  '可疑度是模型根据「同场频率 / 100 米内共处时长 / 跳点重合 / 击败」综合算出的 0–100 分，不是判定结论，只用来排序。';
