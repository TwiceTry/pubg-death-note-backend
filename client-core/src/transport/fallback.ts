import { TransportError } from '../errors';
import { isTransportFailure, type ApiRequest, type ApiResponse, type Transport } from './types';

/**
 * 双通路自动降级。
 *
 * ## 场景
 *
 * 「有时不能访问后端，需要访问云函数」——这句话的实际含义是：
 * **同一个客户端里，两条通路都得能走，而且要在运行时决定走哪条。**
 *
 * - 后端域名突然挂了 / 服务器切了 IP / 用户在墙外 → HTTP 不通
 * - 小程序里域名没进白名单 → 只有云函数通
 *
 * 手工切太晚：用户看到的是白屏。所以这里做「先试 A，失败立刻换 B」，
 * 并带一个**熔断**：连续失败 N 次后，在冷却期内直接走 B，不再让每个请求
 * 都白等一次超时（那样每次请求都要 +20s）。
 *
 * ## 什么时候**不**降级
 *
 * 只有「请求没到达后端」的失败才降级，见 `isTransportFailure`：
 * 断网 / 超时 / 5xx。业务错误（404 玩家不存在、409 任务在跑）说明后端
 * 已经答复了，换通路拿到的是同一句话，重试只是把延迟翻倍。
 */

export interface FallbackEvent {
  type: 'fallback' | 'recover';
  from: string;
  to: string;
  reason: string;
  at: number;
}

export interface FallbackTransportOptions {
  /** 连续失败几次判定主通路不可用。默认 1（第一次失败就切，用户少等一次） */
  failureThreshold?: number;
  /** 熔断后多久再试主通路（毫秒）。默认 60s */
  cooldownMs?: number;
  onEvent?: (event: FallbackEvent) => void;
  now?: () => number;
}

export interface FallbackTransport extends Transport {
  /** 当前状态，调试面板 / 日志用 */
  state(): {
    active: Transport['kind'];
    tripped: boolean;
    trippedUntil: number;
    failures: number;
  };
}

export function createFallbackTransport(
  primary: Transport,
  backup: Transport,
  opts: FallbackTransportOptions = {},
): FallbackTransport {
  const threshold = opts.failureThreshold ?? 1;
  const cooldownMs = opts.cooldownMs ?? 60_000;
  const now = opts.now ?? (() => Date.now());

  let failures = 0;
  let trippedUntil = 0;

  const tripped = () => failures >= threshold && now() < trippedUntil;

  function markFailure(reason: string) {
    failures += 1;
    if (failures >= threshold) {
      trippedUntil = now() + cooldownMs;
      opts.onEvent?.({
        type: 'fallback',
        from: primary.label,
        to: backup.label,
        reason,
        at: now(),
      });
    }
  }

  function markSuccess() {
    if (failures > 0) {
      failures = 0;
      trippedUntil = 0;
      opts.onEvent?.({
        type: 'recover',
        from: backup.label,
        to: primary.label,
        reason: '主通路恢复',
        at: now(),
      });
    }
  }

  async function trySend(t: Transport, request: ApiRequest): Promise<ApiResponse> {
    const res = await t.send(request);
    if (isTransportFailure(res)) {
      throw new TransportError('NETWORK', `${t.label} 返回 ${res.status}`, res);
    }
    return res;
  }

  return {
    kind: primary.kind,
    label: `${primary.label} ⇄ ${backup.label}`,
    state() {
      return {
        active: tripped() ? backup.kind : primary.kind,
        tripped: tripped(),
        trippedUntil,
        failures,
      };
    },
    async send(request: ApiRequest): Promise<ApiResponse> {
      // 冷却期内：直接走备通路，不再让主通路白等一次
      if (tripped()) {
        try {
          const res = await backup.send(request);
          if (isTransportFailure(res)) {
            throw new TransportError('NETWORK', `${backup.label} 返回 ${res.status}`, res);
          }
          return res;
        } catch (e) {
          // 备通路也挂了 —— 把主通路的错误抛给调用方（更有诊断价值）
          failures = 0;
          trippedUntil = 0;
          throw e;
        }
      }

      try {
        const res = await trySend(primary, request);
        markSuccess();
        return res;
      } catch (primaryError) {
        markFailure(String((primaryError as Error)?.message || primaryError));
        try {
          return await trySend(backup, request);
        } catch {
          // 两条都失败：抛主通路错误（用户看到「后端不可用」比「云函数不可用」更准确）
          throw primaryError;
        }
      }
    },
  };
}
