import { PrismaService } from '../prisma/prisma.service';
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
const WRITE_CHUNK = 100;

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
  for (let i = 0; i < uniq.length; i += WRITE_CHUNK) {
    const chunk = uniq.slice(i, i + WRITE_CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    let rows: Array<{ suspectUserId: string; state: string }>;
    try {
      rows = await prisma.rawQuery<Array<{ suspectUserId: string; state: string }>>(
        `SELECT suspectUserId, state FROM sniper_suspect_state
         WHERE targetId = ? AND suspectUserId IN (${placeholders})`,
        targetId,
        ...chunk,
      );
    } catch (e) {
      // Prisma 对某些参数问题只给 "Code: N/A / Message: N/A"，不带上下文，
      // 这里把关键信息补出来（重启排查时能直接看到是哪次调用炸的）
      throw new Error(
        `loadSuspectStates 失败 target=${targetId}(${typeof targetId}) ` +
          `chunk=${chunk.length} placeholders=${placeholders.length} ` +
          `sample=[${chunk.slice(0, 3).join(',')}] :: ${(e as Error)?.message}`,
      );
    }
    for (const r of rows || []) {
      try {
        const st = JSON.parse(r.state) as SuspectState;
        // 兜底：JSON 里缺 userId 时用列值补，避免下游按 undefined 建键
        if (!st.userId) st.userId = r.suspectUserId;
        out.set(r.suspectUserId, st);
      } catch {
        // 单行损坏不影响整批：当作没有这个人的状态，后续会重建
      }
    }
  }
  return out;
}

/** 写回一批状态（UPSERT）。只写调用方给出的这几个，不碰其他人。 */
export async function saveSuspectStates(
  prisma: PrismaService,
  targetId: number,
  states: Iterable<SuspectState>,
): Promise<number> {
  const list = [...states];
  if (!list.length) return 0;

  let written = 0;
  for (let i = 0; i < list.length; i += WRITE_CHUNK) {
    const chunk = list.slice(i, i + WRITE_CHUNK);
    // 一条多值 UPSERT，避免 N 次往返。
    // 7 个参数/行 × 100 行 = 700，在 SQLite 的 967 上限内。
    const values = chunk
      .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .join(',');
    const params: unknown[] = [];
    for (const s of chunk) {
      params.push(
        targetId,
        s.userId,
        JSON.stringify(s),
        s.matches ?? 0,
        s.specMatches ?? 0,
        s.llr ?? 0,
        s.sessionMatches ?? 0,
        s.sessionContacts ?? 0,
        s.lastSeenAt ? Date.parse(String(s.lastSeenAt)) || 0 : 0,
      );
    }
    await prisma.rawExecute(
      `INSERT INTO sniper_suspect_state
         (targetId, suspectUserId, state, matches, specMatches, llr, sessionMatches, sessionContacts, lastSeenAt)
       VALUES ${values}
       ON CONFLICT(targetId, suspectUserId) DO UPDATE SET
         state = excluded.state,
         matches = excluded.matches,
         specMatches = excluded.specMatches,
         llr = excluded.llr,
         sessionMatches = excluded.sessionMatches,
         sessionContacts = excluded.sessionContacts,
         lastSeenAt = excluded.lastSeenAt`,
      ...params,
    );
    written += chunk.length;
  }
  return written;
}

/**
 * 构造状态 UPSERT 的 PrismaPromise 数组，供调用方并入**已有事务**。
 *
 * 为什么不在这里直接执行：SQLite 单写者，每多一个写事务就多一次抢锁。
 * 实测每场额外加 3 个写事务后，`parseAndSaveKillEvents` 的大事务开始
 * 报 `database is locked`。合并进 persist 那个事务就没有额外竞争。
 *
 * 前提：client 必须是事务客户端（或 prisma.client），$executeRawUnsafe
 * 返回 PrismaPromise 才会真正参与事务。
 */
export function buildSaveSuspectStatesOps(
  client: { $executeRawUnsafe: (q: string, ...p: any[]) => any },
  targetId: number,
  states: Iterable<SuspectState>,
): any[] {
  const list = [...states];
  if (!list.length) return [];

  const ops: any[] = [];
  for (let i = 0; i < list.length; i += WRITE_CHUNK) {
    const chunk = list.slice(i, i + WRITE_CHUNK);
    const values = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(',');
    const params: unknown[] = [];
    for (const st of chunk) {
      params.push(
        targetId,
        st.userId,
        JSON.stringify(st),
        st.matches ?? 0,
        st.specMatches ?? 0,
        st.llr ?? 0,
        st.sessionMatches ?? 0,
        st.sessionContacts ?? 0,
        st.lastSeenAt ? Date.parse(String(st.lastSeenAt)) || 0 : 0,
      );
    }
    ops.push(
      client.$executeRawUnsafe(
        `INSERT INTO sniper_suspect_state
           (targetId, suspectUserId, state, matches, specMatches, llr, sessionMatches, sessionContacts, lastSeenAt)
         VALUES ${values}
         ON CONFLICT(targetId, suspectUserId) DO UPDATE SET
           state = excluded.state,
           matches = excluded.matches,
           specMatches = excluded.specMatches,
           llr = excluded.llr,
           sessionMatches = excluded.sessionMatches,
           sessionContacts = excluded.sessionContacts,
           lastSeenAt = excluded.lastSeenAt`,
        ...params,
      ),
    );
  }
  return ops;
}

