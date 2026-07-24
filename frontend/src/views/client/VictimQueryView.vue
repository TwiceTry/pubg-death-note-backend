<template>
  <div class="panel active" id="panel-victim">
    <div class="victim-guide">
      <div class="guide-icon">🎯</div>
      <div class="guide-text">
        {{ store.pageNickname
          ? `输入另一位玩家昵称，查看与 ${store.pageNickname} 的相互击杀记录`
          : '先查询死亡笔记，然后输入另一位玩家昵称，查看两名玩家之间的相互击杀记录'
        }}
      </div>
    </div>

    <div class="form-group">
      <label>另一位玩家昵称</label>
      <input type="text" v-model="targetNickname" placeholder="输入另一位玩家的PUBG昵称" @keypress.enter="queryVictim">
    </div>
    <div class="victim-buttons">
      <button class="btn" :disabled="loading" @click="queryVictim">查询互动记录</button>
      <button class="btn btn-sniper" :disabled="loading" @click="querySnipers">查询狙击榜单</button>
    </div>

    <div class="result show" v-if="loading">
      <div class="loading">加载中</div>
    </div>

    <div class="result show error" v-else-if="error">
      <div class="result-title">错误</div>
      <p>{{ error }}</p>
    </div>

    <!-- 互杀结果 -->
    <div class="result show success" v-else-if="victimResult">
      <div style="margin-top: 15px;">
        <div class="result-title">{{ store.pageNickname }} vs {{ victimResult.targetName }}</div>
        <div class="vs-stats">
          <div class="vs-stat">
            <div class="vs-stat-value kills">{{ victimResult.myKills }}</div>
            <div class="vs-stat-label">{{ store.pageNickname }} 击杀 {{ victimResult.targetName }}</div>
          </div>
          <div class="vs-divider">VS</div>
          <div class="vs-stat">
            <div class="vs-stat-value deaths">{{ victimResult.theirKills }}</div>
            <div class="vs-stat-label">{{ victimResult.targetName }} 击杀 {{ store.pageNickname }}</div>
          </div>
        </div>

        <div class="vs-section" v-if="victimResult.myKillDetails.length > 0">
          <div class="vs-section-title kills">
            {{ store.pageNickname }} 击杀 {{ victimResult.targetName }} ({{ victimResult.myKills }}次)
          </div>
          <KillItem v-for="(kill, idx) in victimResult.myKillDetails" :key="'my-' + idx" :item="kill" />
        </div>

        <div class="vs-section" v-if="victimResult.theirKillDetails.length > 0">
          <div class="vs-section-title deaths">
            {{ victimResult.targetName }} 击杀 {{ store.pageNickname }} ({{ victimResult.theirKills }}次)
          </div>
          <KillItem v-for="(kill, idx) in victimResult.theirKillDetails" :key="'their-' + idx" :item="kill" :is-death="true" />
        </div>

        <div class="empty-state" v-if="victimResult.myKills === 0 && victimResult.theirKills === 0">
          {{ store.pageNickname }} 和 {{ victimResult.targetName }} 没有相互击杀记录
        </div>
      </div>
    </div>

    <!-- 狙击榜单 -->
    <div class="result show success" v-else-if="sniperResult">
      <div class="result-title">狙击榜单 - {{ store.pageNickname }}</div>
      <div class="sniper-count" v-if="sniperResult.length > 0">
        共 <strong>{{ sniperResult.length }}</strong> 名互动玩家
      </div>
      <div class="empty-state" v-else>暂无互动玩家（互动2次以上）</div>
      <div class="sniper-list" v-if="sniperResult.length > 0">
        <div v-for="(sniper, idx) in sniperResult" :key="idx">
          <div class="sniper-item" @click="toggleSniperDetail(sniper)">
            <div class="sniper-rank">#{{ idx + 1 }}</div>
            <div class="sniper-info">
              <div class="sniper-name">{{ sniper.killerName }}</div>
              <div class="sniper-stats">
                <span>{{ sniper.killerName }} 击杀 {{ store.pageNickname }}: <strong>{{ sniper.killsByThem }}</strong> 次</span>
                <span>{{ store.pageNickname }} 击杀 {{ sniper.killerName }}: <strong>{{ sniper.killsByMe }}</strong> 次</span>
                <span>总互动: <strong>{{ sniper.totalInteractions }}</strong> 次</span>
              </div>
            </div>
            <div class="sniper-expand-icon">{{ expandedSniper === sniper.killerName ? '▼' : '▶' }}</div>
          </div>
          <div class="sniper-details" v-if="expandedSniper === sniper.killerName">
            <div v-if="sniperDetailLoading" class="sniper-details-loading">加载中...</div>
            <template v-else-if="sniperDetail">
              <div class="vs-stats">
                <div class="vs-stat">
                  <div class="vs-stat-value kills">{{ sniperDetail.myKills }}</div>
                  <div class="vs-stat-label">{{ store.pageNickname }} 击杀 {{ sniper.killerName }}</div>
                </div>
                <div class="vs-stat">
                  <div class="vs-stat-value deaths">{{ sniperDetail.theirKills }}</div>
                  <div class="vs-stat-label">{{ sniper.killerName }} 击杀 {{ store.pageNickname }}</div>
                </div>
              </div>
              <div class="vs-section" v-if="sniperDetail.myKillDetails.length > 0">
                <div class="vs-section-title kills">{{ store.pageNickname }} 击杀 {{ sniper.killerName }} ({{ sniperDetail.myKills }}次)</div>
                <KillItem v-for="(kill, i) in sniperDetail.myKillDetails" :key="'sd-my-' + i" :item="kill" />
              </div>
              <div class="vs-section" v-if="sniperDetail.theirKillDetails.length > 0">
                <div class="vs-section-title deaths">{{ sniper.killerName }} 击杀 {{ store.pageNickname }} ({{ sniperDetail.theirKills }}次)</div>
                <KillItem v-for="(kill, i) in sniperDetail.theirKillDetails" :key="'sd-th-' + i" :item="kill" :is-death="true" />
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useDeathNoteStore } from '@/stores/death-note'
import { fetchVictimHistory, fetchKilledBy, fetchSnipers } from '@/api/death-note'
import type { KillDetail, SniperInfo } from '@/api/types'
import KillItem from '@/components/KillItem.vue'

