<template>
  <AdPage>
    <AdPageHead eyebrow="Plugin" :title="t('mdata.title')" :sub="t('mdata.sub')">
      <template #actions>
        <AdButton
          size="sm"
          :loading="playersLoading || mapsLoading || loading || matchesLoading"
          @click="refreshAll"
        >
          {{ t('common.refresh') }}
        </AdButton>
      </template>
    </AdPageHead>

    <AdBanner v-if="error" tone="error">{{ error }}</AdBanner>

    <AdPluginOverview ref="overviewRef" name="map_deaths" />

    <!-- 玩家页签：只列出已生成死亡笔记的玩家，默认全部已生成玩家 -->
    <div class="md-players">
      <div class="md-players__head">
        <span class="ad-eyebrow">{{ t('mdata.player') }}</span>
        <span class="ad-hint">{{ t('mdata.playerHint') }}</span>
      </div>
      <div class="md-players__list" role="tablist" :aria-label="t('mdata.player')">
        <button
          type="button"
          class="md-player"
          :class="{ 'is-active': selectedPlayer === '__all__' }"
          role="tab"
          :aria-selected="selectedPlayer === '__all__'"
          @click="onPlayerChange('__all__')"
        >
          {{ t('mdata.playerAll') }}
          <span class="md-player__count">{{ playersTotalDeaths.toLocaleString() }}</span>
        </button>
        <button
          v-for="p in players"
          :key="p.userId"
          type="button"
          class="md-player"
          :class="{ 'is-active': selectedPlayer === p.userId }"
          role="tab"
          :aria-selected="selectedPlayer === p.userId"
          :title="p.userId"
          @click="onPlayerChange(p.userId)"
        >
          {{ p.nickname }}
          <span class="md-player__count">{{ p.deaths.toLocaleString() }}</span>
        </button>
        <span v-if="!players.length && !playersLoading" class="md-players__empty">
          {{ t('mdata.playersEmpty') }}
        </span>
      </div>
    </div>

    <div
      ref="mapCardRef"
      class="md-map-card"
      :class="{ 'is-fullscreen': isFullscreen }"
    >
      <AdCard :title="mapLabel || t('mdata.title')" eyebrow="Map" :body-padding="false">
      <template #actions>
        <span v-if="points.length" class="ad-hint">
          {{ t('mdata.markers', { n: points.length.toLocaleString() }) }}
          <template v-if="truncated">
            · {{ t('mdata.truncated', { n: points.length, total }) }}
          </template>
        </span>
        <span v-if="points.length" class="md-zoom">
          <span class="md-mode" role="group" :aria-label="t('mdata.mode')">
            <button
              type="button"
              class="md-mode__btn"
              :class="{ on: viewMode === 'marker' }"
              role="tab"
              :aria-selected="viewMode === 'marker'"
              @click="setViewMode('marker')"
            >
              {{ t('mdata.modeMarker') }}
            </button>
            <button
              type="button"
              class="md-mode__btn"
              :class="{ on: viewMode === 'heatmap' }"
              role="tab"
              :aria-selected="viewMode === 'heatmap'"
              @click="setViewMode('heatmap')"
            >
              {{ t('mdata.modeHeatmap') }}
            </button>
          </span>
          <button
            type="button"
            class="md-zoom__btn"
            :disabled="zoomIndex === 0"
            title="缩小"
            @click="zoomOut"
          >
            −
          </button>
          <span class="md-zoom__val">{{ Math.round(zoom * 100) }}%</span>
          <button
            type="button"
            class="md-zoom__btn"
            :disabled="zoomIndex === zoomLevels.length - 1"
            title="放大"
            @click="zoomIn"
          >
            ＋
          </button>
          <button
            type="button"
            class="md-zoom__reset"
            :disabled="zoomIndex === 0"
            @click="resetZoom"
          >
            复位
          </button>
          <button
            type="button"
            class="md-zoom__reset md-fs-btn"
            :title="t(isFullscreen ? 'mdata.fs.exit' : 'mdata.fs.enter')"
            @click="toggleMapFullscreen"
          >
            {{ t(isFullscreen ? 'mdata.fs.exit' : 'mdata.fs.enter') }}
          </button>
        </span>
      </template>

      <div class="md-toolbar">
        <label class="md-field">
          <span class="ad-eyebrow">{{ t('mdata.map') }}</span>
          <select v-model="selectedMap" @change="onMapChange">
            <option v-for="m in maps" :key="m.mapName" :value="m.mapName">
              {{ m.label || i18n.translateMap(m.mapName) }} ·
              {{ t('mdata.markers', { n: m.deaths.toLocaleString() }) }}
            </option>
          </select>
        </label>

        <label class="md-field">
          <span class="ad-eyebrow">{{ t('mdata.match') }}</span>
          <select v-model="selectedMatch" @change="onMatchChange">
            <option value="__all__">{{ t('mdata.matchAll', { n: 5000 }) }}</option>
            <option v-for="m in matches" :key="m.id" :value="m.id">
              {{
                t('mdata.matchOption', {
                  id: shortenId(m.id),
                  time: shortDateTime(m.playedAt || ''),
                  n: m.deathCount,
                })
              }}
            </option>
          </select>
        </label>

        <label class="md-field md-field--search">
          <span class="ad-eyebrow">{{ t('common.search') }}</span>
          <input
            v-model="searchInput"
            type="search"
            :placeholder="t('mdata.searchPlaceholder')"
            :aria-label="t('mdata.searchPlaceholder')"
            @keyup.enter="applyFilters"
            @search="applyFilters"
          />
        </label>
        <AdButton size="sm" @click="applyFilters">{{ t('common.search') }}</AdButton>
        <AdButton size="sm" variant="ghost" @click="resetFilters">
          {{ t('mdata.reset') }}
        </AdButton>
      </div>

      <div class="md-layout">
        <div class="md-map-wrap">
          <div
            ref="viewportRef"
            class="md-viewport"
            :class="{ 'is-zoomed': canPan }"
            @wheel.prevent="onMapWheel"
            @dblclick.prevent="onMapDblClick"
            @mousedown="onMapMouseDown"
          >
            <!-- 底图：由视口 canvas 从离屏缓存裁剪绘制（缩放时不再重新解码/栅格化 8K 原图） -->
            <canvas
              v-if="mapImageUrl"
              ref="baseCanvasRef"
              class="md-base-canvas"
              aria-hidden="true"
            />
            <div ref="scrollerRef" class="md-scroller">
              <div
                class="md-canvas"
                :style="{
                  width: stageSize > 0 ? `${stageSize}px` : `${zoom * 100}%`,
                }"
              >
                <div class="md-ratio">
                  <div ref="stageRef" class="md-stage" :class="{ 'md-stage--noimg': !mapImageUrl }">
            <div v-if="!mapImageUrl" class="md-placeholder">
              <span class="md-placeholder__grid" aria-hidden="true" />
              <span class="md-placeholder__text">{{ t('mdata.noImage') }}</span>
            </div>

            <!-- 热力图：果冻质感密度场 PNG（alpha 已烘焙），底图细节仍透出来 -->
            <div
              v-if="points.length && showHeatmap"
              class="md-markers md-heatmap"
              @click="onMapClick"
            >
              <img
                class="md-markers__img md-heatmap__img"
                :src="heatmapUrl"
                alt=""
                draggable="false"
              />
            </div>
            <!-- 标注模式的透明命中层：散点由视口上的 canvas 绘制（见 drawMarkers） -->
            <div
              v-if="points.length && showMarkers"
              class="md-markers md-markers--hit"
              @click="onMapClick"
            />
            <button
              v-if="selectedDeath && showMarkers"
              type="button"
              class="md-marker"
              :class="dotClass(selectedDeath)"
              :style="dotStyle(selectedDeath)"
              :title="markerTitle(selectedDeath)"
              :aria-label="markerTitle(selectedDeath)"
            >
              <span class="md-pin" aria-hidden="true"></span>
              <span class="md-pin-tail" aria-hidden="true"></span>
            </button>

                    <div v-if="loading" class="md-loading">{{ t('mdata.loading') }}</div>
                    <div v-else-if="!points.length" class="md-empty">
                      <AdEmpty :state="'empty'" :text="t('mdata.empty')" :hint="t('mdata.emptyHint')" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <!--
              标注层：按视口像素在 canvas 上重绘，只画当前可见点位。
              原来把全部点位合成一张 SVG data URI 并随整张地图（最高 8×）栅格化：
              5000 点 × 800% 缩放时解码/栅格化/内存都很重，且每次缩放都要重编码。
            -->
            <canvas
              v-if="points.length && showMarkers"
              ref="markersCanvasRef"
              class="md-markers-canvas"
              aria-hidden="true"
            />
            <!-- 玩家昵称水印：固定覆盖整个地图视口，缩放/平移/截图始终可见；在标记层下方，不挡操作 -->
            <div v-if="watermarkText" class="md-watermark" aria-hidden="true">
              <span
                v-for="(n, idx) in 40"
                :key="n"
                class="md-watermark__item"
                :class="[
                  watermarkToneClass(idx),
                  { 'is-long': watermarkText.length > 14 },
                ]"
                :style="watermarkToneStyle(idx)"
              >
                {{ watermarkText }}
              </span>
            </div>
          </div>

          <div class="md-legend">
            <span class="md-legend__item">
              <i class="md-swatch md-swatch--normal" />
              {{ t('mdata.legend.normal') }}
            </span>
            <span class="md-legend__item">
              <i class="md-swatch md-swatch--team" />
              {{ t('mdata.legend.teamKill') }}
            </span>
            <span class="md-legend__item">
              <i class="md-swatch md-swatch--suicide" />
              {{ t('mdata.legend.suicide') }}
            </span>
            <span class="md-legend__item">
              <i class="md-swatch md-swatch--headshot" />
              {{ t('mdata.legend.headshot') }}
            </span>
            <span class="md-legend__spacer" />
            <span class="ad-hint">
              {{ t('mdata.source.telemetry') }} {{ sourceCounts.telemetry }} ·
              {{ t('mdata.source.replay') }} {{ sourceCounts.replay }}
            </span>
          </div>
          <p class="ad-hint md-zoom-hint">{{ t('mdata.zoomHint') }}</p>
        </div>

        <aside class="md-side">
          <div class="md-side__block">
            <span class="ad-eyebrow">{{ t('mdata.detail.title') }}</span>
            <template v-if="selectedDeath">
              <div class="md-flags">
                <AdTag v-if="selectedDeath.isSuicide" tone="muted">
                  {{ t('mdata.detail.suicide') }}
                </AdTag>
                <AdTag v-if="selectedDeath.isTeamKill && !selectedDeath.isSuicide" tone="warn">
                  {{ t('mdata.detail.teamKill') }}
                </AdTag>
                <AdTag v-if="selectedDeath.isHeadshot" tone="bad">
                  {{ t('mdata.detail.headshot') }}
                </AdTag>
              </div>
              <dl class="md-detail">
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.victim') }}</dt>
                  <dd>
                    <span class="md-strong">{{ selectedDeath.victimName }}</span>
                    <AdCopy
                      :text="selectedDeath.victimName"
                      :title="t('common.copyNickname')"
                    />
                    <span class="mono md-dim">{{ shortenId(selectedDeath.victimId) }}</span>
                    <AdCopy
                      :text="selectedDeath.victimId"
                      :title="t('common.copyUserId')"
                    />
                  </dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.killer') }}</dt>
                  <dd>
                    <template v-if="selectedDeath.killerName">
                      <span class="md-strong">{{ selectedDeath.killerName }}</span>
                      <AdCopy
                        :text="selectedDeath.killerName"
                        :title="t('common.copyNickname')"
                      />
                      <template v-if="selectedDeath.killerId">
                        <span class="mono md-dim">{{ shortenId(selectedDeath.killerId) }}</span>
                        <AdCopy
                          :text="selectedDeath.killerId"
                          :title="t('common.copyUserId')"
                        />
                      </template>
                    </template>
                    <span v-else class="ad-muted">
                      {{ selectedDeath.isSuicide ? t('mdata.detail.suicide') : '—' }}
                    </span>
                  </dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.weapon') }}</dt>
                  <dd>{{ weaponText(selectedDeath) }}</dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.distance') }}</dt>
                  <dd>
                    <template v-if="selectedDeath.distanceM != null">
                      {{ t('mdata.detail.meters', { n: selectedDeath.distanceM }) }}
                    </template>
                    <template v-else>—</template>
                  </dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.reason') }}</dt>
                  <dd>{{ selectedDeath.damageReason || '—' }}</dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.time') }}</dt>
                  <dd>{{ fullTime(selectedDeath.timestamp) }}</dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.match') }}</dt>
                  <dd>
                    <span class="mono">{{ shortenId(selectedDeath.matchId) }}</span>
                    <AdCopy
                      :text="selectedDeath.matchId"
                      :title="t('common.copyMatchId')"
                    />
                  </dd>
                </div>
                <div class="md-detail__row">
                  <dt>{{ t('mdata.detail.source') }}</dt>
                  <dd>{{ sourceText(selectedDeath.source) }}</dd>
                </div>
              </dl>
            </template>
            <p v-else class="ad-hint md-side__hint">
              {{ t('mdata.detail.noSelection') }}
            </p>
          </div>

          <div class="md-side__block">
            <span class="ad-eyebrow">{{ t('mdata.stat.types') }}</span>
            <div class="md-stats">
              <div class="md-stat">
                <b>{{ counts.normal }}</b>
                <span>{{ t('mdata.stat.normal') }}</span>
              </div>
              <div class="md-stat">
                <b>{{ counts.teamKill }}</b>
                <span>{{ t('mdata.stat.teamKill') }}</span>
              </div>
              <div class="md-stat">
                <b>{{ counts.suicide }}</b>
                <span>{{ t('mdata.stat.suicide') }}</span>
              </div>
            </div>
          </div>

          <p class="ad-hint md-attribution">{{ t('mdata.attribution') }}</p>
        </aside>
      </div>
      </AdCard>
    </div>
  </AdPage>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { t } from '@/i18n';
