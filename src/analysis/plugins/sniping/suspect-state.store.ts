import { PrismaService } from '../../../prisma/prisma.service';
import { chunkIdsIn } from '../../../common/query-shape.util';
import type { SuspectState } from './core/online';

/**
 * 算法状态的持久化层。
 *
 * ## 为什么要有这一层
 *
 * 原来是 `analysis-state/<targetId>.state.gz`：每次 ingest 都要把**全部**
 * 21.5 万嫌疑人反序列化（258MB JSON、2 秒）再序列化回去。而一场比赛只涉及
 * 约 46~100 个嫌疑人 —— 开销和实际工作量差了两个数量级。
 *
 * 改成按行存储后：
 *   每场读 ~100 行（约 100KB）→ 计算 → 写回这 100 行
 *
 * 磁盘总量还是 250MB 量级（每人约 1KB JSON），但 IO 和内存峰值都降下来了。
 *
 * ## 为什么 state 存整段 JSON 而不是拆 40 个列
 *
 *   · 算法字段还在演进，拆列意味着每加一个字段就要迁移
 *   · 这里不需要按字段查询（对外查询走 sniper_suspects 物化表）
 *   · 单行 1KB，按行读写的成本可以忽略
 *
 * 冗余列（matches / specMatches / llr / sessionXxx / lastSeenAt）只用于
 * 批量 UPDATE 和过滤，值与 JSON 内同名字段保持一致。
 */

/** 一次最多写多少行（SQLite 有变量数上限，967 个参数） */
const WRITE_CHUNK = 300;

/**
 * 加载指定嫌疑人的状态。
 *
 * 调用方传入「本场同场者」的 userId 列表，只把这批人读进内存。
 * 库里没有的人不会出现在返回的 Map 里 —— ingest 遇到未命中的 userId 会
 * 自动创建新状态（与原来 suspects 为空时新建的行为一致）。
 */
export async function loadSuspectStates(
  prisma: PrismaService,
  targetId: number,
  userIds: string[],
): Promise<Map<string, SuspectState>> {
  const out = new Map<string, SuspectState>();
  if (!userIds.length) return out;

  const uniq = [...new Set(userIds)];
  // 固定分块（450，不足补哨兵）：一是控制单条 SQL 的参数数量，二是让 `in`
  // 的占位符个数恒定 —— 否则每场人数不同，Prisma 的 query plan cache
  // 每场新增一个 key（见 query-shape.util.ts）。
  const CHUNK = 450;
  for (const chunk of chunkIdsIn(uniq, CHUNK)) {
    const rows = await prisma.client.sniperSuspectState.findMany({
      where: { targetId, suspectUserId: { in: chunk } },
      select: { suspectUserId: true, state: true },
    });
    for (const r of rows) {
      try {
        const st = JSON.parse(r.state) as SuspectState;
        if (!st.userId) st.userId = r.suspectUserId;
        out.set(r.suspectUserId, st);
      } catch {
        // 单行损坏不影响整批：当作没有这个人的状态，后续会重建
      }
    }
  }
  return out;
}

export function buildSaveSuspectStatesOps(
  client: any,
  targetId: number,
  states: Iterable<SuspectState>,
): any[] {
  const list = [...states];
  if (!list.length) return [];

  // 用 deleteMany + createMany 而不是手写多值 UPSERT。
  //
  // 实测 300 行（方案对比）：
  //   单条多值 UPSERT（raw）     15.3ms
  //   300 次 upsert（纯 Prisma）  71.5ms   ← 慢 4.7 倍
  //   deleteMany + createMany     18.6ms   ← 只慢 22%  ✅
  //
  // 为什么行得通：deleteMany 只删 `suspectUserId in (...)` 这一批，
  // 不会碰其他行；两个操作在同一事务里，createMany 失败会一起回滚。
  //
  // 并发安全：本项目已强制 connection_limit=1，ingest 是串行的，
  // 不存在两个事务同时删同一批的情况。
  const ops: any[] = [];
  for (let i = 0; i < list.length; i += WRITE_CHUNK) {
    const chunk = list.slice(i, i + WRITE_CHUNK);
    const payload = chunk.map((st) => ({
      targetId,
      suspectUserId: st.userId,
      state: JSON.stringify(st),
    }));
    // deleteMany 的 `in` 也补齐到 WRITE_CHUNK：长度恒定 → SQL 形状恒定
    const inChunk = chunkIdsIn(
      chunk.map((st) => st.userId),
      WRITE_CHUNK,
    )[0];
    ops.push(
      client.sniperSuspectState.deleteMany({
        where: { targetId, suspectUserId: { in: inChunk } },
      }),
    );
    ops.push(client.sniperSuspectState.createMany({ data: payload }));
  }
  return ops;
}

