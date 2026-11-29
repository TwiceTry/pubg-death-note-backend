/**
 * 错误模型 —— web 端与小程序端共用。
 *
 * 沿用 web 端已有的 `{ success:false, code, message, detail }` 约定：
 * UI 能判断「该做什么」，而不是只能把后端那句话原样弹出来。
 */

export class ApiError extends Error {
  readonly status: number;
  /** 后端业务码；没有则按 HTTP 状态给一个兜底码 */
  readonly code: string;
  readonly detail: Record<string, any> | null;

  constructor(
    message: string,
    opts: { status?: number; code?: string; detail?: Record<string, any> | null } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status ?? 0;
    this.code = opts.code ?? 'UNKNOWN';
    this.detail = opts.detail ?? null;
  }
}

/** 网络层错误：请求根本没拿到响应（断网 / 超时 / 域名不通） */
export class TransportError extends Error {
  readonly code: 'NETWORK' | 'TIMEOUT' | 'CANCELED' | 'UNKNOWN';
  readonly cause?: unknown;

  constructor(code: TransportError['code'], message: string, cause?: unknown) {
    super(message);
    this.name = 'TransportError';
    this.code = code;
    this.cause = cause;
  }
}

/** 把任意异常收敛成一句话（toast / 行内提示都用它） */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof TransportError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}

/** 是否是「请求没到达后端」类的错误（决定要不要切云函数） */
export function isTransportError(e: unknown): e is TransportError {
  return e instanceof TransportError;
}