const store = useDeathNoteStore()

const targetNickname = ref('')
const loading = ref(false)
const error = ref('')
const expandedSniper = ref<string | null>(null)
const sniperDetailLoading = ref(false)

interface VictimResult {
  targetName: string
  myKills: number
  theirKills: number
  myKillDetails: KillDetail[]
  theirKillDetails: KillDetail[]
}

interface SniperDetail {
  myKills: number
  theirKills: number
  myKillDetails: KillDetail[]
  theirKillDetails: KillDetail[]
}

const victimResult = ref<VictimResult | null>(null)
const sniperResult = ref<SniperInfo[] | null>(null)
const sniperDetail = ref<SniperDetail | null>(null)

async function queryVictim() {
  if (!store.pageNickname) {
    alert('请先查询死亡笔记')
    return
  }
  const target = targetNickname.value.trim()
  if (!target) {
    alert('请填写另一位玩家昵称')
    return
  }

  loading.value = true
  error.value = ''
  victimResult.value = null
  sniperResult.value = null

  try {
    const [data1, data2] = await Promise.all([
      fetchVictimHistory(store.pageNickname, target),
      fetchKilledBy(store.pageNickname, target),
    ])

    victimResult.value = {
      targetName: target,
      myKills: data1.success ? data1.killDetails.length : 0,
      theirKills: data2.success ? data2.killDetails.length : 0,
      myKillDetails: data1.success ? data1.killDetails : [],
      theirKillDetails: data2.success ? data2.killDetails : [],
    }
  } catch (e: any) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

async function querySnipers() {
  if (!store.pageNickname) {
    alert('请先查询死亡笔记')
    return
  }

  loading.value = true
  error.value = ''
  victimResult.value = null
  sniperResult.value = null

  try {
    const data = await fetchSnipers(store.pageNickname)
    if (!data.success) {
      error.value = data.message || '请求失败'
      return
    }
    sniperResult.value = data.snipers
  } catch (e: any) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

async function toggleSniperDetail(sniper: SniperInfo) {
  if (expandedSniper.value === sniper.killerName) {
    expandedSniper.value = null
    sniperDetail.value = null
    return
  }

  expandedSniper.value = sniper.killerName
  sniperDetailLoading.value = true
  sniperDetail.value = null

  try {
    const [data1, data2] = await Promise.all([
      fetchVictimHistory(store.pageNickname, sniper.killerName),
      fetchKilledBy(store.pageNickname, sniper.killerName),
    ])

    sniperDetail.value = {
      myKills: data1.success ? data1.killDetails.length : 0,
      theirKills: data2.success ? data2.killDetails.length : 0,
      myKillDetails: data1.success ? data1.killDetails : [],
      theirKillDetails: data2.success ? data2.killDetails : [],
    }
  } catch (e) {
    sniperDetail.value = null
  } finally {
    sniperDetailLoading.value = false
  }
}
</script>
