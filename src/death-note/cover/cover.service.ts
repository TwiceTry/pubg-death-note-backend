// src/death-note/cover/cover.service.ts
import { Injectable, Logger } from '@nestjs/common';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  unlinkSync,
} from 'fs';
import { createHash } from 'crypto';
import { join } from 'path';
import { UserService } from '../../user/user.service';
import { TimeUtil } from '../../common/time.util';
import { PrismaService } from '../../prisma/prisma.service';
import { KillEventService } from '../../match/kill-event.service';
import { UserMatchService } from '../../match/user-match.service';

/**
 * 小程序分享卡片封面。
 *
 * ## 为什么在服务端画
 *
 * 小程序的分享卡片要一张**网络图片**（`onShareAppMessage.imageUrl`）。
 * 端上画（canvas → canvasToTempFilePath）也能用，但：
 *
 * 1. 抖音/微信的 canvas 2d API 有差异，而 share 回调是**同步**的 ——
 *    必须在数据到达前就把图准备好，端上要多一套「预渲染 + 临时文件」状态机；
 * 2. 端上画的图没法复用（H5 的 og:image、以后的小程序码也要同一张图）。
 *
 * 服务端画只有一处实现，缓存一次全端可用。
 *
 * ## 数据口径
 *
 * 「目标玩家最新一天」：取这个玩家最近的对局，按**业务时区**（`TimeUtil.dayKey`）
 * 切天，只统计最新那一天的场次 / 击杀 / 死亡 / 吃鸡 / K/D。
 * 与客户端死亡笔记页打开时看到的第一屏是同一口径。
 *
 * ## 字体
 *
 * 只使用拉丁字体（`assets/fonts` 里随仓库提交的 TTF）：
 * canvas 服务端渲染要真字体文件，而 CJK 字体动辄十几 MB。
 * PUBG 昵称本身是拉丁字符，卡片文案用英文（MATCHES / KILLS / DEATHS / K/D）
 * —— 视觉上也更像"战绩卡"。
 */
@Injectable()
export class DeathNoteCoverService {
  private readonly logger = new Logger(DeathNoteCoverService.name);
  private fontsReady = false;

  /** 生成结果缓存：同一玩家同一天只画一次（TTL 10 分钟） */
  private readonly cache = new Map<
    string,
    { buf: Buffer; at: number; etag: string; file: string }
  >();
  private readonly TTL_MS = 10 * 60 * 1000;

  /**
   * 落盘目录：`public/covers/`。
   *
   * 为什么要落盘（而不是只放内存）：
   * - 进程重启不用重画；
   * - 文件在静态目录里，**反代/CDN 可以直接吃**，分享高峰根本不进 Node；
   * - 文件名带「昵称哈希 + 日期」，一天只产生一个版本，天然幂等。
   */
  private readonly dir = join(process.cwd(), 'public', 'covers');

  constructor(
    private readonly prisma: PrismaService,
    private readonly userService: UserService,
    private readonly killEventService: KillEventService,
    private readonly userMatchService: UserMatchService,
    private readonly time: TimeUtil,
  ) {}

  /** 注册字体（只做一次）。找不到字体文件时返回 false，调用方降级成纯色卡 */
  private ensureFonts(): boolean {
    if (this.fontsReady) return true;
    const dir = join(process.cwd(), 'assets', 'fonts');
    const faces: Array<[string, string]> = [
      ['Black Ops One', 'BlackOpsOne-Regular.ttf'],
      ['Roboto Condensed', 'RobotoCondensed-Regular.ttf'],
      ['Roboto Condensed Bold', 'RobotoCondensed-Bold.ttf'],
    ];
    let ok = 0;
    for (const [family, file] of faces) {
      const p = join(dir, file);
      if (!existsSync(p)) {
        this.logger.warn(`字体缺失：${p}（封面会退化成系统字体）`);
        continue;
      }
      try {
        GlobalFonts.registerFromPath(p, family);
        ok += 1;
      } catch (e) {
        this.logger.warn(`字体注册失败 ${family}: ${String(e)}`);
      }
    }
    this.fontsReady = ok > 0;
    return this.fontsReady;
  }

