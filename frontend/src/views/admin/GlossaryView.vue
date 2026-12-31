<template>
  <AdPage>
    <AdPageHead eyebrow="Data" :title="t('glossary.title')" :sub="subText">
      <template #actions>
        <AdButton
          size="sm"
          :variant="dirtyCount ? 'primary' : 'default'"
          :disabled="!dirtyCount"
          :loading="saving"
          @click="save"
        >
          {{ dirtyCount ? t('glossary.saveN', { n: dirtyCount }) : t('glossary.saved') }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <!-- 未收录：库里出现过、字典里没有 —— 新赛季最常见的动作就是来这里补两条 -->
    <AdCard v-if="missingTotal" eyebrow="Missing" :title="t('glossary.missing.title')">
      <p class="hint">{{ t('glossary.missing.hint') }}</p>
      <div v-for="(list, cat) in missing" :key="cat" class="miss">
        <template v-if="list.length">
          <span class="miss__cat">{{ categoryLabel(String(cat)) }}</span>
          <button
            v-for="m in list"
            :key="m.key"
            class="miss__chip"
            :title="missingTip(m)"
            @click="addMissing(String(cat), m.key)"
          >
            <code>{{ m.key }}</code>
            <span class="miss__n">{{ m.count }}</span>
            <span class="miss__plus">＋</span>
          </button>
        </template>
      </div>
    </AdCard>

    <AdCard :body-padding="false">
      <template #head>
        <div class="ad-toolbar">
          <AdFilterTabs v-model="category" :items="categoryTabs" />
          <span class="ad-toolbar__spacer" />
          <input v-model="q" class="search" :placeholder="t('glossary.search')" />
        </div>
      </template>

      <AdEmpty
        v-if="!rows.length"
        state="empty"
        :text="q.trim() ? t('glossary.emptySearch') : t('glossary.empty')"
      />

      <AdTable v-else :empty="false" :loading="loading">
        <template #head>
          <tr>
            <th scope="col" style="width: 34%">{{ t('glossary.col.key') }}</th>
            <th scope="col" style="width: 46%">{{ t('glossary.col.label') }}</th>
            <th scope="col" style="width: 20%">{{ t('glossary.col.ops') }}</th>
          </tr>
        </template>

        <tr v-for="r in rows" :key="r.key" :class="{ 'row--dirty': r.dirty, 'row--new': r.isNew }">
          <td>
            <code class="k">{{ r.key }}</code>
            <AdTag v-if="r.isNew" tone="info">{{ t('glossary.newTag') }}</AdTag>
          </td>
          <td>
            <input
              v-model="draft[category][r.key]"
              class="lab"
              :placeholder="t('glossary.labelPlaceholder')"
            />
          </td>
          <td class="ops">
            <AdButton v-if="r.dirty" size="sm" variant="ghost" @click="revert(r.key)">
              {{ t('glossary.revert') }}
            </AdButton>
            <AdButton size="sm" variant="danger" @click="removeKey(r.key)">
              {{ t('glossary.remove') }}
            </AdButton>
          </td>
        </tr>
      </AdTable>

      <template #foot>
        <span class="ad-hint">
          {{ t('glossary.foot', { n: rows.length, total: totalOf(category) }) }}
        </span>
      </template>
    </AdCard>
  </AdPage>
</template>

<script setup lang="ts">
/**
 * 游戏词表：地图 / 模式 / 武器 / 队伍 / 对局类型 / 模式归类的中文名。
 *
 * ## 为什么要有这一页
 *
 * 这些词随**赛季、版本、联动**天天变。以前它们在 `game-data-i18n.json` 里，
 * 跟着镜像走 —— 改一个地图名要重新构建、发版、部署，运营根本等不起。
 * 现在搬进 `game_glossary` 表：**在这里改、点保存、立即生效**，客户端下次请求就是新文案。
 *
 * ## 「未收录」是发现新词的入口
 *
 * 赛季更新后地图 id / 模式串会变（`TDM_Savage`、`mordor-fpp`），界面就会显示原始 id。
 * 这页直接把「库里出现过但字典里没有」的值列出来，点一下就能补 —— 不用肉眼翻几千场。
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { t } from '@/i18n';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdTable from '@/components/admin/ui/AdTable.vue';
import AdFilterTabs from '@/components/admin/ui/AdFilterTabs.vue';
import { toast } from '@/composables/useAdminToast';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { errorText } from '@/api/errors';
import {
  fetchGameGlossary,
  fetchGameGlossaryMissing,
  saveGameGlossary,
  type GlossaryCategory,
} from '@/api/admin';

const CATEGORIES: GlossaryCategory[] = [
  'maps',
  'gameModes',
  'weapons',
  'teams',
  'matchTypes',
  'modeKinds',
];

const category = ref<GlossaryCategory>('maps');
const q = ref('');
/** 类目 + 搜索词进 URL —— 刷新、复制链接能回到同一屏 */
const query = useQueryFilters({ cat: '', search: '' });
if (query.cat && CATEGORIES.includes(query.cat as GlossaryCategory)) {
  category.value = query.cat as GlossaryCategory;
}
if (query.search) q.value = query.search;
watch([category, q], () => {
  query.cat = category.value === 'maps' ? '' : category.value;
  query.search = q.value.trim();
});
watch(
  () => [query.cat, query.search].join('|'),
  () => {
    const cat = CATEGORIES.includes(query.cat as GlossaryCategory)
      ? (query.cat as GlossaryCategory)
      : 'maps';
    const kw = query.search || '';
    if (cat !== category.value) category.value = cat;
    if (kw !== q.value.trim()) q.value = kw;
  },
);
const error = ref('');
const saving = ref(false);
const loading = ref(false);
const version = ref('');

/** 服务端原值（用于算 dirty 与「恢复」） */
const origin = reactive<Record<string, Record<string, string>>>({});
/** 编辑中的值（保存时整类提交） */
const draft = reactive<Record<string, Record<string, string>>>({});

const missing = ref<
  Record<string, Array<{ key: string; count: number; lastSeenAt?: string }>>
>({});

const categoryTabs = computed(() =>
  CATEGORIES.map((c) => ({
    key: c,
    label: categoryLabel(c),
    count: Object.keys(draft[c] ?? {}).length,
  })),
);

const subText = computed(() =>
  version.value ? t('glossary.sub', { v: version.value }) : '',
);

const missingTotal = computed(() =>
  Object.values(missing.value).reduce((a, l) => a + l.length, 0),
);

const rows = computed(() => {
  const d = draft[category.value] ?? {};
  const o = origin[category.value] ?? {};
  const kw = q.value.trim().toLowerCase();
  return Object.keys(d)
    .filter(
      (k) => !kw || k.toLowerCase().includes(kw) || (d[k] ?? '').toLowerCase().includes(kw),
    )
    .sort((a, b) => a.localeCompare(b))
    .map((k) => ({
      key: k,
      isNew: !(k in o),
      dirty: (d[k] ?? '') !== (o[k] ?? ''),
    }));
});

const dirtyCount = computed(() => {
  const d = draft[category.value] ?? {};
  const o = origin[category.value] ?? {};
  const changed = Object.keys(d).filter((k) => (d[k] ?? '') !== (o[k] ?? '')).length;
  const removed = Object.keys(o).filter((k) => !(k in d)).length;
  return changed + removed;
});

/** 悬停提示：出现次数 + 最近一次见到（能看出是不是新赛季冒出来的） */
function missingTip(m: { key: string; count: number; lastSeenAt?: string }): string {
  const base = t('glossary.missing.addTip', { n: m.count });
  if (!m.lastSeenAt) return base;
  return `${base} · ${t('glossary.missing.lastSeen', { at: m.lastSeenAt.slice(5, 16).replace('T', ' ') })}`;
}

function categoryLabel(c: string): string {
  return t(`glossary.cat.${c}`);
}

function totalOf(c: string): number {
  return Object.keys(draft[c] ?? {}).length;
}

function revert(key: string): void {
  const o = origin[category.value] ?? {};
  if (key in o) draft[category.value][key] = o[key];
  else delete draft[category.value][key];
}

/** 清空值 = 删除（保存时值为空串的键会被后端删掉） */
function removeKey(key: string): void {
  draft[category.value][key] = '';
}

/** 「未收录」里点一下：加到当前类目并留空，填完保存 */
function addMissing(cat: string, key: string): void {
  const c = cat as GlossaryCategory;
  category.value = c;
  if (!draft[c]) draft[c] = {};
  if (!(key in draft[c])) draft[c][key] = '';
  q.value = key;
}

async function load(): Promise<void> {
  error.value = '';
  loading.value = true;
  try {
    const [d, m] = await Promise.all([
      fetchGameGlossary(),
      fetchGameGlossaryMissing().catch(() => ({ missing: {} })),
    ]);
    version.value = d.version;
    for (const c of CATEGORIES) {
      const dict = (d.data as Record<string, Record<string, string>>)[c] ?? {};
      origin[c] = { ...dict };
      draft[c] = { ...dict };
    }
    missing.value = m.missing ?? {};
  } catch (e) {
    error.value = errorText(e);
  } finally {
    loading.value = false;
  }
}

async function save(): Promise<void> {
  saving.value = true;
  error.value = '';
  try {
    const d = await saveGameGlossary(category.value, { ...draft[category.value] });
    toast.ok(
      t('glossary.savedToast', {
        added: d.added,
        updated: d.updated,
        removed: d.removed,
      }),
    );
    await load();
  } catch (e) {
    error.value = errorText(e);
    toast.bad(errorText(e));
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.search {
  width: 220px;
}

.hint {
  margin: 0 0 10px;
  font-size: 12px;
  color: var(--ink-3, #888);
}

.miss {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}

.miss__cat {
  font-size: 12px;
  color: var(--ink-3, #888);
  min-width: 72px;
}

.miss__chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: transparent;
  font-size: 12px;
  cursor: pointer;
}

.miss__chip:hover {
  border-color: var(--c-brand);
}

.miss__n {
  color: var(--ink-3, #999);
  font-variant-numeric: tabular-nums;
}

.miss__plus {
  color: var(--c-brand);
}

.k {
  font-size: 12px;
}

.lab {
  width: 100%;
  padding: 4px 8px;
  border: 1px solid var(--hairline);
  border-radius: 6px;
  background: transparent;
  font-size: 13px;
}

.lab:focus {
  outline: none;
  border-color: var(--c-brand);
}

.ops {
  display: flex;
  gap: 6px;
}

.row--dirty {
  background: rgba(255, 214, 102, 0.12);
}

.row--new td {
  background: rgba(120, 180, 255, 0.06);
}
</style>
