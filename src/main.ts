import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { DualOutputLoggerService } from './common/dual-output-logger.service';
import { timezoneMiddleware } from './common/timezone.middleware';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import compression from 'compression';

// ============================================================
// 常量
// ============================================================

const ADMIN_TOKEN_FILE =
  process.env.NODE_ENV === 'production'
    ? join('/app/data', '.admin-token')
    : join(process.cwd(), '.admin-token');

// ============================================================
// 辅助函数
// ============================================================

/**
 * 加载或生成 Admin API Token
 */
function loadOrGenerateAdminToken(logger: DualOutputLoggerService): string {
  if (process.env.ADMIN_API_TOKEN) {
    writeFileSync(ADMIN_TOKEN_FILE, process.env.ADMIN_API_TOKEN);
    logger.log(
      'Admin API token loaded from environment and saved to file',
      'Bootstrap',
    );
    return process.env.ADMIN_API_TOKEN;
  }

  if (existsSync(ADMIN_TOKEN_FILE)) {
    const token = readFileSync(ADMIN_TOKEN_FILE, 'utf-8').trim();
    logger.log('Admin API token loaded from file', 'Bootstrap');
    return token;
  }

  const token = randomBytes(32).toString('hex');
  writeFileSync(ADMIN_TOKEN_FILE, token);
  logger.log(`Generated admin API token: ${token}`, 'Bootstrap');
  logger.log('Token saved to .admin-token file', 'Bootstrap');
  return token;
}

// ============================================================
// 启动入口
// ============================================================

async function bootstrap() {
  const logger = new DualOutputLoggerService();

  process.env.ADMIN_API_TOKEN = loadOrGenerateAdminToken(logger);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger,
    bufferLogs: true,
  });

  const enableCompression = process.env.ENABLE_COMPRESSION !== 'false';

  if (enableCompression) {
    app.use(
      compression({
        threshold: 1024,
        level: parseInt(process.env.COMPRESSION_LEVEL || '6', 10),
        filter: (req, res) => {
          if (req.headers['x-no-compression']) {
            return false;
          }
          const compress = compression.filter(req, res);
          return compress;
        },
      }),
    );
  }

  const publicPath = join(__dirname, '..', 'public');

  app.useStaticAssets(publicPath);
  app.setGlobalPrefix('api/v1');

  // 解析前端的 X-Timezone，放进 AsyncLocalStorage。
  // 必须放在所有业务中间件之前 —— 后面任何代码调用 TimeUtil 都要能读到它。
  // 不传或传非法值时回退到 TZ 配置，所以这个头是可选增强。
  app.use(timezoneMiddleware);

  // 统一响应格式：{ success, data }
  //
  // 各 controller 原来各写各的：sniping / admin-scheduled / admin-analysis
  // 连 success 都没有，前端只能靠 `d.data || d` 兜着。
  //
  // 这里劫持 res.json 统一包装。为什么不用 NestInterceptor：
  // 本项目 node_modules 里的 rxjs 只有 dist/cjs，缺 types，
  // 直接 import rxjs 会编译失败（运行没问题，是包不完整）。
  // Express 中间件不依赖 rxjs，效果等价。
  app.use((req: any, res: any, next: any) => {
    const original = res.json.bind(res);
    res.json = (body: any) => {
      // 非对象 / Buffer 原样返回
      if (!body || typeof body !== 'object' || Buffer.isBuffer(body)) {
        return original(body);
      }
      // 已有统一格式，不再套
      if (
        typeof body.success === 'boolean' &&
        ('data' in body || 'error' in body)
      ) {
        return original(body);
      }
      // NestJS 的异常响应（带 statusCode）原样返回，避免被包成 success
      if ('statusCode' in body) {
        return original(body);
      }
      // 老接口手写了 success：剥出来当外层，其余作为 data
      if (typeof body.success === 'boolean') {
        const { success, ...rest } = body;
        return original({ success, data: rest });
      }
      // 普通对象：整体作为 data
      return original({ success: true, data: body });
    };
    next();
  });

  const httpAdapter = app.getHttpAdapter();
  // SPA 回退：客户端的子路由（如 /n/:nickname/victim、/n/:nickname/sniping）也必须能直接打开，
  // 否则刷新或分享深链会 404。这里统一用通配匹配。
  const sendIndex = (_req: any, res: any) =>
    res.sendFile(join(publicPath, 'index.html'));
  httpAdapter.get('/n/:nickname', sendIndex);
  httpAdapter.get('/n/:nickname/*splat', sendIndex);
  // 管理后台同样要能直接打开/刷新，之前漏了这两条，导致 /admin/* 全部 404
  httpAdapter.get('/admin', sendIndex);
  httpAdapter.get('/admin/*splat', sendIndex);

  logger.log(
    `Starting server on port ${process.env.PORT ?? 3000}`,
    'Bootstrap',
  );

  await app.listen(process.env.PORT ?? 3000);

  logger.log(
    `Server is running on http://localhost:${process.env.PORT ?? 3000}/api/v1`,
    'Bootstrap',
  );
}

// 启动失败必须让进程退出，而不是留下「看似在跑但初始化没完成」的僵尸状态。
// 原来这里是裸的 `bootstrap()`，rejection 无人处理（Node 只打一条警告）。
bootstrap().catch((error) => {
  console.error('[Bootstrap] 启动失败：', error);
  process.exit(1);
});