import AdPage from '@/components/admin/ui/AdPage.vue';
import AdPageHead from '@/components/admin/ui/AdPageHead.vue';
import AdCard from '@/components/admin/ui/AdCard.vue';
import AdButton from '@/components/admin/ui/AdButton.vue';
import AdTag from '@/components/admin/ui/AdTag.vue';
import AdBanner from '@/components/admin/ui/AdBanner.vue';
import AdEmpty from '@/components/admin/ui/AdEmpty.vue';
import AdCopy from '@/components/admin/ui/AdCopy.vue';
import AdPluginOverview from '@/components/admin/AdPluginOverview.vue';
import { useI18nStore } from '@/stores/i18n';
import { useQueryFilters } from '@/composables/useQueryFilters';
import { errorText } from '@/api/errors';
import { shortDateTime, shortenId } from '@/utils/format';
import {
  WATERMARK_COUNT,
  buildWatermarkTones,
  defaultWatermarkTone,
  loadWatermarkLuma,
  type WatermarkCellTone,
  type WatermarkLuma,
} from '@/utils/watermarkTone';
import {
  fetchMapDeathMaps,
  fetchMapDeathMatches,
  fetchMapDeathPlayers,
  fetchMapDeathPoints,
  type MapDeathMapInfo,
  type MapDeathMatchInfo,
  type MapDeathPlayerInfo,
  type MapDeathPoint,
  type MapDeathPointsResult,
} from '@/api/admin';

const i18n = useI18nStore();
const overviewRef = ref<{ reload: () => Promise<void> } | null>(null);

const players = ref<MapDeathPlayerInfo[]>([]);
const playersTotalDeaths = ref(0);
const playersLoading = ref(false);
const selectedPlayer = ref('__all__');
const maps = ref<MapDeathMapInfo[]>([]);
const selectedMap = ref('');
const matches = ref<MapDeathMatchInfo[]>([]);
const selectedMatch = ref('__all__');
const searchInput = ref('');
const keyword = ref('');

/** 展示模式：标注（散点图钉） / 热力图（密度渐变） */
const viewMode = ref<'marker' | 'heatmap'>('marker');
const showHeatmap = computed(() => viewMode.value === 'heatmap');
const showMarkers = computed(() => !showHeatmap.value);

/** 当前玩家/地图/场次/关键词 + 展示模式都进 URL —— 刷新/复制链接能回到同一张图同一场 */
const q = useQueryFilters({ player: '', map: '', match: '', q: '', view: '' });
if (q.player) selectedPlayer.value = q.player;
if (q.map) selectedMap.value = q.map;
if (q.match) selectedMatch.value = q.match;
if (q.q) {
  searchInput.value = q.q;
  keyword.value = q.q;
}
if (q.view === 'heatmap') viewMode.value = 'heatmap';

const points = ref<MapDeathPoint[]>([]);
const selectedDeath = ref<MapDeathPoint | null>(null);
const meta = ref<{
  mapName: string;
  mapLabel: string;
  imageUrl: string | null;
  worldSize: number;
  hasImage: boolean;
} | null>(null);
const total = ref(0);
const truncated = ref(false);

const mapsLoading = ref(false);
const matchesLoading = ref(false);
const loading = ref(false);

/** 地图缩放/平移：标注图标按固定 CSS 像素渲染，放大只拉开点位间距（最高 800%） */
const zoomLevels = [
  1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.5, 5, 5.5,
  6, 6.5, 7, 7.5, 8,
];
const zoomIndex = ref(0);
const zoom = computed(() => zoomLevels[zoomIndex.value]);
const viewportRef = ref<HTMLElement | null>(null);
const scrollerRef = ref<HTMLElement | null>(null);
const stageRef = ref<HTMLElement | null>(null);
const markersCanvasRef = ref<HTMLCanvasElement | null>(null);
const baseCanvasRef = ref<HTMLCanvasElement | null>(null);
const mapCardRef = ref<HTMLElement | null>(null);
const isFullscreen = ref(false);
let nativeFullscreenActive = false;
/** 全屏切换过渡期间要保住的视口中心地图点（尺寸稳定前可能多次重算） */
let pendingFullscreenAnchor: ZoomAnchor | null = null;
let pendingFullscreenTimer: ReturnType<typeof setTimeout> | null = null;
let viewportResizeObserver: ResizeObserver | null = null;
const mapBaseWidth = ref(0);
const mapBaseHeight = ref(0);
/** 地图舞台边长：取视口长边 × 缩放倍数（正方形地图，铺满矩形视口由滚动平移实现） */
const stageSize = computed(
  () => Math.max(mapBaseWidth.value, mapBaseHeight.value || 0) * zoom.value,
);
/**
 * 地图内容是否超出视口（任意方向）。
 *
 * 不能用 `zoom > 1` 判断：视口不一定是正方形（全屏时是矩形），
 * 100% 缩放按长边铺满后另一方向依然超出，也需要拖动/滚动查看。
 */
const canPan = computed(() => {
  const w = mapBaseWidth.value;
  const h = mapBaseHeight.value || w;
  if (!w || !h) return false;
  const content = Math.max(w, h) * zoom.value;
  return content > w + 1 || content > h + 1;
});

/** 当前选中的玩家（__all__ = 全部已生成死亡笔记玩家） */
const selectedPlayerId = computed(() =>
  selectedPlayer.value === '__all__' ? undefined : selectedPlayer.value,
);

