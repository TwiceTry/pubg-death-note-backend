// src/common/log-viewer.controller.ts
import {
  Controller,
  Get,
  Query,
  UseGuards,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { successResponse } from '../common/api-response';

/**
 * 日志查看。
 *
 * 频道与文件一一对应（见 DualOutputLoggerService）：
 *   app-2026-11-17.log    常规流程
 *   error-...             仅错误
 *   task-...              任务生命周期
 *
 * ⚠️ `api-*.log`（PUBG API 请求明细 JSONL）**不在这里展示**：
 *   API 请求记录有嵌套字段（params / responseData / traceId / attempt …），
 *   塞进按行文本查看器既难读也难查；管理端统一在「API」页查看结构化明细
 *   （`GET /pubg/api/requests`）。归档文件仍落盘用于磁盘排障。
 *
 * 只读**白名单频道**，不接任意文件名 —— 否则 `?channel=../../etc/passwd`
 * 就能读到进程有权限的任何文件。
 */

const CHANNELS = ['app', 'error', 'task'] as const;
type Channel = (typeof CHANNELS)[number];

/** 频道的展示信息 */
const CHANNEL_META: Record<
  string,
  { label: string; format: 'text'; desc: string }
> = {
  app: { label: '应用', format: 'text', desc: '常规流程日志' },
  error: { label: '错误', format: 'text', desc: '仅错误与堆栈' },
  task: { label: '任务', format: 'text', desc: '任务创建/开始/完成/失败' },
};

@UseGuards(AdminAuthGuard)
@Controller('pubg/admin/logs')
export class LogViewerController {
  private readonly logDir: string;

  constructor() {
    this.logDir = process.env.LOG_DIR ?? './logs';
  }

  /** 频道列表 + 每个频道已有的日期 */
  @Get('channels')
  channels(): Record<string, any> {
    const list = CHANNELS.map((ch) => {
      const files = this.listFiles(ch);
      return {
        channel: ch,
        ...CHANNEL_META[ch],
        // 日期倒序，最近的在前面
        dates: files
          .map((f) => f.date)
          .sort()
          .reverse(),
        totalBytes: files.reduce((a, f) => a + f.size, 0),
        latest: files.length ? files[0].date : null,
      };
    });
    return successResponse({ channels: list });
  }

  /**
   * 读取某个频道某天的日志。
   *
   * 日志文件最大 10MB（超出就轮转），整文件读进来再切行是可行的：
   * 一次读 10MB 约 20ms，比按字节偏移 seek 简单得多，也不会切坏多字节字符。
   *
   * 默认返回**最后** limit 行（看日志基本都是看最近的），
   * offset 用于往前翻页。
   */
  @Get('read')
  read(
    @Query('channel') channel: string,
    @Query('date') date?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
    @Query('q') keyword?: string,
  ): Record<string, any> {
    if (!CHANNELS.includes(channel as Channel)) {
      throw new HttpException(`未知频道：${channel}`, HttpStatus.BAD_REQUEST);
    }

    const files = this.listFiles(channel as Channel);
    if (!files.length) {
      return successResponse({
        channel,
        date: null,
        total: 0,
        lines: [],
        format: CHANNEL_META[channel]?.format ?? 'text',
      });
    }

    const target = date ? files.find((f) => f.date === date) : files[0];
    if (!target) {
      throw new HttpException(
        `没有 ${channel} 频道 ${date} 的日志`,
        HttpStatus.NOT_FOUND,
      );
    }

    const limit = Math.min(Math.max(Number(limitStr) || 500, 1), 5000);
    const offset = Math.max(Number(offsetStr) || 0, 0);

    let content: string;
    try {
      content = fs.readFileSync(target.path, 'utf-8');
    } catch (e) {
      throw new HttpException(
        `读取失败：${(e as Error)?.message ?? e}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    let lines = content.split('\n');
    // 文件末尾通常有个换行，split 会多出空串
    if (lines.length && lines[lines.length - 1] === '') lines.pop();

    const totalBeforeFilter = lines.length;

    if (keyword && keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      lines = lines.filter((l) => l.toLowerCase().includes(kw));
    }

    // 从末尾往前取：offset=0 取最后 limit 行
    const end = Math.max(lines.length - offset, 0);
    const start = Math.max(end - limit, 0);
    const slice = lines.slice(start, end);

    return successResponse({
      channel,
      date: target.date,
      size: target.size,
      format: CHANNEL_META[channel]?.format ?? 'text',
      total: lines.length,
      totalBeforeFilter,
      start,
      end,
      hasMore: start > 0,
      lines: slice,
    });
  }

  /**
   * 列出某频道的文件（含轮转出来的 .log.<ts>）。
   * 同名日期有多份时（轮转过），取最新那份。
   */
  private listFiles(
    channel: Channel,
  ): Array<{ date: string; path: string; size: number }> {
    if (!fs.existsSync(this.logDir)) return [];

    const prefix = `${channel}-`;
    const entries = fs
      .readdirSync(this.logDir)
      .filter((f) => f.startsWith(prefix) && f.includes('.log'));

    const byDate = new Map<
      string,
      { path: string; size: number; mtime: number }
    >();

    for (const name of entries) {
      // app-2026-11-17.log  /  app-2026-11-17.log.1731234567890
      const m = name.match(/^(app|error|task)-(\d{4}-\d{2}-\d{2})\.log/);
      if (!m) continue;
      const d = m[2];
      const full = path.join(this.logDir, name);
      let size = 0;
      let mtime = 0;
      try {
        const st = fs.statSync(full);
        size = st.size;
        mtime = st.mtimeMs;
      } catch {
        continue;
      }
      const prev = byDate.get(d);
      if (!prev || mtime > prev.mtime) {
        byDate.set(d, { path: full, size, mtime });
      }
    }

    return [...byDate.entries()]
      .map(([date, v]) => ({ date, path: v.path, size: v.size }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
  }
}
