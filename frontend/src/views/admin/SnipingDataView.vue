<template>
  <AdPage>
    <AdPageHead eyebrow="Data" :title="t('sdata.title')" :sub="subText">
      <template #actions>
        <AdButton size="sm" :loading="loading" @click="reloadAll">
          {{ t('common.refresh') }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <!--
      首屏：插件总览（共用组件，规范见 docs/plugin-contract.md §3.5.1）。

      `v-model:user` 把「选中的分析对象」交给下面那张明细表用 —— 总览里的指标
      和明细里的名单永远是同一个人的，不会出现「上面显示 A、下面列着全部」。
    -->
    <AdPluginOverview
      ref="ovRef"
      name="sniping"
      :user="targetKey"
      @update:user="(v: string) => (targetKey = v)"
    />

    <AdCard :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <AdFilterTabs v-model="level" :items="levelTabs" />
          <input
            v-model="searchInput"
            class="sdata-search"
            type="search"
            :placeholder="t('sdata.searchPlaceholder')"
            :aria-label="t('sdata.searchPlaceholder')"
            @keyup.enter="applySearch"
            @search="applySearch"
          />
          <AdButton size="sm" @click="applySearch">{{ t('common.search') }}</AdButton>
          <span class="ad-toolbar__spacer" />
          <span v-if="targetKey" class="ad-hint">{{ t('sdata.user.filtered', { name: targetKey }) }}</span>
          <span v-if="loading" class="ad-hint">{{ t('sdata.querying') }}</span>
          <!--
            选中某个用户时不再显示「N 个账号」—— 总览里已经给了他的判定数，
            这里只留分页信息（同一个数在两种口径下重复，读起来会以为是两个指标）。
          -->
          <span v-else class="ad-hint">
            {{ t('sdata.pageOf', { page, pages: totalPages }) }}
            <template v-if="!targetKey">
              · {{ t('sdata.accounts', { n: accounts.toLocaleString() }) }}
              <template v-if="totalPairs > accounts">
                · {{ t('sdata.relations', { n: totalPairs.toLocaleString() }) }}
              </template>
            </template>
          </span>
        </div>
      </template>

      <AdEmpty
        v-if="!rows.length"
        :state="loading ? 'loading' : 'empty'"
        :text="emptyText"
        :hint="emptyHint"
      />

      <AdTable v-else :empty="false" :loading="loading">
        <template #head>
          <tr>
            <th scope="col" style="width: 26%">{{ t('sdata.col.suspect') }}</th>
            <th scope="col" style="width: 10%">{{ t('sdata.col.level') }}</th>
            <th scope="col" style="width: 11%; text-align: right">{{ t('sdata.col.llr') }}</th>
            <th scope="col" v-if="!targetKey" style="width: 20%">{{ t('sdata.col.target') }}</th>
            <th scope="col" style="width: 9%; text-align: right">{{ t('sdata.col.matches') }}</th>
            <th scope="col" style="width: 9%; text-align: right">{{ t('sdata.col.kills') }}</th>
            <th scope="col" style="width: 15%">{{ t('sdata.col.lastSeen') }}</th>
          </tr>
        </template>

        <tr v-for="r in rows" :key="r.suspectUserId">
          <td>
            <!--
              昵称现在不在 sniper_suspects 里（只有 nickname_history 是权威源），
              接口返回的已经是「当前名」。点击昵称打开详情抽屉；
              昵称与账号 ID 都提供复制，排查/联动时不用再手抄。
            -->
            <div class="suspect-cell">
              <div class="suspect-main">
                <button
                  type="button"
                  class="nick-link"
                  :title="t('sdata.detail.open', { name: r.nickname || r.suspectUserId })"
                  @click="openDetail(r)"
                >
                  {{ r.nickname || t('sdata.unknownPlayer') }}
                </button>
                <AdCopy
                  v-if="r.nickname"
                  :text="r.nickname"
                  :title="t('common.copyNickname')"
                />
              </div>
              <div class="suspect-id mono dim">
                <span :title="r.suspectUserId">{{ shortenId(r.suspectUserId) }}</span>
                <AdCopy :text="r.suspectUserId" :title="t('common.copyUserId')" />
              </div>
            </div>
          </td>
          <td>
            <AdTag :tone="toneOf(r.level)">{{ levelLabel(r.level) }}</AdTag>
          </td>
          <td class="num">{{ Math.round(r.llr || 0) }}</td>
          <td v-if="!targetKey">
            <template v-if="r.targets.length === 1">
              <router-link
                :to="`/admin/players/${encodeURIComponent(r.targets[0].targetNickname)}`"
                class="target"
                :title="t('sdata.openTarget', { name: r.targets[0].targetNickname })"
              >
                {{ r.targets[0].targetNickname || '—' }}
              </router-link>
            </template>
            <span
              v-else
              class="target-multi"
              :title="targetsTitle(r)"
            >
              <router-link
                v-for="tg in r.targets.slice(0, 2)"
                :key="tg.suspectId"
                :to="`/admin/players/${encodeURIComponent(tg.targetNickname)}`"
                class="target"
                :title="t('sdata.openTarget', { name: tg.targetNickname })"
              >
                {{ tg.targetNickname || '—' }}
              </router-link>
              <span v-if="r.targets.length > 2" class="dim">
                +{{ r.targets.length - 2 }}
              </span>
              <span class="badge">{{ t('sdata.targetBadge', { n: r.targetCount }) }}</span>
            </span>
          </td>
          <td class="num" :title="r.targetCount > 1 ? t('sdata.detail.sumNote') : undefined">
            {{ r.matches ?? 0 }}
          </td>
          <td class="num">{{ r.kills ?? 0 }}</td>
          <td class="mono dim">{{ shortDateTime(r.lastSeenAt) }}</td>
        </tr>
      </AdTable>

      <template #foot>
        <span>
          {{ t('sdata.sortNote') }}
          {{ targetKey ? t('sdata.sortNoteOne') : '' }} · {{ t('sdata.detail.hint') }}
        </span>
        <AdPager
          :page="page"
          :total-pages="totalPages"
          :prev-label="t('sdata.prev')"
          :next-label="t('sdata.next')"
          @go="go"
        />
      </template>
    </AdCard>

    <AdDrawer
      :open="detailOpen"
      :title="detailTitle"
      :sub="detailSub"
      @close="closeDetail"
    >
      <template v-if="detail">
        <AdBanner v-if="detailError" tone="error" class="dt-err">{{ detailError }}</AdBanner>

        <!-- 一个账号盯多个死亡笔记玩家时：先给对象切换器（单个对象时不显示） -->
        <section v-if="detail.summary.targetCount > 1" class="dt-section">
          <h3 class="dt-h">
            {{ t('sdata.detail.targets') }}
            <span class="dt-count">{{ detail.summary.targetCount }}</span>
            <span v-if="targetSwitching" class="dt-count">
              · {{ t('sdata.detail.switching') }}
            </span>
          </h3>
          <p class="dt-note">{{ t('sdata.detail.targetsNote') }}</p>
          <div class="dt-targets">
            <button
              v-for="tg in detail.targets"
              :key="tg.id"
              type="button"
              class="dt-target"
              :class="{ 'is-active': tg.targetId === detail.selectedTargetId }"
              :disabled="targetSwitching"
              @click="selectTarget(tg.targetId)"
            >
              <span class="dt-target__name">{{ tg.targetNickname || '—' }}</span>
              <AdTag :tone="toneOf(tg.level)">{{ levelLabel(tg.level) }}</AdTag>
              <span class="dt-target__meta">
                LLR {{ Math.round(tg.llr) }} · {{ tg.matches }} 场
              </span>
            </button>
          </div>
        </section>

        <section class="dt-section">
          <h3 class="dt-h">
            {{ t('sdata.detail.summary') }}
            <span class="dt-count">
              {{
                t('sdata.detail.targetSection', {
                  name: detail.suspect.targetNickname || '—',
                })
              }}
            </span>
          </h3>
          <div class="dt-grid">
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.level') }}</span>
              <span class="dt-v">
                <AdTag :tone="toneOf(detail.suspect.level)">
                  {{ levelLabel(detail.suspect.level) }}
                </AdTag>
              </span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.llr') }}</span>
              <span class="dt-v num">{{ detail.suspect.llr.toFixed(1) }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.matches') }}</span>
              <span class="dt-v num">{{ formatNumber(detail.suspect.matches) }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.specMatches') }}</span>
              <span class="dt-v num">{{ formatNumber(detail.suspect.specMatches) }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.kills') }}</span>
              <span class="dt-v num">{{ detail.suspect.kills ?? 0 }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.farKills') }}</span>
              <span class="dt-v num">{{ detail.suspect.farKills ?? 0 }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.deaths') }}</span>
              <span class="dt-v num">{{ detail.suspect.deaths ?? 0 }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.lastSeen') }}</span>
              <span class="dt-v mono">{{ shortDateTime(detail.suspect.lastSeenAt) }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.firstSeen') }}</span>
              <span class="dt-v mono">{{ shortDateTime(detail.suspect.firstSeenAt) }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.nickname') }}</span>
              <span class="dt-v dt-copy">
                <span>{{ detail.suspect.nickname || '—' }}</span>
                <AdCopy
                  v-if="detail.suspect.nickname"
                  :text="detail.suspect.nickname"
                  :title="t('common.copyNickname')"
                />
              </span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.target') }}</span>
              <span class="dt-v dt-copy">
                <router-link
                  :to="`/admin/players/${encodeURIComponent(detail.suspect.targetNickname)}`"
                  class="target"
                  @click="closeDetail"
                >
                  {{ detail.suspect.targetNickname || '—' }}
                </router-link>
                <AdCopy
                  v-if="detail.suspect.targetNickname"
                  :text="detail.suspect.targetNickname"
                  :title="t('common.copyNickname')"
                />
              </span>
            </div>
            <div class="dt-item dt-item--wide">
              <span class="dt-k">{{ t('sdata.detail.suspectId') }}</span>
              <span class="dt-v dt-copy mono">
                <span>{{ detail.suspect.suspectUserId }}</span>
                <AdCopy :text="detail.suspect.suspectUserId" :title="t('common.copyUserId')" />
              </span>
            </div>
            <div
              v-if="detail.suspect.formerNames?.length"
              class="dt-item dt-item--wide"
            >
              <span class="dt-k">{{ t('sdata.detail.formerNames') }}</span>
              <span class="dt-v">
                {{ detail.suspect.formerNames.join(' / ') }}
              </span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.targetCount') }}</span>
              <span class="dt-v num">{{ detail.summary.targetCount }}</span>
            </div>
            <template v-if="detail.summary.targetCount > 1">
              <div class="dt-item">
                <span class="dt-k">{{ t('sdata.detail.maxLlr') }}</span>
                <span class="dt-v num">
                  {{ detail.summary.maxLlr.toFixed(1) }}
                </span>
              </div>
              <div class="dt-item">
                <span class="dt-k">{{ t('sdata.detail.totalMatches') }}</span>
                <span class="dt-v num">
                  {{ formatNumber(detail.summary.totalMatches) }}
                </span>
              </div>
              <div class="dt-item">
                <span class="dt-k">{{ t('sdata.detail.totalKills') }}</span>
                <span class="dt-v num">
                  {{ formatNumber(detail.summary.totalKills) }}
                </span>
              </div>
              <div class="dt-item">
                <span class="dt-k">{{ t('sdata.detail.totalFarKills') }}</span>
                <span class="dt-v num">
                  {{ formatNumber(detail.summary.totalFarKills) }}
                </span>
              </div>
              <div class="dt-item dt-item--wide">
                <span class="dt-note">{{ t('sdata.detail.sumNote') }}</span>
              </div>
            </template>
          </div>
        </section>

        <section class="dt-section">
          <h3 class="dt-h">{{ t('sdata.detail.breakdown') }}</h3>
          <table class="dt-tbl">
            <thead>
              <tr>
                <th>{{ t('sdata.detail.dim') }}</th>
                <th class="num">{{ t('sdata.detail.hits') }}</th>
                <th class="num">{{ t('sdata.detail.rate') }}</th>
                <th class="num">{{ t('sdata.detail.nats') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in breakdown" :key="d.key">
                <td>{{ d.label }}</td>
                <td class="num">
                  {{ d.hits }} / {{ formatNumber(detail.suspect.specMatches) }}
                </td>
                <td class="num">{{ d.rate }}</td>
                <td class="num">{{ d.nats.toFixed(2) }}</td>
              </tr>
            </tbody>
          </table>
          <p class="dt-note">{{ t('sdata.detail.breakdownNote') }}</p>
        </section>

        <section class="dt-section">
          <h3 class="dt-h">{{ t('sdata.detail.signals') }}</h3>
          <p class="dt-note">{{ t('sdata.detail.signalsNote') }}</p>
          <div class="dt-grid">
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.sig.outOfZone') }}</span>
              <span class="dt-v num">{{ detail.suspect.outOfZoneKills ?? 0 }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.sig.suicide') }}</span>
              <span class="dt-v num">
                {{ detail.suspect.suicideAfterTargets ?? 0 }}
              </span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.sig.logout') }}</span>
              <span class="dt-v num">
                {{ detail.suspect.logoutAfterTargets ?? 0 }}
              </span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.sig.encounter3') }}</span>
              <span class="dt-v num">
                {{ detail.suspect.encounter3Matches ?? 0 }}
              </span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.sig.follow') }}</span>
              <span class="dt-v num">{{ detail.suspect.followLandings ?? 0 }}</span>
            </div>
            <div class="dt-item">
              <span class="dt-k">{{ t('sdata.detail.sig.landed') }}</span>
              <span class="dt-v num">{{ detail.suspect.landingSamples ?? 0 }}</span>
            </div>
          </div>
        </section>

        <section class="dt-section">
          <h3 class="dt-h">
            {{ t('sdata.detail.evidence') }}
            <span class="dt-count">
              {{
                t('sdata.detail.evidenceCount', {
                  shown: detail.evidence.length,
                  total: detail.evidenceTotal,
                })
              }}
            </span>
          </h3>
          <AdEmpty
            v-if="!detail.evidence.length"
            state="empty"
            :text="t('sdata.detail.evidenceNone')"
          />
          <template v-else>
            <div class="ev-wrap">
              <table class="dt-tbl ev-tbl">
                <thead>
                  <tr>
                    <th>{{ t('sdata.detail.ev.time') }}</th>
                    <th>{{ t('sdata.detail.ev.match') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.targetSec') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.medianDist') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.encounters') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.drop') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.follow') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.damage') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.kill') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.top1') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.joint') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.p0') }}</th>
                    <th class="num">{{ t('sdata.detail.ev.dropBase') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="e in detail.evidence" :key="e.id">
                    <td class="mono">{{ shortDateTime(e.playedAt) }}</td>
                    <td class="ev-match">
                      <div>{{ fmtMatchMeta(e) }}</div>
                      <div class="ev-match__id mono dim">
                        <span :title="e.matchId">{{ shortenId(e.matchId) }}</span>
                        <AdCopy :text="e.matchId" :title="t('common.copyMatchId')" />
                      </div>
                    </td>
                    <td class="num">{{ fmtSec(e.targetSec) }}</td>
                    <td class="num">{{ fmtMeters(e.medianDist) }}</td>
                    <td class="num">{{ e.encounters ?? 0 }}</td>
                    <td class="num">{{ yesNo(e.dropOverlap) }}</td>
                    <td class="num">{{ fmtFollow(e) }}</td>
                    <td class="num">{{ fmtDamage(e.damage) }}</td>
                    <td class="num">{{ yesNo(e.kill) }}</td>
                    <td class="num">{{ yesNo(e.top1) }}</td>
                    <td class="num">{{ yesNo(e.joint) }}</td>
                    <td class="num">{{ fmtPct(e.p0Top1) }}</td>
                    <td class="num">{{ fmtPct(e.dropBaseRate, 1) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div
              v-if="detail.evidenceTotal > detail.evidence.length"
              class="dt-more"
            >
              <AdButton
                v-if="detail.evidence.length < 500"
                size="sm"
                :loading="detailMore"
                @click="loadMoreEvidence"
              >
                {{ t('sdata.detail.more') }}
              </AdButton>
              <span v-else class="dt-note">
                {{ t('sdata.detail.moreMax', { total: detail.evidenceTotal }) }}
              </span>
            </div>
          </template>
        </section>
      </template>

      <template v-else>
        <AdBanner v-if="detailError" tone="error" class="dt-err">
          {{ detailError }}
        </AdBanner>
        <AdEmpty
          v-else-if="detailLoading"
          state="loading"
          :text="t('sdata.detail.loading')"
        />
        <AdEmpty v-else state="empty" :text="t('sdata.detail.notFound')" />
      </template>

      <template #foot>
        <span />
        <AdButton size="sm" @click="closeDetail">{{ t('common.close') }}</AdButton>
      </template>
    </AdDrawer>
  </AdPage>
</template>

<script setup lang="ts">
/**
 * 狙击分析的数据页。
 *
 * ## 三层结构（2026-12 改造）
 *
 * ```
 * ① 总览      判定数 / 档位分布 / 覆盖场次 / 最近任务 / 表行数
 * ② 按用户    outputScope === 'target' 才有：全部 + 每个分析对象
 * ③ 明细      嫌疑人榜单（按用户选中时只看该玩家的名单）
 * ```
 *
 * 改造前是「页头一句话 + 直接明细表」：看不出覆盖多少场、最近跑没跑、
 * 哪个玩家是空的 —— 而这些才是「要不要重跑」的判断依据。
 *
 * ## 为什么「全部」也保留
 *
 * 运维经常是「先看全库最可疑的几个」，再决定下钻到某个玩家。
 * 只给按用户看，等于每次都要先把每个玩家点一遍。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { t } from '@/i18n';
import { useTermsStore } from '@/stores/terms';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdPager from '@/components/admin/ui/AdPager.vue';
import AdDrawer from '@/components/admin/ui/AdDrawer.vue';
import AdCopy from '@/components/admin/ui/AdCopy.vue';
import { formatNumber, shortDateTime, shortenId } from '@/utils/format';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import {
  fetchSuspectDetail,
  fetchSuspects,
  type SuspectDetail,
  type SuspectEvidenceRow,
  type SuspectRow,
} from '@/api/admin';
import { useAsyncData } from '@/composables/useAsyncData';
import { useQueryFilters } from '@/composables/useQueryFilters';

const terms = useTermsStore();

const rows = ref<SuspectRow[]>([]);
const total = ref(0);
const accounts = ref(0);
/** 当前筛选下所有账号的 target 关系总数（>accounts 时说明有人盯多个对象） */
const totalPairs = ref(0);
const page = ref(1);
const pageSize = ref(50);
const level = ref('all');
/** 搜索框草稿 + 已生效关键词（回车/查询才触发远端过滤） */
const searchInput = ref('');
const keyword = ref('');

/**
 * 当前选中的分析对象（`''` = 全部）。
 *
 * 状态放在页面这一层而不是组件里：总览（`AdPluginOverview`）和明细表
 * 都要读它，`v-model:user` 让两边永远同步。
 */
const targetKey = ref('');
/** 总览组件的 reload（页头「刷新」要连它一起刷） */
const ovRef = ref<{ reload: () => Promise<void> } | null>(null);

/** 档位 / 分析对象 / 关键词 / 页码进 URL —— 刷新、复制链接能回到同一屏 */
const LEVELS = ['all', 'alarm', 'watch', 'prelim'];
const q = useQueryFilters({ level: 'all', target: '', search: '', page: '' });
if (q.level && LEVELS.includes(q.level)) level.value = q.level;
if (q.target) targetKey.value = q.target;
if (q.search) {
  keyword.value = q.search;
  searchInput.value = q.search;
}
if (q.page) page.value = Math.max(Number(q.page) || 1, 1);

const subText = computed(() => t('sdata.subSimple'));

const levelTabs = computed(() => [
  { key: 'all', label: t('sniping.levelAll') },
  { key: 'alarm', label: terms.levelLabel('alarm') },
  { key: 'watch', label: terms.levelLabel('watch') },
  { key: 'prelim', label: terms.levelLabel('prelim') },
]);

const totalPages = computed(() =>
  Math.max(1, Math.ceil(total.value / pageSize.value)),
);

const emptyText = computed(() =>
  targetKey.value
    ? t('sdata.emptyUser', { name: targetKey.value })
    : t('sdata.empty'),
);
const emptyHint = computed(() =>
  targetKey.value
    ? t('sdata.emptyUserHint')
    : keyword.value
      ? t('sdata.emptySearchHint')
      : t('sdata.emptyHint'),
);

/** 提交搜索：回到第 1 页并按关键词重新取数（与档位/目标筛选叠加） */
function applySearch(): void {
  keyword.value = searchInput.value.trim();
  page.value = 1;
  q.search = keyword.value;
  q.page = '';
  void reload();
}

function levelLabel(lv: string): string {
  return terms.levelLabel(lv);
}

function toneOf(lv: string): 'bad' | 'warn' | 'info' | 'muted' {
  if (lv === 'alarm') return 'bad';
  if (lv === 'watch') return 'warn';
  if (lv === 'prelim') return 'info';
  return 'muted';
}

/** 列表「在盯谁」多对象单元格的 tooltip：列出每个 target 的档位与 LLR */
function targetsTitle(r: SuspectRow): string {
  return r.targets
    .map(
      (tg) =>
        `${tg.targetNickname || '—'} · ${levelLabel(tg.level)} · LLR ${Math.round(tg.llr ?? 0)}`,
    )
    .join('\n');
}

// ==================== 嫌疑人详情抽屉（按账号，支持多 target） ====================
const detailOpen = ref(false);
const detail = ref<SuspectDetail | null>(null);
const detailLoading = ref(false);
const detailMore = ref(false);
const targetSwitching = ref(false);
const detailError = ref('');
const detailLimit = ref(200);
/** 竞态序号：快速点不同嫌疑人时只接受最后一次请求的结果 */
let detailSeq = 0;

const detailTitle = computed(() => {
  const s = detail.value?.suspect;
  return s?.nickname || s?.suspectUserId || t('sdata.detail.title');
});
const detailSub = computed(() => {
  const d = detail.value;
  const s = d?.suspect;
  if (!d || !s) return '';
  if (d.summary.targetCount > 1) {
    return t('sdata.detail.subMulti', {
      n: d.summary.targetCount,
      level: levelLabel(d.summary.worstLevel),
      llr: (d.summary.maxLlr ?? 0).toFixed(1),
    });
  }
  return t('sdata.detail.sub', {
    level: levelLabel(s.level),
    llr: (s.llr ?? 0).toFixed(1),
    target: s.targetNickname || '—',
    matches: formatNumber(s.matches ?? 0),
  });
});
const breakdown = computed(() => {
  const s = detail.value?.suspect;
  if (!s) return [];
  const base = s.specMatches || 0;
  return [
    {
      key: 'top1',
      label: t('sdata.detail.dim.top1'),
      hits: s.top1Count ?? 0,
      rate: fmtRate(s.top1Count ?? 0, base),
      nats: s.llrTop1 ?? 0,
    },
    {
      key: 'joint',
      label: t('sdata.detail.dim.joint'),
      hits: s.jointCount ?? 0,
      rate: fmtRate(s.jointCount ?? 0, base),
      nats: s.llrJoint ?? 0,
    },
    {
      key: 'drop',
      label: t('sdata.detail.dim.drop'),
      hits: s.dropHits ?? 0,
      rate: fmtRate(s.dropHits ?? 0, base),
      nats: s.llrDrop ?? 0,
    },
  ];
});

function fmtRate(hits: number, base: number): string {
  if (!base) return '—';
  return `${((hits / base) * 100).toFixed(1)}%`;
}
function fmtSec(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${Math.round(v)}s`;
}
function fmtMeters(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${Math.round(v)}m`;
}
function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}
function fmtDamage(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return Math.round(v).toLocaleString('zh-CN');
}
function fmtFollow(e: SuspectEvidenceRow): string {
  const parts: string[] = [];
  if (e.landDelayS != null) {
    parts.push(`${e.landDelayS >= 0 ? '+' : ''}${e.landDelayS}s`);
  }
  if (e.landDistM != null) parts.push(`${Math.round(e.landDistM)}m`);
  return parts.length ? parts.join(' / ') : '—';
}
function fmtMatchMeta(e: SuspectEvidenceRow): string {
  const mode = [e.gameMode, e.matchType].filter(Boolean).join(' / ');
  const map = e.mapName || '—';
  return mode ? `${map} · ${mode}` : map;
}
function yesNo(v: boolean): string {
  return v ? '✓' : '—';
}

async function openDetail(r: SuspectRow): Promise<void> {
  detailOpen.value = true;
  detail.value = null;
  detailError.value = '';
  detailLimit.value = 200;
  targetSwitching.value = false;
  detailMore.value = false;
  detailLoading.value = true;
  const seq = ++detailSeq;
  try {
    const d = await fetchSuspectDetail(r.suspectUserId);
    if (seq !== detailSeq) return;
    detail.value = d;
  } catch (e) {
    if (seq !== detailSeq) return;
    detailError.value = (e as Error)?.message || t('sdata.detail.error');
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}

async function loadMoreEvidence(): Promise<void> {
  if (!detail.value || detailMore.value || targetSwitching.value) return;
  const next = Math.min(500, detail.value.evidence.length + 200);
  const seq = detailSeq;
  detailMore.value = true;
  detailError.value = '';
  try {
    const d = await fetchSuspectDetail(detail.value.suspect.suspectUserId, {
      targetId: detail.value.selectedTargetId,
      limit: next,
    });
    if (seq !== detailSeq) return;
    detail.value = d;
    detailLimit.value = next;
  } catch (e) {
    if (seq !== detailSeq) return;
    detailError.value = (e as Error)?.message || t('sdata.detail.error');
  } finally {
    if (seq === detailSeq) detailMore.value = false;
  }
}

/** 同一账号盯多个死亡笔记玩家时，切换当前查看的对象（会换该对象的证据） */
async function selectTarget(targetId: number): Promise<void> {
  if (
    !detail.value ||
    detail.value.selectedTargetId === targetId ||
    targetSwitching.value
  ) {
    return;
  }
  const seq = detailSeq;
  targetSwitching.value = true;
  detailError.value = '';
  try {
    const d = await fetchSuspectDetail(detail.value.suspect.suspectUserId, {
      targetId,
      limit: detailLimit.value,
    });
    if (seq !== detailSeq) return;
    detail.value = d;
  } catch (e) {
    if (seq !== detailSeq) return;
    detailError.value = (e as Error)?.message || t('sdata.detail.error');
  } finally {
    if (seq === detailSeq) targetSwitching.value = false;
  }
}

function closeDetail(): void {
  detailOpen.value = false;
  detailSeq += 1;
  targetSwitching.value = false;
  detailMore.value = false;
  detailLoading.value = false;
}


/** 嫌疑列表：loading / error / 竞态保护见 useAsyncData */
const { loading, error, run: reload } = useAsyncData(
  () =>
    fetchSuspects({
      level: level.value === 'all' ? undefined : level.value,
      page: page.value,
      limit: pageSize.value,
      target: targetKey.value || undefined,
      search: keyword.value || undefined,
    }),
  {
    onSuccess: (d) => {
      rows.value = d.items ?? [];
      total.value = d.total ?? 0;
      accounts.value = d.totalAccounts ?? 0;
      totalPairs.value = d.totalPairs ?? d.totalAccounts ?? 0;
    },
  },
);

/** 刷新 = 总览 + 明细一起（总览里的行数、最近任务会变） */
async function reloadAll(): Promise<void> {
  await Promise.all([ovRef.value?.reload(), reload()]);
}

function go(p: number): void {
  page.value = Math.min(Math.max(1, p), totalPages.value);
  void reload();
}

// 筛选/页码 ↔ URL 双向同步（刷新/复制链接能回到同一屏）
let syncingUrl = false;
watch(level, () => {
  if (syncingUrl) return;
  page.value = 1;
  q.level = level.value;
  q.page = '';
  void reload();
});
watch(targetKey, () => {
  if (syncingUrl) return;
  page.value = 1;
  q.target = targetKey.value;
  q.page = '';
  void reload();
});
watch(page, (p) => {
  if (syncingUrl) return;
  q.page = p > 1 ? String(p) : '';
});

watch(
  () => [q.level, q.target, q.search, q.page].join('|'),
  () => {
    const lv =
      q.level && LEVELS.includes(q.level) ? q.level : 'all';
    const tg = q.target || '';
    const kw = q.search || '';
    const pg = Math.max(Number(q.page) || 1, 1);
    if (
      lv === level.value &&
      tg === targetKey.value &&
      kw === keyword.value &&
      pg === page.value
    ) {
      return;
    }
    syncingUrl = true;
    level.value = lv;
    targetKey.value = tg;
    keyword.value = kw;
    searchInput.value = kw;
    page.value = pg;
    void nextTick(() => {
      syncingUrl = false;
      void reload();
    });
  },
);

onMounted(() => {
  void reload();
});
</script>

<style scoped>
/* 数值列右对齐（展示审计 F3：表头 text-align:right 而 td.num 原来没样式） */
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.ov {
  display: flex;
  flex-wrap: wrap;
  gap: 28px 40px;
  padding: 4px 0 18px;
}

.tables-card {
  margin-bottom: 16px;
}

.tables {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 12px;
}

.tables__item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 2px 8px 2px 0;
  color: var(--ink-2, #444);
}

.tables__name {
  color: var(--ink-3, #777);
}

.tables__rows {
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}

/* 表不存在 > 0 行：前者是「代码和库不一致」，后者只是「还没跑」 */
.tables__item--zero .tables__rows {
  color: var(--ink-3, #999);
}

.tables__item--bad .tables__rows {
  color: var(--tone-bad, #c0392b);
}

.body-pad {
  padding: 10px 16px 14px;
}

.nick {
  cursor: help;
}

.nick-link {
  appearance: none;
  border: none;
  border-bottom: 1px dashed var(--ink-3, #999);
  background: none;
  padding: 0;
  font: inherit;
  color: var(--ink);
  cursor: pointer;
}

.nick-link:hover {
  color: var(--c-brand);
  border-bottom-color: var(--c-brand);
}

.sdata-search {
  width: 220px;
  height: var(--ctl-h-sm, 28px);
  font-size: var(--t-xs);
}

.suspect-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.suspect-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.suspect-id {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--ink-3);
}

.target {
  color: var(--c-brand);
  text-decoration: none;
}

.target:hover {
  text-decoration: underline;
}

.target-multi {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 6px;
}

.target-multi .target + .target::before {
  content: '、';
  color: var(--ink-3);
  text-decoration: none;
}

.badge {
  display: inline-block;
  padding: 1px 6px;
  font-size: 10px;
  line-height: 1.4;
  border-radius: 999px;
  background: var(--hover, rgba(0, 0, 0, 0.05));
  color: var(--ink-2);
  white-space: nowrap;
}

/* ==================== 嫌疑人详情抽屉 ==================== */
.dt-err {
  margin: 12px 0;
}

.dt-section {
  padding: 14px 0 10px;
  border-bottom: 1px solid var(--hairline);
}

.dt-section:last-child {
  border-bottom: none;
}

.dt-h {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0 0 8px;
  font-size: 12px;
  font-weight: var(--w-semi, 600);
  color: var(--ink-2);
  letter-spacing: 0.02em;
}

.dt-count {
  font-size: 11px;
  font-weight: 400;
  color: var(--ink-3);
}

.dt-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 18px;
}

.dt-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 28px;
  padding: 3px 0;
  border-bottom: 1px dashed var(--hairline);
  font-size: 12px;
}

.dt-item--wide {
  grid-column: 1 / -1;
}

.dt-k {
  flex: none;
  color: var(--ink-3);
}

.dt-v {
  color: var(--ink);
  font-weight: 500;
  text-align: right;
  word-break: break-all;
}

.dt-tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.dt-tbl th {
  padding: 5px 8px;
  text-align: left;
  font-weight: 600;
  color: var(--ink-3);
  border-bottom: 1px solid var(--hairline);
  white-space: nowrap;
}

.dt-tbl td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--hairline);
  vertical-align: top;
}

.dt-tbl .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dt-note {
  margin: 6px 0 2px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--ink-3);
}

.ev-wrap {
  overflow-x: auto;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm, 4px);
}

.ev-tbl {
  min-width: 980px;
}

.ev-tbl tbody tr:nth-child(even) {
  background: var(--surface-2);
}

.ev-match {
  white-space: nowrap;
}

.ev-match__id {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  font-size: 11px;
  color: var(--ink-3);
}

.dt-copy {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.dt-more {
  display: flex;
  justify-content: center;
  padding: 10px 0 2px;
}

.dt-targets {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 4px 0 2px;
}

.dt-target {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm, 6px);
  background: var(--surface);
  color: var(--ink);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.dt-target:hover {
  border-color: var(--c-brand);
}

.dt-target.is-active {
  border-color: var(--c-brand);
  background: var(--hover);
  box-shadow: inset 2px 0 0 var(--c-brand);
}

.dt-target:disabled {
  cursor: progress;
  opacity: 0.65;
}

.dt-target__name {
  font-weight: 600;
}

.dt-target__meta {
  color: var(--ink-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

@media (max-width: 560px) {
  .dt-grid {
    grid-template-columns: 1fr;
  }
}

</style>