/** 水印文案：当前选中的已生成玩家昵称；「全部已生成玩家」时展示对应昵称（多人用 · 连接） */
const watermarkText = computed(() => {
  const names = players.value.map((p) => p.nickname).filter(Boolean);
  if (selectedPlayer.value === '__all__') {
    if (names.length <= 3) return names.join(' · ');
    return `${names.slice(0, 3).join(' · ')} 等 ${names.length} 人`;
  }
  const picked = players.value.find((p) => p.userId === selectedPlayer.value);
  return picked?.nickname ?? names[0] ?? '';
});
const error = ref('');

/** 请求序号：快速切地图/场次时丢弃过期响应 */
let pointsSeq = 0;
let matchesSeq = 0;

const mapLabel = computed(() => {
  if (meta.value?.mapLabel) return meta.value.mapLabel;
  return i18n.translateMap(selectedMap.value);
});
const mapImageUrl = computed(() => meta.value?.imageUrl ?? null);

/** 地图缩略图地址（用于自适应水印取背景亮度；主图 8K 不参与采样） */
const watermarkThumbUrl = computed(() => {
  const img = mapImageUrl.value;
  if (!img) return null;
  const next = img.replace(
    /\/maps\/([^/]+\.webp)(\?.*)?$/,
    '/maps/thumbs/$1',
  );
  return next === img ? null : next;
});

// 水印自适应颜色：每次地图切换/缩放/平移后，按当前可视区域背景亮度重算 40 格颜色
const watermarkTones = ref<WatermarkCellTone[]>(
  Array.from({ length: WATERMARK_COUNT }, () => defaultWatermarkTone()),
);
let watermarkLuma: WatermarkLuma | null = null;
let watermarkLumaUrl = '';
let watermarkTimer: ReturnType<typeof setTimeout> | null = null;
let watermarkRaf = 0;

function watermarkToneClass(idx: number): string {
  return watermarkTones.value[idx]?.light === false ? 'is-dark' : 'is-light';
}

function watermarkToneStyle(idx: number): Record<string, string> {
  const color = watermarkTones.value[idx]?.color;
  return color ? { color } : {};
}

function updateWatermarkTones(): void {
  if (typeof document === 'undefined') return;
  const el = scrollerRef.value;
  const vw = el?.clientWidth || viewportRef.value?.clientWidth || mapBaseWidth.value || 0;
  const vh = el?.clientHeight || vw;
  if (!vw || !vh) return;
  const sw = Math.max(1, el?.scrollWidth || vw * zoom.value);
  const sh = Math.max(1, el?.scrollHeight || sw);
  const sl = el?.scrollLeft || 0;
  const st = el?.scrollTop || 0;
  const next = buildWatermarkTones(watermarkLuma, {
    x0: sl / sw,
    x1: (sl + vw) / sw,
    y0: st / sh,
    y1: (st + vh) / sh,
  });
  let changed = false;
  for (let i = 0; i < next.length; i++) {
    const cur = watermarkTones.value[i];
    if (!cur || cur.color !== next[i].color || cur.light !== next[i].light) {
      changed = true;
      break;
    }
  }
  if (changed) watermarkTones.value = next;
}

function scheduleWatermarkTones(delay = 55): void {
  if (typeof window === 'undefined') return;
  if (watermarkTimer != null || watermarkRaf) return;
  watermarkTimer = setTimeout(() => {
    watermarkTimer = null;
    if (typeof window.requestAnimationFrame === 'function') {
      watermarkRaf = window.requestAnimationFrame(() => {
        watermarkRaf = 0;
        updateWatermarkTones();
      });
    } else {
      updateWatermarkTones();
    }
  }, delay);
}

function onMapScrollForWatermark(): void {
  scheduleWatermarkTones(45);
  scheduleMarkersDraw();
}

async function ensureWatermarkLuma(): Promise<void> {
  const url = watermarkThumbUrl.value;
  if (!url) {
    watermarkLumaUrl = '';
    watermarkLuma = null;
    scheduleWatermarkTones(0);
    return;
  }
  if (url === watermarkLumaUrl) {
    scheduleWatermarkTones();
    return;
  }
  watermarkLumaUrl = url;
  watermarkLuma = null;
  scheduleWatermarkTones(0);
  const lum = await loadWatermarkLuma(url);
  if (watermarkLumaUrl !== url) return;
  watermarkLuma = lum;
  scheduleWatermarkTones(0);
}

const counts = computed(() => {
  let normal = 0;
  let teamKill = 0;
  let suicide = 0;
  for (const d of points.value) {
    if (d.isSuicide) suicide++;
    else if (d.isTeamKill) teamKill++;
    else normal++;
  }
  return { normal, teamKill, suicide };
});

const sourceCounts = computed(() => {
  let telemetry = 0;
  let replay = 0;
  for (const d of points.value) {
    if (d.source === 'replay') replay++;
    else telemetry++;
  }
  return { telemetry, replay };
});

function clearMapData(): void {
  meta.value = null;
  matches.value = [];
  points.value = [];
  selectedDeath.value = null;
  total.value = 0;
  truncated.value = false;
}

async function loadPlayers(): Promise<void> {
  playersLoading.value = true;
  try {
    const res = await fetchMapDeathPlayers();
    players.value = res.players;
    playersTotalDeaths.value = res.totalDeaths;
    if (
      selectedPlayer.value !== '__all__' &&
      !res.players.some((p) => p.userId === selectedPlayer.value)
    ) {
      selectedPlayer.value = '__all__';
    }
  } catch (e) {
    error.value = errorText(e);
    players.value = [];
    playersTotalDeaths.value = 0;
  } finally {
    playersLoading.value = false;
  }
}

async function loadPoints(): Promise<void> {
  if (!selectedMap.value && selectedMatch.value === '__all__') {
    points.value = [];
    total.value = 0;
    truncated.value = false;
    selectedDeath.value = null;
    loading.value = false;
    return;
  }
  const seq = ++pointsSeq;
  loading.value = true;
  error.value = '';
  try {
    const matchId = selectedMatch.value === '__all__' ? undefined : selectedMatch.value;
    const res: MapDeathPointsResult = await fetchMapDeathPoints({
      mapName: selectedMap.value || undefined,
      matchId,
      playerId: selectedPlayerId.value,
      search: keyword.value || undefined,
      limit: 5000,
    });
    if (seq !== pointsSeq) return;
    meta.value = {
      mapName: res.mapName,
      mapLabel: res.mapLabel,
      imageUrl: res.imageUrl,
      worldSize: res.worldSize,
      hasImage: res.hasImage,
    };
    points.value = res.deaths;
    total.value = res.total;
    truncated.value = res.truncated;
    if (
      selectedDeath.value &&
      !res.deaths.some((d) => d.id === selectedDeath.value?.id)
    ) {
      selectedDeath.value = null;
    }
  } catch (e) {
    if (seq !== pointsSeq) return;
    error.value = errorText(e);
  } finally {
    if (seq === pointsSeq) loading.value = false;
  }
  void nextTick(() => scheduleWatermarkTones(90));
}

async function loadMatches(mapName: string): Promise<void> {
  if (!mapName) {
    matches.value = [];
    selectedMatch.value = '__all__';
    return;
  }
  const seq = ++matchesSeq;
  matchesLoading.value = true;
  try {
    const res = await fetchMapDeathMatches({
      mapName,
      playerId: selectedPlayerId.value,
      limit: 200,
    });
    if (seq !== matchesSeq) return;
    matches.value = res.matches;
    if (
      selectedMatch.value !== '__all__' &&
      !res.matches.some((m) => m.id === selectedMatch.value)
    ) {
      selectedMatch.value = '__all__';
    }
  } catch (e) {
    if (seq !== matchesSeq) return;
    error.value = errorText(e);
    matches.value = [];
  } finally {
    if (seq === matchesSeq) matchesLoading.value = false;
  }
}

async function loadMaps(): Promise<void> {
  mapsLoading.value = true;
  error.value = '';
  try {
    const res = await fetchMapDeathMaps({ playerId: selectedPlayerId.value });
    maps.value = res.maps;
    if (!maps.value.some((m) => m.mapName === selectedMap.value)) {
      selectedMap.value = maps.value[0]?.mapName ?? '';
      selectedMatch.value = '__all__';
    }
    if (!selectedMap.value) {
      clearMapData();
    }
  } catch (e) {
    error.value = errorText(e);
    maps.value = [];
    selectedMap.value = '';
    clearMapData();
  } finally {
    mapsLoading.value = false;
  }
}

async function onPlayerChange(playerId: string): Promise<void> {
  if (selectedPlayer.value === playerId) return;
  selectedPlayer.value = playerId;
  selectedDeath.value = null;
  searchInput.value = '';
  keyword.value = '';
  selectedMatch.value = '__all__';
  await loadMaps();
  if (selectedMap.value) {
    await loadMatches(selectedMap.value);
    await loadPoints();
  } else {
    clearMapData();
  }
}

async function onMapChange(): Promise<void> {
  selectedDeath.value = null;
  searchInput.value = '';
  keyword.value = '';
  selectedMatch.value = '__all__';
  if (!selectedMap.value) {
    clearMapData();
    return;
  }
  await loadMatches(selectedMap.value);
  await loadPoints();
}

async function onMatchChange(): Promise<void> {
  selectedDeath.value = null;
  await loadPoints();
}

async function applyFilters(): Promise<void> {
  keyword.value = searchInput.value.trim();
  selectedDeath.value = null;
  await loadPoints();
}

async function resetFilters(): Promise<void> {
  searchInput.value = '';
  keyword.value = '';
  selectedMatch.value = '__all__';
  selectedDeath.value = null;
  const playerChanged = selectedPlayer.value !== '__all__';
  selectedPlayer.value = '__all__';
  if (playerChanged) {
    await loadMaps();
  }
  if (selectedMap.value) {
    await loadMatches(selectedMap.value);
    await loadPoints();
  } else {
    clearMapData();
  }
}

