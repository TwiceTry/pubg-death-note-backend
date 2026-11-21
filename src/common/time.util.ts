import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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
    this.tz =
      config?.get<string>('TZ') ?? process.env.TZ ?? 'Asia/Shanghai';
  }

  /** 当前使用的时区名（IANA） */
  get timezone(): string {
    return this.tz;
  }

  /**
   * 某时刻在该时区下的日期键（`YYYY-MM-DD`）。
   *
   * 用 `sv-SE` 是因为它的日期格式天然就是 `YYYY-MM-DD`，不用自己拼。
   */
  dayKey(d: Date): string {
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: this.tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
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
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: this.tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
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
    const naive = Date.parse(`${dateStr}T00:00:00.000Z`);
    let guess = new Date(naive);
    for (let i = 0; i < 2; i++) {
      const offset = this.tzOffsetMs(guess);
      const next = new Date(naive - offset);
      if (next.getTime() === guess.getTime()) break;
      guess = next;
    }
    return guess;
  }

  /** 某时刻下，该时区相对 UTC 的偏移（毫秒）。东八区返回 +28800000 */
  private tzOffsetMs(d: Date): number {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: this.tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(d);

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
