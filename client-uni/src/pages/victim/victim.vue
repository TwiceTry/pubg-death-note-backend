<template>
  <MpShell :nickname="myNick" current="deathnote" :bar="false">
    <MpPageHead :title="t('victim.title')">
      <template #sub>
        {{ myNick ? t('victim.subtitle') : t('victim.needDeathNote') }}
      </template>
      <template #aside>
        <text v-if="myNick" class="view-link" @click="goHome">{{
          t('victim.backToNote', { nick: myNick })
        }}</text>
      </template>
    </MpPageHead>

    <view class="form-group">
      <text class="form-label">{{ t('victim.otherSide') }}</text>
      <view class="input-wrap">
        <input
          v-model="target"
          class="form-input"
          type="text"
          :placeholder="t('victim.placeholder')"
          placeholder-class="ph"
          confirm-type="search"
          @input="onInput"
          @focus="onFocus"
          @blur="onBlur"
          @confirm="query"
        />
        <!-- 候选：只提供昵称，点一下填进输入框 -->
        <view v-if="showSuggest" class="suggest">
          <view v-if="suggesting" class="sg-hint">{{ t('victim.searching') }}</view>
          <view v-else-if="!suggestions.length" class="sg-hint">{{
            t('victim.noSuggestions')
          }}</view>
          <view
            v-for="r in suggestions"
            :key="r.userId"
            class="sg-item"
            @click="pickSuggestion(r.nickname)"
          >
            <text class="sg-name">{{ r.nickname }}</text>
          </view>
        </view>
      </view>
    </view>

    <view class="victim-buttons">
      <MpButton variant="primary" block :loading="loading" @click="query">{{
        t('victim.query')
      }}</MpButton>
    </view>

    <!-- 加载 -->
    <view v-if="loading" class="result show">
      <view class="page-sk">
        <view class="sk sk-line w40" style="height: 18px; margin-bottom: 12px"></view>
        <view class="sk sk-line w80"></view>
        <view class="sk sk-line w60"></view>
      </view>
    </view>

    <view v-else-if="error" class="result show error">
      <view class="result-title">{{ t('common.error') }}</view>
      <text>{{ error }}</text>
    </view>

    <!-- 互相击败的结果 -->
    <view v-else-if="queried" class="result show success">
      <view style="margin-top: 15px">
        <view class="result-title">{{ myNick }} vs {{ queried }}</view>

        <view class="vs-stats">
          <view class="vs-stat">
            <view class="vs-stat-value kills">{{ mine.length }}</view>
            <view class="vs-stat-label">{{
              t('victim.killsAgainst', { nick: myNick, other: queried })
            }}</view>
          </view>
          <view class="vs-divider">VS</view>
          <view class="vs-stat">
            <view class="vs-stat-value deaths">{{ theirs.length }}</view>
            <view class="vs-stat-label">{{
              t('victim.killsAgainst', { nick: queried, other: myNick })
            }}</view>
          </view>
        </view>

        <view v-if="mine.length > 0" class="vs-section">
          <view class="vs-section-title kills">
            {{
              t('victim.killsAgainstCount', {
                nick: myNick,
                other: queried,
                n: mine.length,
              })
            }}
          </view>
          <MpKillItem v-for="(kill, idx) in mine" :key="'my-' + idx" :item="kill" />
        </view>

        <view v-if="theirs.length > 0" class="vs-section">
          <view class="vs-section-title deaths">
            {{
              t('victim.killsAgainstCount', {
                nick: queried,
                other: myNick,
                n: theirs.length,
              })
            }}
          </view>
          <MpKillItem
            v-for="(kill, idx) in theirs"
            :key="'their-' + idx"
            :item="kill"
            :is-death="true"
          />
        </view>

        <view v-if="!mine.length && !theirs.length" class="empty-state">
          {{ t('victim.noFight', { nick: myNick, other: queried }) }}
        </view>
      </view>
    </view>

    <view v-else class="result">
      <view class="result-title">{{ t('victim.title') }}</view>
      <view class="empty-state">{{ t('victim.empty') }}</view>
    </view>
    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { onLoad, onShareAppMessage, onShow, onUnload } from '@dcloudio/uni-app';
import {
  errorText,
  t,
  fetchKilledBy,
  fetchOpponents,
  fetchVictimHistory,
  useI18nStore,
  useSessionStore,
  type KillDetail,
  type OpponentRow,
} from '@core';
import { syncPrettyUrl, takeEntryQuery, withNickQuery } from '@/url-sync';
import { usePageTitle } from '@/composables/usePageTitle';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import MpShell from '@/components/MpShell.vue';
import MpPageHead from '@/components/MpPageHead.vue';
import MpButton from '@/components/MpButton.vue';
import MpKillItem from '@/components/MpKillItem.vue';
import MpShareButton from '@/components/MpShareButton.vue';

