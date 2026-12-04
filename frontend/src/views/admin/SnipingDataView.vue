<template>
  <AdPage>
    <AdPageHead
      eyebrow="Data"
      title="狙击"
      :sub="`${total.toLocaleString()} 条判定 · 覆盖 ${totalAccounts.toLocaleString()} 个账号 · 榜单来自 sniper_suspects`"
    >
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reload">刷新</AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <AdCard :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <AdFilterTabs v-model="level" :items="levelTabs" />
          <span class="ad-toolbar__spacer" />
          <span v-if="loading" class="ad-hint">查询中…</span>
          <span v-else class="ad-hint"
            >第 {{ page }} / {{ totalPages }} 页</span
          >
        </div>
      </template>

      <AdEmpty
        v-if="!rows.length"
        :state="loading ? 'loading' : 'empty'"
        text="没有匹配的嫌疑人"
        hint="换个档位再试；normal 档不在这里列（十几万人，列出来没意义）"
      />

      <AdTable v-else :empty="false">
        <template #head>
          <tr>
            <th style="width: 26%">嫌疑人</th>
            <th style="width: 10%">档位</th>
            <th style="width: 11%; text-align: right">证据强度</th>
            <th style="width: 20%">在盯谁</th>
            <th style="width: 9%; text-align: right">同场</th>
            <th style="width: 9%; text-align: right">击杀</th>
            <th style="width: 15%">最近出现</th>
          </tr>
        </template>

        <tr v-for="r in rows" :key="r.id">
          <td>
            <!--
              昵称现在不在 sniper_suspects 里（只有 nickname_history 是权威源），
              接口返回的已经是「当前名」。accountId 放在 title 里，排查时能看到。
            -->
            <span class="nick" :title="r.suspectUserId">
              {{ r.nickname || '（未知玩家）' }}
            </span>
          </td>
          <td>
            <AdTag :tone="toneOf(r.level)">{{ levelLabel(r.level) }}</AdTag>
          </td>
          <td class="num">{{ Math.round(r.llr || 0) }}</td>
          <td>
            <router-link
              :to="`/admin/players/${encodeURIComponent(r.targetNickname)}`"
              class="target"
              :title="`看 ${r.targetNickname} 的死亡笔记`"
            >
              {{ r.targetNickname || '—' }}
            </router-link>
          </td>
          <td class="num">{{ r.matches ?? 0 }}</td>
          <td class="num">{{ r.kills ?? 0 }}</td>
          <td class="mono dim">{{ fmt(r.lastSeenAt) }}</td>
        </tr>
      </AdTable>

      <template #foot>
        <span>排序：档位（alarm → watch → prelim）→ 证据强度降序</span>
        <span class="pager">
          <AdButton size="sm" :disabled="page <= 1" @click="go(page - 1)"
            >上一页</AdButton
          >
          <span class="mono">{{ page }} / {{ totalPages }}</span>
          <AdButton
            size="sm"
            :disabled="page >= totalPages"
            @click="go(page + 1)"
            >下一页</AdButton
          >
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
/**
 * 狙击分析的数据页：跨目标的嫌疑人榜单。
 *
 * ## 和客户端「狙击分析」页的区别
 *
 * ```
 * 客户端 /n/:nickname/sniping   站在**一个玩家**的视角：谁在盯我
 * 本页                         站在**运维**的视角：全库哪些人被判定为可疑
 * ```
 *
 * 所以这里没有目标切换器 —— 直接按档位筛，用「在盯谁」这一列看归属。
 * 想下钻某个玩家，点那一列进玩家详情。
 *
 * ## 为什么没有 normal 档
 *
 * `sniper_suspects` 里 normal 有十几万行（「没被判定为可疑」的人）。
 * 列出来只会把真正要看的几百个人淹掉 —— 这和客户端榜单的判断一致。
 */
import { computed, onMounted, ref, watch } from 'vue';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import { fetchSuspects, type SuspectRow } from '@/api/admin';
import { errorText } from '@/api/errors';

const rows = ref<SuspectRow[]>([]);
const total = ref(0);
const totalAccounts = ref(0);
const page = ref(1);
const pageSize = ref(50);
const level = ref('all');
const loading = ref(false);
const error = ref('');

/**
 * 档位页签。名字来自术语表 —— 这一页原来自己写「观察 / 初步」，
 * 和榜单页的「中度可疑 / 轻度可疑」不是一套词，同一个档位两个叫法。
 */
const terms = useTermsStore();
const levelTabs = computed(() => [
  { key: 'all', label: t('sniping.levelAll') },
  { key: 'alarm', label: terms.levelLabel('alarm') },
  { key: 'watch', label: terms.levelLabel('watch') },
  { key: 'prelim', label: terms.levelLabel('prelim') },
]);

const totalPages = computed(() =>
  Math.max(1, Math.ceil(total.value / pageSize.value)),
);

function levelLabel(lv: string): string {
  return terms.levelLabel(lv);
}

function toneOf(lv: string): 'bad' | 'warn' | 'info' | 'muted' {
  if (lv === 'alarm') return 'bad';
  if (lv === 'watch') return 'warn';
  if (lv === 'prelim') return 'info';
  return 'muted';
}

function fmt(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16);
}

async function reload(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const d = await fetchSuspects({
      level: level.value === 'all' ? undefined : level.value,
      page: page.value,
      limit: pageSize.value,
    });
    rows.value = d.items ?? [];
    total.value = d.total ?? 0;
    totalAccounts.value = d.totalAccounts ?? 0;
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
}

function go(p: number): void {
  page.value = Math.min(Math.max(1, p), totalPages.value);
  void reload();
}

// 切档位回到第 1 页 —— 否则会停在「第 3 页」但那一档只有 1 页
watch(level, () => {
  page.value = 1;
  void reload();
});

onMounted(() => {
  void reload();
});
</script>

<style scoped>
.nick {
  cursor: help;
}
.target {
  color: var(--c-brand);
  text-decoration: none;
}
.target:hover {
  text-decoration: underline;
}
.pager {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