  /**
   * 某个玩家「最新一天」的战绩摘要。
   *
   * 全部复用现成的按天服务，不在封面里重写时区切天逻辑：
   * - 日期：`killEventService.getMatchDates`（已按业务时区降序）
   * - 击杀 / 死亡 / 涉及的场次：`getKillEventsByDate(day)` 一次拿全，按方向数
   * - 场次总数：`userMatchService.getDailyMatchCounts`
   * - 吃鸡：这些场次里 `won = true` 的条数（可能不止一场）
   */
  private async latestDayStats(nickname: string) {
    const user = await this.userService.getUserByNickname(nickname, {
      localOnly: true,
    });
    if (!user) return null;

    const dates = await this.killEventService.getMatchDates(user.id);
    const day = dates[0];
    if (!day) return null;

    const [dailyCounts, events] = await Promise.all([
      this.userMatchService.getDailyMatchCounts(user.id),
      this.killEventService.getKillEventsByDate(user.id, day),
    ]);

    const kills = events.filter((e: any) => e.killerId === user.id).length;
    const deaths = events.filter((e: any) => e.victimId === user.id).length;
    const matchIds = [...new Set(events.map((e: any) => e.matchId).filter(Boolean))];

    const wins = matchIds.length
      ? await this.prisma.client.userMatch.count({
          where: { userId: user.id, won: true, matchId: { in: matchIds } },
        })
      : 0;

    return {
      nickname: user.name,
      day,
      matches: dailyCounts[day] || matchIds.length,
      kills,
      deaths,
      wins,
      kd: deaths > 0 ? kills / deaths : kills,
    };
  }

  /** 取（或生成）封面 JPEG。返回 null 表示这个玩家没有数据 */
  async getCover(
    nickname: string,
  ): Promise<{ buf: Buffer; etag: string; file: string } | null> {
    const stats = await this.latestDayStats(nickname).catch((e) => {
      this.logger.warn(`取封面数据失败 ${nickname}: ${String(e)}`);
      return null;
    });
    if (!stats) return null;

    const key = [
      stats.nickname,
      stats.day,
      stats.matches,
      stats.kills,
      stats.deaths,
      stats.wins,
    ].join('|');

    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.TTL_MS) {
      return { buf: hit.buf, etag: hit.etag, file: hit.file };
    }

    // 磁盘上已经有这一天的图就直接用（文件名确定：昵称哈希 + 日期）
    const file = join(this.dir, `${this.slug(stats.nickname)}-${stats.day}.jpg`);
    if (existsSync(file)) {
      const buf = readFileSync(file);
      const etag = `"${this.slug(stats.nickname)}-${stats.day}"`;
      this.cache.set(key, { buf, at: Date.now(), etag, file });
      return { buf, etag, file };
    }