/**
 * 交手记录 —— `frontend/src/views/client/VictimQueryView.vue` 的 1:1 移植。
 *
 * 是死亡笔记的子页（tab 高亮仍在「死亡笔记」），入口在笔记页顶部的横幅。
 */
const session = useSessionStore();
const i18n = useI18nStore();

const target = ref('');
const queried = ref('');
const loading = ref(false);
const error = ref('');
const mine = ref<KillDetail[]>([]);
const theirs = ref<KillDetail[]>([]);

const suggestions = ref<OpponentRow[]>([]);
const suggesting = ref(false);
const showSuggest = ref(false);

const myNick = computed(() => session.nickname);

let debounce: ReturnType<typeof setTimeout> | null = null;
let lastQueryKey = '';
/** 建议请求序号：慢网下旧请求迟到的响应不能覆盖新输入的结果 */
let suggestSeq = 0;

function clearDebounce() {
  if (debounce) {
    clearTimeout(debounce);
    debounce = null;
  }
}

/**
 * 输入停顿 300ms 再查，避免每敲一个字符打一次接口。
 * 候选来自 `/opponents`（和你交过手的人，含曾用名）—— 昵称经常改。
 */
function onInput() {
  const me = session.nickname;
  const q = target.value.trim();
  // 空输入不展开下拉：否则会显示「没有找到和你交过手的人」误导
  showSuggest.value = !!q;
  if (!me) {
    showSuggest.value = false;
    return;
  }
  if (!q) {
    // 清空输入：在途的防抖请求要取消，否则 300ms 后又把建议写回来（审计 C8）
    clearDebounce();
    lastQueryKey = '';
    suggestSeq += 1;
    suggestions.value = [];
    suggesting.value = false;
    return;
  }
  const key = `${me}|${q}`;
  if (key === lastQueryKey) return;
  lastQueryKey = key;
  clearDebounce();
  suggesting.value = true;
  const my = ++suggestSeq;
  debounce = setTimeout(async () => {
    debounce = null;
    try {
      const res = await fetchOpponents(me, q);
      if (my !== suggestSeq) return; // 过期响应
      suggestions.value = res.items || [];
    } catch {
      if (my !== suggestSeq) return;
      // 失败要允许同关键词重试（原来 lastQueryKey 留在失败值上 → 再也搜不出来）
      lastQueryKey = '';
      suggestions.value = [];
    } finally {
      if (my === suggestSeq) suggesting.value = false;
    }
  }, 300);
}

function pickSuggestion(name: string) {
  target.value = name;
  showSuggest.value = false;
  lastQueryKey = '';
}

/** 聚焦：只有已有候选才重新展开（空输入不弹「没找到」提示） */
function onFocus() {
  if (target.value.trim() && suggestions.value.length) showSuggest.value = true;
}

/**
 * 失焦延迟收起：点击候选项时先 blur 再 click，
 * 给 click 留 150ms 窗口，否则点候选项会被提前隐藏的下拉吞掉。
 */
let blurTimer: ReturnType<typeof setTimeout> | null = null;
function onBlur() {
  if (blurTimer) clearTimeout(blurTimer);
  blurTimer = setTimeout(() => {
    blurTimer = null;
    showSuggest.value = false;
  }, 150);
}

async function query() {
  const me = session.nickname;
  const other = target.value.trim();
  showSuggest.value = false;
  error.value = '';

  if (!me) {
    uni.showToast({ title: t('victim.errNoSelf'), icon: 'none' });
    return;
  }
  if (!other) {
    uni.showToast({ title: t('victim.errNoOpponent'), icon: 'none' });
    return;
  }

  if (loading.value) return;
  loading.value = true;
  try {
    const [a, b] = await Promise.all([
      fetchVictimHistory(me, other),
      fetchKilledBy(me, other),
    ]);
    mine.value = a.killDetails || [];
    theirs.value = b.killDetails || [];
    queried.value = other;
    syncPrettyUrl('/pages/victim/victim', { opponent: other });
  } catch (e) {
    error.value = errorText(e);
    queried.value = '';
  } finally {
    loading.value = false;
  }
}

