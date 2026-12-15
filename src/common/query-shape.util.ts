/**
 * Prisma 查询计划缓存的「形状稳定」工具。
 *
 * ## 为什么需要
 *
 * Prisma 7 的 query plan cache 以**参数化后的查询结构**为 key：`in: [...]` 的
 * 占位符个数、`OR: [...]` 的条数、`$transaction([...])` 里 batch 的语句数都会进入
 * key。这些数组的业务长度每场不同 → 每场一个新 key → 缓存被不断挤出、重新编译，
 * 还会留下大量 plan（SQL 文本 + 编译中间对象）占内存。
 *
 * 解决方式（**零 raw SQL**，全部走 Prisma API）：
 *
 * · 数组按**固定大小**切片，最后一块用哨兵补齐到同样长度 → 每个调用点的 SQL
 *   形状只有 1 种；
 * · $transaction 的数组式调用改成交互式事务里逐条 await（每条语句形状固定）。
 *
 * 哨兵值不会命中任何真实数据：字符串 id 都是非空且不含 `\u0000`，数字 id 是正数。
 */

/** 字符串 `in` 列表的默认分块大小 */
export const IN_CHUNK = 100;

/** 补齐用的哨兵（字符串） */
const PAD_STRING = '\u0000__plan_pad__';
/** 补齐用的哨兵（数字） */
const PAD_NUMBER = -1;

/**
 * 把数组切成固定大小的块；最后一块用 `pad` 补齐到 `size`。
 * 空数组返回 `[]`（调用方需自行判断）。
 */
export function chunkFixed<T>(arr: T[], size: number, pad: T): T[][] {
  if (!arr.length) return [];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    const chunk = arr.slice(i, i + size);
    while (chunk.length < size) chunk.push(pad);
    out.push(chunk);
  }
  return out;
}

/** 字符串 id 的 `in` 列表 → 固定长度的块（不足补哨兵） */
export function chunkIdsIn(ids: string[], size: number = IN_CHUNK): string[][] {
  return chunkFixed(ids, size, PAD_STRING);
}

/** 数字 id 的 `in` 列表 → 固定长度的块（不足补哨兵） */
export function chunkIntsIn(
  ids: number[],
  size: number = IN_CHUNK,
): number[][] {
  return chunkFixed(ids, size, PAD_NUMBER);
}

/** `OR: [{ pubgId, nickname }, ...]` 这类对象数组的固定分块 */
export function chunkOrPairs(
  pairs: Array<{ pubgId: string; nickname: string }>,
  size: number = IN_CHUNK,
): Array<Array<{ pubgId: string; nickname: string }>> {
  return chunkFixed(pairs, size, {
    pubgId: PAD_STRING,
    nickname: PAD_STRING,
  });
}
