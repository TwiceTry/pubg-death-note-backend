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

  // `index: false`：不要用目录索引自动回 index.html。
  // 现在有两个 SPA（管理端 `/`、客户端 `/m/`），由下面的路由处理器决定
  // 哪个路径返回哪一份 index.html —— 否则 `/` 会静默落到管理端。
  app.useStaticAssets(publicPath, { index: false });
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
  // SPA 回退：管理端的子路由必须能直接打开，否则刷新会 404
  const sendIndex = (_req: any, res: any) =>
    res.sendFile(join(publicPath, 'index.html'));
  httpAdapter.get('/admin', sendIndex);
  httpAdapter.get('/admin/*splat', sendIndex);

  // ── 客户端（uni-app H5，挂在 /m/）──
  //
  // 客户端页面已从 `frontend/` 搬到 `client-uni/`：一套代码编译成
  // H5 + 抖音/微信小程序（`docs/client/miniapp.md`）。H5 产物放在
  // `public/m/`（`npm run build:client:h5`），这样和 /api/v1 同域、免跨域。
  //
  // 老的分享链接是 `/n/:nickname`，已经发出去了不能失效 —— 收到就 302
  // 到 H5 的深链 `#/?n=<昵称>`，页面加载后自动查这个人。
  // `/victim`、`/sniping/*` 这类老入口同理，统一回客户端首页。
  const CLIENT_HOME = '/m/';
  const toClientDeepLink = (req: any, res: any) => {
    const nickname = req?.params?.nickname;
    const target = nickname
      ? `${CLIENT_HOME}#/?n=${encodeURIComponent(nickname)}`
      : CLIENT_HOME;
    res.redirect(302, target);
  };
  httpAdapter.get('/', (_req: any, res: any) => res.redirect(302, CLIENT_HOME));
  httpAdapter.get('/n', toClientDeepLink);
  httpAdapter.get('/n/:nickname', toClientDeepLink);
  httpAdapter.get('/n/:nickname/*splat', toClientDeepLink);
  httpAdapter.get('/victim', (_req: any, res: any) => res.redirect(302, CLIENT_HOME));
  httpAdapter.get('/sniping/:nickname', toClientDeepLink);
  httpAdapter.get('/sniping/:nickname/*splat', toClientDeepLink);
  // H5 是 hash 路由，所有页面都从这一张 index.html 进。
  //
  // 注意：Express 默认非严格路由，`'/m'` 这一条同时匹配 `/m` 和 `/m/` ——
  // 所以这里**不能**写条 301 把 `/m` 重定向到 `/m/`，会变成自我重定向死循环
  // （踩过一次：/m/ 301 → /m/，浏览器直接报 ERR_TOO_MANY_REDIRECTS）。
  const clientIndex = join(publicPath, 'm', 'index.html');
  httpAdapter.get('/m', (_req: any, res: any) => res.sendFile(clientIndex));
  httpAdapter.get('/m/*splat', (_req: any, res: any) => res.sendFile(clientIndex));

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