/**
 * 「← 返回 xxx 的死亡笔记」：回笔记页，不是落地页。
 *
 * 从笔记页横幅进来的走 navigateBack（保留已选日期）；深链直开（页面栈只有本页）
 * 则 redirectTo 到笔记页并带上 `n=`，否则用户会被丢回没有搜索入口的落地页。
 */
function goHome() {
  const pages = getCurrentPages();
  if (pages.length > 1) {
    uni.navigateBack();
    return;
  }
  uni.redirectTo({ url: withNickQuery('/pages/index/index') });
}


/** 深链带来的对手：查询完成前 onShow 写地址栏时不能把它抹掉 */
let initialOpponent = '';

onLoad((q) => {
  readNickFromQuery(q);
  const fallback = takeEntryQuery();
  const opponent = String(q?.opponent || fallback.opponent || '');
  if (opponent) {
    initialOpponent = decodeURIComponent(opponent);
    target.value = initialOpponent;
    void query();
  }
});

onUnload(() => {
  clearDebounce();
  if (blurTimer) clearTimeout(blurTimer);
  suggestSeq += 1;
});

/** 分享卡片：带上昵称 + 已查询的对手，点开就是同一份交手记录 */
onShareAppMessage(() =>
  shareCard({
    title: myNick.value
      ? t('title.victimWith', { nick: myNick.value })
      : t('title.victim'),
    path: '/pages/victim/victim',
    query: queried.value ? { opponent: queried.value } : undefined,
  }),
);

usePageTitle(() =>
  myNick.value ? t('title.victimWith', { nick: myNick.value }) : t('title.victim'),
);

onShow(() => {
  session.restore();
  enableShareMenu();
  syncPrettyUrl('/pages/victim/victim', {
    opponent: queried.value || initialOpponent || undefined,
  });
  void i18n.load();
});
</script>

<style lang="scss" scoped>
.ph {
  color: $c-text-3;
}

/* 返回链接：和排行榜入口同一套视觉 */
.view-link {
  font-size: 12.5px;
  color: $c-link;
  white-space: nowrap;
}

/* ---------- 表单 ---------- */
.form-group {
  margin-bottom: 15px;
}

.form-label {
  display: block;
  margin-bottom: 6px;
  color: $c-brand;
  font-size: $fs-caption;
  text-transform: uppercase;
  letter-spacing: 1px;
}

.form-input {
  width: 100%;
  /* uni-app H5 的 uni-input 自带 height:1.4em(≈22px) + overflow:hidden；
     只写 padding 不写 height 时内容区被压成 0px，内层 <input> 高度 0，
     鼠标点输入框无法聚焦（打字进不去）。必须显式给高度。 */
  height: 40px;
  min-height: 40px;
  padding: 0 12px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.5);
  border: 1px solid $c-brand-border;
  border-radius: 2px;
  color: #fff;
  font-size: $fs-body;
  font-family: $font-body;
}

.victim-buttons {
  display: flex;
  gap: 10px;
  margin-bottom: 15px;
}

/* ---------- VS 对比 ---------- */
.vs-stats {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 20px;
  padding: 15px;
  margin: 10px 0;
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid $c-brand-hover;
  border-radius: 4px;
}

.vs-stat {
  text-align: center;
}

.vs-stat-value {
  font-size: $fs-display;
  font-weight: 700;
}

.vs-stat-value.kills {
  color: $c-ok;
}

.vs-stat-value.deaths {
  color: $c-negative;
}

.vs-stat-label {
  font-size: $fs-caption;
  color: $c-text-2;
  text-transform: uppercase;
  margin-top: 4px;
}

.vs-divider {
  font-size: $fs-title-lg;
  font-weight: 700;
  color: $c-brand;
  font-family: $font-brand;
}

.vs-section {
  margin-top: 15px;
}

.vs-section-title {
  font-size: $fs-body-sm;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: 2px;
}

.vs-section-title.kills {
  color: $c-ok;
  background: rgba(46, 213, 115, 0.1);
}

.vs-section-title.deaths {
  color: $c-negative;
  background: rgba(255, 71, 87, 0.1);
}

/* ---------- 昵称补全下拉 ---------- */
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
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  box-shadow: 0 10px 28px #0009;
  padding: 4px;
}

.sg-hint {
  padding: 14px 10px;
  text-align: center;
  font-size: $fs-caption;
  color: $c-text-3;
}

.sg-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border-radius: $r-sm;
}

.sg-name {
  flex: 1;
  min-width: 0;
  font-size: $fs-body;
  color: $c-text-1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------- 骨架 ---------- */
.page-sk {
  padding: 6px 0;
}
</style>
