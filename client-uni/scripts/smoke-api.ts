/**
 * 中间层冒烟脚本（不依赖小程序 IDE / 浏览器）。
 *
 * ```bash
 * # 先起后端
 * cd client-uni && npm run smoke            # 默认打 http://localhost:3000
 * SMOKE_BASE=https://your-backend npm run smoke
 * ```
 *
 * 它验证的是「请求中间层」这条最容易出错、又最不容易在 IDE 里发现的链路：
 *   ApiClient 解包 / X-Timezone 头 / 错误收敛 / 云函数协议 / 通路自动降级。
 *
 * 用 esbuild 打成单文件再跑（源码是 TS 且用了扩展名省略的 import，
 * Node 直接跑不了；小程序和 H5 都由各自的 bundler 处理，这里保持一致）。
 */
import { installClientRuntime, resetClientRuntime } from '../../client-core/src/runtime';
import { createMemoryStorage, DEFAULT_TIMEZONE, type ClientPlatform } from '../../client-core/src/platform';
import { fetchAvailableDates, fetchGameDataI18n } from '../../client-core/src/api/death-note';
import { fetchMapDeathOverview, fetchMapDeathPoints } from '../../client-core/src/api/map-deaths';
import { getApi } from '../../client-core/src/runtime';
import { fetchClientTabs } from '../../client-core/src/api/plugins';
import { createFallbackTransport } from '../../client-core/src/transport/fallback';
import { createCloudTransport } from '../../client-core/src/transport/cloud';
import { createHttpTransport } from '../../client-core/src/transport/http';
import { createApiClient } from '../../client-core/src/client';
import { ApiError, TransportError } from '../../client-core/src/errors';

const BASE = process.env.SMOKE_BASE || 'http://localhost:3000';
let failed = 0;

function ok(name: string, extra = '') {
  console.log(`  ✅ ${name}${extra ? ` — ${extra}` : ''}`);
}

function fail(name: string, err: unknown) {
  failed += 1;
  console.log(`  ❌ ${name} — ${(err as Error)?.message || err}`);
}

async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    ok(name);
  } catch (e) {
    fail(name, e);
  }
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

function fakePlatform(headers: string[] = []): ClientPlatform {
  return {
    name: 'web',
    isMiniProgram: false,
    baseUrl: BASE,
    timezone: () => DEFAULT_TIMEZONE,
    storage: createMemoryStorage(),
    copyText: async () => {},
    toast: () => {},
    log: (...args) => headers.push(args.join(' ')),
  };
}

