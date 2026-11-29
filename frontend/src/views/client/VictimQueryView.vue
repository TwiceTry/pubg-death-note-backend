<template>
  <div class="panel active" id="panel-victim">
    <!-- 和「排行榜」同一个头部结构：标题 + 副标题 + 右上角返回。
         原来这里是一个带图标的说明块 —— 标题已经说了这是「交手记录」，
         图标和那段话只是把标题再说一遍。 -->
    <AppPageHead
      title="交手记录"
      :sub="
        store.pageNickname
          ? `查看 ${store.pageNickname} 和另一位玩家之间的击杀往来`
          : '先查询死亡笔记，再挑一位玩家'
      "
    >
      <template #aside>
        <router-link
          v-if="store.pageNickname"
          class="view-link"
          :to="`/n/${encodeURIComponent(store.pageNickname)}`"
        >
          ← 返回 {{ store.pageNickname }} 的笔记
        </router-link>
      </template>
    </AppPageHead>

    <div class="form-group">
      <label>另一位玩家</label>
      <div class="input-wrap" ref="inputWrap">
        <input
          type="text"
          v-model="targetNickname"
          placeholder="输入昵称，支持曾用名"
          autocomplete="off"
          @keypress.enter="onEnter"
          @focus="reopenSuggest"
          @keydown.down.prevent="moveCursor(1)"
          @keydown.up.prevent="moveCursor(-1)"
          @keydown.esc="closeSuggest"
        />
        <!-- 候选：只提供昵称，点一下填进输入框 -->
        <div v-if="showSuggest" class="suggest">
          <div v-if="suggesting" class="sg-hint">搜索中…</div>
          <div v-else-if="!suggestions.length" class="sg-hint">
            没有找到和你交过手的人
          </div>
          <template v-else>
            <div
              v-for="(r, i) in suggestions"
              :key="r.userId"
              class="sg-item"
              :class="{ active: i === cursor }"
              @mouseenter="cursor = i"
              @mousedown.prevent="pickSuggestion(r)"
            >
              <span class="sg-name">{{ r.nickname }}</span>
            </div>
          </template>
        </div>
      </div>
    </div>
    <div class="victim-buttons">
      <AppButton variant="primary" :loading="loading" @click="queryVictim"
        >查询</AppButton
      >
    </div>

    <div class="result show" v-if="loading">
      <div class="page-sk">
        <div
          class="sk sk-line w40"
          style="height: 18px; margin-bottom: 12px"
        ></div>
        <div class="sk sk-line w80"></div>
        <div class="sk sk-line w60"></div>
      </div>
    </div>

    <div class="result show error" v-else-if="error">
      <div class="result-title">错误</div>
      <p>{{ error }}</p>
    </div>

    <!-- 互杀结果 -->
    <div class="result show success" v-else-if="victimResult">
      <div style="margin-top: 15px">
        <div class="result-title">
          {{ store.pageNickname }} vs {{ victimResult.targetName }}
        </div>
        <div class="vs-stats">
          <div class="vs-stat">
            <div class="vs-stat-value kills">{{ victimResult.myKills }}</div>
            <div class="vs-stat-label">
              {{ store.pageNickname }} 击杀 {{ victimResult.targetName }}
            </div>
          </div>
          <div class="vs-divider">VS</div>
          <div class="vs-stat">
            <div class="vs-stat-value deaths">
              {{ victimResult.theirKills }}
            </div>
            <div class="vs-stat-label">
              {{ victimResult.targetName }} 击杀 {{ store.pageNickname }}
            </div>
          </div>
        </div>

        <div class="vs-section" v-if="victimResult.myKillDetails.length > 0">
          <div class="vs-section-title kills">
            {{ store.pageNickname }} 击杀 {{ victimResult.targetName }} ({{
              victimResult.myKills
            }}次)
          </div>
          <KillItem
            v-for="(kill, idx) in victimResult.myKillDetails"
            :key="'my-' + idx"
            :item="kill"
          />
        </div>

        <div class="vs-section" v-if="victimResult.theirKillDetails.length > 0">
          <div class="vs-section-title deaths">
            {{ victimResult.targetName }} 击杀 {{ store.pageNickname }} ({{
              victimResult.theirKills
            }}次)
          </div>
          <KillItem
            v-for="(kill, idx) in victimResult.theirKillDetails"
            :key="'their-' + idx"
            :item="kill"
            :is-death="true"
          />
        </div>

        <div
          class="empty-state"
          v-if="victimResult.myKills === 0 && victimResult.theirKills === 0"
        >
          {{ store.pageNickname }} 和 {{ victimResult.targetName }} 没有交过手
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useDeathNoteStore } from '@/stores/death-note';
import AppButton from '@/components/ui/AppButton.vue';
import AppPageHead from '@/components/ui/AppPageHead.vue';
import { useToast } from '@/composables/useToast';
import { fetchVictimHistory, fetchKilledBy } from '@/api/death-note';
import { fetchOpponents, type OpponentRow } from '@/api/death-note';
import type { VsKillSummary, VictimResult } from '@/api/types';
import KillItem from '@/components/KillItem.vue';

