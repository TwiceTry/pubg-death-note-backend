import type { SnipingSuspect } from '@/api/sniping'

/**
 * 狙击分析的「翻译层」：把内部统计量转成玩家能读懂的话。
 *
 * 内部术语（LLR / top1 / joint / drop）是模型的语言，不是用户的语言。
 * 这里统一转换，页面只负责排版。
 */

/** 档位 → 中文名 */
export function levelLabel(level: string): string {
  switch (level) {
    case 'alarm':
      return '高度可疑'
    case 'watch':
      return '中度可疑'
    case 'prelim':
      return '轻度可疑'
    default:
      return '正常'
  }
}

/** 档位 → 一句话解释（点开问号时显示） */
export function levelHint(level: string): string {
  switch (level) {
    case 'alarm':
      return '行为模式高度疑似长期跟踪：同场多、贴得久、反复同点'
    case 'watch':
      return '有较强的重复接触或反复击杀，需要留意'
    case 'prelim':
      return '只有一次同点证据，强度较弱，可能只是巧合'
    default:
      return '没有明显异常'
  }
}

/** 档位 → 颜色（与榜单色点一致） */
export function levelColor(level: string): string {
  switch (level) {
    case 'alarm':
      return 'var(--c-alarm)'
    case 'watch':
      return 'var(--c-watch)'
    case 'prelim':
      return 'var(--c-prelim)'
    default:
      return 'var(--c-text-3)'
  }
}

/**
 * LLR（对数似然比）→ 0-100 可疑度。
 *
 * 为什么不直接显示 LLR：nats 是模型内部量，玩家看到 155.5 只会困惑。
 * 用指数映射压到 0-100，既保留单调性，又让"很高/很高"之间的差异不至于淹没。
 */
export function suspectScore(llr: number): number {
  if (!Number.isFinite(llr) || llr <= 0) return 0
  return Math.min(100, Math.round(100 * (1 - Math.exp(-llr / 20))))
}

/**
 * 可疑度 → 色阶名（用于卡片右上角的分数）。
 *
 * 与 scoreBand 的阈值严格对应，也用同一套档位色：
 *   ≥78 极高 → alarm(红)
 *   ≥53 较高 → watch(黄)
 *   ≥30 中等 → prelim(蓝)
 *   <30 较低 → 灰
 *
 * 这样「分数颜色」和「档位标签」说的是同一个东西，
 * 不会出现分数是红、标签是蓝这种矛盾。
 */
export function scoreTone(score: number): string {
  if (score >= 78) return 'alarm'
  if (score >= 53) return 'watch'
  if (score >= 30) return 'prelim'
  return 'muted'
}

/** 可疑度 → 三档文字（用于卡片右上角） */
export function scoreBand(score: number): string {
  if (score >= 78) return '极高'
  if (score >= 53) return '较高'
  if (score >= 30) return '中等'
  return '较低'
}

/** "29/121 次" 之外再补一个频率说法，方便直觉判断 */
/**
 * 「平均每几场出现一次」。
 *
 * 原来写的是「每 N 场 {count} 次」——把次数又拼了一遍，
 * 出现「每 5 场 23 次」这种自相矛盾的句子（23 次怎么会在 5 场里）。
 * 这里的分母已经是"多少场一次"，所以后面固定是 1 次。
 */
export function freqText(count: number, total: number): string {
  if (!total || !count) return ''
  const every = total / count
  if (every < 1.5) return '几乎每场都有'
  if (every < 2.5) return '大约每 2 场 1 次'
  return `平均每 ${Math.round(every)} 场 1 次`
}

/**
 * 累计行为事实（只列非零项）。
 *
 * 注意口径：`matches` 是"总同场次数"，`specMatches` 是"其中有贴近的场次"，
 * 两者差的是"同场但从没靠近过"的场次。之前两个字段在不同位置都被写成"同场"，
 * 同一张卡片上会同时出现 138 和 121，看起来像数据错了。
 * 这里统一用 matches，避免歧义。
 */
export function cumulativeFacts(s: SnipingSuspect): string[] {
  // 顺序固定：同场 → 同落点 → 跟随 → 击杀 → 被反杀（与本段逐项对齐）
  const out: string[] = []
  const matches = s.matches || s.specMatches
  if (matches > 0) out.push(`同场 ${matches} 场`)
  if (s.dropHits > 0) out.push(`同落点 ${s.dropHits}`)
  if (s.top1Count > 0) out.push(`跟随 ${s.top1Count}`)
  if ((s.kills ?? 0) > 0) out.push(`击杀 ${s.kills}`)
  if ((s.deaths ?? 0) > 0) out.push(`被反杀 ${s.deaths}`)
  return out
}

