/**
 * 管理端界面文案（中文）。
 *
 * ## 为什么打包在前端，而不是像术语那样从后端拉
 *
 * 分工（见 `docs/admin/i18n.md`）：
 *
 * | 类型 | 归属 | 例子 |
 * |---|---|---|
 * | **领域术语** | 后端 `GET /i18n/terms` | 任务名、环节名、档位名、任务状态 |
 * | **界面文案**（本文件） | 前端打包 | 按钮、表头、空态、确认框、说明 |
 * | 后端拼好的句子 | 暂不 i18n | `"管线完成：处理 350 场"` |
 *
 * 界面文案必须**同步可用**：首屏要立即出字，不能等一次网络往返；也不该因为
 * 后端挂了就变成空白页。所以它跟 JS 一起打包，改文案走前端发布。
 *
 * ## 键的命名
 *
 * `<域>.<元素>[.<变体>]`，域按页面/组件分（`overview` / `tasks` / `common` …）。
 * 插值用 `{name}`，见 `i18n/index.ts` 的 `t()`。
 */
export const zhCN = {
  // ---------- 通用 ----------
  'common.refresh': '刷新',
  'common.cancel': '取消',
  'common.confirm': '确定',
  'common.close': '关闭',
  'common.loading': '加载中…',
  'common.empty': '暂无数据',
  'common.unknown': '未知',
  'common.all': '全部',
  'common.hint.more': '更多',

  // ---------- 侧栏 / 导航 ----------
  'nav.overview': '概览',
  'nav.players': '玩家',
  'nav.tasks': '任务',
  'nav.data': '数据',
  'nav.logs': '日志',

  // ---------- 概览 ----------
  'overview.title': '概览',
  'overview.kpi.players': '死亡笔记玩家',
  'overview.kpi.matches': '比赛',
  'overview.kpi.parsed': '已解析入库',
  'overview.kpi.running': '进行中',
  'overview.kpi.idle': '当前空闲',
  'overview.recent.title': '最近任务',
  'overview.recent.empty': '还没有任务记录',
  'overview.levels.title': '档位分布',
  'overview.actions.title': '常用操作',
  'overview.action.newPlayer': '新建玩家',
  'overview.action.newPlayerHint': '输入昵称建档',
  'overview.action.sync': '同步本地数据',
  'overview.action.syncHint': 'game-data 灌库',
  'overview.action.logs': '查看日志',
  'overview.action.logsHint': 'task / api / sync',
  'overview.action.clearCache': '清理接口缓存',
  'overview.action.cacheBusy': '清理中…',
  'overview.action.cacheStat': '{entries}/{max} 条 · {mb}MB',

  // ---------- 任务 ----------
  'tasks.title': '任务',
  'tasks.sub': '用户主动触发的长任务（生成 / 同步 / 重跑分析）',
  'tasks.filter.type.all': '全部',
  'tasks.filter.type.pipeline': '管线',
  'tasks.filter.type.deathnote': '死亡笔记',
  'tasks.filter.type.sync': '同步',
  'tasks.filter.status.all': '全部',
  'tasks.filter.status.completed': '已完成',
  'tasks.filter.status.running': '进行中',
  'tasks.filter.status.failed': '失败',
  'tasks.column.task': '任务',
  'tasks.column.progress': '进度',
  'tasks.column.startedAt': '开始',
  'tasks.column.duration': '耗时',
  'tasks.column.result': '结果',
  'tasks.column.status': '状态 / 子任务',
  'tasks.pauseAll': '全部暂停',
  'tasks.pausedAll': '已全部暂停',
  'tasks.showArchived': '显示归档',
  'tasks.count': '共 {n} 条',
  'tasks.cancel.title': '取消「{name}」？',
  'tasks.cancel.message': '取消后不可恢复，已完成的部分保留。',
  'tasks.cancel.ok': '已取消，执行侧会在下一个检查点停止',
  'tasks.empty': '还没有任务',
  'tasks.duration.seconds': '{n} 秒',
  'tasks.duration.minutes': '{n} 分',
  'tasks.result.processed': '处理 {n} 场',

  // ---------- 档位解释（名字在后端术语表，解释是界面文案） ----------
  'level.alarm.hint': '行为模式高度疑似长期跟踪：同场多、贴得久、反复同点',
  'level.watch.hint': '有较强的重复接触或反复击杀，需要留意',
  'level.prelim.hint': '只有一次同点证据，强度较弱，可能只是巧合',
  'level.normal.hint': '没有明显异常',

  // ---------- 活动条 ----------
  'activity.running': '{n} 个任务进行中',
  'activity.paused': '已暂停',
  'activity.idle': '空闲',
} as const

export type Dict = typeof zhCN
export type DictKey = keyof Dict
