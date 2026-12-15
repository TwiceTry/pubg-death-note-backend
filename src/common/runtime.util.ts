/**
 * 运行时兼容工具：同时支持 Bun（生产运行时）与 Node（构建 / 测试 / 本地回退）。
 */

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