const store = useDeathNoteStore();
const toast = useToast();

// 用 store 存输入：切到别的 tab 再回来不会清空
const targetNickname = computed({
  get: () => store.victimTarget,
  set: (v: string) => (store.victimTarget = v),
});
const loading = ref(false);
const error = ref('');

const victimResult = ref<VictimResult | null>(null);

// 查询 name 与 target 的相互击杀汇总
// ---------------- 防抖候选 ----------------
const suggestions = ref<OpponentRow[]>([]);
const suggesting = ref(false);
const showSuggest = ref(false);
/** 键盘上下键当前选中项 */
const cursor = ref(-1);
const inputWrap = ref<HTMLElement | null>(null);

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * 输入停顿 300ms 再查，避免每敲一个字符就打一次接口
 * （后端这一步要扫 13 万行历史表，单次约 67ms，不能按字符触发）。
 */
watch(targetNickname, (v) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  const q = (v || '').trim();
  if (!q) {
    suggestions.value = [];
    showSuggest.value = false;
    return;
  }
  debounceTimer = setTimeout(async () => {
    if (!store.pageNickname) return;
    suggesting.value = true;
    showSuggest.value = true;
    cursor.value = -1;
    try {
      // 「和我交过手的人」—— 来自 kill_events，不依赖狙击分析插件
      const res = await fetchOpponents(store.pageNickname, q);
      suggestions.value = res.items || [];
    } catch {
      suggestions.value = [];
    } finally {
      suggesting.value = false;
    }
  }, 300);
});

function reopenSuggest() {
  if (suggestions.value.length) showSuggest.value = true;
}

function closeSuggest() {
  showSuggest.value = false;
}

function moveCursor(delta: number) {
  if (!suggestions.value.length) return;
  const n = suggestions.value.length;
  cursor.value = (cursor.value + delta + n) % n;
}

/** 点候选：只把昵称填进输入框，不做其他动作 */
function pickSuggestion(r: OpponentRow) {
  targetNickname.value = r.nickname;
  showSuggest.value = false;
  cursor.value = -1;
}

/** 回车：优先用键盘选中的候选，否则走原有"精确匹配"逻辑 */
function onEnter() {
  if (
    showSuggest.value &&
    cursor.value >= 0 &&
    suggestions.value[cursor.value]
  ) {
    pickSuggestion(suggestions.value[cursor.value]);
    return;
  }
  queryVictim();
}

/** 点输入框以外的地方收起候选 */
function onDocClick(e: MouseEvent) {
  if (!showSuggest.value) return;
  if (inputWrap.value && !inputWrap.value.contains(e.target as Node)) {
    showSuggest.value = false;
  }
}
onMounted(() => document.addEventListener('mousedown', onDocClick));
onUnmounted(() => {
  document.removeEventListener('mousedown', onDocClick);
  if (debounceTimer) clearTimeout(debounceTimer);
});

async function queryVs(target: string): Promise<VsKillSummary> {
  const [data1, data2] = await Promise.all([
    fetchVictimHistory(store.pageNickname, target),
    fetchKilledBy(store.pageNickname, target),
  ]);
  return {
    myKills: data1.success ? data1.killDetails.length : 0,
    theirKills: data2.success ? data2.killDetails.length : 0,
    myKillDetails: data1.success ? data1.killDetails : [],
    theirKillDetails: data2.success ? data2.killDetails : [],
  };
}