/** 全局计数的 UPSERT（同样是 PrismaPromise，可并入事务） */
export function buildSaveDetectorStatsOp(
  client: any,
  targetId: number,
  st: {
    processed: number;
    sessionId: number;
    lastMatchAt: number | null;
    clockAt: number | null;
  },
): any {
  // 原来手写 UPSERT。改成 Prisma upsert —— BigInt 列直接传 number 会被拒，
  // 需要转成 BigInt 或用 null。
  const data = {
    processed: st.processed,
    sessionId: st.sessionId,
    lastMatchAt:
      st.lastMatchAt === null ? null : BigInt(Math.trunc(st.lastMatchAt)),
    clockAt: st.clockAt === null ? null : BigInt(Math.trunc(st.clockAt)),
  };
  return client.sniperDetectorStats.upsert({
    where: { targetId },
    create: { targetId, ...data },
    update: data,
  });
}

/** 标记已处理（PrismaPromise，可并入事务） */
export function buildMarkIngestedOp(
  client: any,
  targetId: number,
  matchId: string,
): any {
  // 原来用 `INSERT OR IGNORE`（SQLite 方言）。改成 upsert：
  // 语义等价（已存在就什么都不做），且 Prisma 全 provider 支持。
  return client.sniperIngested.upsert({
    where: { targetId_matchId: { targetId, matchId } },
    create: { targetId, matchId },
    update: {},
  });
}

/** 清空某 target 的全部状态（重建/删除玩家时用） */
export async function clearSuspectStates(
  prisma: PrismaService,
  targetId: number,
): Promise<number> {
  const r = await prisma.client.sniperSuspectState.deleteMany({
    where: { targetId },
  });
  return r.count;
}

/**
 * 读取检测器全局状态；没有则返回 null。
 *
 * ⚠️ 这里**不能**用 `$queryRawUnsafe`：`lastMatchAt` / `clockAt` 允许为 NULL，
 * 而 Prisma 的 SQLite raw query 无法推断 NULL 的类型，会抛出
 * `Code: N/A / Message: N/A`（实测：只查有值的 processed/sessionId 正常，
 * 一旦带上这两个 NULL 列就必失败）。这个错误没有任何细节，排查了很久。
 *
 * 改用 ORM 查询后 Prisma 走 schema 的类型信息，NULL 正常映射成 null。
 */
export async function loadDetectorStats(
  prisma: PrismaService,
  targetId: number,
): Promise<{
  processed: number;
  sessionId: number;
  lastMatchAt: number | null;
  clockAt: number | null;
} | null> {
  const r = await prisma.client.sniperDetectorStats.findUnique({
    where: { targetId },
  });
  if (!r) return null;
  // BigInt → number：毫秒时间戳（1.7e12）在 Number 的安全整数范围内
  return {
    processed: r.processed ?? 0,
    sessionId: r.sessionId ?? 0,
    lastMatchAt: r.lastMatchAt === null ? null : Number(r.lastMatchAt),
    clockAt: r.clockAt === null ? null : Number(r.clockAt),
  };
}

/** 写入检测器全局状态 */
export async function saveDetectorStats(
  prisma: PrismaService,
  targetId: number,
  st: {
    processed: number;
    sessionId: number;
    lastMatchAt: number | null;
    clockAt: number | null;
  },
): Promise<void> {
  const data = {
    processed: st.processed,
    sessionId: st.sessionId,
    lastMatchAt:
      st.lastMatchAt === null ? null : BigInt(Math.trunc(st.lastMatchAt)),
    clockAt: st.clockAt === null ? null : BigInt(Math.trunc(st.clockAt)),
  };
  await prisma.client.sniperDetectorStats.upsert({
    where: { targetId },
    create: { targetId, ...data },
    update: data,
  });
}

export async function isMatchIngested(
  prisma: PrismaService,
  targetId: number,
  matchId: string,
): Promise<boolean> {
  const r = await prisma.client.sniperIngested.findUnique({
    where: { targetId_matchId: { targetId, matchId } },
    select: { matchId: true },
  });
  return !!r;
}

/** 标记这场已处理 */
export async function markMatchIngested(
  prisma: PrismaService,
  targetId: number,
  matchId: string,
): Promise<void> {
  await prisma.client.sniperIngested.upsert({
    where: { targetId_matchId: { targetId, matchId } },
    create: { targetId, matchId },
    update: {},
  });
}

/** 清空幂等集合（重建时） */
export async function clearIngested(
  prisma: PrismaService,
  targetId: number,
): Promise<number> {
  const r = await prisma.client.sniperIngested.deleteMany({
    where: { targetId },
  });
  return r.count;
}
