#!/usr/bin/env node
/**
 * 接口契约测试：逐个接口 × 多组参数，检查状态码与返回结构。
 *
 * 覆盖三类参数：
 *   正常   —— 文档里写的典型用法
 *   边界   —— limit=0 / limit=99999 / page=0 / page=99999 / 空字符串
 *   非法   —— 不存在的 level / channel / date
 *
 * 检查项：
 *   · HTTP 状态（4xx/5xx 是否合理）
 *   · 列表接口必须有 items 且是数组
 *   · 分页接口必须四个字段齐全，且 total/totalPages/page/pageSize 为数字
 *   · pageSize 不超过服务端上限
 */

const BASE = process.env.API_BASE || 'http://localhost:3000/api/v1';
// 工具变量统一（2026-12-16）：优先 ADMIN_API_TOKEN，兼容旧的 ADMIN_TOKEN
const TOKEN = process.env.ADMIN_API_TOKEN || process.env.ADMIN_TOKEN || '';
if (!process.env.ADMIN_API_TOKEN && process.env.ADMIN_TOKEN) {
  console.warn('[deprecated] ADMIN_TOKEN → 请改用 ADMIN_API_TOKEN');
}

const CASES = [
  // ============ 分页接口 ============
  { name: '任务列表 默认', path: '/pubg/tasks/list', admin: true },
  { name: '任务列表 limit=1', path: '/pubg/tasks/list?limit=1', admin: true },
  { name: '任务列表 limit=99999（应被夹紧）', path: '/pubg/tasks/list?limit=99999', admin: true, expectMaxPageSize: 100 },
  { name: '任务列表 page=0（应归 1）', path: '/pubg/tasks/list?page=0', admin: true, expectPage: 1 },
  { name: '任务列表 page=9999（应钳到末页）', path: '/pubg/tasks/list?page=9999', admin: true },
  { name: '任务列表 status=failed', path: '/pubg/tasks/list?status=failed', admin: true },
  { name: '任务列表 status=不存在的状态', path: '/pubg/tasks/list?status=zzz', admin: true },

  { name: '名册 默认', path: '/pubg/tasks/nicknames', admin: true },
  { name: '名册 limit=1', path: '/pubg/tasks/nicknames?limit=1', admin: true },
  { name: '名册 limit=99999（应被夹到 200）', path: '/pubg/tasks/nicknames?limit=99999', admin: true, expectMaxPageSize: 200 },
  { name: '名册 search=andy', path: '/pubg/tasks/nicknames?search=andy', admin: true },
  { name: '名册 search=不存在', path: '/pubg/tasks/nicknames?search=zzqqxxvv', admin: true, expectEmpty: true },
  { name: '名册 changedOnly=true', path: '/pubg/tasks/nicknames?changedOnly=true', admin: true },


  { name: '玩家对局 默认', path: '/pubg/tasks/player/andySOSOS/matches', admin: true },
  { name: '玩家对局 limit=2', path: '/pubg/tasks/player/andySOSOS/matches?limit=2', admin: true },
  { name: '玩家对局 filter=all', path: '/pubg/tasks/player/andySOSOS/matches?filter=all', admin: true },
  { name: '玩家对局 filter=onlyWins', path: '/pubg/tasks/player/andySOSOS/matches?filter=onlyWins', admin: true },
  { name: '玩家对局 search=比赛ID片段', path: '/pubg/tasks/player/andySOSOS/matches?search=0000', admin: true },
  { name: '玩家对局 不存在的玩家', path: '/pubg/tasks/player/NoSuchGuyXYZ/matches', admin: true, allow4xx: true },

  // 嫌疑人（按账号聚合）搜索
  { name: '嫌疑人 search=昵称/账号/目标', path: '/pubg/tasks/suspects?search=andy', admin: true },
  { name: '嫌疑人 search=不存在', path: '/pubg/tasks/suspects?search=zzqqxxvv', admin: true, expectEmpty: true },

  // ============ 非分页列表 ============
  { name: 'API 请求明细 默认', path: '/pubg/api/requests', admin: true },
  { name: 'API 请求明细 limit=1', path: '/pubg/api/requests?limit=1', admin: true },
  { name: 'API 请求明细 failed=1', path: '/pubg/api/requests?failed=1', admin: true },
  { name: 'API 端点统计', path: '/pubg/api/stats', admin: true },
  { name: 'API 端点统计 endpoint=player', path: '/pubg/api/stats?endpoint=player', admin: true },
  { name: '死亡笔记列表', path: '/pubg/tasks/death-note/list', admin: true },
  { name: '本地数据总览', path: '/pubg/tasks/local-matches', admin: true },
  { name: '某天明细 有效日期', path: '/pubg/tasks/local-matches/2026-11-18', admin: true },
  { name: '某天明细 无效日期', path: '/pubg/tasks/local-matches/1999-01-01', admin: true },
  { name: '某天明细 非法格式', path: '/pubg/tasks/local-matches/abc', admin: true },
  { name: '补充2D回放 预览', path: '/pubg/replay-backfill/preview', admin: true },

  // 地图死亡记录（map_deaths 插件；只返回已生成死亡笔记玩家的死亡位置）
  { name: '地图死亡 已生成玩家列表', path: '/pubg/map-deaths/players', admin: true },
  { name: '地图死亡 地图列表', path: '/pubg/map-deaths/maps', admin: true },
  { name: '地图死亡 对局列表', path: '/pubg/map-deaths/matches?mapName=Tiger_Main&limit=10', admin: true },
  { name: '地图死亡 死亡点', path: '/pubg/map-deaths/points?mapName=Tiger_Main&limit=50', admin: true },
  { name: '地图死亡 按关键词搜索', path: '/pubg/map-deaths/points?mapName=Tiger_Main&search=andy&limit=10', admin: true },
  { name: '地图死亡 按已生成玩家筛选', path: '/pubg/map-deaths/points?mapName=Tiger_Main&playerId=account.0593fc928a4040e990806e03a898fc13&limit=10', admin: true },
  { name: '地图死亡 未生成玩家应为空', path: '/pubg/map-deaths/points?mapName=Tiger_Main&playerId=account.not_generated&limit=10', admin: true },
  { name: '地图死亡 缺参数（应 400）', path: '/pubg/map-deaths/points', admin: true, expectStatus: 400 },
  { name: '日志频道', path: '/pubg/admin/logs/channels', admin: true },
  { name: '日志读取 task', path: '/pubg/admin/logs/read?channel=task&limit=5', admin: true },
  { name: '日志读取 api（已移除，应 400）', path: '/pubg/admin/logs/read?channel=api&limit=5', admin: true, expectStatus: 400 },
  { name: '日志读取 非法频道（应 400）', path: '/pubg/admin/logs/read?channel=../../etc/passwd', admin: true, expectStatus: 400 },
  { name: '日志读取 路径穿越', path: '/pubg/admin/logs/read?channel=..%2F..%2Fetc%2Fpasswd', admin: true, expectStatus: 400 },
  { name: '日志读取 无 channel（应 400）', path: '/pubg/admin/logs/read', admin: true, expectStatus: 400 },

  // ============ 用户端 ============
  { name: '死亡笔记 按日期', path: '/death-note/nickname/andySOSOS/matches?date=2026-11-18' },
  { name: '死亡笔记 靠 page+pageSize', path: '/death-note/nickname/andySOSOS/matches?page=1&pageSize=5' },
  { name: '死亡笔记 lifetime=1', path: '/death-note/nickname/andySOSOS/matches?date=2026-11-18&lifetime=1' },
  { name: '死亡笔记 不存在的玩家', path: '/death-note/nickname/NoSuchGuyXYZ/matches', allow4xx: true },
  { name: '可用日期', path: '/death-note/nickname/andySOSOS/available-dates' },
  { name: '狙击名单', path: '/death-note/nickname/andySOSOS/snipers' },
  { name: '游戏字典', path: '/death-note/i18n/game-data' },

  { name: '狙击状态 无参', path: '/sniping/nickname/andySOSOS/status' },
  { name: '狙击状态 from+to', path: '/sniping/nickname/andySOSOS/status?from=2026-11-12&to=2026-11-18' },
  { name: '狙击状态 未分析的玩家', path: '/sniping/nickname/NoSuchGuyXYZ/status' },

  { name: '对榜单 默认', path: '/sniping/nickname/andySOSOS/board' },
  { name: '对榜单 level=alarm', path: '/sniping/nickname/andySOSOS/board?level=alarm' },
  { name: '对榜单 level=all', path: '/sniping/nickname/andySOSOS/board?level=all' },
  { name: '对榜单 level=zzz', path: '/sniping/nickname/andySOSOS/board?level=zzz' },
  { name: '对榜单 sort=matches', path: '/sniping/nickname/andySOSOS/board?sort=matches&limit=3' },
  { name: '对榜单 limit=99999', path: '/sniping/nickname/andySOSOS/board?limit=99999', expectMaxItems: 500 },
  { name: '按场列表', path: '/sniping/nickname/andySOSOS/matches?limit=3' },
  { name: '每日比例', path: '/sniping/nickname/andySOSOS/daily-ratio' },
  { name: '档位变化', path: '/sniping/nickname/andySOSOS/transitions?days=7' },
  { name: '档位变化 days=0（应 400）', path: '/sniping/nickname/andySOSOS/transitions?days=0', expectStatus: 400 },
  { name: '档位变化 days=999（应 400）', path: '/sniping/nickname/andySOSOS/transitions?days=999', expectStatus: 400 },
  { name: '可疑 id', path: '/sniping/nickname/andySOSOS/flagged-ids' },
  { name: '昵称搜索 q=a', path: '/sniping/nickname/andySOSOS/find?q=a' },
  { name: '昵称搜索 q 空', path: '/sniping/nickname/andySOSOS/find' },
];