async function refreshAll(): Promise<void> {
  await loadPlayers();
  await loadMaps();
  if (selectedMap.value) {
    await loadMatches(selectedMap.value);
    await loadPoints();
  }
  void overviewRef.value?.reload();
}

function dotClass(d: MapDeathPoint) {
  return {
    'is-teamkill': d.isTeamKill && !d.isSuicide,
    'is-suicide': d.isSuicide,
    'is-headshot': d.isHeadshot,
    'is-selected': selectedDeath.value?.id === d.id,
    'is-dense': points.value.length > 250,
    'is-dense2': points.value.length > 1200,
  };
}

/**
 * 标注渲染：覆盖视口的 canvas 层（替代原来的整图 SVG data URI）。
 *
 * ## 为什么换掉 SVG data URI
 *
 * 旧实现把全部点位拼成一张 SVG 以 <img> 铺在整张地图上，点位多时有三个问题：
 *   · 每次缩放（`zoom` 变化）都要重新拼字符串 + `btoa` 编码整张图
 *   · 图片按地图实际尺寸栅格化 —— 800% 时是 6000×6000+ 像素的位图
 *   · 最多 5000 个图钉在这么大画布上重新栅格化，缩放/拖动明显卡顿
 *
 * 现在用固定为视口尺寸的 canvas：
 *   · 画布大小 = 视口 × DPR，与缩放倍数无关
 *   · 每帧只画当前可见范围内的点（视口裁剪），屏幕外的直接跳过
 *   · 图钉预渲染成离屏精灵，每个点一次 `drawImage`
 *   · 滚动/缩放/数据变化由 `requestAnimationFrame` 合并成每帧一次重绘
 */
const PIN_COLORS = ['#cc3a54', '#e0902f', '#8a8f9c'] as const;
const PIN_SPRITE_SIZE = 56; // 局部坐标范围：x[-28,28] × y[-56,0]
/** 密集时整体缩放：>250 点 0.82 倍、>1200 点 0.52 倍（太小会导致描边糊成一片） */
const PIN_SIZE_DENSE = 0.82;
const PIN_SIZE_DENSE2 = 0.52;
const pinSprites = new Map<string, HTMLCanvasElement>();

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/**
 * 按目标设备像素渲染一枚图钉精灵（1:1 使用，不再把固定高分辨率精灵缩小）。
 *
 * `kd` 是每个局部几何单位对应的**设备像素**；缓存键带上缩放档与 DPR，
 * 因此每档位只渲染一次，绘制时 `drawImage(sprite, dx, dy)` 与像素 1:1 对齐。
 * 小尺寸下白描边若按比例会小于 1px 而发虚，这里把描边下限钳到 1 设备像素。
 */
