<template>
  <AdCard eyebrow="Runtime" :title="t('rt.title')">
    <p class="desc">{{ t('rt.desc') }}</p>

    <div class="field">
      <span class="field__label">{{ t('rt.thread') }}</span>
      <label class="switch">
        <input
          type="checkbox"
          :checked="!!telemetry?.workerEnabled"
          :disabled="busy"
          @change="toggle(($event.target as HTMLInputElement).checked)"
        />
        <span>{{ telemetry?.workerEnabled ? t('rt.workerOn') : t('rt.workerOff') }}</span>
      </label>
    </div>

    <p class="hint">{{ t('rt.hint') }}</p>

    <div v-if="telemetry" class="stats">
      <span>{{
        t('rt.pool', {
          size: telemetry.pool.size,
          alive: telemetry.pool.alive,
          waiting: telemetry.pool.waiting,
        })
      }}</span>
      <span>{{ t('rt.crash', { crashes: telemetry.pool.crashes, fallbacks: telemetry.fallbacks }) }}</span>
    </div>
  </AdCard>
</template>

<script setup lang="ts">
/**
 * 运行时设置：遥测解析走不走 worker 线程。
 *
 * ## 为什么从「数据 → 比赛」页搬到概览
 *
 * 这是**全局运行期开关**，跟某一个数据页的数据没有关系。原来挂在比赛页里，
 * 看起来像是「比赛数据的某个选项」，与旁边的同步/重跑按钮混在一起。
 * 概览页是「这台机器现在什么状态、能拨哪些开关」的地方，放这儿更合适。
 *
 * 改完**立即生效、重启保留**（存 `app_settings`）。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '@/i18n';
import AdCard from '@/components/admin/ui/AdCard.vue';
import { toast } from '@/composables/useAdminToast';
import { errorText } from '@/api/errors';
import {
  fetchTelemetrySetting,
  setTelemetryWorker,
  type TelemetrySetting,
} from '@/api/admin';

const telemetry = ref<TelemetrySetting | null>(null);
const busy = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

async function load(): Promise<void> {
  try {
    telemetry.value = await fetchTelemetrySetting();
  } catch {
    /* 设置读不到不影响页面其它部分 */
  }
}

async function toggle(on: boolean): Promise<void> {
  busy.value = true;
  try {
    telemetry.value = await setTelemetryWorker(on);
    toast.ok(on ? t('rt.onOk') : t('rt.offOk'));
  } catch (e) {
    toast.bad(errorText(e));
    await load();
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  void load();
  // 池状态（排队/崩溃/降级）要看得到变化，5 秒刷一次
  timer = setInterval(load, 5000);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<style scoped>
.desc {
  margin: 0 0 10px;
  color: var(--ink-2, #444);
  font-size: 13px;
}

.field {
  display: flex;
  align-items: center;
  gap: 12px;
}

.field__label {
  font-size: 12px;
  color: var(--ink-3, #888);
}

.switch {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.hint {
  margin: 8px 0 0;
  font-size: 12px;
  color: var(--ink-3, #888);
}

.stats {
  display: flex;
  gap: 16px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--ink-2, #555);
  font-variant-numeric: tabular-nums;
}
</style>
