import { inspect } from 'util';
import {
  LoggerService,
  Injectable,
  Optional,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class DualOutputLoggerService implements LoggerService, OnModuleDestroy {
  private logDir: string;
  private timezone: string;
  private maxFileSize = 10 * 1024 * 1024; // 10MB
  private maxFiles = 5;
  /** 日志保留天数（定时清理：超过天数的旧文件删除） */
  private readonly retentionDays: number;
  /** 每个频道最多保留文件数（定量清理：按 mtime 从旧到新删） */
  private readonly maxFilesPerChannel: number;
  /** 每个频道最大总字节数（定量清理） */
  private readonly maxChannelBytes: number;
  private oneShotCleanupIntervalMs: number;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(@Optional() configService?: ConfigService) {
    this.logDir =
      configService?.get<string>('LOG_DIR', './logs') ??
      process.env.LOG_DIR ??
      './logs';
    this.timezone =
      configService?.get<string>('TZ', 'Asia/Shanghai') ??
      process.env.TZ ??
      'Asia/Shanghai';
    const num = (key: string, fallback: number): number => {
      const n = Number(process.env[key]);
      return Number.isFinite(n) && n > 0 ? n : fallback;
    };
    this.maxFileSize = num('LOG_MAX_FILE_MB', 10) * 1024 * 1024;
    this.retentionDays = num('LOG_RETENTION_DAYS', 14);
    this.maxFilesPerChannel = Math.max(
      5,
      Math.floor(num('LOG_MAX_FILES_PER_CHANNEL', 60)),
    );
    this.maxChannelBytes = num('LOG_MAX_CHANNEL_MB', 100) * 1024 * 1024;
    this.oneShotCleanupIntervalMs =
      num('LOG_CLEANUP_INTERVAL_MINUTES', 60) * 60_000;
    this.ensureLogDirectory();
    // 启动先清一次，之后按间隔定时清理；unref 避免阻止进程退出
    this.cleanupOldLogFiles();
    this.cleanupTimer = setInterval(
      () => this.cleanupOldLogFiles(),
      this.oneShotCleanupIntervalMs,
    );
    this.cleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * 定时 + 定量清理日志文件：
   *   - 时间：mtime 早于 `LOG_RETENTION_DAYS`（默认 14 天）的删除；
   *   - 数量：每个频道保留最多 `LOG_MAX_FILES_PER_CHANNEL`（默认 60 个）文件；
   *   - 容量：每个频道总大小不超过 `LOG_MAX_CHANNEL_MB`（默认 100MB）；
   * 覆盖 app/error/task 及归档用 api 频道，文件命名 `<channel>-YYYY-MM-DD.log[.<ts>]`。
   * `api` 频道仅落盘归档（供磁盘排障），管理端日志页不展示；请求明细在「API」页查看。
   */
  cleanupOldLogFiles(): void {
    try {
      if (!fs.existsSync(this.logDir)) return;
      const cutoff = Date.now() - this.retentionDays * 24 * 60 * 60 * 1000;
      const re = /^([a-z][a-z0-9]*)-(\d{4}-\d{2}-\d{2})\.log(?:\.(\d+))?$/;
      const channels = new Map<
        string,
        Array<{ name: string; full: string; mtimeMs: number; size: number }>
      >();
      for (const name of fs.readdirSync(this.logDir)) {
        const m = name.match(re);
        if (!m) continue;
        const full = path.join(this.logDir, name);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          const arr = channels.get(m[1]) ?? [];
          arr.push({ name, full, mtimeMs: st.mtimeMs, size: st.size });
          channels.set(m[1], arr);
        } catch {
          /* 文件刚好被删：跳过 */
        }
      }
      for (const arr of channels.values()) {
        arr.sort(
          (a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name),
        );
        let remaining = arr.length;
        let totalBytes = arr.reduce((n, f) => n + f.size, 0);
        for (const f of arr) {
          const tooOld = f.mtimeMs < cutoff;
          const tooMany = remaining > this.maxFilesPerChannel;
          const tooBig = totalBytes > this.maxChannelBytes;
          if (!tooOld && !tooMany && !tooBig) continue;
          try {
            fs.unlinkSync(f.full);
            remaining -= 1;
            totalBytes -= f.size;
          } catch {
            /* 忽略单个文件删除失败 */
          }
        }
      }
    } catch (error) {
      console.error('Failed to cleanup log files:', error);
    }
  }

  private ensureLogDirectory(): void {
    if (!fs.existsSync(this.logDir)) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  private getLogFilePath(prefix: string): string {
    const date = this.formatTimestamp().split('T')[0];
    return path.join(this.logDir, `${prefix}-${date}.log`);
  }

  private formatTimestamp(): string {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone: this.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    const parts = formatter.formatToParts(now);
    const getPart = (type: string) =>
      parts.find((p) => p.type === type)?.value || '';

    return `${getPart('year')}-${getPart('month')}-${getPart('day')}T${getPart('hour')}:${getPart('minute')}:${getPart('second')}`;
  }

  private getCallerInfo(): string {
    const stack = new Error().stack;
    if (!stack) return '';

    const stackLines = stack.split('\n').slice(1);
    const projectRoot = process.cwd();

    for (let i = 0; i < stackLines.length; i++) {
      const line = stackLines[i];

      if (line.includes('dual-output-logger.service')) {
        continue;
      }

      const match = line.match(/at\s+(?:.*\s+)?\(?(.+?):(\d+):(\d+)\)?/);
      if (match) {
        let filePath = match[1];
        const lineNum = match[2];

        if (filePath.startsWith(projectRoot)) {
          filePath = filePath.substring(projectRoot.length + 1);
        } else if (filePath.includes('/src/')) {
          const srcIndex = filePath.indexOf('/src/');
          filePath = filePath.substring(srcIndex + 1);
        }

        filePath = filePath.replace(/\.js$/, '.ts');

        return `[${filePath}:${lineNum}]`;
      }
    }

    return '';
  }

  private formatMessage(
    level: string,
    message: string,
    context?: string,
  ): string {
    const timestamp = this.formatTimestamp();
    const callerInfo = this.getCallerInfo();
    const ctx = context ? `[${context}]` : '';
    return `[${timestamp}] [${level}] ${callerInfo} ${ctx} ${message}`;
  }

  private writeToFile(filePath: string, message: string): void {
    try {
      this.rotateFileIfNeeded(filePath);
      fs.appendFileSync(filePath, message + '\n');
    } catch (error) {
      console.error('Failed to write to log file:', error);
    }
  }

  private rotateFileIfNeeded(filePath: string): void {
    if (fs.existsSync(filePath)) {
      const stats = fs.statSync(filePath);
      if (stats.size >= this.maxFileSize) {
        const timestamp = Date.now();
        const rotatedPath = `${filePath}.${timestamp}`;
        fs.renameSync(filePath, rotatedPath);
        this.cleanupOldFiles(filePath);
      }
    }
  }

  private cleanupOldFiles(basePath: string): void {
    const dir = path.dirname(basePath);
    const baseName = path.basename(basePath);
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(baseName))
      .sort()
      .reverse();

    while (files.length > this.maxFiles) {
      const fileToRemove = files.pop();
      if (fileToRemove) {
        fs.unlinkSync(path.join(dir, fileToRemove));
      }
    }
  }

  log(message: string, context?: string): void {
    const formatted = this.formatMessage('LOG', message, context);
    console.log(formatted);
    this.writeToFile(this.getLogFilePath('app'), formatted);
  }

  error(message: string, trace?: unknown, context?: string): void {
    const formatted = this.formatMessage('ERROR', message, context);
    // trace 可能是 Error / string / 任意对象。统一转成可读字符串 ——
    // 直接塞进模板字符串会得到 "[object Object]"。
    // 用 util.inspect 而不是 String()：
    //   · String(对象) 会得到 "[object Object]"，丢光信息
    //   · JSON.stringify(Error) 会得到 "{}"（堆栈在不可枚举属性上）
    // inspect 对任意类型都能给出可读表示，且能正确处理嵌套。
    const traceStr =
      trace === undefined || trace === null
        ? ''
        : trace instanceof Error
          ? (trace.stack ?? trace.message)
          : typeof trace === 'string'
            ? trace
            : inspect(trace, { depth: 3, breakLength: 120 });
    const fullMessage = traceStr ? `${formatted}\n${traceStr}` : formatted;

    console.error(fullMessage);
    this.writeToFile(this.getLogFilePath('app'), fullMessage);
    this.writeToFile(this.getLogFilePath('error'), fullMessage);
  }

  warn(message: string, context?: string): void {
    const formatted = this.formatMessage('WARN', message, context);
    console.warn(formatted);
    this.writeToFile(this.getLogFilePath('app'), formatted);
  }

  debug(message: string, context?: string): void {
    const formatted = this.formatMessage('DEBUG', message, context);
    console.debug(formatted);
    this.writeToFile(this.getLogFilePath('app'), formatted);
  }

  verbose(message: string, context?: string): void {
    const formatted = this.formatMessage('VERBOSE', message, context);
    console.log(formatted);
    this.writeToFile(this.getLogFilePath('app'), formatted);
  }

  // ============================================================
  // 分频道输出
  //
  // 原来所有日志都堆在 app-YYYY-MM-DD.log 里，排查某类问题时
  // 要在几万行里捞出几十行。按频道拆文件后：
  //   app-*.log    常规流程
  //   error-*.log  仅错误
  //   api-*.log    PUBG API 请求明细（JSONL，仅磁盘归档排障，不在管理端日志页展示）
  //   task-*.log   任务执行（开始/进度/完成/失败）
  // ============================================================

  /** 写指定频道的日志文件 */
  private writeChannel(channel: string, message: string): void {
    this.writeToFile(this.getLogFilePath(channel), message);
  }

  /**
   * PUBG API 请求明细。
   *
   * 写成 JSONL（每行一个 JSON）而不是文本：
   *   · 字段固定，`jq` 直接能算「按端点/按 key 的耗时分布」
   *   · 不会因为 URL 里带逗号、引号而被切错列
   *
   * 只写文件，不打控制台 —— 一次同步几千条，打屏就没法看别的了。
   * 管理端统一在「API」页查看请求明细（结构化列表 + 详情抽屉，读内存最近 500 条）；
   * 管理端日志页只读 app / error / task，不展示本 JSONL 归档。
   */
  apiRequest(rec: {
    endpoint: string;
    url: string;
    method?: string;
    key: string;
    responseTime: number;
    success: boolean;
    rateLimited?: boolean;
    error?: string;
    responseData?: string;
    [key: string]: unknown;
  }): void {
    const line = JSON.stringify({
      t: this.formatTimestamp(),
      ...rec,
    });
    this.writeChannel('api', line);
  }

  /**
   * 任务日志：开始、进度、完成、失败。
   *
   * 同时写 app 和 task 两个文件 —— task 用于任务维度排查，
   * app 保留完整时间线（出问题时往往需要看任务前后发生了什么）。
   */
  task(message: string, context?: string): void {
    const formatted = this.formatMessage('TASK', message, context);
    console.log(formatted);
    this.writeChannel('app', formatted);
    this.writeChannel('task', formatted);
  }
}