function getPinSprite(
  tone: number,
  headshot: boolean,
  kd: number,
): HTMLCanvasElement | null {
  const scaleKey = Math.round(kd * 1000) / 1000;
  const key = `${tone}:${headshot ? 1 : 0}:${scaleKey}`;
  const cached = pinSprites.get(key);
  if (cached) return cached;
  if (typeof document === 'undefined') return null;
  const size = Math.max(1, Math.ceil(PIN_SPRITE_SIZE * kd));
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext('2d');
  if (!ctx) return null;
  const color = PIN_COLORS[tone] ?? PIN_COLORS[0];
  const minStroke = 1 / kd;
  ctx.translate(28 * kd, 56 * kd);
  ctx.scale(kd, kd);

  // 底部尖角
  ctx.beginPath();
  ctx.moveTo(-9, -13);
  ctx.lineTo(9, -13);
  ctx.lineTo(0, 0);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();

  // 圆牌（白描边）
  ctx.beginPath();
  ctx.arc(0, -30, 22, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = Math.max(2.5, minStroke);
  ctx.strokeStyle = '#fff';
  ctx.stroke();

  // 白色骷髅：脸 + 下巴
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.arc(0, -31, 11, 0, Math.PI * 2);
  ctx.fill();
  roundRectPath(ctx, -6, -24, 12, 9, 3);
  ctx.fill();

  // 眼睛 + 嘴
  ctx.fillStyle = '#151515';
  ctx.beginPath();
  ctx.arc(-4.2, -32, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(4.2, -32, 2.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-1.6, -27.5);
  ctx.lineTo(1.6, -27.5);
  ctx.lineTo(0, -23.5);
  ctx.closePath();
  ctx.fill();

  // 爆头：外圈白环
  if (headshot) {
    ctx.beginPath();
    ctx.arc(0, -30, 25, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(2, minStroke);
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.stroke();
  }

  pinSprites.set(key, sprite);
  return sprite;
}

const BASE_CACHE_SMALL = 2048;
const BASE_CACHE_HIGH_MOBILE = 4096;
const BASE_CACHE_HIGH_DESKTOP = 6144;

let baseSourceImg: HTMLImageElement | null = null;
let baseCacheCanvas: HTMLCanvasElement | null = null;
let baseCacheSize = 0;
let baseCacheUrl = '';
let baseLoadSeq = 0;
let baseUpgradeTimer: ReturnType<typeof setTimeout> | null = null;

function pickBaseCacheSize(): number {
  const w = mapBaseWidth.value || 760;
  const h = mapBaseHeight.value || w;
  return Math.max(w, h) <= 480
    ? BASE_CACHE_HIGH_MOBILE
    : BASE_CACHE_HIGH_DESKTOP;
}

/** 释放 8K 原图的解码位图（缓存建好后不再需要，可省数百 MB 内存） */
function releaseBaseSource(): void {
  const img = baseSourceImg;
  baseSourceImg = null;
  if (img) {
    img.onload = null;
    img.onerror = null;
    img.src = 'data:,';
  }
}

function buildBaseCache(size: number): boolean {
  const img = baseSourceImg;
  if (!img || !img.naturalWidth) return false;
  if (baseCacheCanvas && baseCacheSize >= size) return true;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return false;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, size, size);
  baseCacheCanvas = c;
  baseCacheSize = size;
  return true;
}

/**
 * 延后把底图缓存升级到高分辨率（桌面 6144 / 移动 4096）并释放 8K 原图。
 *
 * 首屏先用 2048 保证快；高分辨率升级放在空闲后（或缩放 >2× 时尽快），
 * 避免阻塞首屏和当前这一帧的缩放画面。
 */
function scheduleBaseUpgrade(delay: number): void {
  if (baseUpgradeTimer) clearTimeout(baseUpgradeTimer);
  const seq = baseLoadSeq;
  baseUpgradeTimer = setTimeout(() => {
    baseUpgradeTimer = null;
    if (seq !== baseLoadSeq || !baseSourceImg) return;
    const target = pickBaseCacheSize();
    if (baseCacheSize < target) {
      if (buildBaseCache(target)) scheduleMarkersDraw();
    }
    if (baseCacheSize >= target) releaseBaseSource();
  }, delay);
}

/** 缩放超过 2× 时尽快升级底图缓存（一次性的，不阻塞当前这一帧） */
function ensureBaseCacheForZoom(): void {
  if (!baseSourceImg) return;
  const target = zoom.value > 2 ? pickBaseCacheSize() : BASE_CACHE_SMALL;
  if (baseCacheSize >= target) {
    if (baseCacheSize >= pickBaseCacheSize()) releaseBaseSource();
    return;
  }
  scheduleBaseUpgrade(30);
}

function loadBaseImage(): void {
  if (typeof document === 'undefined') return;
  const url = mapImageUrl.value;
  if (!url) {
    baseLoadSeq += 1;
    if (baseUpgradeTimer) {
      clearTimeout(baseUpgradeTimer);
      baseUpgradeTimer = null;
    }
    releaseBaseSource();
    baseCacheCanvas = null;
    baseCacheSize = 0;
    baseCacheUrl = '';
    scheduleMarkersDraw();
    return;
  }
  if (url === baseCacheUrl && (baseSourceImg || baseCacheCanvas)) {
    ensureBaseCacheForZoom();
    scheduleMarkersDraw();
    return;
  }
  const seq = ++baseLoadSeq;
  baseCacheUrl = url;
  if (baseUpgradeTimer) {
    clearTimeout(baseUpgradeTimer);
    baseUpgradeTimer = null;
  }
  releaseBaseSource();
  baseCacheCanvas = null;
  baseCacheSize = 0;
  scheduleMarkersDraw();
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    if (seq !== baseLoadSeq) return;
    baseSourceImg = img;
    buildBaseCache(BASE_CACHE_SMALL);
    scheduleMarkersDraw();
    scheduleBaseUpgrade(800);
  };
  img.onerror = () => {
    if (seq !== baseLoadSeq) return;
    baseSourceImg = null;
    baseCacheCanvas = null;
    baseCacheSize = 0;
    scheduleMarkersDraw();
  };
  img.src = url;
}

/** 从离屏缓存裁剪可见区域画到底图 canvas（不随缩放改变位图尺寸） */
function drawBaseMap(): void {
  const canvas = baseCanvasRef.value;
  if (!canvas) return;
  const canvasRect = canvas.getBoundingClientRect();
  const cw = canvasRect.width;
  const ch = canvasRect.height;
  if (!cw || !ch) return;
  const dpr = Math.min(
    2,
    (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
  );
  const bw = Math.max(1, Math.round(cw * dpr));
  const bh = Math.max(1, Math.round(ch * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bw, bh);
  const cache = baseCacheCanvas;
  const stage = stageRef.value;
  if (!cache || !stage) return;
  const stageRect = stage.getBoundingClientRect();
  const scaleX = bw / cw;
  const scaleY = bh / ch;
  const stageW = stageRect.width * scaleX;
  const stageH = stageRect.height * scaleY;
  if (!stageW || !stageH) return;
  const ox = (stageRect.left - canvasRect.left) * scaleX;
  const oy = (stageRect.top - canvasRect.top) * scaleY;
  // 只绘制视口内可见的地图区域（高倍缩放时源裁剪范围很小）
  const xa = Math.max(0, (0 - ox) / stageW);
  const xb = Math.min(1, (bw - ox) / stageW);
  const ya = Math.max(0, (0 - oy) / stageH);
  const yb = Math.min(1, (bh - oy) / stageH);
  if (xb <= xa || yb <= ya) return;
  const size = baseCacheSize || cache.width;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(
    cache,
    xa * size,
    ya * size,
    (xb - xa) * size,
    (yb - ya) * size,
    ox + xa * stageW,
    oy + ya * stageH,
    (xb - xa) * stageW,
    (yb - ya) * stageH,
  );
}

let markersRaf = 0;

/** 合并同一帧内的多次重绘请求（滚动/缩放/数据变化） */
function scheduleMarkersDraw(): void {
  if (typeof window === 'undefined') return;
  if (markersRaf) return;
  if (typeof window.requestAnimationFrame === 'function') {
    markersRaf = window.requestAnimationFrame(() => {
      markersRaf = 0;
      drawBaseMap();
      drawMarkers();
    });
  } else {
    drawBaseMap();
    drawMarkers();
  }
}

function drawMarkers(): void {
  const canvas = markersCanvasRef.value;
  const stage = stageRef.value;
  if (!canvas || !stage) return;

  const canvasRect = canvas.getBoundingClientRect();
  const cw = canvasRect.width;
  const ch = canvasRect.height;
  if (!cw || !ch) return;

  const dpr = Math.min(
    2,
    (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
  );
  const bw = Math.max(1, Math.round(cw * dpr));
  const bh = Math.max(1, Math.round(ch * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  // 全程在设备像素坐标里绘制：精灵与画布 1:1，不产生缩放重采样
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, bw, bh);

  const list = points.value;
  if (!list.length || !showMarkers.value) return;

  const stageRect = stage.getBoundingClientRect();
  const scaleX = bw / cw;
  const scaleY = bh / ch;
  const stageW = stageRect.width * scaleX;
  const stageH = stageRect.height * scaleY;
  if (!stageW || !stageH) return;

  // 地图会滚动/缩放：用相对视口的偏移换算到 canvas 设备像素坐标
  const ox = (stageRect.left - canvasRect.left) * scaleX;
  const oy = (stageRect.top - canvasRect.top) * scaleY;

  const sizeFactor =
    list.length > 1200 ? PIN_SIZE_DENSE2 : list.length > 250 ? PIN_SIZE_DENSE : 1;
  const diameterDevice = 28 * sizeFactor * scaleX;
  // 图钉局部几何以圆牌直径 44 为单位
  const kd = diameterDevice / 44;
  const spriteSide = PIN_SPRITE_SIZE * kd;
  const originOffsetX = 28 * kd;
  const originOffsetY = 56 * kd;
  const margin = spriteSide;

  ctx.globalAlpha = 0.72;
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    const xn = Math.min(1, Math.max(0, Number(d.xNorm) || 0));
    const yn = Math.min(1, Math.max(0, Number(d.yNorm) || 0));
    const x = ox + xn * stageW;
    const y = oy + yn * stageH;
    // 视口裁剪：屏幕外的点不画（高倍缩放时只处理可见区域）
    if (x < -margin || x > bw + margin || y < -margin || y > bh + margin) {
      continue;
    }
    const tone = d.isSuicide ? 2 : d.isTeamKill ? 1 : 0;
    const sprite = getPinSprite(tone, !!d.isHeadshot, kd);
    if (!sprite) continue;
    // 落点对齐到整数设备像素：避免亚像素插值把边缘糊掉
    const dx = Math.round(x - originOffsetX);
    const dy = Math.round(y - originOffsetY);
    ctx.drawImage(sprite, dx, dy);
  }
  ctx.globalAlpha = 1;
}

/** 果冻色带：低密度淡青蓝 → 青 → 黄绿 → 黄 → 高密度橙红（低密度也着色） */
function heatColor(v: number): [number, number, number, number] {
  const stops: Array<[number, [number, number, number, number]]> = [
    [0.0, [120, 220, 255, 0.0]],
    [0.15, [90, 200, 255, 0.16]],
    [0.35, [80, 230, 210, 0.3]],
    [0.55, [180, 240, 120, 0.42]],
    [0.75, [255, 200, 70, 0.55]],
    [1.0, [255, 120, 60, 0.68]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [v0, c0] = stops[i - 1];
      const [v1, c1] = stops[i];
      const t = (v - v0) / (v1 - v0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * t),
        Math.round(c0[1] + (c1[1] - c0[1]) * t),
        Math.round(c0[2] + (c1[2] - c0[2]) * t),
        c0[3] + (c1[3] - c0[3]) * t,
      ];
    }
  }
  return stops[stops.length - 1][1];
}

/**
 * 热力图：死亡点累积成密度场 → 三次可分离盒式模糊（≈ 高斯）→ 按相对密度映射颜色，
 * 生成一张 PNG data URI（256×256 放大显示，双线性插值天然平滑，没有方块感）。
 * 低密度半透明琥珀、高密度橙红/亮黄：密度差异明显，底图地形/建筑细节仍透出来。
 */
function buildHeatmapUrl(list: MapDeathPoint[]): string {
  if (typeof document === 'undefined' || !list.length) return '';
  const SIZE = 256;
  const density = new Float32Array(SIZE * SIZE);
  for (const d of list) {
    const xn = Math.min(1, Math.max(0, Number(d.xNorm) || 0));
    const yn = Math.min(1, Math.max(0, Number(d.yNorm) || 0));
    const x = Math.min(SIZE - 1, Math.floor(xn * SIZE));
    const y = Math.min(SIZE - 1, Math.floor(yn * SIZE));
    density[y * SIZE + x] += 1;
  }
  const clamp = (i: number) => (i < 0 ? 0 : i > SIZE - 1 ? SIZE - 1 : i);
  const boxBlur = (src: Float32Array, radius: number): Float32Array => {
    const win = radius * 2 + 1;
    const tmp = new Float32Array(SIZE * SIZE);
    const out = new Float32Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y++) {
      let sum = 0;
      for (let x = -radius; x <= radius; x++) sum += src[y * SIZE + clamp(x)];
      for (let x = 0; x < SIZE; x++) {
        tmp[y * SIZE + x] = sum / win;
        sum -= src[y * SIZE + clamp(x - radius)];
        sum += src[y * SIZE + clamp(x + radius + 1)];
      }
    }
    for (let x = 0; x < SIZE; x++) {
      let sum = 0;
      for (let y = -radius; y <= radius; y++) sum += tmp[clamp(y) * SIZE + x];
      for (let y = 0; y < SIZE; y++) {
        out[y * SIZE + x] = sum / win;
        sum -= tmp[clamp(y - radius) * SIZE + x];
        sum += tmp[clamp(y + radius + 1) * SIZE + x];
      }
    }
    return out;
  };
  let field: Float32Array = density;
  // 半径 16 × 2 次：光晕大而圆润，呈果冻质感（对比图里最平滑的一组）
  for (let i = 0; i < 2; i++) field = boxBlur(field, 16);
  let max = 0;
  for (let i = 0; i < field.length; i++) {
    if (field[i] > max) max = field[i];
  }
  if (max <= 0) return '';
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const img = ctx.createImageData(SIZE, SIZE);
  const data = img.data;
  for (let i = 0; i < field.length; i++) {
    // 低密度也着色（阈值 0.05）：青色薄雾铺满、高密度橙红发亮，gamma 0.8 提亮中间调
    const raw = field[i] / max;
    const norm = Math.max(0, Math.min(1, (raw - 0.05) / 0.95));
    const v = Math.pow(norm, 0.8);
    const [r, g, b, a] = heatColor(v);
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = Math.round(a * 255);
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

const heatmapUrl = computed(() => buildHeatmapUrl(points.value));

function measureViewportSize(): void {
  const el = viewportRef.value;
  if (!el) return;
  const w = el.clientWidth;
  const h = el.clientHeight;
  if (w > 0) mapBaseWidth.value = w;
  if (h > 0) mapBaseHeight.value = h;
}

interface ZoomAnchor {
  /** 缩放前光标/中心对应的地图归一化坐标 */
  xNorm: number;
  yNorm: number;
  /** 该点在视口内的像素偏移；缺省 = 视口中心 */
  offsetX?: number;
  offsetY?: number;
}

/**
 * 当前视口尺寸与地图舞台尺寸。
 *
 * 视口不一定是正方形（全屏时铺满矩形屏幕）：舞台始终是 `max(vw,vh) * zoom` 的正方形，
 * 视口只是看地图的一个窗口，多出来的部分靠 scrollLeft/scrollTop 平移查看 ——
 * 不拉伸底图，也不改变比例。
 */
function viewportMetrics(): {
  w: number;
  h: number;
  content: number;
  maxX: number;
  maxY: number;
} {
  const el = viewportRef.value;
  const w = el?.clientWidth || mapBaseWidth.value || 0;
  const h = el?.clientHeight || mapBaseHeight.value || w;
  const content = Math.max(w, h) * zoom.value;
  return {
    w,
    h,
    content,
    maxX: Math.max(0, content - w),
    maxY: Math.max(0, content - h),
  };
}

/** 视口中心那个地图点（只保留归一化坐标，全屏/退出后放到新视口中心） */
function viewportCenterMapPoint(): ZoomAnchor {
  const c = viewportCenterAnchor();
  return { xNorm: c.xNorm, yNorm: c.yNorm };
}

/** 当前视口中心对应的地图坐标（按钮缩放时保持中心视野不动） */
function viewportCenterAnchor(): ZoomAnchor {
  const el = scrollerRef.value;
  const { w, h, content, maxX, maxY } = viewportMetrics();
  if (!el || !w || !h || !content) return { xNorm: 0.5, yNorm: 0.5 };
  const left = Math.max(0, Math.min(maxX, el.scrollLeft));
  const top = Math.max(0, Math.min(maxY, el.scrollTop));
  return {
    xNorm: (left + w / 2) / content,
    yNorm: (top + h / 2) / content,
    offsetX: w / 2,
    offsetY: h / 2,
  };
}

/**
 * 把指定地图坐标放到视口的指定像素偏移处。
 *
 * 缩放前记录「光标下的地图点 + 光标相对视口的偏移」，缩放后按新尺寸反算
 * scrollLeft/scrollTop —— 这样滚轮/双击放大时**光标下的那块图保持不动**，
 * 而不是把那个点移到视口中心（旧逻辑放大后画面会跳一下）。
 */
function focusMapAnchor(anchor: ZoomAnchor): void {
  const el = scrollerRef.value;
  if (!el) return;
  const { w, h, content, maxX, maxY } = viewportMetrics();
  if (!w || !h || !content) return;
  const xn = Math.min(1, Math.max(0, anchor.xNorm));
  const yn = Math.min(1, Math.max(0, anchor.yNorm));
  const offX = Math.min(w, Math.max(0, anchor.offsetX ?? w / 2));
  const offY = Math.min(h, Math.max(0, anchor.offsetY ?? h / 2));
  el.scrollLeft = Math.max(0, Math.min(maxX, xn * content - offX));
  el.scrollTop = Math.max(0, Math.min(maxY, yn * content - offY));
  scheduleWatermarkTones(90);
  scheduleMarkersDraw();
}

function zoomIn(): void {
  if (zoomIndex.value >= zoomLevels.length - 1) return;
  const anchor = viewportCenterAnchor();
  zoomIndex.value += 1;
  void nextTick(() => focusMapAnchor(anchor));
}

function zoomOut(): void {
  if (zoomIndex.value <= 0) return;
  const anchor = viewportCenterAnchor();
  zoomIndex.value -= 1;
  void nextTick(() => focusMapAnchor(anchor));
}

/** 切换展示模式：只切渲染层，不重新拉取数据；写入 URL 支持复制/后退恢复 */
function setViewMode(mode: 'marker' | 'heatmap'): void {
  if (viewMode.value === mode) return;
  viewMode.value = mode;
}

function resetZoom(): void {
  zoomIndex.value = 0;
  // 回到 100%：全屏时地图是 cover 尺寸（比视口大），居中显示而不是停在左上角
  void nextTick(() => focusMapAnchor({ xNorm: 0.5, yNorm: 0.5 }));
}

function mapAnchorFromEvent(e: MouseEvent): ZoomAnchor {
  const el = scrollerRef.value;
  // 标注模式是 .md-markers--hit，热力图模式是 .md-heatmap —— 两者同尺寸同位置
  const layer = document.querySelector('.md-markers--hit, .md-heatmap');
  const rect = layer?.getBoundingClientRect();
  const fallback = viewportCenterAnchor();
  if (!el || !rect || !rect.width || !rect.height) return fallback;
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return fallback;
  const vpRect = el.getBoundingClientRect();
  const w = el.clientWidth || mapBaseWidth.value;
  const h = el.clientHeight || w;
  return {
    xNorm: x,
    yNorm: y,
    offsetX: Math.max(0, Math.min(w, e.clientX - vpRect.left)),
    offsetY: Math.max(0, Math.min(h, e.clientY - vpRect.top)),
  };
}

function onMapWheel(e: WheelEvent): void {
  if (!points.value.length || !e.deltaY) return;
  const next = Math.max(
    0,
    Math.min(
      zoomLevels.length - 1,
      zoomIndex.value + (e.deltaY < 0 ? 1 : -1),
    ),
  );
  if (next === zoomIndex.value) return;
  const anchor = mapAnchorFromEvent(e);
  zoomIndex.value = next;
  void nextTick(() => focusMapAnchor(anchor));
}

function onMapDblClick(e: MouseEvent): void {
  if (!points.value.length) return;
  const next = Math.min(zoomLevels.length - 1, zoomIndex.value + 1);
  if (next === zoomIndex.value) return;
  const anchor = mapAnchorFromEvent(e);
  zoomIndex.value = next;
  void nextTick(() => focusMapAnchor(anchor));
}

let panState: {
  startX: number;
  startY: number;
  left: number;
  top: number;
  el: HTMLElement;
  moved: boolean;
} | null = null;
let suppressMapClickUntil = 0;

function onMapMouseDown(e: MouseEvent): void {
  if (e.button !== 0 || !canPan.value) return;
  const el = scrollerRef.value;
  if (!el) return;
  panState = {
    startX: e.clientX,
    startY: e.clientY,
    left: el.scrollLeft,
    top: el.scrollTop,
    el,
    moved: false,
  };
  window.addEventListener('mousemove', onMapPanMove);
  window.addEventListener('mouseup', onMapPanEnd);
}

function onMapPanMove(e: MouseEvent): void {
  if (!panState) return;
  const dx = e.clientX - panState.startX;
  const dy = e.clientY - panState.startY;
  if (Math.abs(dx) + Math.abs(dy) > 3) panState.moved = true;
  panState.el.scrollLeft = panState.left - dx;
  panState.el.scrollTop = panState.top - dy;
}

function onMapPanEnd(): void {
  if (!panState) return;
  const st = panState;
  panState = null;
  window.removeEventListener('mousemove', onMapPanMove);
  window.removeEventListener('mouseup', onMapPanEnd);
  if (st.moved) suppressMapClickUntil = Date.now() + 350;
}

/** 点击地图找最近死亡点（18px 内），显示右侧详情 */
function onMapClick(e: MouseEvent): void {
  if (suppressMapClickUntil) {
    if (Date.now() < suppressMapClickUntil) {
      suppressMapClickUntil = 0;
      return;
    }
    suppressMapClickUntil = 0;
  }
  if (!points.value.length) return;
  const el = e.currentTarget as HTMLElement | null;
  const rect = el?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return;
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  const threshold = Math.max(0.012, 18 / Math.max(rect.width, rect.height));
  let best: MapDeathPoint | null = null;
  let bestDist = Infinity;
  for (const d of points.value) {
    const dx = (Number(d.xNorm) || 0) - x;
    const dy = (Number(d.yNorm) || 0) - y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  if (best && bestDist <= threshold * threshold) {
    selectedDeath.value = best;
  }
}

function dotStyle(d: MapDeathPoint) {
  return {
    left: `${(d.xNorm * 100).toFixed(3)}%`,
    top: `${(d.yNorm * 100).toFixed(3)}%`,
  };
}

function markerTitle(d: MapDeathPoint): string {
  const parts = [`${t('mdata.detail.victim')} ${d.victimName}`];
  if (d.killerName) parts.push(`${t('mdata.detail.killer')} ${d.killerName}`);
  else if (d.isSuicide) parts.push(t('mdata.detail.suicide'));
  parts.push(shortDateTime(d.timestamp));
  return parts.join(' · ');
}

function fullTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('sv-SE', { hour12: false });
}

function weaponText(d: MapDeathPoint): string {
  if (!d.weaponId) return '—';
  return i18n.translateWeapon(d.weaponId);
}

function sourceText(source: string): string {
  if (source === 'replay') return t('mdata.source.replay');
  if (source === 'telemetry') return t('mdata.source.telemetry');
  return source;
}

function handleAdminResize(): void {
  measureViewportSize();
  void ensureWatermarkLuma();
  scheduleWatermarkTones(70);
  scheduleMarkersDraw();
}

/** 等舞台尺寸更新到 DOM 后再对齐滚动（否则滚动范围还是旧的，会被钳到 0/旧值） */
function reapplyPendingFullscreenAnchor(): void {
  if (!pendingFullscreenAnchor) return;
  const anchor = pendingFullscreenAnchor;
  void nextTick(() => {
    if (!pendingFullscreenAnchor) return;
    focusMapAnchor(anchor);
    if (
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      window.requestAnimationFrame(() => {
        if (pendingFullscreenAnchor) focusMapAnchor(anchor);
      });
    }
  });
}

function setPendingFullscreenAnchor(anchor?: ZoomAnchor | null): void {
  pendingFullscreenAnchor = anchor ?? null;
  if (pendingFullscreenTimer) {
    clearTimeout(pendingFullscreenTimer);
    pendingFullscreenTimer = null;
  }
  if (pendingFullscreenAnchor) {
    // 全屏动画/停靠可能需要几帧才结束：保留一段时间，窗口尺寸一稳定就重新对齐
    pendingFullscreenTimer = setTimeout(() => {
      pendingFullscreenTimer = null;
      pendingFullscreenAnchor = null;
    }, 600);
  }
}

/**
 * 全屏切换后地图容器尺寸变化：重算视口宽高 / 水印 / canvas 标注层，
 * 并把之前视口中心的那个地图点放回新视口中心（画面不跳）。
 */
function syncAfterFullscreenToggle(): void {
  const apply = () => {
    measureViewportSize();
    handleAdminResize();
    reapplyPendingFullscreenAnchor();
  };
  void nextTick(() => {
    apply();
    if (
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      window.requestAnimationFrame(apply);
    }
  });
}

async function toggleMapFullscreen(): Promise<void> {
  const el = mapCardRef.value;
  if (!el) return;
  setPendingFullscreenAnchor(viewportCenterMapPoint());
  if (isFullscreen.value) {
    if (
      nativeFullscreenActive &&
      typeof document !== 'undefined' &&
      document.fullscreenElement
    ) {
      try {
        await document.exitFullscreen();
      } catch {
        /* 原生退出失败时仍关闭页面内全屏样式 */
      }
    }
    nativeFullscreenActive = false;
    isFullscreen.value = false;
    syncAfterFullscreenToggle();
    return;
  }
  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
      nativeFullscreenActive =
        typeof document !== 'undefined' && document.fullscreenElement === el;
      isFullscreen.value = true;
    } else {
      nativeFullscreenActive = false;
      isFullscreen.value = true;
    }
  } catch {
    // 浏览器拒绝原生全屏（权限/嵌入环境）→ 退化为页面内全屏浮层
    nativeFullscreenActive = false;
    isFullscreen.value = true;
  }
  syncAfterFullscreenToggle();
}

/** 原生全屏被 Esc / 浏览器按钮退出时同步状态 */
function onFullscreenChange(): void {
  const el = mapCardRef.value;
  const active =
    !!el &&
    typeof document !== 'undefined' &&
    document.fullscreenElement === el;
  if (active) {
    nativeFullscreenActive = true;
    if (!isFullscreen.value) {
      // 不是通过按钮进入（例如脚本/浏览器入口）：同样保留当前中心
      setPendingFullscreenAnchor(viewportCenterMapPoint());
    }
    isFullscreen.value = true;
    syncAfterFullscreenToggle();
    return;
  }
  if (nativeFullscreenActive) {
    setPendingFullscreenAnchor(viewportCenterMapPoint());
    nativeFullscreenActive = false;
    isFullscreen.value = false;
    syncAfterFullscreenToggle();
    return;
  }
  syncAfterFullscreenToggle();
}

function onFullscreenKeydown(e: KeyboardEvent): void {
  // 原生全屏由浏览器处理 Esc；页面内全屏浮层需要自己监听
  if (e.key !== 'Escape' || !isFullscreen.value || nativeFullscreenActive) {
    return;
  }
  setPendingFullscreenAnchor(viewportCenterMapPoint());
  isFullscreen.value = false;
  syncAfterFullscreenToggle();
}

// 状态变化 → 写入 URL；浏览器后退/前进改了 URL → 同步状态并重新加载
watch([selectedPlayer, selectedMap, selectedMatch, keyword, viewMode], () => {
  q.player = selectedPlayer.value === '__all__' ? '' : selectedPlayer.value;
  q.map = selectedMap.value;
  q.match = selectedMatch.value === '__all__' ? '' : selectedMatch.value;
  q.q = keyword.value;
  q.view = viewMode.value === 'heatmap' ? 'heatmap' : '';
});
watch(
  () => [q.player, q.map, q.match, q.q, q.view].join('|'),
  () => {
    const player = q.player || '__all__';
    const map = q.map || '';
    const match = q.match || '__all__';
    const kw = q.q || '';
    const view = q.view || '';
    if (
      player === selectedPlayer.value &&
      map === selectedMap.value &&
      match === selectedMatch.value &&
      kw === keyword.value
    ) {
      // 展示模式不重新加载数据，只切换渲染层
      if (view === 'heatmap' && viewMode.value !== 'heatmap') {
        viewMode.value = 'heatmap';
      } else if (!view && viewMode.value !== 'marker') {
        viewMode.value = 'marker';
      }
      return;
    }
    selectedPlayer.value = player;
    selectedMap.value = map;
    selectedMatch.value = match;
    keyword.value = kw;
    searchInput.value = kw;
    if (view === 'heatmap' && viewMode.value !== 'heatmap') {
      viewMode.value = 'heatmap';
    } else if (!view && viewMode.value !== 'marker') {
      viewMode.value = 'marker';
    }
    void (async () => {
      await loadMaps();
      if (selectedMap.value) {
        await loadMatches(selectedMap.value);
        await loadPoints();
      } else {
        clearMapData();
      }
    })();
  },
);

onMounted(async () => {
  void i18n.load();
  void nextTick(measureViewportSize);
  window.addEventListener('resize', handleAdminResize);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  window.addEventListener('keydown', onFullscreenKeydown);
  if (typeof ResizeObserver !== 'undefined' && viewportRef.value) {
    viewportResizeObserver = new ResizeObserver(() => {
      measureViewportSize();
      handleAdminResize();
      reapplyPendingFullscreenAnchor();
    });
    viewportResizeObserver.observe(viewportRef.value);
  }
  const scroller = scrollerRef.value;
  if (scroller) {
    scroller.addEventListener('scroll', onMapScrollForWatermark, {
      passive: true,
    });
  }
  void ensureWatermarkLuma();
  scheduleWatermarkTones(0);
  // 先校验 URL 里的玩家（无效会被重置为全部），再按最终玩家加载地图
  await loadPlayers();
  await loadMaps();
  if (selectedMap.value) {
    await loadMatches(selectedMap.value);
    await loadPoints();
  }
});

// 地图切换 / 缩放 / 点位刷新时：重新加载缩略图亮度并更新水印配色
watch(
  [zoomIndex, mapImageUrl, () => points.value.length, mapBaseWidth],
  () => {
    void ensureWatermarkLuma();
    loadBaseImage();
    void nextTick(() => scheduleWatermarkTones(70));
  },
);

// 点位 / 展示模式 / 缩放变化 → 下一帧重绘 canvas 标注层
watch([points, viewMode, zoom], () => {
  void nextTick(() => scheduleMarkersDraw());
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleAdminResize);
  document.removeEventListener('fullscreenchange', onFullscreenChange);
  window.removeEventListener('keydown', onFullscreenKeydown);
  viewportResizeObserver?.disconnect();
  viewportResizeObserver = null;
  if (pendingFullscreenTimer) {
    clearTimeout(pendingFullscreenTimer);
    pendingFullscreenTimer = null;
  }
  pendingFullscreenAnchor = null;
  if (baseUpgradeTimer) {
    clearTimeout(baseUpgradeTimer);
    baseUpgradeTimer = null;
  }
  baseLoadSeq += 1;
  releaseBaseSource();
  baseCacheCanvas = null;
  baseCacheSize = 0;
  baseCacheUrl = '';
  if (
    nativeFullscreenActive &&
    typeof document !== 'undefined' &&
    document.fullscreenElement
  ) {
    void document.exitFullscreen?.().catch(() => undefined);
  }
  const scroller = scrollerRef.value;
  if (scroller) {
    scroller.removeEventListener('scroll', onMapScrollForWatermark);
  }
  if (watermarkTimer != null) clearTimeout(watermarkTimer);
  if (watermarkRaf && typeof window !== 'undefined') {
    window.cancelAnimationFrame(watermarkRaf);
  }
  if (markersRaf && typeof window !== 'undefined') {
    window.cancelAnimationFrame(markersRaf);
  }
  markersRaf = 0;
  watermarkTimer = null;
  watermarkRaf = 0;
  if (panState) {
    window.removeEventListener('mousemove', onMapPanMove);
    window.removeEventListener('mouseup', onMapPanEnd);
    panState = null;
  }
});
</script>

<style scoped>
.md-players {
  margin-bottom: var(--s-4);
  padding: var(--s-3) var(--s-4);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface-2);
}

