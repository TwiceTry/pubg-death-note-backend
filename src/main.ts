import { NestFactory } from '@nestjs/core';
import { getHeapStatistics } from 'v8';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { DualOutputLoggerService } from './common/dual-output-logger.service';
import {
  getRuntimeLabel,
  isBunRuntime,
  isGcAvailable,
} from './common/runtime.util';
import { timezoneMiddleware } from './common/timezone.middleware';
import { dirname, join, resolve } from 'path';
import { randomBytes } from 'crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import compression from 'compression';

// ============================================================
// 辅助函数
// ============================================================

/**
 * `.admin-token` 落在哪。
 *
 * ⚠️ **必须延迟到 `AppModule` 加载之后**：原来这是模块顶层常量，
 * 用 `process.env.NODE_ENV` 决定路径。Nest 的 `ConfigModule.forRoot()`
 * 是在 `import AppModule` 时同步加载 `.env` 并回写 `process.env` 的，
 * 模块顶层读到的可能是**加载前**的值 —— 同一份 `.env` 在 Bun（会自动多读
 * `.env.local` / `.env.<NODE_ENV>`）和 Node/Jest 下就会得出不同结论。
 */
function adminTokenFile(): string {
  /**
   * 优先级：
   *   1. `ADMIN_TOKEN_FILE`（显式指定；容器与主机都可用）
   *   2. `NODE_ENV=production` **且** 容器数据目录 `/app/data` 存在
   *      → `/app/data/.admin-token`（Docker volume，重建后 token 不变）
   *   3. `<cwd>/.admin-token`（本地 / 主机）
   *
   * 为什么不能只判断 `NODE_ENV`：验收（`docs/acceptance-2026-12-16.md` §6.2）
   * 在主机上以 production 模式启动时，`/app/data` 不存在也建不了，
   * 硬编码路径会让 token 写入 ENOENT，服务直接起不来。
   */
  const explicit = process.env.ADMIN_TOKEN_FILE?.trim();
  if (explicit) return resolve(explicit);

  if (process.env.NODE_ENV === 'production') {
    const containerDir = '/app/data';
    if (existsSync(containerDir)) return join(containerDir, '.admin-token');
  }
  return join(process.cwd(), '.admin-token');
}

/**
 * 启动诊断：把「这次到底按哪套配置跑」打出来（**不打印任何密钥**）。
 *
 * 为什么需要：环境变量有多个来源（shell / `.env` / 容器 compose），
 * 出问题时第一反应总是「我明明配了」。这里一次说清运行时、NODE_ENV、
 * 数据库路径形态、worker 开关与 token 来源。
 */
function logRuntimeDiagnostics(logger: DualOutputLoggerService): void {
  const mb = (x: number) => Math.round(x / 1024 / 1024);
  const dbUrl = process.env.DATABASE_URL ?? '(未设置)';
  const dbKind = dbUrl.startsWith('file:') ? 'sqlite(file:)' : 'other';
  const tokenSource = process.env.ADMIN_API_TOKEN
    ? 'env'
    : existsSync(adminTokenFile())
      ? 'file'
      : 'generated';

  logger.log(
    `运行时 ${getRuntimeLabel()} · GC ${isGcAvailable() ? '可用' : '不可用'} · ` +
      `NODE_ENV=${process.env.NODE_ENV ?? '(未设置)'} · TZ=${process.env.TZ ?? '(未设置)'}`,
    'Bootstrap',
  );

  // 区服：默认值只用于「调用方没指定 shard」的兜底；玩家自己的 shard 存在 users 里
  const defaultShard =
    process.env.PUBG_DEFAULT_SHARD ?? process.env.PUBG_API_REGION ?? 'steam';
  logger.log(
    `默认区服=${defaultShard}（玩家以 users.shard_id 为准）`,
    'Bootstrap',
  );
  if (process.env.PUBG_API_REGION && !process.env.PUBG_DEFAULT_SHARD) {
    logger.warn(
      'PUBG_API_REGION 已更名为 PUBG_DEFAULT_SHARD，请更新 .env（旧名仅兼容一版）',
      'Bootstrap',
    );
  }
  logger.log(
    `DB=${dbKind} LOG_DIR=${process.env.LOG_DIR ?? '(默认)'} ` +
      `GAME_DATA_DIR=${process.env.GAME_DATA_DIR ?? '(默认)'} · ` +
      `token 来源=${tokenSource} · 内存基线 RSS ${mb(process.memoryUsage().rss)}MB`,
    'Bootstrap',
  );

  // Bun 会自动加载 .env.local / .env.<mode> / .env.<mode>.local，
  // 而 Nest 的 ConfigModule 只读 .env。启动脚本统一加了 `--env-file=.env`
  // 把它们屏蔽掉；这里再兜一次底，提醒有人绕过脚本直接跑。
  if (isBunRuntime()) {
    const extras = [
      '.env.local',
      `.env.${process.env.NODE_ENV ?? 'development'}`,
      `.env.${process.env.NODE_ENV ?? 'development'}.local`,
    ].filter((f) => existsSync(join(process.cwd(), f)));
    if (extras.length) {
      logger.warn(
        `检测到额外 env 文件：${extras.join(' / ')}。` +
          '本仓库只认 .env（启动脚本已加 --env-file=.env）；' +
          '直接 bun 运行时这些文件仍会被 Bun 读取，可能造成配置不一致。',
        'Bootstrap',
      );
    }
  }
}

/**
 * 加载或生成 Admin API Token
 *
 * 路径在**调用时**才计算（见 `adminTokenFile()` 的注释：不能在模块顶层读 NODE_ENV）。
 */
