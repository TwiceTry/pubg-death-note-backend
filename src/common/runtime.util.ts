/**
 * 运行时兼容工具：同时支持 Bun（生产运行时）与 Node（构建 / 测试 / 本地回退）。
 */
import { readFileSync } from 'node:fs';

type BunGlobal = {
  version?: string;
  gc?: (force?: boolean) => void;
};

function getBunGlobal(): BunGlobal | undefined {
  return (globalThis as { Bun?: BunGlobal }).Bun;
}

export function isBunRuntime(): boolean {
  return getBunGlobal() !== undefined;
}

export function getRuntimeVersion(): string {
  const bun = getBunGlobal();
  if (bun) return bun.version ?? 'unknown';
  return process.version;
}

export function getRuntimeLabel(): string {
  return `${isBunRuntime() ? 'Bun' : 'Node'} ${getRuntimeVersion()}`;
}

/**
 * 强制同步触发一次完整 GC。
 *
 * - Bun：直接调用 `Bun.gc(true)`，**不需要** `--expose-gc`；
 * - Node：调用 `global.gc()`，需要启动参数 `--expose-gc`。
 *
 * 返回本次是否真的触发了 GC，调用方据此打日志，避免「日志写 GC 后但实际空操作」。
 */
export function forceGc(): boolean {
  try {
    const bun = getBunGlobal();
    if (typeof bun?.gc === 'function') {
      bun.gc(true);
      return true;
    }
    const nodeGc = (globalThis as { gc?: () => void }).gc;
    if (typeof nodeGc === 'function') {
      nodeGc();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function isGcAvailable(): boolean {
  const bun = getBunGlobal();
  if (typeof bun?.gc === 'function') return true;
  return typeof (globalThis as { gc?: () => void }).gc === 'function';
}

export interface ProcStatusMemory {
  /** /proc/self/status 的 VmRSS（内核口径当前 RSS，MB） */
  rssMB: number | null;
  /** VmHWM（进程历史峰值 RSS，单调递增，MB） */
  hwmMB: number | null;
}

/**
 * Linux 内核口径的内存数字：`VmRSS`（当前）与 `VmHWM`（峰值）。
 *
 * Bun/JSC 下 `process.memoryUsage().rss` 会明显低估峰值（实测 API 看 558MB 时
 * 内核 VmHWM 已 636MB），排查峰值以这里（以及容器 cgroup.anonMB）为准。
 * `/proc/self/clear_refs` 重置 VmHWM 实测不可用，所以它只会单调递增——
 * 需要「本批新高」时由调用方记录上次值相减。
 * 非 Linux 或读取失败返回 null，不抛错。
 */
export function readProcStatusMemory(): ProcStatusMemory {
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const toMB = (key: string): number | null => {
      const m = status.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB$`, 'm'));
      return m ? Math.round((Number(m[1]) / 1024) * 10) / 10 : null;
    };
    return { rssMB: toMB('VmRSS'), hwmMB: toMB('VmHWM') };
  } catch {
    return { rssMB: null, hwmMB: null };
  }
}
