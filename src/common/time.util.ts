import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { currentRequestTimezone } from './request-context';

/**
 * 时间口径工具。
 *
 * ## 两个必须分清的概念
 *
 * | 概念 | 例子 | 存储 | 传输 | 展示 |
 * |---|---|---|---|---|
 * | **时刻** instant | `playedAt` / `lastSeenAt` / 日志时间 | UTC 毫秒整数 | ISO 8601（带 Z） | 前端按浏览器时区 |
 * | **业务日期** civil date | 「11-19 这天」「比赛目录名」「死亡笔记分组」 | —— 由本工具算 | `YYYY-MM-DD` 字符串 | 原样显示，不转换 |
 *
 * 时刻是绝对的，谁看都应该指向同一个瞬间；业务日期是**后端定义的口径**，
 * 必须由后端统一决定，前端不能自己按浏览器时区重算 —— 否则「11-19 有 33 场」
 * 到了 UTC 浏览器上会变成另一批场次。
 *
 * ## 为什么不用 `getHours()` / `toLocaleDateString()` 的默认时区
 *
 * 那些方法依赖**进程时区**，而 Node 只在启动时读一次 `TZ`。本项目通过
 * dotenv 在运行时加载 `.env`，此时进程时区**已经定格成 UTC**（实测
 * `/proc/PID/environ` 里没有 TZ，`new Date().getTimezoneOffset()` 是 0）。
 *
 * 所以这里全部走 `Intl.DateTimeFormat({ timeZone })`，显式指定时区，
 * 与进程时区无关。
 */
@Injectable()
export class TimeUtil {
  private readonly tz: string;

  constructor(@Optional() config?: ConfigService) {
    this.tz = config?.get<string>('TZ') ?? process.env.TZ ?? 'Asia/Shanghai';
  }

  /**
   * formatter 缓存。
   *
   * `new Intl.DateTimeFormat(...)` 一次约几十微秒——单看不多，但 `dayKey`
   * 在按天分组时要按「行数」调用（一次重建 3600 场就是几万次）。按
   * `用途|时区` 缓存后只剩 Map 查找。
   *
   * key 里的「用途」不能省：dayKey 和 clockKey 的 options 不同，共用一个
   * formatter 会输出错格式。
   */
  private readonly fmtCache = new Map<string, Intl.DateTimeFormat>();

  private formatter(
    kind: 'day' | 'clock' | 'offset',
    tz: string,
  ): Intl.DateTimeFormat {
    const key = `${kind}|${tz}`;
    let f = this.fmtCache.get(key);
    if (!f) {
      const base =
        kind === 'day'
          ? { year: 'numeric', month: '2-digit', day: '2-digit' }
          : kind === 'clock'
            ? {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false,
              }
            : {
                hourCycle: 'h23',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              };
      f = new Intl.DateTimeFormat(kind === 'offset' ? 'en-US' : 'sv-SE', {
        timeZone: tz,
        ...(base as Intl.DateTimeFormatOptions),
      });
      // 缓存上限：正常不会有几十个时区，超了直接清空（比 LRU 简单且够用）
      if (this.fmtCache.size > 64) this.fmtCache.clear();
      this.fmtCache.set(key, f);
    }
    return f;
  }

  /**
   * 当前生效的时区。
   *
   * 优先级：**请求声明（X-Timezone）** > 服务端 `TZ` 配置。
   *
   * 请求级优先是为了让「标题与内容一致」：前端按浏览器时区渲染时刻，
   * 后端就必须按同一个时区分「哪一天」，否则跨天边界上会出现
   * 「11 月 19 日的分组里显示 11 月 18 日 16:34」（实测 35.6% 的比赛受影响）。
   */
  private currentTz(): string {
    return currentRequestTimezone() ?? this.tz;
  }

  /** 当前生效的时区名（IANA）。请求级优先，没有请求上下文时是配置值 */
  get timezone(): string {
    return this.currentTz();
  }

  /**
   * 某时刻在该时区下的日期键（`YYYY-MM-DD`）。
   *
   * 用 `sv-SE` 是因为它的日期格式天然就是 `YYYY-MM-DD`，不用自己拼。
   */
  dayKey(d: Date): string {
    return this.formatter('day', this.currentTz()).format(d);
  }

