import type { MatchAnalyzer } from './analyzer.interface';

/**
 * 插件生命周期钩子审计（内存审计 F3 的「契约检查」）。
 *
 * ## 为什么需要
 *
 * `releaseResources()` / `memoryStats()` 都是可选钩子。对轻插件（只算点数字、
 * 没有跨场缓存）不实现完全合理；但对**重插件**（单场耗时高、持有跨场对象）
 * 漏实现是静默的：批量任务照跑，只是内存不回落、`/pubg/api/memory` 也看不到。
 *
 * 这里不强制所有插件实现，而是按 `costPerMatch` 找出「重插件」并要求它至少
 * 同时提供 `releaseResources` 与 `memoryStats`：
 *
 * ```
 * costPerMatch >= 0.2  →  必须有 releaseResources + memoryStats
 * ```
 *
 * 0.2 秒与 `PipelineService` 的「贵 stage」阈值一致（同一个成本假设）。
 */
export const HEAVY_PLUGIN_COST_PER_MATCH = 0.2;

export interface AnalyzerHookReport {
  name: string;
  /** 是否按 `costPerMatch` 判定为重插件 */
  heavy: boolean;
  hooks: {
    flushState: boolean;
    releaseResources: boolean;
    memoryStats: boolean;
  };
  /** 缺失的必要钩子名（仅重插件会非空） */
  missing: string[];
}

type HookAuditInput = Pick<
  MatchAnalyzer,
  | 'name'
  | 'costPerMatch'
  | 'flushState'
  | 'releaseResources'
  | 'memoryStats'
>;

/** 审计一组插件的生命周期钩子（纯函数，便于单测/启动日志） */
export function auditAnalyzerHooks(
  analyzers: HookAuditInput[],
): AnalyzerHookReport[] {
  return analyzers.map((a) => {
    const heavy = (a.costPerMatch ?? 0) >= HEAVY_PLUGIN_COST_PER_MATCH;
    const hooks = {
      flushState: typeof a.flushState === 'function',
      releaseResources: typeof a.releaseResources === 'function',
      memoryStats: typeof a.memoryStats === 'function',
    };
    const missing: string[] = [];
    if (heavy) {
      if (!hooks.releaseResources) missing.push('releaseResources');
      if (!hooks.memoryStats) missing.push('memoryStats');
    }
    return { name: a.name, heavy, hooks, missing };
  });
}

/** 找出重插件里缺钩子的那些（启动告警 / 测试断言用） */
export function heavyPluginsMissingHooks(
  analyzers: HookAuditInput[],
): AnalyzerHookReport[] {
  return auditAnalyzerHooks(analyzers).filter((r) => r.missing.length > 0);
}