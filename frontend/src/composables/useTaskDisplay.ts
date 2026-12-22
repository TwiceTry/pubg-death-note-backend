import { useTermsStore } from '@/stores/terms';
import { t } from '@/i18n';
import { formatTaskResult } from '@/api/task-result';
import { playerName } from '@/api/name-batch';
import type { Task } from '@/api/types';

/**
 * 任务名称 / 摘要 / 结果 / 详情 的统一展示层。
 *
 * 目标：全站（任务列表、活动条、进度提示、Toast、详情抽屉）用同一套规则：
 *   - `taskName`    = 任务类型中文名（术语表）+ 代表对象（插件 / 玩家 / 单场）
 *   - `taskSummary` = 参数代表信息（范围 · 插件/依赖 · 重跑方式；同步任务的接力信息）
 *   - `taskHint`    = 运行中队列分布 / 失败人话摘要 / 完成结果一句话
 *   - `taskDetail`  = 详情抽屉用：参数结构化行 + 结果键值行 + 原始 JSON
 */

export interface TaskDisplayRow {
  label: string
  value: string
}

export interface TaskDetailData {
  name: string
  summary: string
  hint: string
  params: TaskDisplayRow[]
  resultRows: TaskDisplayRow[]
  rawResult: string
  errorRaw: string
  errorFriendly: string
}