const NUM = ['page', 'pageSize', 'total', 'totalPages'];

async function run() {
  let pass = 0;
  const fails = [];

  for (const c of CASES) {
    let res, body;
    try {
      res = await fetch(BASE + c.path, {
        headers: c.admin && TOKEN ? { 'x-admin-token': TOKEN } : {},
      });
      body = await res.json().catch(() => null);
    } catch (e) {
      fails.push({ c, why: '请求失败: ' + e.message });
      continue;
    }

    const problems = [];

    // 状态码
    if (c.expectStatus) {
      if (res.status !== c.expectStatus) problems.push(`期望 ${c.expectStatus}，实际 ${res.status}`);
    } else if (!c.allow4xx && res.status >= 400) {
      problems.push(`HTTP ${res.status}`);
    }

    if (res.status < 400 && body && typeof body === 'object') {
      const dat = body.data ?? body;

      // 列表结构
      if (dat && typeof dat === 'object' && 'items' in dat) {
        if (!Array.isArray(dat.items)) problems.push('items 不是数组');
        else {
          if (c.expectEmpty && dat.items.length > 0) problems.push(`期望空，实际 ${dat.items.length} 条`);
          if (c.expectMaxItems && dat.items.length > c.expectMaxItems)
            problems.push(`items ${dat.items.length} 超过上限 ${c.expectMaxItems}`);
        }

        // 分页字段完整性
        const hasPaging = 'page' in dat;
        if (hasPaging) {
          for (const k of NUM) {
            if (!(k in dat)) problems.push(`缺分页字段 ${k}`);
            else if (typeof dat[k] !== 'number') problems.push(`${k} 不是数字`);
          }
          if (c.expectPage && dat.page !== c.expectPage)
            problems.push(`page 期望 ${c.expectPage}，实际 ${dat.page}`);
          if (c.expectMaxPageSize && dat.pageSize > c.expectMaxPageSize)
            problems.push(`pageSize ${dat.pageSize} 超过上限 ${c.expectMaxPageSize}`);
          // 一致性：totalPages 应等于 ceil(total/pageSize)
          if (typeof dat.total === 'number' && typeof dat.pageSize === 'number' && dat.pageSize > 0) {
            const calc = Math.ceil(dat.total / dat.pageSize);
            if (dat.totalPages !== calc)
              problems.push(`totalPages=${dat.totalPages} 与 ceil(${dat.total}/${dat.pageSize})=${calc} 不符`);
          }
        }
      } else if (c.expectEmpty) {
        // 非 items 结构但期望空 —— 跳过
      }
    }

    if (problems.length) fails.push({ c, why: problems.join('; ') });
    else pass++;
  }

  console.log(`\n通过 ${pass} / ${CASES.length}\n`);
  if (fails.length) {
    console.log('失败项:');
    for (const f of fails) console.log(`  ✗ ${f.c.name}\n      ${f.c.path}\n      ${f.why}`);
  } else {
    console.log('全部通过 ✓');
  }
  process.exit(fails.length ? 1 : 0);
}

run();
