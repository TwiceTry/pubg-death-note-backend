<template>
  <button
    type="button"
    class="ad-copy"
    :class="{ 'is-copied': copied }"
    :title="title || label || t('common.copy')"
    :aria-label="title || label || t('common.copy')"
    :disabled="!text"
    @click.stop.prevent="copy"
  >
    {{ copied ? t('common.copied') : label || t('common.copy') }}
  </button>
</template>

<script setup lang="ts">
/**
 * 通用「复制」小按钮（管理端各数据页共用）。
 *
 * 交互与比赛页的复制 ID 保持一致：点击后短暂显示「已复制」，
 * 不弹 toast；`@click.stop.prevent` 防止嵌在行/链接里时冒泡触发跳转。
 * 非安全上下文（局域网 http 部署）下 navigator.clipboard 不可用，
 * 回退到临时 textarea + execCommand('copy')。
 */
import { onBeforeUnmount, ref } from 'vue';
import { t } from '@/i18n';

const props = withDefaults(
  defineProps<{
    text?: string | null;
    /** 按钮文案；默认「复制」 */
    label?: string;
    /** hover / 无障碍说明（如「复制昵称」） */
    title?: string;
  }>(),
  { text: '', label: '', title: '' },
);

const copied = ref(false);
let timer: ReturnType<typeof setTimeout> | null = null;

async function copy(): Promise<void> {
  const value = props.text ?? '';
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // 无剪贴板权限（http 局域网等）时退回旧接口
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch {
      /* 复制失败不阻断查看 */
    }
    ta.remove();
  }
  copied.value = true;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    copied.value = false;
  }, 1500);
}

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
});
</script>

<style scoped>
.ad-copy {
  appearance: none;
  border: 0;
  padding: 0;
  background: transparent;
  font: inherit;
  font-size: 11px;
  color: var(--violet);
  cursor: pointer;
  white-space: nowrap;
}

.ad-copy:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.ad-copy.is-copied {
  color: var(--ok);
  text-decoration: none;
}

.ad-copy:disabled {
  opacity: 0.45;
  cursor: default;
  text-decoration: none;
}
</style>