function loadOrGenerateAdminToken(logger: DualOutputLoggerService): string {
  let tokenFile = adminTokenFile();
  try {
    // 自定义路径可能是多级目录（如 /var/lib/app/keys），顺手建出来
    mkdirSync(dirname(tokenFile), { recursive: true });
  } catch (e) {
    const fallback = join(process.cwd(), '.admin-token');
    logger.warn(
      `token 目录不可写（${tokenFile}）：${(e as Error)?.message ?? e}；` +
        `退回 ${fallback}`,
      'Bootstrap',
    );
    tokenFile = fallback;
  }

  if (process.env.ADMIN_API_TOKEN) {
    writeFileSync(tokenFile, process.env.ADMIN_API_TOKEN);
    logger.log(
      'Admin API token loaded from environment and saved to file',
      'Bootstrap',
    );
    return process.env.ADMIN_API_TOKEN;
  }

  if (existsSync(tokenFile)) {
    const token = readFileSync(tokenFile, 'utf-8').trim();
    logger.log('Admin API token loaded from file', 'Bootstrap');
    return token;
  }

  const token = randomBytes(32).toString('hex');
  writeFileSync(tokenFile, token);
  logger.log(`Generated admin API token: ${token}`, 'Bootstrap');
  logger.log(`Token saved to ${tokenFile}`, 'Bootstrap');
  return token;
}

// ============================================================
// 启动入口
// ============================================================

async function bootstrap() {
  const logger = new DualOutputLoggerService();

  // 这里已经晚于 `import AppModule`（ConfigModule 已同步加载 .env 并回写
  // process.env），所以下面读到的 NODE_ENV / 路径都是最终值。
  logRuntimeDiagnostics(logger);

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

  // ── 客户端 ──
  //
  // 客户端是 `client-uni/`（uni-app）编译出的 H5，产物在 `public/n/`，
  // history 路由 base = `/n/`。**入口就是老的 `/n/:nickname`** ——
  // 地址栏形状和以前一模一样，用户察觉不到换实现：
  //
  //   /n/<昵称>              客户端首页（读取 pathname 后 canonical 成 /n/?n=昵称）
  //   /n/<昵称>/victim       旧的交手记录深链（客户端启动时重写到对应页面）
  //   /n/<昵称>/sniping      旧的狙击分析深链
  //   /n/?n=<昵称>           规范形式（分享链接就是这个）
  //   /n/pages/...           客户端内部路由（history 模式刷新需要这条回退）
  //
  // `/m/` 是切换前的位置，保留 301 到 `/n/`，免得已经发出去的链接失效。
  //
  // 老 web 实现（`frontend/src/views/client` + `plugins/sniping`）**已删除**
  // （2026-12-04，-8011 行）：它不再被任何路由引用，留着只会让人以为改那里有用。
  // 回滚要看历史版本。
  //
  // ⚠️ 管理端构建（`frontend`）的输出目录是 `public/`，**不能开 `emptyOutDir`**
  // —— 那会把本函数要用的 `public/n/`（client-uni 的 H5 产物）整个删掉，
  // 表现为「管理端正常、客户端 404」。见 `frontend/vite.config.ts`。
  const clientIndex = join(publicPath, 'n', 'index.html');
  const sendClient = (_req: any, res: any) => res.sendFile(clientIndex);

  httpAdapter.get('/', (_req: any, res: any) => res.redirect(302, '/n/'));
  httpAdapter.get('/n', sendClient);
  httpAdapter.get('/n/*splat', sendClient);
  httpAdapter.get('/m', (_req: any, res: any) => res.redirect(301, '/n/'));
  httpAdapter.get('/m/*splat', (_req: any, res: any) =>
    res.redirect(301, '/n/'),
  );

  logger.log(
    `Starting server on port ${process.env.PORT ?? 3000}`,
    'Bootstrap',
  );

  await app.listen(process.env.PORT ?? 3000);

  logger.log(
    `Server is running on http://localhost:${process.env.PORT ?? 3000}/api/v1`,
    'Bootstrap',
  );

  /**
   * 内存口径自证：容器里「内存涨到 2GB」通常来自三件事 ——
   * 运行时堆上限口径不对（Node/V8 看 `--max-old-space-size`，Bun/JSC 无此概念）、
   * GC 不可用（Bun 内建 `Bun.gc`；Node 没带 `--expose-gc` 时 `global.gc()` 是空操作）、
   * 把 page cache 当成了进程占用。
   *
   * 启动日志打出运行时、GC 可用性、RSS（以及 Node 的 V8 堆上限），
   * 方便运维确认容器实际跑在哪个运行时上。
   */
  const mb = (n: number) => Math.round(n / 1024 / 1024);
  const isBun = isBunRuntime();
  const heap = isBun ? null : getHeapStatistics();
  logger.log(
    `内存基线：运行时 ${getRuntimeLabel()} · ` +
      (heap ? `堆上限 ${mb(heap.heap_size_limit)}MB · ` : '') +
      `GC ${isGcAvailable() ? '可用' : '不可用'} · ` +
      `MALLOC_ARENA_MAX=${process.env.MALLOC_ARENA_MAX ?? '默认'} · ` +
      `RSS ${mb(process.memoryUsage().rss)}MB`,
    'Bootstrap',
  );
}

// 启动失败必须让进程退出，而不是留下「看似在跑但初始化没完成」的僵尸状态。
// 原来这里是裸的 `bootstrap()`，rejection 无人处理（Node 只打一条警告）。
bootstrap().catch((error) => {
  console.error('[Bootstrap] 启动失败：', error);
  process.exit(1);
});
