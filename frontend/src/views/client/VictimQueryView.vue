<template>
  <div class="panel active" id="panel-victim">
    <div class="victim-guide">
      <div class="guide-icon">
        <svg
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="12" cy="12" r="1" fill="currentColor" />
        </svg>
      </div>
      <div class="guide-text">
        {{
          store.pageNickname
            ? `输入另一位玩家昵称，查看与 ${store.pageNickname} 的相互击杀记录`
            : '先查询死亡笔记，然后输入另一位玩家昵称，查看两名玩家之间的相互击杀记录'
        }}
      </div>
    </div>

    <div class="form-group">
      <label>另一位玩家昵称</label>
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
            没有找到同场过的人
          </div>
          <template v-else>
            <div
              v-for="(r, i) in suggestions"
              :key="r.suspectUserId"
              class="sg-item"
              :class="{ active: i === cursor }"
              @mouseenter="cursor = i"
              @mousedown.prevent="pickSuggestion(r)"
            >
              <span class="sg-name" :class="r.level">{{ r.nickname }}</span>
              <span class="sg-dot" :class="r.level"></span>
            </div>
          </template>
        </div>
      </div>
    </div>
    <div class="victim-buttons">
      <AppButton variant="primary" :loading="loading" @click="queryVictim"
        >查询互动记录</AppButton
      >
      <AppButton variant="secondary" @click="goSnipingBoard"
        >TA 如何盯我 →</AppButton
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
          {{ store.pageNickname }} 和
          {{ victimResult.targetName }} 没有相互击杀记录
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { useDeathNoteStore } from '@/stores/death-note';
import AppButton from '@/components/ui/AppButton.vue';
import { useToast } from '@/composables/useToast';
import { fetchVictimHistory, fetchKilledBy } from '@/api/death-note';
import { fetchSnipingFind, type SnipingFindRow } from '@/api/sniping';
import type { VsKillSummary, VictimResult } from '@/api/types';
import KillItem from '@/components/KillItem.vue';

const router = useRouter();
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
/**
 * 查看「输入的这个对手」对我的狙击分析。
 *
 * 先按昵称在他的嫌疑人库里找人，命中就直接进单人详情——
 * 那边展示的是"他在这段时间里怎么盯我"，正是这里想看的。
 */
// ---------------- 防抖候选 ----------------
const suggestions = ref<SnipingFindRow[]>([]);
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
      const res = await fetchSnipingFind(store.pageNickname, q);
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
function pickSuggestion(r: SnipingFindRow) {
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

async function goSnipingBoard() {
  if (!store.pageNickname) {
    toast.error('请先查询死亡笔记');
    return;
  }
  const q = store.victimTarget.trim();
  if (!q) {
    toast.error('请先填写另一位玩家昵称');
    return;
  }
  try {
    const res = await fetchSnipingFind(store.pageNickname, q);
    const rows = res.items || [];
    if (!rows.length) {
      toast.error(`没有找到「${q}」与你的同场记录`);
      return;
    }
    // 匹配优先级：当前昵称精确 → 曾用名精确 → 可疑度最高
    const lower = q.toLowerCase();
    const hit =
      rows.find((r) => r.nickname.toLowerCase() === lower) ||
      rows.find((r) => r.matchedFormerName?.toLowerCase() === lower) ||
      rows[0];
    if (hit.matchedFormerName) {
      toast.success(`${hit.matchedFormerName} 已改名为 ${hit.nickname}`);
    }
    router.push({
      name: 'sniping-suspect',
      params: { nickname: store.pageNickname, suspect: hit.suspectUserId },
    });
  } catch {
    toast.error('查询失败，请稍后再试');
  }
}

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

.victim-guide {
  text-align: center;
  padding: 15px;
  margin-bottom: 15px;
  background: rgba(255, 165, 0, 0.08);
  border: 1px dashed var(--c-brand-border);
  border-radius: 4px;
}

.guide-icon {
  font-size: var(--fs-display);
  margin-bottom: 8px;
}

.guide-text {
  color: var(--c-brand);
  font-size: var(--fs-body);
  line-height: 1.5;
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
</style>
