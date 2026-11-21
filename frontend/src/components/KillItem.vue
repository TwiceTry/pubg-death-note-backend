<template>
  <div class="kill-item" :class="{ 'death-item': isDeath }">
    <div class="kill-left">
      <span class="kill-weapon">{{ i18n.translateWeapon(item.weaponId) }}</span>
      <span class="kill-victim" v-if="!isDeath">{{ item.victimName }}</span>
      <span class="kill-victim" v-else>被 <strong>{{ item.killerName }}</strong> 击杀</span>
      <AppTag v-if="isAI" tone="neutral">AI</AppTag>
      <!-- 不打 emoji：🎯 在深色底上比旁边的武器/距离都跳，
           而它表达的信息量并不比文字多。改用左侧一条红竖条
           （.sniper-flag 的 ::before）表示方向，文字保持克制。 -->
      <span v-if="isSniper" class="sniper-flag">疑似狙击</span>
    </div>
    <div class="kill-right">
      <span class="kill-headshot" v-if="item.isHeadshot">爆头</span>
      <span class="kill-distance">{{ formatDistance(item.distance) }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, inject } from 'vue'
import type { KillDetail } from '@/api/types'
import { useI18nStore } from '@/stores/i18n'
import { useFormat } from '@/composables/useFormat'
import { sniperIdsKey } from '@/composables/sniperIds'
import AppTag from '@/components/ui/AppTag.vue'

const props = defineProps<{
  item: KillDetail
  isDeath?: boolean
}>()

const i18n = useI18nStore()
const { formatDistance, isAIPlayer } = useFormat()
const sniperIds = inject(sniperIdsKey)

const relevantId = computed(() => (props.isDeath ? props.item.killerId : props.item.victimId))

const isAI = computed(() => isAIPlayer(relevantId.value))

const isSniper = computed(() => !!sniperIds?.value && sniperIds.value.has(relevantId.value))
</script>
