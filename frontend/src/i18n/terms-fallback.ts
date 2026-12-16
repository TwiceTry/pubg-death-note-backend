/**
 * 术语表的**内置兜底**（等价于后端 `I18nTermsService.build()` 的输出）。
 *
 * 为什么要这份：接口挂了、或者首屏还没等到响应时，界面必须照常渲染。
 * 代价是「两份定义」—— 用两件事把它压住：
 *
 * 1. `tools/check-i18n-terms.mjs` 比对后端返回的键集合与这份兜底，缺键就红
 * 2. 后端给 `version` 哈希，前端发现版本变了才重新拉，平时走 localStorage 缓存
 *
 * 改术语的顺位：**先改后端** → 跑对账脚本 → 提示补这份兜底。
 */
export interface TermItem {
  label: string
  hint?: string
}

export interface TermsShape {
  task: Record<string, TermItem>
  stage: Record<string, TermItem>
  status: Record<string, TermItem>
  level: Record<string, TermItem>
}

export const TERMS_FALLBACK: TermsShape = {
  task: {
    sync_local_matches: { label: '同步本地数据', hint: '扫描服务器上的对局文件，把新场次入库（不做分析）' },
    daily_incremental_batch: { label: '定时增量（总）', hint: '按 cron 触发：为每个玩家建一条增量任务；自己只做汇总' },
    pipeline_analyze: { label: '重跑分析', hint: '按范围重跑分析环节：可只跑某几项，也可先清空再算' },
    nickname_refresh: { label: '昵称巡检', hint: '向官方接口核对昵称：更新当前昵称与改名历史' },
    death_note_generate: { label: '生成死亡笔记', hint: '下载全部对局并生成笔记（首次最慢）' },
    death_note_refresh_latest: { label: '刷新最新场次', hint: '只刷新官方接口最新返回的场次并重算，保留本地旧场次' },
    death_note_incremental_update: { label: '增量更新', hint: '只处理新出现的对局（已有场次不重算）' },
    death_note_resume: { label: '断点续传', hint: '服务重启后接着上次中断的生成继续' },
  },
  stage: {
    kills: { label: '击杀事件' },
    sniping: { label: '狙击分析' },
    roster: { label: '玩家名册' },
    glossary: { label: '游戏词表' },
  },
  status: {
    pending: { label: '等待中' },
    running: { label: '进行中' },
    completed: { label: '已完成' },
    failed: { label: '失败' },
    cancelled: { label: '已取消' },
  },
  level: {
    alarm: { label: '高度可疑' },
    watch: { label: '中度可疑' },
    prelim: { label: '轻度可疑' },
    normal: { label: '正常' },
  },
}
