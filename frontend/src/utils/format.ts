/**
 * 展示层格式化（纯函数，不依赖 Vue）。
 *
 * 这些逻辑原来散在 6 个视图里各写了一份（`fmt` / `shortTs` / `fmtBytes` / `short`），
 * 逐字相同或只差一位小数 —— 统一收拢到这里。
 */

/**
 * ISO 时刻 → `MM-DD HH:mm`（浏览器时区）。
 *
 * 空值 / 无效日期返回 `—`（表格里统一用这个占位，不要写死 `-`）。
 * `sv-SE` 的 `toLocaleString` 是 `YYYY-MM-DD HH:mm:ss`，切 `[5, 16)` 即得 `MM-DD HH:mm`。
 */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

/** 字节数 → `1.2 KB` / `3.4 MB` */
export function fmtBytes(n: number): string {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 长 id → 缩短（首 12 + 尾 8），避免把表格列撑爆；完整值放 `title` */
export function shortenId(id: string): string {
  return id.length > 24 ? `${id.slice(0, 12)}…${id.slice(-8)}` : id;
}

/**
 * 数量加千分位（展示审计 F5：全站数字展示统一走这里）。
 *
 * 非数字（例如插件给的字符串指标）原样返回；空值统一用 `—`。
 */
export function formatNumber(n: number | string | null | undefined): string {
  if (n == null || n === '') return '—';
  const num = typeof n === 'number' ? n : Number(n);
  if (!Number.isFinite(num)) return String(n);
  return num.toLocaleString('zh-CN');
}