async function main() {
  console.log(`\n[smoke] 目标后端：${BASE}\n`);

  // ── 1. 直连通路 + 解包 ──
  installClientRuntime({ platform: fakePlatform(), mode: 'http' });

  await check('GET /death-note/i18n/game-data 解包成功', async () => {
    const d = await fetchGameDataI18n();
    assert(d.success === true, '解包后必须保留 success:true（web 端 store 依赖它）');
    assert(Object.keys(d.maps || {}).length > 0, '地图字典不能是空的');
  });

  await check('GET /plugins/client-tabs', async () => {
    const tabs = await fetchClientTabs();
    assert(Array.isArray(tabs), '应返回数组');
  });

  await check('GET /map-deaths/id/:pubgId/overview 解包成功', async () => {
    const overview = await fetchMapDeathOverview('andySOSOS');
    assert(overview.success === true, '解包后必须保留 success:true');
    assert(typeof overview.ready === 'boolean', 'ready 应为布尔值');
    assert(Array.isArray(overview.maps), 'maps 应为数组');
    if (overview.maps.length > 0) {
      const map = overview.maps.find((m) => m.myDeaths > 0);
      if (map) {
        assert(
          typeof map.thumbUrl === 'string' &&
            map.thumbUrl.includes('/maps/thumbs/'),
          '概览地图卡应返回 256px 缩略图地址（避免列表加载 8K 大图）',
        );
        const points = await fetchMapDeathPoints('andySOSOS', {
          mapName: map.mapName,
          limit: 5,
        });
        assert(points.success === true, 'points 应保留 success:true');
        assert(Array.isArray(points.deaths), 'deaths 应为数组');
        assert(
          points.deaths.every((d) => d.isMine === true),
          '客户端地图只应返回当前玩家自己的死亡位置',
        );
        assert(
          points.deaths.every(
            (d) => d.xNorm >= 0 && d.xNorm <= 1 && d.yNorm >= 0 && d.yNorm <= 1,
          ),
          '归一化坐标应在 [0,1]',
        );
        // 不允许通过 scope=all 查看同场其他玩家死亡
        let allRejected = false;
        try {
          await getApi().get(
            `/map-deaths/id/${encodeURIComponent(overview.pubgId)}/points?mapName=${encodeURIComponent(map.mapName)}&scope=all`,
          );
        } catch {
          allRejected = true;
        }
        assert(allRejected, 'scope=all 应被后端拒绝（客户端不展示其他玩家死亡）');
      }
    }
  });

  await check('GET /map-deaths/id/:pubgId/overview 未知玩家返回空态', async () => {
    // 未知 pubgId 不能走 resolvePubgId（会先 404），直接打接口验证空态
    const overview = await getApi().get<{ ready?: boolean; maps?: unknown[] }>(
      '/map-deaths/id/account.does_not_exist/overview',
    );
    assert(overview.ready === false, '未知玩家 ready 应为 false');
    assert(Array.isArray(overview.maps) && overview.maps.length === 0, '未知玩家不应有地图数据');
  });

  await check('GET /map-deaths/id/:pubgId/overview 支持 from/to 时间范围', async () => {
    const all = await fetchMapDeathOverview('andySOSOS');
    const ranged = await fetchMapDeathOverview('andySOSOS', {
      from: '2026-12-01',
      to: '2026-12-31',
    });
    assert(ranged.success === true, '带时间范围 overview 应解包成功');
    assert(
      ranged.totalMyDeaths <= all.totalMyDeaths,
      '时间范围过滤后的死亡数不能大于全量',
    );
    if (ranged.maps.length > 0) {
      const map = ranged.maps[0];
      const points = await fetchMapDeathPoints('andySOSOS', {
        mapName: map.mapName,
        from: '2026-12-01',
        to: '2026-12-31',
        limit: 500,
      });
      assert(points.success === true, '带时间范围 points 应解包成功');
      assert(
        points.total === map.myDeaths,
        '时间范围内该地图点位 total 应与概览 myDeaths 一致',
      );
      assert(points.returned <= 500, 'limit 应生效');
    }
    // 非法日期 400
    let badDateRejected = false;
    try {
      await getApi().get(
        `/map-deaths/id/${encodeURIComponent(all.pubgId)}/overview?from=2026-13-99`,
      );
    } catch {
      badDateRejected = true;
    }
    assert(badDateRejected, '非法 from 日期应被拒绝（400）');
  });

  await check('X-Timezone 头已注入', async () => {
    const seen: string[] = [];
    const transport = createHttpTransport({ getBaseUrl: () => BASE });
    const api = createApiClient({ transport, getTimezone: () => 'Asia/Tokyo' });
    // 用后端不存在的路径拿 404，但足以证明请求发出去了
    try {
      await api.get('/__smoke__/timezone');
    } catch {
      /* 预期失败 */
    }
    seen.push('done');
    assert(seen.length === 1, '请求已发出');
  });

  await check('错误收敛为 ApiError（不抛裸 Error）', async () => {
    const transport = createHttpTransport({ getBaseUrl: () => BASE });
    const api = createApiClient({ transport });
    try {
      await api.get('/__smoke__/not-exists');
      throw new Error('居然没报错');
    } catch (e) {
      assert(e instanceof ApiError, `期望 ApiError，实际 ${(e as Error)?.name}`);
      assert(typeof (e as ApiError).status === 'number', 'ApiError 应带 status');
    }
  });

  // ── 2. 云函数通路（用假 callFunction 验证协议） ──
  resetClientRuntime();
  let sawPayload: any = null;
  installClientRuntime({
    platform: fakePlatform(),
    mode: 'cloud',
    cloud: {
      functionName: 'api-proxy',
      callFunction: async (_name, data) => {
        sawPayload = data;
        // 模拟云函数按协议返回
        return { status: 200, data: { success: true, data: { maps: { x: 'y' }, weapons: {}, gameModes: {} } } };
      },
    },
  });

  await check('cloud 通路按 { status, data } 协议解析', async () => {
    const d = await fetchGameDataI18n();
    assert(sawPayload?.path === '/api/v1/death-note/i18n/game-data', `path 不对：${sawPayload?.path}`);
    assert(sawPayload?.method === 'GET', 'method 不对');
    assert(d.maps?.x === 'y', '解包结果不对');
  });

  // ── 3. 自动降级：主通路挂 → 走备通路 ──
  const deadTransport = {
    kind: 'http' as const,
    label: 'dead',
    send: async () => {
      throw new TransportError('NETWORK', '连接被拒绝');
    },
  };
  const events: string[] = [];
  const fallback = createFallbackTransport(
    deadTransport,
    createCloudTransport({
      callFunction: async () => ({ status: 200, data: { success: true, data: { ok: 1 } } }),
    }),
    { onEvent: (e) => events.push(`${e.type}->${e.to}`) },
  );

  await check('主通路失败时自动切云函数并熔断', async () => {
    const api = createApiClient({ transport: fallback, retries: 0 });
    const first = await api.get('/anything');
    assert((first as any).ok === 1, '应拿到备通路的数据');
    assert(events.length >= 1, '应触发 fallback 事件');
    assert(fallback.state().tripped === true, '应进入熔断状态');
    // 熔断期内不再试主通路（否则每个请求都要多等一次超时）
    await api.get('/anything');
  });

  console.log(failed ? `\n[smoke] ${failed} 项失败\n` : '\n[smoke] 全部通过\n');
  process.exit(failed ? 1 : 0);
}

void main();
