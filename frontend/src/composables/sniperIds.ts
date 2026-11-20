import type { InjectionKey, ComputedRef } from 'vue'

// 死亡笔记中"狙击手玩家 ID 集合"，由 DeathNoteView 提供、KillItem 消费，
// 避免 DayCard → MatchCard → KillItem 逐层透传 prop。
// 值为 computed（deathnote 查询会整体替换该 Set），以保留响应式。
export const sniperIdsKey: InjectionKey<ComputedRef<Set<string>>> = Symbol('sniperIds')
