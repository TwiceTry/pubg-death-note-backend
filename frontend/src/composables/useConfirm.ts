import { reactive } from 'vue';

/**
 * Promise 化的确认框：`if (!(await confirmDialog({...}))) return`。
 *
 * ## 为什么不用 window.confirm
 *
 *   · 浏览器原生的 confirm 无法样式化，和界面其他部分完全割裂
 *   · 它是**同步阻塞**的：弹窗期间整个页面冻结，动画和进度条都停住
 *   · 无法承载「多行说明 + 危险等级 + 影响范围」，而这个项目里删除玩家
 *     恰恰需要说清楚「比赛数据保留、生成记录删除」
 *   · 移动端/内嵌浏览器里样式更不可控
 *
 * 这里只存状态，弹窗本身是 `AdConfirm.vue`（挂在 AdminLayout 上，全站一个）。
 */

export interface ConfirmOptions {
  title: string;
  /** 允许 \n 换行，用于列影响范围 */
  message?: string;
  confirmText?: string;
  cancelText?: string;
  /** 危险动作：确认按钮变红 */
  danger?: boolean;
  /**
   * 要求用户**手打这个字符串**才能确认。
   *
   * 用于「不可逆 + 影响面大」的操作（清空整个插件的数据）——
   * 光点一下「确认」太容易误触，敲一遍名字能让人停一秒。
   */
  requireInput?: string;
}

interface ConfirmState extends ConfirmOptions {
  open: boolean;
  /** 用户当前输入（和 `requireInput` 比对） */
  input: string;
  resolve: ((ok: boolean) => void) | null;
}

export const confirmState = reactive<ConfirmState>({
  open: false,
  title: '',
  message: '',
  confirmText: '确定',
  cancelText: '取消',
  danger: false,
  requireInput: undefined,
  input: '',
  resolve: null,
});

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  // 上一个还没关就当作取消，避免 resolve 悬挂
  confirmState.resolve?.(false);
  confirmState.open = true;
  confirmState.title = opts.title;
  confirmState.message = opts.message ?? '';
  confirmState.confirmText = opts.confirmText ?? '确定';
  confirmState.cancelText = opts.cancelText ?? '取消';
  confirmState.danger = opts.danger ?? false;
  confirmState.requireInput = opts.requireInput;
  // 每次重置，避免上一次输入残留
  confirmState.input = '';

  return new Promise<boolean>((resolve) => {
    confirmState.resolve = resolve;
  });
}

export function settleConfirm(ok: boolean) {
  confirmState.open = false;
  const r = confirmState.resolve;
  confirmState.resolve = null;
  r?.(ok);
}