.md-players__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--s-2) var(--s-3);
  margin-bottom: var(--s-2);
}

.md-players__list {
  display: flex;
  flex-wrap: nowrap;
  gap: var(--s-2);
  overflow-x: auto;
  padding-bottom: 2px;
}

.md-player {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  height: var(--ctl-h-sm);
  padding: 0 var(--s-3);
  border: 1px solid var(--hairline-cool);
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink-2);
  font-size: var(--t-sm);
  cursor: pointer;
  white-space: nowrap;
  transition:
    border-color 0.12s ease,
    color 0.12s ease,
    background 0.12s ease;
}

.md-player:hover {
  border-color: var(--violet);
  color: var(--ink);
}

.md-player.is-active {
  border-color: var(--violet);
  background: rgba(124, 92, 255, 0.12);
  color: var(--violet);
  font-weight: var(--w-medium);
}

.md-player__count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  opacity: 0.78;
}

.md-players__empty {
  font-size: var(--t-xs);
  color: var(--ink-3);
  line-height: var(--ctl-h-sm);
}

.md-zoom-hint {
  max-width: 760px;
  margin: var(--s-2) auto 0;
}

.md-zoom {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: var(--s-2);
}

/* 标注 / 热力图 模式切换（分段控件） */
.md-mode {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--hairline-cool);
  background: var(--surface);
}

