import { inspect } from 'util';
import { LoggerService, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class DualOutputLoggerService implements LoggerService {
  private logDir: string;
  private timezone: string;
  private maxFileSize = 10 * 1024 * 1024; // 10MB
  private maxFiles = 5;

  constructor(@Optional() configService?: ConfigService) {
    this.logDir =
      configService?.get<string>('LOG_DIR', './logs') ??
      process.env.LOG_DIR ??
      './logs';
    this.timezone =
      configService?.get<string>('TZ', 'Asia/Shanghai') ??
      process.env.TZ ??
      'Asia/Shanghai';
    this.ensureLogDirectory();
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
  //   api-*.log    PUBG API 请求明细（JSONL，可用 jq 分析）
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
   * 需要实时看的话用管理端「API」页，那边读的是内存里的最近 500 条。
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