/** 所选时间段内的表现（只列非零项）；没有时间段数据时返回空数组 */
export function rangeFacts(s: SnipingSuspect): string[] {
  const out: string[] = []
  if (!s.rangeMatches) return out
  out.push(`${s.rangeMatches} 场`)
  // 与累计同样的顺序：同场（已在上面）→ 同落点 → 跟随 → 击杀 → 被反杀
  if (s.rangeDrop) out.push(`同落点 ${s.rangeDrop}`)
  if (s.rangeTop1) out.push(`跟随 ${s.rangeTop1}`)
  if (s.rangeKills) out.push(`击杀 ${s.rangeKills}`)
  if (s.rangeDeaths) out.push(`被反杀 ${s.rangeDeaths}`)
  return out
}

/** 触发档位的"主因"，用于卡片左侧色条的说明 */
export function mainReason(s: SnipingSuspect): string {
  const kills = s.kills ?? 0
  const farKills = s.farKills ?? 0

  // 圈外击杀是最强的意图信号：为了杀你甘愿在毒圈里掉血
  if ((s.outOfZoneKills ?? 0) >= 1) {
    return `曾在安全区外击杀你（为了杀你不惜掉血）`
  }
  if (farKills >= 2) return `在 ${farKills} 场里远距离狙杀你`
  if (kills >= 2) return `反复击杀你 ${kills} 次`
  // 文案与三张卡片保持一致：卡片叫「100 米内最关注你 / 与你同落点」，
  // 这里就不能再写「一路跟着你」「跳同一个点」，否则同一页出现两套说法。
  // 单位统一用「场」（不是「次」）—— top1Count / dropHits 都是场次口径。
  if (s.top1Count >= 2 && s.dropHits >= 2) return '既总在你附近，又常与你同落点'
  if (s.top1Count >= 2) return `在 ${s.top1Count} 场里他和你共处的时间超过场上任何人`
  if (s.dropHits >= 2) return `与你在 ${s.dropHits} 场里落点重合`
  if (s.dropHits === 1) return '有一场落点重合（证据较弱）'
  return '接触次数偏多'
}

/**
 * 本段主因：只用「这段日期内」的证据下结论。
 *
 * 与 mainReason() 的区别：后者看的是累计统计，选 7 天时它还在说
 * 「在 10 场里远距离狙杀你」——那是三个月里的事，跟这 7 天无关。
 *
 * 措辞统一用「这段里」，和卡片上「本段」那一行的口径对齐。
 */
export function mainReasonRange(s: SnipingSuspect): string {
  if (!s.rangeMatches) return ''
  const rk = s.rangeKills ?? 0
  const rt = s.rangeTop1 ?? 0
  const rd = s.rangeDrop ?? 0

  // 击杀是最强的意图信号，优先说
  if (rk >= 3) return `这段里击杀你 ${rk} 次`
  if (rk >= 1 && rt >= 2) return `这段里击杀你 ${rk} 次，另有 ${rt} 场最关注你`
  if (rk >= 1) return `这段里击杀你 ${rk} 次`
  if (rt >= 2 && rd >= 2) return `这段里既总在你附近，又常与你同落点`
  if (rt >= 2) return `这段里 ${rt} 场他和你共处的时间超过场上任何人`
  if (rd >= 2) return `这段里与你在 ${rd} 场落点重合`
  if (rd === 1) return '这段里有一场落点重合（证据较弱）'
  return `这段里同场 ${s.rangeMatches} 场，没有明显信号`
}

/** 日期：只留月-日，跨年时补年份 */
/**
 * MM-DD HH:mm（**浏览器时区**）。逐场记录用——同一天可能有几场，只给日期分不清是哪一局。
 *
 * ⚠️ 日期部分是「时刻的本地日期」，可能与该场在**按天分组**里的归属日期差一天
 * （后端分组按配置时区算，实测 35.7% 的比赛跨天）。所以用在分组列表的条目里时，
 * 优先用 `shortTime` 只显示时刻，日期由分组标题提供。
 */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16) // → "11-11 16:08"
}

/** 只要时刻 HH:mm（浏览器时区）。用于「按天分组」的条目里，避免与分组日期冲突 */
export function shortTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('sv-SE', { hour12: false }).slice(11, 16)
}

export function shortDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const now = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return d.getFullYear() === now.getFullYear() ? `${mm}-${dd}` : `${d.getFullYear()}-${mm}-${dd}`
}

/** 时长：秒 → "412 秒" / "6.9 分钟"（超过 300 秒用分钟更好懂） */
export function durText(sec: number): string {
  if (!sec) return '—'
  return sec >= 300 ? `${(sec / 60).toFixed(1)} 分钟` : `${Math.round(sec)} 秒`
}