function friendlyError(raw?: string | null): string {
  const text = String(raw ?? '');
  if (!text.trim()) return '';
  if (/prisma/i.test(text)) {
    const db =
      text.match(
        /(?:The query parameter|no such (?:table|column)|SQLITE_[A-Z]+|database is locked|UNIQUE constraint|Unknown column)[^\n]*/i,
      ) || [];
    return db[0]
      ? `数据库错误：${db[0].slice(0, 90)}`
      : '数据库查询失败（完整信息见 title）';
  }
  const cleaned = text.replace(
    /(?:[A-Za-z]:)?[\\/](?:home|root|app|srv|var|usr|tmp|opt|Users)[\\/][^\s"'`:)]+/g,
    '…',
  );
  const flat = cleaned
    .split('\n')
    .filter((l) => !/^\s*at\s/.test(l))
    .join(' ');
  return flat.replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** 历史任务 result.message 里存的是英文旧文案：展示层兜底翻译 */
function localizeMessage(msg: string): string {
  const map: Array<[RegExp, string]> = [
    [/^Match (\S+) telemetry reparse completed$/i, '单场重解析完成'],
    [/^Match telemetry reparse completed$/i, '单场重解析完成'],
    [/^User telemetry reparse completed: (\S+)$/i, '该玩家遥测重解析完成：$1'],
    [/^User telemetry reparse completed$/i, '该玩家遥测重解析完成'],
    [/^All telemetry reparse completed: (\S+)$/i, '全部遥测重解析完成：$1'],
    [/^All telemetry reparse completed$/i, '全部遥测重解析完成'],
    [/^Local match sync completed: (\S+)$/i, '本地数据同步完成：$1'],
    [/^No local match files found$/i, '没有可同步的本地文件'],
    [
      /^Refresh latest matches completed\. Total: (\d+) matches?\.$/i,
      '刷新最新场次完成，共 $1 场',
    ],
    [
      /^Force generation completed\. Total: (\d+) matches?\.$/i,
      '刷新最新场次完成，共 $1 场',
    ],
    [/^Incremental update completed.*$/i, '增量更新完成'],
  ];
  for (const [re, rep] of map) {
    if (re.test(msg)) return msg.replace(re, rep).slice(0, 60);
  }
  return msg.slice(0, 60);
}

/** 结果字段 → i18n 标签 key（没登记的字段原样显示 key） */
const RESULT_FIELD_LABEL: Record<string, string> = {
  total: 'tasks.detail.field.total',
  processed: 'tasks.detail.field.processed',
  skipped: 'tasks.detail.field.skipped',
  failed: 'tasks.detail.field.failed',
  totalMatches: 'tasks.detail.field.totalMatches',
  processedMatches: 'tasks.detail.field.processedMatches',
  skippedMatches: 'tasks.detail.field.skippedMatches',
  failedMatches: 'tasks.detail.field.failedMatches',
  newMatches: 'tasks.detail.field.newMatches',
  updatedMatches: 'tasks.detail.field.updatedMatches',
  newUserMatches: 'tasks.detail.field.newUserMatches',
  promoted: 'tasks.detail.field.promoted',
  pendingKillEvents: 'tasks.detail.field.pendingKillEvents',
  awaitingParse: 'tasks.detail.field.awaitingParse',
  relayTaskId: 'tasks.detail.field.relayTaskId',
  relayStages: 'tasks.detail.field.relayStages',
  relayRebuild: 'tasks.detail.field.relayRebuild',
  relayError: 'tasks.detail.field.relayError',
  stages: 'tasks.detail.field.stages',
  scope: 'tasks.detail.field.scope',
  plugin: 'tasks.detail.field.plugin',
  rebuild: 'tasks.detail.field.rebuild',
};

const RESULT_SKIP_KEYS = new Set([
  'success',
  'message',
  'code',
  'params',
  'error',
]);

export function useTaskDisplay() {
  const terms = useTermsStore();

  const stageLabel = (name?: string | null): string => {
    if (!name) return '—';
    const label = terms.stageLabel(name);
    return label && label !== '-' ? label : name;
  };

  const rebuildLabel = (value?: string | null): string => {
    if (value === 'analysis') return t('data.mode.analysis');
    if (value === 'all') return t('data.mode.all');
    return t('data.mode.incr');
  };

  const scopeText = (p: Record<string, any>): string => {
    if (p.scope === 'all') return t('tasks.params.all');
    if (p.scope === 'match') {
      const ids: string[] = Array.isArray(p.matchIds)
        ? p.matchIds.filter(Boolean)
        : [];
      if (!ids.length) return t('tasks.params.singleShort');
      const head = t('tasks.params.single', { id: ids[0].slice(0, 8) });
      return ids.length > 1
        ? `${head} ${t('tasks.params.moreMatches', { n: ids.length - 1 })}`
        : head;
    }
    if (p.scope === 'user') {
      const name =
        p.nickname ||
        (p.targetId ? '#' + p.targetId : '') ||
        (p.userId ? playerName(p.userId) : '');
      return t('tasks.params.player', { name: name || '—' });
    }
    return '';
  };

  /** 任务主名称：类型 + 代表对象（插件重跑 / 玩家 / 单场） */
  function taskName(task: Task): string {
    const base = terms.taskLabel(task.type);
    const p =
      task.params && typeof task.params === 'object'
        ? (task.params as Record<string, any>)
        : null;
    let suffix = '';
    if (task.type === 'pipeline_analyze' && p?.plugin) {
      suffix = stageLabel(p.plugin);
    } else if (task.userId) {
      suffix = playerName(task.userId);
    } else if (task.type === 'pipeline_analyze' && p?.scope === 'user') {
      suffix = p.nickname || (p.targetId ? '#' + p.targetId : '');
    } else if (task.type === 'pipeline_analyze' && p?.scope === 'match') {
      const id = Array.isArray(p.matchIds) ? p.matchIds[0] : '';
      suffix = id
        ? t('tasks.name.singleMatch', { id: String(id).slice(0, 8) })
        : '';
    }
    return suffix
      ? t('tasks.name.withSuffix', { name: base, suffix })
      : base;
  }

  /** 任务参数的一句话代表信息（列表里跟在名称后面） */
  function taskSummary(task: Task): string {
    const p =
      task.params && typeof task.params === 'object'
        ? (task.params as Record<string, any>)
        : null;
    const r =
      task.result && typeof task.result === 'object'
        ? (task.result as Record<string, any>)
        : null;

    if (!p) {
      if (task.type === 'sync_local_matches') {
        if (task.status === 'running' || task.status === 'pending') {
          return t('tasks.summary.syncing');
        }
        const stages: string[] = Array.isArray(r?.relayStages)
          ? r!.relayStages
          : [];
        if (stages.length) {
          return t('tasks.summary.relayStages', {
            stages: stages.map(stageLabel).join(' + '),
          });
        }
        if (r?.relayTaskId) return t('tasks.summary.relayDefault');
      }
      if (
        task.type === 'daily_incremental_batch' &&
        (task.childCount ?? 0) > 0
      ) {
        return t('tasks.summary.children', { n: task.childCount ?? 0 });
      }
      return '';
    }

    if (task.type !== 'pipeline_analyze' && !p.scope) return '';
    const parts: string[] = [];
    if (p.scope) parts.push(scopeText(p));

    const effective: string[] = Array.isArray(p.effectiveStages)
      ? p.effectiveStages
      : Array.isArray(p.stages)
        ? p.stages
        : [];
    if (p.plugin) {
      const plugin = stageLabel(p.plugin);
      const deps = effective.filter((s) => s !== p.plugin).map(stageLabel);
      parts.push(
        deps.length
          ? t('tasks.params.pluginWithDeps', {
              plugin,
              deps: deps.join(' / '),
            })
          : plugin,
      );
    } else if (effective.length) {
      parts.push(effective.map(stageLabel).join(' + '));
    } else if (Array.isArray(p.skip) && p.skip.length) {
      parts.push(
        t('tasks.params.except', {
          stages: p.skip.map(stageLabel).join(' + '),
        }),
      );
    }
    if (p.rebuild === 'analysis') parts.push(t('tasks.params.rebuildAnalysis'));
    else if (p.rebuild === 'all') parts.push(t('tasks.params.rebuildAll'));
    return parts.join(' · ');
  }

  /** 结果/进度一句话（列表 hint 列、Toast 共用） */
  function taskHint(task: Task): string {
    const q = task.queue;
    if (
      q &&
      q.total > 0 &&
      (task.status === 'running' || task.status === 'pending')
    ) {
      const settled = q.done + q.failed + q.skipped;
      const parts = [
        t('tasks.queue.settled', { settled, total: q.total }),
      ];
      if (q.failed) parts.push(t('tasks.queue.failed', { n: q.failed }));
      if (q.pending) parts.push(t('tasks.queue.pending', { n: q.pending }));
      return parts.join(' · ');
    }
    if (task.status === 'failed') {
      const r0 = task.result as Record<string, any> | null;
      const msg =
        task.error ||
        (r0 && typeof r0 === 'object' ? r0.error || r0.message : '');
      return friendlyError(msg);
    }
    const r = task.result;
    if (!r || typeof r !== 'object') return '';
    const composed = formatTaskResult(r as any, { max: 0 });
    if (composed) return localizeMessage(composed);
    return '';
  }

  /** 详情抽屉：参数结构化行 */
  function taskParamRows(task: Task): TaskDisplayRow[] {
    const rows: TaskDisplayRow[] = [];
    const p =
      task.params && typeof task.params === 'object'
        ? (task.params as Record<string, any>)
        : null;
    if (task.userId) {
      rows.push({
        label: t('tasks.detail.field.player'),
        value: playerName(task.userId),
      });
    }
    if (!p) return rows;
    if (p.scope) {
      rows.push({ label: t('tasks.detail.field.scope'), value: scopeText(p) });
    }
    if (p.plugin) {
      rows.push({
        label: t('tasks.detail.field.plugin'),
        value: stageLabel(p.plugin),
      });
    }
    const effective: string[] = Array.isArray(p.effectiveStages)
      ? p.effectiveStages
      : Array.isArray(p.stages)
        ? p.stages
        : [];
    if (effective.length) {
      rows.push({
        label: t('tasks.detail.field.effectiveStages'),
        value: effective.map(stageLabel).join(' + '),
      });
    }
    if (Array.isArray(p.stages) && p.stages.length) {
      const requested = p.stages.map(stageLabel).join(' + ');
      const resolved = effective.map(stageLabel).join(' + ');
      if (requested !== resolved) {
        rows.push({
          label: t('tasks.detail.field.requestedStages'),
          value: requested,
        });
      }
    }
    if (Array.isArray(p.skip) && p.skip.length) {
      rows.push({
        label: t('tasks.detail.field.skip'),
        value: p.skip.map(stageLabel).join(' + '),
      });
    }
    if (p.rebuild) {
      rows.push({
        label: t('tasks.detail.field.rebuild'),
        value: rebuildLabel(p.rebuild),
      });
    }
    if (Array.isArray(p.matchIds) && p.matchIds.length) {
      rows.push({
        label: t('tasks.detail.field.matchIds'),
        value: p.matchIds.join(', '),
      });
    }
    if (p.targetId != null) {
      rows.push({
        label: t('tasks.detail.field.targetId'),
        value: String(p.targetId),
      });
    }
    if (p.nickname && !task.userId) {
      rows.push({
        label: t('tasks.detail.field.nickname'),
        value: String(p.nickname),
      });
    }
    return rows;
  }

  /** 详情抽屉：结果结构化行（把 result.params 与顶层字段摊开） */
  function taskResultRows(task: Task): TaskDisplayRow[] {
    const r =
      task.result && typeof task.result === 'object'
        ? (task.result as Record<string, any>)
        : null;
    if (!r) return [];
    const source: Record<string, any> = {
      ...(r.params && typeof r.params === 'object' ? r.params : {}),
      ...Object.fromEntries(
        Object.entries(r).filter(([k]) => !RESULT_SKIP_KEYS.has(k)),
      ),
    };
    const rows: TaskDisplayRow[] = [];
    for (const [key, raw] of Object.entries(source)) {
      if (raw === null || raw === undefined || raw === '') continue;
      let value: string;
      if (Array.isArray(raw)) {
        if (key === 'stages' || key === 'relayStages') {
          value = raw.map(stageLabel).join(' + ');
        } else if (key === 'relayRebuild') {
          value = rebuildLabel(String(raw));
        } else {
          value = raw.map((x) => String(x)).join(', ');
        }
      } else if (typeof raw === 'boolean') {
        value = raw ? '✓' : '—';
      } else if (key === 'relayRebuild' || key === 'rebuild') {
        value = rebuildLabel(String(raw));
      } else if (key === 'stages') {
        value = stageLabel(String(raw));
      } else if (typeof raw === 'object') {
        value = JSON.stringify(raw);
      } else {
        value = String(raw);
      }
      const labelKey = RESULT_FIELD_LABEL[key];
      rows.push({
        label: labelKey ? t(labelKey) : key,
        value,
      });
    }
    return rows;
  }

  function taskDetail(task: Task): TaskDetailData {
    const name = taskName(task);
    const summary = taskSummary(task);
    const hint = taskHint(task);
    const r = (task.result ?? null) as Record<string, any> | null;
    let rawResult = '';
    if (r && typeof r === 'object') {
      const withoutMessage = { ...r };
      delete withoutMessage.message;
      rawResult = JSON.stringify(withoutMessage, null, 2);
    }
    const errorRaw = task.error ? String(task.error) : '';
    return {
      name,
      summary,
      hint,
      params: taskParamRows(task),
      resultRows: taskResultRows(task),
      rawResult,
      errorRaw,
      errorFriendly: friendlyError(errorRaw),
    };
  }

  return {
    taskName,
    taskSummary,
    taskHint,
    taskParamRows,
    taskResultRows,
    taskDetail,
    friendlyError,
  };
}
