<template>
  <transition name="slide">
    <div v-if="open" class="backdrop" @mousedown.self="close">
      <aside
        ref="panelEl"
        class="drawer"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
        @keydown.esc.stop.prevent="close"
      >
        <header class="head">
          <div class="head-main">
            <h2 class="title">{{ title }}</h2>
            <p v-if="sub" class="sub">{{ sub }}</p>
          </div>
          <button class="x" type="button" aria-label="关闭" @click="close">✕</button>
        </header>

        <div class="body"><slot /></div>

        <footer v-if="$slots.foot" class="foot"><slot name="foot" /></footer>
      </aside>
    </div>
  </transition>
</template>

<script setup lang="ts">
/**
 * 右侧抽屉。用于「从汇总数字下钻到明细」。
 *
 * ## 为什么不用对话框
 *
 * 概览页的「高度可疑 34」下钻后是一个**需要滚动、需要分页、可能两百行**的
 * 列表。对话框装在页面中间，高度受限，看起来像临时弹窗；
 * 抽屉靠右展开，读起来仍像是在「同一个页面里往下翻一层」。
 *
 * ## 为什么不用子路由
 *
 * 下钻只是「看一眼明细」，看完就关上，不该改变 URL、
 * 也不该在浏览器前进后退里留下痕迹。抽屉更轻。
 *
 * 交互同 AdConfirm：点遮罩关闭、Esc 关闭、打开即聚焦（键盘可操作）。
 */
import { nextTick, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  title: string
  /** 一行说明（例如「34 条判定 · 33 个账号」） */
  sub?: string
}>()

const emit = defineEmits<{ close: [] }>()

const panelEl = ref<HTMLElement | null>(null)
/** 打开前的焦点元素：关闭后还回去（审计 A9） */
let prevFocus: HTMLElement | null = null

function close() {
  emit('close')
}

watch(
  () => props.open,
  async (v) => {
    if (v) {
      prevFocus = (document.activeElement as HTMLElement | null) ?? null
      await nextTick()
      panelEl.value?.focus()
      return
    }
    // 关闭：焦点还给触发按钮
    prevFocus?.focus?.()
    prevFocus = null
  },
)
</script>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  justify-content: flex-end;
  background: rgba(21, 15, 35, 0.32);
}

.drawer {
  display: flex;
  flex-direction: column;
  width: min(760px, 92vw);
  height: 100%;
  background: var(--surface);
  border-left: 1px solid var(--hairline);
  box-shadow: var(--shadow-2);
  outline: none;
}

.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 20px 20px 14px;
  border-bottom: 1px solid var(--hairline);
}

.head-main {
  min-width: 0;
}

.title {
  margin: 0;
  font-size: var(--t-md);
  font-weight: var(--w-semi);
  color: var(--ink);
  line-height: 1.4;
}

.sub {
  margin: 4px 0 0;
  font-size: var(--t-xs);
  color: var(--ink-3);
}

.x {
  flex: none;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border: none;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-3);
  font-size: 13px;
  cursor: pointer;
  transition: background var(--ease), color var(--ease);
}

.x:hover {
  background: var(--hover);
  color: var(--ink);
}

.body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0 20px;
}

.foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-top: 1px solid var(--hairline);
  background: var(--surface-2);
}

.slide-enter-active,
.slide-leave-active {
  transition: opacity 160ms ease;
}
.slide-enter-active .drawer,
.slide-leave-active .drawer {
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
}
.slide-enter-from,
.slide-leave-to {
  opacity: 0;
}
.slide-enter-from .drawer,
.slide-leave-to .drawer {
  transform: translateX(24px);
}
</style>