async function queryVictim() {
  if (!store.pageNickname) {
    toast.error('请先查询死亡笔记');
    return;
  }
  const target = targetNickname.value.trim();
  if (!target) {
    toast.error('请填写另一位玩家昵称');
    return;
  }

  loading.value = true;
  error.value = '';
  victimResult.value = null;

  try {
    victimResult.value = { targetName: target, ...(await queryVs(target)) };
  } catch (e: any) {
    error.value = e.message;
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
/* VS 对比：原来在 assets/client.css 的全局样式，收在页面内 */
/* ==================== VS 对比 ==================== */

.vs-stats {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 20px;
  padding: 15px;
  margin: 10px 0;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid var(--c-brand-hover);
  border-radius: 4px;
}

.vs-stat {
  text-align: center;
}

.vs-stat-value {
  font-size: var(--fs-display);
  font-weight: 700;
}

.vs-stat-value.kills {
  color: var(--c-ok);
}

.vs-stat-value.deaths {
  color: var(--c-negative);
}

.vs-stat-label {
  font-size: var(--fs-caption);
  color: var(--c-text-2);
  text-transform: uppercase;
  margin-top: 4px;
}

.vs-divider {
  font-size: var(--fs-title-lg);
  font-weight: 700;
  color: var(--c-brand);
  font-family: 'Black Ops One', cursive;
}

.vs-section {
  margin-top: 15px;
}

.vs-section-title {
  font-size: var(--fs-body-sm);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 2px;
}

.vs-section-title.kills {
  color: var(--c-ok);
  background: rgba(46, 213, 115, 0.1);
}

.vs-section-title.deaths {
  color: var(--c-negative);
  background: rgba(255, 71, 87, 0.1);
}

.form-group {
  margin-bottom: 15px;
}

body[data-area='client'] label {
  display: block;
  margin-bottom: 6px;
  color: var(--c-brand);
  font-size: var(--fs-caption);
  text-transform: uppercase;
  letter-spacing: 1px;
}

body[data-area='client'] input[type='text'],
body[data-area='client'] input[type='date'] {
  width: 100%;
  padding: 10px 12px;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid var(--c-brand-border);
  border-radius: 2px;
  color: #fff;
  font-size: var(--fs-body);
  font-family: 'Roboto Condensed', sans-serif;
  transition: border-color 0.3s;
}

body[data-area='client'] input[type='text']:focus,
body[data-area='client'] input[type='date']:focus {
  outline: none;
  border-color: var(--c-brand);
  box-shadow: 0 0 5px var(--c-brand-border);
}

.victim-buttons {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

.victim-buttons .btn {
  flex: 1;
}

/* 和排行榜的入口/返回同一套视觉 */
.view-link {
  font-size: 12.5px;
  color: var(--c-link);
  text-decoration: none;
  opacity: 0.9;
  white-space: nowrap;
}
.view-link:hover {
  color: var(--c-link-hover);
  opacity: 1;
  text-decoration: underline;
}

/* ── 输入框 + 昵称补全下拉 ────────────────────────────────────────────
   这组样式在 2026-11 精简 client.css 时丢了，但模板一直在用 ——
   结果下拉是一个「没有背景、没有定位、没有边框」的裸列表，
   直接盖在表单上、把下面的按钮挤走。

   放在这里（而不是 client.css）：只有这个页面有补全下拉。 */

.input-wrap {
  position: relative;
}

.suggest {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  right: 0;
  z-index: 30;
  max-height: 264px;
  overflow-y: auto;
  background: #141414;
  border: 1px solid var(--c-line-2);
  border-radius: var(--r-md);
  box-shadow: 0 10px 28px #0009;
  padding: 4px;
  animation: sg-in 0.12s ease-out;
}

.suggest::-webkit-scrollbar {
  width: 8px;
}

.suggest::-webkit-scrollbar-thumb {
  background: #2e2e2e;
  border-radius: 4px;
}

.suggest::-webkit-scrollbar-thumb:hover {
  background: #3c3c3c;
}

.suggest::-webkit-scrollbar-track {
  background: transparent;
}

.sg-hint {
  padding: 14px 10px;
  text-align: center;
  font-size: var(--fs-sm);
  color: var(--c-text-3);
}

.sg-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--r-sm);
  cursor: pointer;
  transition: background 0.1s;
}

.sg-item.active {
  background: #242424;
}

.sg-name {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-md);
  color: var(--c-text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sg-item.active .sg-name {
  color: #fff;
}

@keyframes sg-in {
  0% {
    opacity: 0;
    transform: translateY(-3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .suggest {
    animation: none;
  }
}
</style>