.md-mode__btn {
  height: 20px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}

.md-mode__btn.on {
  background: var(--violet);
  color: #fff;
}

.md-zoom__btn,
.md-zoom__reset {
  height: 24px;
  min-width: 26px;
  padding: 0 6px;
  border: 1px solid var(--hairline-cool);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}

.md-zoom__btn:disabled,
.md-zoom__reset:disabled {
  opacity: 0.35;
  cursor: default;
}

.md-zoom__val {
  min-width: 40px;
  text-align: center;
  color: var(--ink-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.md-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--s-3);
  padding: var(--s-3) var(--s-4);
  border-bottom: 1px solid var(--hairline);
  background: var(--surface-2);
}

.md-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.md-field select,
.md-field input {
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  border: 1px solid var(--hairline-cool);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink);
  font-size: var(--t-sm);
}

.md-field select {
  max-width: 320px;
}

.md-field--search input {
  width: 260px;
}

.md-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: var(--s-4);
  padding: var(--s-4);
}

@media (max-width: 1000px) {
  .md-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

/* 全屏观看：原生 Fullscreen API 与页面内 fixed 浮层共用这套样式。
   全屏时隐藏筛选工具栏与侧边详情，地图视口铺满屏幕剩余区域（矩形窗口），
   方形底图保持 1:1 比例铺满视口，多出来的部分用滚动/拖动平移查看。 */
.md-map-card.is-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface, #fff);
}

