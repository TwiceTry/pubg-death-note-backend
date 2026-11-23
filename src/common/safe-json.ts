/**
 * 安全解析「存在 TEXT 列里的 JSON 字符串」。
 *
 * ## 为什么需要
 *
 * SQLite 没有 JSON 类型，`processedMatches` / `scopeUsers` / `state` /
 * `result` 这类字段都是 `String`，只能自己 `JSON.parse`。
 * 而 `JSON.parse` 对任何不合法输入都抛 `SyntaxError` ——
 * 一条脏数据就能让整个接口 500，而且**列表页无法自我恢复**
 * （拿列表这个动作本身就炸了）。
 *
 * 脏数据怎么来的？手改过、某处忘了 `stringify`、多存了一层转义、
 * 空字符串（`''` 不是 `null`，`JSON.parse('')` 会抛）。
 *
 * ## 什么时候该用
 *
 * 「**解析失败可以退化成默认值、业务能继续**」的场合：
 *   · `processedMatches` 坏了 → 当作空数组，进度显示不完整但页面能开
 *   · `scopeUsers` 坏了 → 当作空数组，逐条配置展示不完整但能看
 *
 * ## 什么时候**不该**用
 *
 * 解析失败有**特定业务含义**、需要走不同分支的场合：
 *   · `suspect-state.store` 的 `state`：坏了要「跳过这个人、后续重建」，
 *     而不是「当成空状态」—— 空状态被当成真实状态会污染检测结果。
 *   · `scheduled-task` 的 `runScope`：坏了要「退回跑全部」，
 *     而不是「跑零个」—— 静默不跑比报错更难发现。
 *
 * 这两处保留各自的 try/catch，语义更清楚。
 *
 * @param raw 数据库读出来的原始字符串（可能是 null / undefined / ''）
 * @param fallback 解析失败时的默认值
 */
export function safeJsonParse<T>(
  raw: string | null | undefined,
  fallback: T,
): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    // `JSON.parse('null')` 得到 null —— 对调用方来说等同「没有值」
    return parsed === null ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}

/**
 * 解析「应该是字符串数组」的 TEXT 列。
 *
 * 比 `safeJsonParse<string[]>(raw, [])` 多一层校验：
 * 库里可能存成 `{"0":"a"}` 或 `"abc"`（历史上被写坏过），
 * 直接当数组用会在 `.filter()` / `.map()` 上炸。
 *
 * 只保留字符串元素 —— 数字/对象/null 一律丢掉，因为下游都是按
 * `account.xxx` 这类 userId 用的。
 */
export function safeJsonStringArray(raw: string | null | undefined): string[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((x): x is string => typeof x === 'string');
}