    const buf = this.render(stats);
    const etag = `"${this.slug(stats.nickname)}-${stats.day}"`;
    this.persist(file, buf);
    this.cache.set(key, { buf, at: Date.now(), etag, file });
    // 简单上限，避免常驻内存随玩家数增长
    if (this.cache.size > 200) {
      const oldest = [...this.cache.entries()].sort(
        (a, b) => a[1].at - b[1].at,
      )[0];
      if (oldest) this.cache.delete(oldest[0]);
    }
    return { buf, etag, file };
  }

  /** 文件名用昵称的短哈希：避免昵称里的特殊字符进路径 */
  private slug(nickname: string): string {
    return createHash('sha1').update(nickname).digest('hex').slice(0, 10);
  }

  /** 写盘 + 顺手清理旧文件（只留最近 3 天，避免无限增长） */
  private persist(file: string, buf: Buffer): void {
    try {
      if (!existsSync(this.dir)) mkdirSync(this.dir, { recursive: true });
      writeFileSync(file, buf);
      const files = readdirSync(this.dir).filter((f) => f.endsWith('.jpg'));
      if (files.length > 500) {
        const sorted = files
          .map((f) => ({ f, t: statSync(join(this.dir, f)).mtimeMs }))
          .sort((a, b) => a.t - b.t);
        for (const old of sorted.slice(0, files.length - 300)) {
          try {
            unlinkSync(join(this.dir, old.f));
          } catch {
            /* 删不掉就算了 */
          }
        }
      }
    } catch (e) {
      this.logger.warn(`封面写盘失败：${String(e)}`);
    }
  }

  /**
   * 画封面（750×600 = 5:4，微信/抖音卡片都按这个比例裁）。
   *
   * 布局：
   *
   * ```
   * PUBG DEATH NOTE                        2026.11.29
   * ────────────────────────────────────────────────
   * andySOSOS
   * LATEST DAY
   *
   *   60         28         63        0.95
   *  MATCHES    KILLS     DEATHS       K/D
   * ────────────────────────────────────────────────
   * ▪ WINNER ×4                            OPEN FULL LOG ›
   * ```
   */
  private render(s: {
    nickname: string;
    day: string;
    matches: number;
    kills: number;
    deaths: number;
    wins: number;
    kd: number;
  }): Buffer {
    // 逻辑尺寸 750×600 设计，实际按 SCALE 输出（600×480 = 500×400 的 1.2 倍，
    // 卡片在聊天列表里最大也就显示这么大，再大纯属浪费流量）
    const SCALE = 0.8;
    const W = 750;
    const H = 600;
    const canvas = createCanvas(Math.round(W * SCALE), Math.round(H * SCALE));
    const ctx = canvas.getContext('2d');
    ctx.scale(SCALE, SCALE);
    this.ensureFonts();

    /* ---------- 底色 + 橙色光晕（和客户端页面同一套观感） ---------- */
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(W / 2, -80, 40, W / 2, -80, 620);
    glow.addColorStop(0, 'rgba(255,165,0,0.20)');
    glow.addColorStop(0.55, 'rgba(255,165,0,0.05)');
    glow.addColorStop(1, 'rgba(255,165,0,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // 右上角三道斜切色块 —— 呼应客户端 tab 的平行四边形
    const bars: Array<[number, number, string]> = [
      [0, 20, 'rgba(255,165,0,0.09)'],
      [20, 11, 'rgba(255,165,0,0.05)'],
      [38, 6, 'rgba(255,165,0,0.03)'],
    ];
    for (const [dx, w, color] of bars) {
      ctx.beginPath();
      const x0 = W - 78 + dx;
      ctx.moveTo(x0 + 44, 0);
      ctx.lineTo(x0 + 44 + w, 0);
      ctx.lineTo(x0 + 44 + w - 60, H);
      ctx.lineTo(x0 + 44 - 60, H);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    }

    /* ---------- 顶部：品牌 + 日期 ---------- */
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(255,165,0,0.55)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = '#ffa500';
    ctx.font = '26px "Black Ops One"';
    this.spacedText(ctx, 'PUBG DEATH NOTE', 48, 78, 5);
    ctx.shadowBlur = 0;

    ctx.fillStyle = '#9a9a9a';
    ctx.font = '18px "Roboto Condensed"';
    const dateText = s.day.replace(/-/g, '.');
    ctx.textAlign = 'right';
    ctx.fillText(dateText, W - 48, 76);
    ctx.textAlign = 'left';

    this.hairline(ctx, 48, 104, W - 96, 'rgba(255,165,0,0.32)');

    /* ---------- 昵称 ---------- */
    ctx.fillStyle = '#f2f2f2';
    ctx.font = '52px "Roboto Condensed Bold"';
    ctx.fillText(this.fit(ctx, s.nickname, W - 96), 48, 196);

    // 昵称下的橙色短横
    ctx.fillStyle = '#ffa500';
    ctx.fillRect(48, 214, 54, 4);

    ctx.fillStyle = '#6f6f6f';
    ctx.font = '15px "Roboto Condensed"';
    this.spacedText(ctx, 'LATEST DAY', 48, 248, 3);

    /* ---------- 指标 ---------- */
    const cells: Array<{
      label: string;
      value: string;
      color: string;
    }> = [
      { label: 'MATCHES', value: String(s.matches), color: '#e6e6e6' },
      { label: 'KILLS', value: String(s.kills), color: '#2ed573' },
      { label: 'DEATHS', value: String(s.deaths), color: '#ff4757' },
      { label: 'K/D', value: s.kd.toFixed(2), color: '#ffa500' },
    ];

    const colW = (W - 96) / cells.length;
    cells.forEach((c, i) => {
      const x = 48 + colW * i;
      ctx.fillStyle = c.color;
      ctx.font = '58px "Roboto Condensed Bold"';
      ctx.fillText(c.value, x, 366);

      ctx.fillStyle = '#6f6f6f';
      ctx.font = '14px "Roboto Condensed"';
      this.spacedText(ctx, c.label, x, 398, 2);
    });

    this.hairline(ctx, 48, 452, W - 96, 'rgba(255,255,255,0.10)');

    /* ---------- 底部：吃鸡次数 + 行动号召 ---------- */
    const chipY = 486;
    if (s.wins > 0) {
      const label = `WINNER × ${s.wins}`;
      ctx.font = '16px "Roboto Condensed Bold"';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(255,165,0,0.16)';
      this.roundRect(ctx, 48, chipY, tw + 28, 34, 4);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,165,0,0.45)';
      ctx.lineWidth = 1;
      this.roundRect(ctx, 48, chipY, tw + 28, 34, 4);
      ctx.stroke();
      ctx.fillStyle = '#ffd479';
      ctx.fillText(label, 62, chipY + 23);
    } else {
      ctx.font = '15px "Roboto Condensed"';
      ctx.fillStyle = '#5c5c5c';
      ctx.fillText('NO CHICKEN DINNER', 48, chipY + 22);
    }

    ctx.font = '17px "Roboto Condensed Bold"';
    ctx.fillStyle = '#ffa500';
    ctx.textAlign = 'right';
    ctx.fillText('OPEN FULL LOG ›', W - 48, chipY + 23);
    ctx.textAlign = 'left';

    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.font = '13px "Roboto Condensed"';
    this.spacedText(
      ctx,
      'PUBG DEATH NOTE  /  TELEMETRY REPORT',
      48,
      H - 36,
      2,
    );

    /* ---------- 最底部一条品牌色细线（裁切安全区） ---------- */
    ctx.fillStyle = 'rgba(255,165,0,0.25)';
    ctx.fillRect(0, H - 6, W, 6);

    // JPEG：这张图是「大面积深色 + 少量文字」，PNG 反而大 3~4 倍。
    // q=88 在这块设计上看不出差异（深色渐变会有一点点 band，正常观看距离无感）。
    return canvas.toBuffer('image/jpeg', 88);
  }

  /* ------------------------------ 绘图小工具 ------------------------------ */

  /** 带字距的文本（canvas 没有 letter-spacing） */
  private spacedText(
    ctx: any,
    text: string,
    x: number,
    y: number,
    gap: number,
  ): void {
    let cx = x;
    for (const ch of text) {
      ctx.fillText(ch, cx, y);
      cx += ctx.measureText(ch).width + gap;
    }
  }

  /** 超宽文本按像素截断，补 `...` */
  private fit(ctx: any, text: string, maxWidth: number): string {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(out + '...').width > maxWidth) {
      out = out.slice(0, -1);
    }
    return out + '...';
  }

  private hairline(
    ctx: any,
    x: number,
    y: number,
    w: number,
    color: string,
  ): void {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, 1);
  }

  private roundRect(
    ctx: any,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
}