.md-map-card.is-fullscreen :deep(.ad-card) {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 0;
  border-radius: 0;
  background: var(--surface, #fff);
}

.md-map-card.is-fullscreen :deep(.ad-card__head) {
  flex: none;
}

.md-map-card.is-fullscreen :deep(.ad-card__body) {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.md-map-card.is-fullscreen .md-toolbar,
.md-map-card.is-fullscreen .md-side {
  display: none;
}

.md-map-card.is-fullscreen .md-layout {
  flex: 1 1 auto;
  min-height: 0;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  gap: 0;
  padding: var(--s-2) var(--s-3) var(--s-3);
}

.md-map-card.is-fullscreen .md-map-wrap {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}

.md-map-card.is-fullscreen .md-viewport {
  flex: 1 1 auto;
  width: 100%;
  max-width: none;
  min-height: 0;
  aspect-ratio: auto;
  margin: 0;
  border-left: 0;
  border-right: 0;
  border-radius: 0;
}

.md-map-card.is-fullscreen .md-legend,
.md-map-card.is-fullscreen .md-zoom-hint {
  flex: none;
}

.md-map-wrap {
  min-width: 0;
}

.md-viewport {
  position: relative;
  width: 100%;
  max-width: 760px;
  aspect-ratio: 1 / 1;
  margin: 0 auto;
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  overflow: hidden;
  background: #1f1c2b;
  user-select: none;
}

.md-viewport.is-zoomed {
  cursor: grab;
}

/* 玩家昵称水印：固定覆盖视口，不随缩放/平移；位于底图之上、标记层(z2)之下 */
.md-watermark {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  grid-template-rows: repeat(10, 1fr);
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}

.md-watermark__item {
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.15);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.5px;
  white-space: nowrap;
  transform: rotate(-28deg);
  text-shadow: 0 1px 1px rgba(0, 0, 0, 0.24);
}

.md-watermark__item.is-dark {
  text-shadow: 0 1px 1px rgba(255, 255, 255, 0.22);
}

.md-watermark__item.is-long {
  font-size: 11px;
  letter-spacing: 0;
}

.md-scroller {
  position: absolute;
  inset: 0;
  overflow: auto;
  scrollbar-width: thin;
}

.md-canvas {
  width: 100%;
}

.md-ratio {
  position: relative;
  width: 100%;
  height: 0;
  padding-top: 100%;
}

.md-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  user-select: none;
}

/* 底图：视口级 canvas，从离屏缓存裁剪可见区域绘制（尺寸固定 = 视口 × DPR） */
.md-base-canvas {
  position: absolute;
  inset: 0;
  z-index: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.md-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--s-3);
  color: var(--ink-inverse-2);
  background: #242030;
}

.md-placeholder__grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.06) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.06) 1px, transparent 1px);
  background-size: 10% 10%;
}

.md-placeholder__text {
  position: relative;
  z-index: 1;
  padding: 0 var(--s-4);
  text-align: center;
  font-size: var(--t-sm);
}

.md-markers {
  position: absolute;
  inset: 0;
  z-index: 2;
}

.md-markers--hit {
  overflow: hidden;
  cursor: pointer;
}

/* 标注层：固定铺满视口，由 JS 按可见区域绘制（不随地图放大而变大） */
.md-markers-canvas {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.md-markers__img {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
  user-select: none;
  /* 标记半透明：底图细节（地形/建筑）仍然可见，点位本身仍清晰可点 */
  opacity: 0.72;
}

/* 热力图：密度场 PNG（alpha 已在像素里），不再叠加 opacity，避免二次压暗 */
.md-heatmap {
  cursor: pointer;
}

.md-heatmap__img {
  opacity: 1;
}

.md-marker {
  --md-tone: var(--bad);
  position: absolute;
  width: 32px;
  height: 38px;
  margin: -38px 0 0 -16px;
  padding: 0;
  border: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  z-index: 2;
  cursor: pointer;
  transform-origin: 50% 100%;
  transition: transform 0.12s ease;
  /* 与 SVG 点位同程度半透明，选中标记除外 */
  opacity: 0.72;
}

.md-marker.is-teamkill {
  --md-tone: #e0902f;
}

.md-marker.is-suicide {
  --md-tone: #8a8f9c;
}

.md-marker.is-dense {
  transform: scale(0.82);
}

.md-marker.is-dense2 {
  transform: scale(0.52);
}

.md-marker:hover {
  transform: scale(1.16);
  z-index: 4;
}

.md-marker.is-headshot .md-pin {
  box-shadow:
    0 0 0 2px rgba(255, 255, 255, 0.55),
    0 2px 6px rgba(0, 0, 0, 0.55);
}

.md-marker.is-selected {
  /* 选中标记保持完全可见，便于查看单点详情 */
  opacity: 1;
  z-index: 5;
  transform: scale(1.24);
}

.md-marker.is-dense.is-selected {
  transform: scale(1.05);
}

.md-marker.is-dense2.is-selected {
  transform: scale(0.95);
}

.md-marker.is-selected .md-pin,
.md-marker.is-headshot.is-selected .md-pin {
  box-shadow:
    0 0 0 3px var(--violet),
    0 0 0 5px rgba(255, 255, 255, 0.92),
    0 4px 10px rgba(0, 0, 0, 0.55);
}

.md-pin {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 2px solid #fff;
  background-color: var(--md-tone);
  background-image: url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAB+klEQVR42u2aTa6CMBDHuYEb9yRcwHgDTwAnIF6AxL0b1648Aju27wjdsG/CBYwnwBvM6ygm5PFAhA6dxvklE8NHxvbfls60DQJBEARBECgBgNDY3tjFmDJ2hS7X5tmleTf0vdIrYwdjGqajGx8r31o7B/vk7HuFKeDJWA10oO8T1+6uYTk0m2FhCrIhbvWh3rD51sq7F6H52LmsfFuE0IUAGvigXXztuXFasutzJVxCgJyxAPkS833NWICaND4wzhPgT+K0+9/vd8iyDLbbLazX68cvXuP9scz0kVMKoIb+uaoqiKLoUei/hvfx+Tss+FCUAgy2Wl/B2xUYakUbPhAnApzP58GCvwzfo/ThTIDdbjeq8PgepQ9nAowp+MsofVALoDwQQDmZBhkNgdxJIMToI5g4CYWZTIO0ofC7YcAgEKJNhsakw2PD2DRNe7v0jFB4mZUhGwsi7VZGMbxZELGxJHa73Tpd26slsbmLokVRdMY3iuLVouicZfHj8dgRAEX5mr2B/wIeFMW7yk/dGpuS4LDdGvt0c7Qsy0kJDuvN0U/ihKFwF8VhMc9Tps1z8OmQRO/Yj+N49LUIIAKIACKAlwK0hKgtCFAHviICPE98zhVgH/hMkyypCQIoNsmOxRAZj73+9CROunl28P6csCAIgiAIgiAI7PkFboS6XXFRnbAAAAAASUVORK5CYII=");
  background-repeat: no-repeat;
  background-position: center;
  background-size: 18px 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.55);
}

.md-pin-tail {
  width: 0;
  height: 0;
  margin-top: -1px;
  border-left: 6px solid transparent;
  border-right: 6px solid transparent;
  border-top: 9px solid var(--md-tone);
  filter: drop-shadow(0 0 1px rgba(255, 255, 255, 0.85));
}

.md-loading,
.md-empty {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.72);
  color: var(--ink-2);
  font-size: var(--t-sm);
}

.md-empty :deep(.ad-empty) {
  background: var(--surface);
  border: 1px solid var(--hairline);
  border-radius: var(--r-lg);
  max-width: 360px;
  padding: var(--s-5) var(--s-4);
}

.md-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s-2) var(--s-4);
  max-width: 820px;
  margin: var(--s-3) auto 0;
  font-size: var(--t-xs);
  color: var(--ink-2);
}

.md-legend__item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.md-legend__spacer {
  flex: 1;
}

.md-swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 1px solid #fff;
  background: var(--bad);
  box-shadow: 0 0 0 1px var(--hairline-cool);
}

.md-swatch--team {
  background: #e0902f;
}

.md-swatch--suicide {
  background: #8a8f9c;
}

.md-swatch--headshot {
  background: var(--bad);
  box-shadow:
    0 0 0 1px var(--hairline-cool),
    0 0 0 2px rgba(204, 58, 84, 0.35);
}

.md-side {
  display: flex;
  flex-direction: column;
  gap: var(--s-4);
  min-width: 0;
}

.md-side__block {
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  padding: var(--s-3);
  border: 1px solid var(--hairline);
  border-radius: var(--r);
  background: var(--surface-2);
}

.md-side__hint {
  margin: 0;
}

.md-flags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-1);
}

.md-detail {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
}

.md-detail__row {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  gap: var(--s-2);
  align-items: start;
  font-size: var(--t-sm);
}

.md-detail__row dt {
  color: var(--ink-3);
  font-size: var(--t-xs);
  padding-top: 2px;
}

.md-detail__row dd {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--ink);
  word-break: break-all;
}

.md-strong {
  font-weight: var(--w-medium);
}

.md-dim {
  color: var(--ink-3);
  font-size: 11px;
}

.md-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--s-2);
}

.md-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--s-2);
  border: 1px solid var(--hairline);
  border-radius: var(--r-sm);
  background: var(--surface);
}

.md-stat b {
  font-size: 16px;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.md-stat span {
  font-size: 11px;
  color: var(--ink-3);
  white-space: nowrap;
}

.md-attribution {
  margin: 0;
}
</style>
