import type { InjectionKey, Ref } from 'vue'

/** 单场狙击徽章数据 */
export interface SnipingMatchBadge {
  /** 该场有信号的人数（跟随/跳点/击杀） */
  signals: number
  top1Count: number
  dropCount: number
  killCount: number
  /** 该场出现的「高度可疑」档人数 */
  alarmCount: number
}

/**
 * matchId -> 该场的狙击摘要。
 *
 * 死亡笔记的比赛列表（MatchCard）本身只关心击杀/死亡，
 * 但排查时需要一眼看出"这一局有没有人盯着我"，所以用注入把摘要传下去，
 * 避免逐层透传 props。
 */
export const snipingMatchKey: InjectionKey<Ref<Record<string, SnipingMatchBadge>>> = Symbol('snipingMatch')