  /**
   * 某时刻的 **UTC 日期**（`YYYY-MM-DD`），与 `TZ` 配置**无关**。
   *
   * 专供「归档布局」这类**物理事实**使用 —— 目前只有比赛/遥测的磁盘目录名。
   *
   * 为什么不复用 `dayKey`：
   *   `dayKey` 是「业务日期」，跟着 `TZ` 配置走，改了 TZ 结果会变。
   *   而目录名一旦落盘就是既成事实，跟着配置漂移会让新旧目录对不上，
   *   也会让「忘了当初是什么口径」变成真问题。
   *   UTC 是唯一不需要记忆的口径。
   */
  utcDayKey(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  /** 某时刻在该时区下的时刻键（`HH:mm:ss`，用于日志/调试） */
  clockKey(d: Date): string {
    return this.formatter('clock', this.currentTz()).format(d);
  }

  /**
   * 把「该时区的某一天」换算成 UTC 毫秒区间 `[当天 00:00, 次日 00:00)`。
   *
   * 用于 SQL/Prisma 的 `playedAt >= gte AND playedAt < lt` —— 列上不做函数
   * 包裹，索引能用上；半开区间也避免「23:59:59.999」这种边界歧义。
   */
  dayRange(dateStr: string): { gte: Date; lt: Date } {
    const gte = this.zonedDayStart(dateStr);
    const lt = new Date(gte.getTime() + 24 * 60 * 60 * 1000);
    return { gte, lt };
  }

  /**
   * 某一天的**闭区间** `[start, end]`，`end` 是当天最后一毫秒（`23:59:59.999`）。
   *
   * 专供「下游用的是 `gte` + `lte`」的查询（`findByUserIdAndDateRange`、
   * `KillEvent.timestamp` 过滤等）。`dayRange` 给的是半开区间 `[gte, lt)`，
   * 这里把 `lt` 退 1ms，语义等价。
   *
   * **为什么必须用它而不是手写 `new Date(date + 'T00:00:00.000Z')`**：
   * 那是「按 UTC 切天」。而分组名（`dayKey`）是按请求时区算的 ——
   * `2026-11-17T17:59:10Z` 在上海时区属于 11-18，用 UTC 边界查 11-18 会查不到，
   * 查 11-17 反而查得到。实测就是「分组标 11-18，比赛出现在 11-17 组」。
   */
  dayBounds(dateStr: string): { start: Date; end: Date } {
    const r = this.dayRange(dateStr);
    return { start: r.gte, end: new Date(r.lt.getTime() - 1) };
  }

  /** API 输出用：统一 ISO 8601（UTC，带 Z）。前端自己决定怎么展示 */
  toIso(d: Date | null | undefined): string | null {
    if (d === null || d === undefined) return null;
    return d.toISOString();
  }

  /**
   * 该时区「某天 00:00」对应的 UTC 时刻。
   *
   * 算法：先假设是 UTC 零点，算出它在该时区里的偏移，再回推。
   * 迭代两次是为了处理「偏移量本身依赖时刻」的情况（跨 DST 切换时
   * 第一次算出的偏移可能属于另一个季节）。Asia/Shanghai 没有 DST，
   * 一次就收敛，但保留两次让它对其它时区也成立。
   */
  private zonedDayStart(dateStr: string): Date {
    const tz = this.currentTz();
    const naive = Date.parse(`${dateStr}T00:00:00.000Z`);
    let guess = new Date(naive);
    for (let i = 0; i < 2; i++) {
      const offset = this.tzOffsetMs(guess, tz);
      const next = new Date(naive - offset);
      if (next.getTime() === guess.getTime()) break;
      guess = next;
    }
    return guess;
  }

  /** 某时刻下，该时区相对 UTC 的偏移（毫秒）。东八区返回 +28800000 */
  private tzOffsetMs(d: Date, tz: string): number {
    const parts = this.formatter('offset', tz).formatToParts(d);

    const g = (type: string): number => {
      const v = parts.find((p) => p.type === type)?.value;
      return v === undefined ? NaN : Number(v);
    };

    // 把「该时区看到的年月日时分秒」当成 UTC 再算差值 —— 差的就是偏移
    const asIfUtc = Date.UTC(
      g('year'),
      g('month') - 1,
      g('day'),
      g('hour'),
      g('minute'),
      g('second'),
    );
    // 抹掉毫秒，避免把 d 的毫秒差算进偏移
    const base = Math.floor(d.getTime() / 1000) * 1000;
    return asIfUtc - base;
  }
}
