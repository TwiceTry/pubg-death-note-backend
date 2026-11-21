<template>
  <div class="page">
    <AdPageHead title="玩家名册" desc="改过名的保留全部历史昵称">
      <template #actions>
        <div class="head-ops">
        <input
          v-model="search"
          class="search"
          placeholder="搜索昵称或 id"
          @keyup.enter="reload"
        />
        <label class="toggle">
          <input v-model="changedOnly" type="checkbox" @change="reload" />
          只看改过名的
        </label>
        <AdButton size="sm" @click="reload">搜索</AdButton>
        </div>
        </template>
        </AdPageHead>

        <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

        <div>
        <div class="table-meta">
        共 <b>{{ total.toLocaleString() }}</b> 个 id
        <span v-if="loading" class="dim">查询中…</span>
      </div>

      <table class="roster">
        <thead>
          <tr>
            <th style="width: 34%">昵称</th>
            <th style="width: 30%">accountId</th>
            <th style="width: 9%">昵称数</th>
            <th style="width: 12%">最近出场</th>
            <th style="width: 9%">上次巡检</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="r in rows" :key="r.pubgId">
            <tr class="row" :class="{ changed: r.namesCount > 1 }">
              <td>
                <span class="nick">{{ r.nickname }}</span>
                <span v-if="r.namesCount > 1" class="tag-changed">改过名</span>
              </td>
              <td class="mono" :title="r.pubgId">{{ short(r.pubgId) }}</td>
              <td>{{ r.namesCount }}</td>
              <td class="mono">{{ fmt(r.lastSeenAt) }}</td>
              <td class="mono dim">{{ r.lastCheckedAt ? fmt(r.lastCheckedAt) : '从未' }}</td>
              <td>
                <button v-if="r.namesCount > 1" class="link" @click="toggleHistory(r.pubgId)">
                  {{ openId === r.pubgId ? '收起' : '看历史' }}
                </button>
                <span v-else class="dim">—</span>
              </td>
            </tr>
            <tr v-if="openId === r.pubgId" class="hist-row">
              <td colspan="6">
                <div v-if="historyLoading" class="hist-empty">加载中…</div>
                <div v-else class="hist-list">
                  <div
                    v-for="(h, i) in history"
                    :key="h.nickname"
                    class="hist-item"
                    :class="{ current: i === 0 }"
                  >
                    <span class="hist-nick">{{ h.nickname }}</span>
                    <span v-if="i === 0" class="tag-current">当前</span>
                    <span class="hist-time">
                      {{ fmt(h.firstSeenAt) }} → {{ fmt(h.lastSeenAt) }}
                    </span>
                  </div>
                </div>
              </td>
            </tr>
          </template>
          <tr v-if="!loading && !rows.length">
            <td colspan="6" class="empty">没有匹配的玩家</td>
          </tr>
        </tbody>
      </table>

      <div class="pager">
        <button class="btn btn-sm" :disabled="page <= 1" @click="go(page - 1)">上一页</button>
        <span class="pager-text">{{ page }} / {{ totalPages }}</span>
        <button class="btn btn-sm" :disabled="page >= totalPages" @click="go(page + 1)">
          下一页
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import AdPageHead from '@/components/admin/ui/AdPageHead.vue'
import AdButton from '@/components/admin/ui/AdButton.vue'
import AdBanner from '@/components/admin/ui/AdBanner.vue'
import { fetchNicknameHistory, fetchRoster, type RosterRow } from '@/api/admin'

const rows = ref<RosterRow[]>([])
const total = ref(0)
const page = ref(1)
const limit = 50
const search = ref('')
const changedOnly = ref(false)
const loading = ref(false)
const error = ref('')

const openId = ref('')
const history = ref<Array<{ nickname: string; firstSeenAt: string; lastSeenAt: string }>>([])
const historyLoading = ref(false)

const totalPages = computed(() => Math.max(Math.ceil(total.value / limit), 1))

function short(id: string) {
  return id.length > 24 ? `${id.slice(0, 12)}…${id.slice(-8)}` : id
}

function fmt(iso: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  // 时刻 → 浏览器时区
  return d.toLocaleString('sv-SE', { hour12: false }).slice(5, 16)
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const d = await fetchRoster({
      page: page.value,
      limit,
      search: search.value.trim(),
      changedOnly: changedOnly.value,
    })
    rows.value = d.items || []
    total.value = d.total || 0
  } catch (e: any) {
    error.value = e?.message || '加载失败'
  } finally {
    loading.value = false
  }
}

function reload() {
  page.value = 1
  openId.value = ''
  load()
}

function go(p: number) {
  if (p < 1 || p > totalPages.value) return
  page.value = p
  openId.value = ''
  load()
}

async function toggleHistory(id: string) {
  if (openId.value === id) {
    openId.value = ''
    return
  }
  openId.value = id
  history.value = []
  historyLoading.value = true
  try {
    const d = await fetchNicknameHistory(id)
    history.value = d.items || []
  } catch {
    history.value = []
  } finally {
    historyLoading.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.head-ops {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.search {
  width: 200px;
  padding: 7px 11px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  font-size: 13px;
  outline: none;
}
.search:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
}
.toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
}
.table-meta {
  padding: 11px 14px;
  font-size: 12.5px;
  color: var(--text-2);
  border-bottom: 1px solid var(--line);
}
.table-meta b {
  color: var(--text);
}
.roster {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.roster th {
  text-align: left;
  font-weight: 500;
  font-size: 12px;
  color: var(--text-2);
  padding: 9px 14px;
  background: var(--bg-subtle);
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
.roster td {
  padding: 10px 14px;
  border-bottom: 1px solid #f5f6f8;
}
.row:hover {
  background: var(--bg-subtle);
}
.row.changed .nick {
  font-weight: 600;
}
.nick {
  color: var(--text);
}
.tag-changed,
.tag-current {
  display: inline-block;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 3px;
  margin-left: 6px;
}
.tag-changed {
  background: var(--bg)7ed;
  color: #c2410c;
  border: 1px solid #fed7aa;
}
.tag-current {
  background: #f0fdf4;
  color: var(--success);
  border: 1px solid #a7f3d0;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: var(--text-2);
}
.dim {
  color: var(--text-3);
}
.link {
  background: none;
  border: none;
  color: var(--accent);
  font-size: 12.5px;
  cursor: pointer;
  padding: 0;
}
.link:hover {
  text-decoration: underline;
}
.hist-row td {
  background: var(--bg-subtle);
  padding: 10px 14px 14px 34px;
}
.hist-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.hist-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
}
.hist-nick {
  color: var(--text);
  min-width: 120px;
}
.hist-item.current .hist-nick {
  color: var(--text);
  font-weight: 600;
}
.hist-time {
  color: var(--text-3);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
}
.hist-empty {
  color: var(--text-3);
  font-size: 12.5px;
}
.empty {
  text-align: center;
  color: var(--text-3);
  padding: 30px !important;
}
.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 12px;
  border-top: 1px solid var(--line);
}
.pager-text {
  font-size: 12.5px;
  color: var(--text-2);
}
.btn-sm {
  padding: 4px 12px;
  font-size: 12px;
}
.err {
  padding: 9px 13px;
  border-radius: 8px;
  font-size: 13px;
  margin-bottom: 12px;
  background: var(--danger-bg);
  border: 1px solid #fecaca;
  color: var(--danger);
}
</style>