/** 全局计数的 UPSERT（同样是 PrismaPromise，可并入事务） */
export function buildSaveDetectorStatsOp(
  client: { $executeRawUnsafe: (q: string, ...p: any[]) => any },
  targetId: number,
  st: { processed: number; sessionId: number; lastMatchAt: number | null; clockAt: number | null },
): any {
  return client.$executeRawUnsafe(
    `INSERT INTO sniper_detector_stats (targetId, processed, sessionId, lastMatchAt, clockAt)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(targetId) DO UPDATE SET
       processed = excluded.processed,
       sessionId = excluded.sessionId,
       lastMatchAt = excluded.lastMatchAt,
       clockAt = excluded.clockAt`,
    targetId,
    st.processed,
    st.sessionId,
    st.lastMatchAt,
    st.clockAt,
  );
}

/** 标记已处理（PrismaPromise，可并入事务） */
export function buildMarkIngestedOp(
  client: { $executeRawUnsafe: (q: string, ...p: any[]) => any },
  targetId: number,
  matchId: string,
): any {
  return client.$executeRawUnsafe(
    `INSERT OR IGNORE INTO sniper_ingested (targetId, matchId) VALUES (?, ?)`,
    targetId,
    matchId,
  );
}

/**
 * 换时段：把所有嫌疑人的会话计数清零。
 *
 * 原来是 `for (const st of Object.values(state.suspects))` 遍历 21.5 万个对象；
 * 现在一条 UPDATE 就够，而且比遍历快得多。
 */
export async function resetAllSessions(prisma: PrismaService, targetId: number): Promise<void> {
  await prisma.rawExecute(
    `UPDATE sniper_suspect_state
        SET sessionMatches = 0, sessionContacts = 0
      WHERE targetId = ?`,
    targetId,
  );
}

/** 清空某 target 的全部状态（重建/删除玩家时用） */
export async function clearSuspectStates(prisma: PrismaService, targetId: number): Promise<number> {
  return prisma.rawExecute(`DELETE FROM sniper_suspect_state WHERE targetId = ?`, targetId);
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
): Promise<{ processed: number; sessionId: number; lastMatchAt: number | null; clockAt: number | null } | null> {
  const r = await prisma.client.sniperDetectorStats.findUnique({ where: { targetId } });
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
  s: { processed: number; sessionId: number; lastMatchAt: number | null; clockAt: number | null },
): Promise<void> {
  await prisma.rawExecute(
    `INSERT INTO sniper_detector_stats (targetId, processed, sessionId, lastMatchAt, clockAt)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(targetId) DO UPDATE SET
       processed = excluded.processed,
       sessionId = excluded.sessionId,
       lastMatchAt = excluded.lastMatchAt,
       clockAt = excluded.clockAt`,
    targetId,
    s.processed,
    s.sessionId,
    s.lastMatchAt,
    s.clockAt,
  );
}

/** 这场处理过没有（替代 detector 内部的 ingested Set） */
export async function isMatchIngested(
  prisma: PrismaService,
  targetId: number,
  matchId: string,
): Promise<boolean> {
  let rows: Array<{ one: number }>;
  try {
    rows = await prisma.rawQuery<Array<{ one: number }>>(
      `SELECT 1 AS one FROM sniper_ingested WHERE targetId = ? AND matchId = ?`,
      targetId,
      matchId,
    );
  } catch (e) {
    throw new Error(
      `isMatchIngested 失败 target=${targetId}(${typeof targetId}) ` +
        `matchId=${matchId}(${typeof matchId}) :: ${(e as Error)?.message}`,
    );
  }
  return !!rows?.length;
}

/** 标记这场已处理 */
export async function markMatchIngested(
  prisma: PrismaService,
  targetId: number,
  matchId: string,
): Promise<void> {
  await prisma.rawExecute(
    `INSERT OR IGNORE INTO sniper_ingested (targetId, matchId) VALUES (?, ?)`,
    targetId,
    matchId,
  );
}

/** 清空幂等集合（重建时） */
export async function clearIngested(prisma: PrismaService, targetId: number): Promise<number> {
  return prisma.rawExecute(`DELETE FROM sniper_ingested WHERE targetId = ?`, targetId);
}
