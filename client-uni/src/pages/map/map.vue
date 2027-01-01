<template>
  <MpShell :nickname="nickname" current="map" @share="copyShare">
    <view v-if="loading || overviewLoading" class="top-progress"></view>

    <!-- 首屏骨架 -->
    <view v-if="(overviewLoading && !overview) || (!overview && !error && !nickname)" class="page-sk">
      <view class="sk sk-line" style="width: 44%; height: 22px; margin-bottom: 8px"></view>
      <view class="sk sk-line w60"></view>
      <view class="sk-stats">
        <view v-for="i in 3" :key="i" class="sk-stat">
          <view class="sk sk-line" style="width: 44px; height: 20px; margin: 0 auto 6px"></view>
          <view class="sk sk-line" style="width: 52px; margin: 0 auto"></view>
        </view>
      </view>
      <view class="sk sk-map"></view>
    </view>

    <!-- 概览 / 接口加载失败 -->
    <view v-else-if="error && !overview" class="state-card">
      <text class="state-title">{{ t('common.error') }}</text>
      <text class="state-sub">{{ error }}</text>
      <view class="state-action">
        <MpButton variant="outline" size="sm" @click="reloadAll">{{ t('map.retry') }}</MpButton>
      </view>
    </view>

    <template v-else-if="overview">
      <!-- 顶部概览 -->
      <view class="map-hero">
        <view class="hero-main">
          <text class="hero-title">{{ t('map.title') }}</text>
          <text class="hero-sub">{{ t('map.sub') }}</text>
        </view>
        <view class="hero-stats">
          <view class="hs">
            <text class="hs-value">{{ overview.totalMyDeaths }}</text>
            <text class="hs-label">{{ t('map.stat.myDeaths') }}</text>
          </view>
          <view class="hs">
            <text class="hs-value">{{ overview.totalMyDeathMatches }}</text>
            <text class="hs-label">{{ t('map.stat.matches') }}</text>
          </view>
          <view class="hs">
            <text class="hs-value">{{ overview.totalMaps }}</text>
            <text class="hs-label">{{ t('map.stat.maps') }}</text>
          </view>
        </view>
      </view>

      <!-- 时间范围：快捷（全部/近7天/近30天/近1年）+ 借用死亡笔记日历选单日/区间 -->
      <view v-if="nickname" class="map-date-wrap">
        <MpDateBar
          :from="range.from"
          :to="range.to"
          :quicks="['all', 7, 30, 365]"
          @pick="onPickQuickRange"
        >
          <MpCalendar
            scope="map"
            :available-dates="dnStore.availableDates"
            :win-dates="dnStore.winDates"
            :daily-totals="dnStore.dailyTotals"
            heat-by="count"
            @select-date="onPickDate"
            @select-range="onPickRange"
          />
        </MpDateBar>
      </view>

      <!-- 无对局 / 插件还没产出 / 当前时间范围无数据 -->
      <view v-if="!overview.ready" class="state-card">
        <text class="state-title">{{
          range.from ? t('map.rangeEmptyTitle') : t('map.noDataTitle')
        }}</text>
        <text class="state-sub">{{
          range.from ? t('map.rangeEmptySub') : t('map.noDataSub')
        }}</text>
      </view>

      <template v-else>
        <!-- 地图选择（横向滚动卡片，带底图缩略图与数量；鼠标可点箭头/滚轮/键盘←→切换） -->
        <view class="map-tabs-wrap" :class="{ 'has-arrows': mapTabsOverflow }">
          <view
            v-if="mapTabsOverflow"
            class="map-tabs-arrow map-tabs-arrow--left"
            :class="{ disabled: !mapTabsCanLeft }"
            role="button"
            :aria-label="t('map.prevMap')"
            @click.stop="scrollMapTabs(-1)"
          >
            ‹
          </view>
          <scroll-view
            scroll-x
            class="map-tabs"
            :show-scrollbar="false"
            :scroll-left="mapTabsScrollLeft"
            scroll-with-animation
            @scroll="onMapTabsScroll"
          >
            <view class="map-tabs__inner">
              <view
                v-for="m in visibleMaps"
                :key="m.mapName"
                class="map-tab"
                :class="{ on: m.mapName === selectedMap }"
                role="tab"
                :aria-selected="m.mapName === selectedMap"
                @click="pickMap(m.mapName)"
              >
                <image
                  v-if="m.thumbUrl || m.imageUrl"
                  class="map-tab__thumb"
                  :src="assetUrl(m.thumbUrl || m.imageUrl) || ''"
                  mode="aspectFill"
                />
                <view v-else class="map-tab__thumb map-tab__thumb--noimg">MAP</view>
                <view class="map-tab__meta">
                  <text class="map-tab__name">{{ m.label || i18n.translateMap(m.mapName) }}</text>
                  <text class="map-tab__count">{{ markerCountText(m) }}</text>
                </view>
              </view>
            </view>
          </scroll-view>
          <view
            v-if="mapTabsOverflow"
            class="map-tabs-arrow map-tabs-arrow--right"
            :class="{ disabled: !mapTabsCanRight }"
            role="button"
            :aria-label="t('map.nextMap')"
            @click.stop="scrollMapTabs(1)"
          >
            ›
          </view>
        </view>

        <text class="only-mine-hint">{{ t('map.onlyMineHint') }}</text>

        <!-- 地图主体 -->
        <view
          id="death-map"
          class="map-panel"
          :class="{ 'is-fullscreen': isMapFullscreen }"
        >
          <view class="map-panel__head">
            <view class="mp-title-wrap">
              <text class="mp-label">{{ mapLabel || i18n.translateMap(selectedMap) }}</text>
              <text class="mp-count">{{ t('map.markers', { n: points.length }) }}</text>
            </view>
            <view class="map-zoom">
              <view
                v-if="useCanvasMarkers"
                class="mode-seg"
                role="group"
                :aria-label="t('map.mode')"
              >
                <view
                  class="mode-seg__btn"
                  :class="{ on: viewMode === 'marker' }"
                  role="tab"
                  :aria-selected="viewMode === 'marker'"
                  @click="setViewMode('marker')"
                >
                  {{ t('map.modeMarker') }}
                </view>
                <view
                  class="mode-seg__btn"
                  :class="{ on: viewMode === 'heatmap' }"
                  role="tab"
                  :aria-selected="viewMode === 'heatmap'"
                  @click="setViewMode('heatmap')"
                >
                  {{ t('map.modeHeatmap') }}
                </view>
              </view>
              <view class="zoom-btn" :class="{ disabled: zoomIndex === 0 }" @click="zoomOut">−</view>
              <text class="zoom-val">{{ Math.round(zoom * 100) }}%</text>
              <view
                class="zoom-btn"
                :class="{ disabled: zoomIndex === zoomLevels.length - 1 }"
                @click="zoomIn"
              >
                ＋
              </view>
              <view
                class="zoom-reset"
                :class="{ disabled: zoomIndex === defaultZoomIndex }"
                @click="resetZoom"
              >
                {{ t('map.zoomReset') }}
              </view>
              <view
                v-if="useCanvasMarkers"
                class="zoom-reset fs-btn"
                :title="
                  t(isMapFullscreen ? 'map.fullscreenExit' : 'map.fullscreenEnter')
                "
                @click="toggleMapFullscreen"
              >
                {{
                  t(isMapFullscreen ? 'map.fullscreenExit' : 'map.fullscreenEnter')
                }}
              </view>
            </view>
          </view>

          <view class="map-viewport" :class="{ 'is-zoomed': canPan }">
            <scroll-view
              id="death-map-viewport"
              class="map-scroller"
              scroll-x
              scroll-y
              :scroll-left="scrollLeft"
              :scroll-top="scrollTop"
              :show-scrollbar="false"
            >
              <view
                class="map-canvas"
                :style="{
                  width: stageSize > 0 ? `${stageSize}px` : `${zoom * 100}%`,
                }"
              >
                <view class="map-ratio">
                  <view class="map-surface">
                    <image
                      v-if="mapImageUrl && !useCanvasMarkers"
                      class="map-img"
                      :src="mapImageUrl"
                      mode="scaleToFill"
                    />
                    <view v-if="!mapImageUrl" class="map-placeholder">
                      <view class="mp-grid"></view>
                      <text class="map-placeholder__text">{{ t('map.noImage') }}</text>
                    </view>

                    <!-- 热力图：果冻质感密度场 PNG（alpha 已烘焙）；仅 H5 渲染 -->
                    <view
                      v-if="points.length && showHeatmap"
                      class="map-markers map-heatmap"
                      @click="onMapSurfaceClick"
                    >
                      <image
                        class="map-markers__svg-img map-heatmap__img"
                        :src="heatmapUrl"
                        mode="scaleToFill"
                      />
                    </view>
                    <!-- H5：标注由视口 canvas 按可见区域绘制（见 drawMarkers），这里只留透明命中层 -->
                    <view
                      v-if="points.length && useCanvasMarkers && showMarkers"
                      class="map-markers map-markers--hit"
                      @click="onMapSurfaceClick"
                    />
                    <view
                      v-if="useCanvasMarkers && selectedDeath && showMarkers"
                      class="marker selected"
                      :class="[
                        markerTone(selectedDeath),
                        {
                          headshot: selectedDeath.isHeadshot,
                          dense: points.length > 220,
                          dense2: points.length > 1200,
                        },
                      ]"
                      :style="markerStyle(selectedDeath)"
                      @click.stop="selectDeath(selectedDeath)"
                    >
                      <view class="marker-pin"></view>
                      <view class="marker-tail"></view>
                    </view>
                    <!-- 小程序端保留 DOM 标记（SVG data URI 在小程序 image 兼容性不稳定） -->
                    <view v-if="!useCanvasMarkers && points.length" class="map-markers">
                      <view
                        v-for="d in points"
                        :key="d.id"
                        class="marker"
                        :class="[
                          markerTone(d),
                          {
                            selected: selectedId === d.id,
                            headshot: d.isHeadshot,
                            dense: points.length > 220,
                            dense2: points.length > 1200,
                          },
                        ]"
                        :style="markerStyle(d)"
                        @click.stop="selectDeath(d)"
                      >
                        <view class="marker-pin"></view>
                        <view class="marker-tail"></view>
                      </view>
                    </view>

                    <view v-if="loading" class="map-overlay">
                      <view class="map-spinner"></view>
                    </view>
                    <view v-else-if="!points.length" class="map-overlay map-overlay--empty">
                      <text class="mo-title">{{ t('map.emptyTitle') }}</text>
                      <text class="mo-sub">{{ t('map.emptyHint') }}</text>
                    </view>
                  </view>
                </view>
              </view>
            </scroll-view>
            <!-- 玩家昵称水印：固定覆盖整个地图视口，缩放/平移/截图始终可见；在标记层下方，不挡操作 -->
            <view
              v-if="overview && nickname"
              class="map-watermark"
              aria-hidden="true"
            >
              <text
                v-for="(n, idx) in 40"
                :key="n"
                class="map-watermark__item"
                :class="[
                  watermarkToneClass(idx),
                  { 'is-long': nickname.length > 14 },
                ]"
                :style="watermarkToneStyle(idx)"
              >
                {{ nickname }}
              </text>
            </view>
          </view>

          <view class="map-legend">
            <view class="legend-item">
              <view class="swatch swatch--normal"></view>
              <text>{{ t('map.legend.normal') }}</text>
            </view>
            <view class="legend-item">
              <view class="swatch swatch--team"></view>
              <text>{{ t('map.legend.teamKill') }}</text>
            </view>
            <view class="legend-item">
              <view class="swatch swatch--suicide"></view>
              <text>{{ t('map.legend.suicide') }}</text>
            </view>
            <view class="legend-item">
              <view class="swatch swatch--headshot"></view>
              <text>{{ t('map.legend.headshot') }}</text>
            </view>
            <text v-if="pointsMeta?.truncated" class="legend-trunc">
              {{ t('map.markersTruncated', { n: points.length, total: pointsMeta.total }) }}
            </text>
          </view>
          <text v-if="canPan" class="map-hint">{{ t('map.zoomHint') }}</text>
        </view>

        <!-- 选中死亡详情 -->
        <view id="death-detail" class="detail-card" :class="{ 'is-empty': !selectedDeath }">
          <template v-if="selectedDeath">
            <view class="detail-head">
              <view class="detail-head__main">
                <text class="detail-eyebrow">{{ t('map.detail.title') }}</text>
                <text class="detail-sub">
                  {{ mapLabel }} · {{ shortDateTime(selectedDeath.timestamp) }}
                </text>
              </view>
              <view class="detail-tags">
                <MpTag v-if="selectedDeath.isMine" tone="brand">
                  {{ t('map.detail.myDeath') }}
                </MpTag>
                <MpTag v-if="selectedDeath.isHeadshot" tone="alarm">
                  {{ t('map.detail.headshot') }}
                </MpTag>
                <MpTag
                  v-if="selectedDeath.isTeamKill && !selectedDeath.isSuicide"
                  tone="watch"
                >
                  {{ t('map.detail.teamKill') }}
                </MpTag>
              </view>
            </view>

            <view class="detail-kill">
              <text class="dk-victim">{{ victimLabel(selectedDeath) }}</text>
              <template v-if="selectedDeath.isSuicide">
                <text class="dk-word">{{ t('map.detail.suicide') }}</text>
              </template>
              <template v-else>
                <text class="dk-word">{{ t('map.detail.killedBy') }}</text>
                <text class="dk-killer">{{ killerLabel(selectedDeath) }}</text>
              </template>
            </view>

            <view class="detail-grid">
              <view class="dg">
                <text class="dg-k">{{ t('map.detail.weapon') }}</text>
                <text class="dg-v">{{ weaponLabel(selectedDeath) }}</text>
              </view>
              <view class="dg">
                <text class="dg-k">{{ t('map.detail.distance') }}</text>
                <text class="dg-v">{{ distanceLabel(selectedDeath) }}</text>
              </view>
              <view class="dg">
                <text class="dg-k">{{ t('map.detail.time') }}</text>
                <text class="dg-v">{{ shortDateTime(selectedDeath.timestamp) }}</text>
              </view>
              <view v-if="selectedDeath.damageReason" class="dg">
                <text class="dg-k">{{ t('map.detail.reason') }}</text>
                <text class="dg-v">{{ selectedDeath.damageReason }}</text>
              </view>
              <view class="dg">
                <text class="dg-k">{{ t('map.detail.match') }}</text>
                <text class="dg-v">#{{ shortenId(selectedDeath.matchId) }}</text>
              </view>
            </view>

            <view class="detail-actions">
              <view class="detail-link" @click="goMatchDate(selectedDeath)">
                {{ t('map.detail.viewMatch') }}
              </view>
            </view>
          </template>
          <text v-else class="detail-empty">{{ t('map.detail.noSelection') }}</text>
        </view>

        <text class="map-attribution">{{ t('map.attribution') }}</text>
      </template>

      <view v-if="error" class="inline-error">
        <text>{{ error }}</text>
        <MpButton variant="ghost" size="sm" @click="reloadAll">{{ t('map.retry') }}</MpButton>
      </view>
    </template>

    <MpShareButton />
  </MpShell>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { onLoad, onShareAppMessage, onShow } from '@dcloudio/uni-app';
import {
  errorText,
  fetchMapDeathOverview,
  fetchMapDeathPoints,
  getPlatform,
  shortDateTime,
  t,
  useDeathNoteStore,
  useI18nStore,
  useSessionStore,
  type MapDeathMapSummary,
  type MapDeathOverview,
  type MapDeathPoint,
  type MapDeathPoints,
} from '@core';
import {
  dateQueryOf,
  syncPrettyUrl,
  takeEntryQuery,
  withNickQuery,
} from '@/url-sync';
import { usePageTitle } from '@/composables/usePageTitle';
import { useMapDateRange } from '@/composables/useMapDateRange';
import { enableShareMenu, readNickFromQuery, shareCard } from '@/share';
import { useShareClipboard } from '@/composables/useShareClipboard';
import MpShell from '@/components/MpShell.vue';
import MpTag from '@/components/MpTag.vue';
import MpButton from '@/components/MpButton.vue';
import MpShareButton from '@/components/MpShareButton.vue';
import MpDateBar from '@/components/MpDateBar.vue';
import MpCalendar from '@/components/MpCalendar.vue';
import {
  WATERMARK_COUNT,
  buildWatermarkTones,
  defaultWatermarkTone,
  loadWatermarkLuma,
  type WatermarkCellTone,
  type WatermarkLuma,
} from '@/utils/watermarkTone';

const session = useSessionStore();
const i18n = useI18nStore();
const nickname = computed(() => session.nickname);
const dnStore = useDeathNoteStore();
const { cal, range, rangeKey, onPickDate, onPickRange, onPickQuickRange } =
  useMapDateRange();

const overview = ref<MapDeathOverview | null>(null);
const selectedMap = ref('');

const points = ref<MapDeathPoint[]>([]);
const pointsMeta = ref<Pick<
  MapDeathPoints,
  'mapName' | 'mapLabel' | 'imageUrl' | 'hasImage' | 'total' | 'returned' | 'truncated'
> | null>(null);
const selectedId = ref<number | null>(null);
const selectedDeath = computed(
  () => points.value.find((d) => d.id === selectedId.value) ?? null,
);

const loading = ref(false);
const overviewLoading = ref(false);
const error = ref('');

// 更细的缩放步径（100–400 每 25% 一档，高倍到 800% 便于查看 8K 底图局部）
const zoomLevels = [
  1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.5, 5, 5.5,
  6, 6.5, 7, 7.5, 8,
];
// 移动端屏幕窄，100% 时地图缩得太小、标记难以辨认：默认放大到 150%（index 2）
const screenWidth = (() => {
  try {
    return uni.getSystemInfoSync().windowWidth || 0;
  } catch {
    return 0;
  }
})();
const defaultZoomIndex = screenWidth > 0 && screenWidth <= 768 ? 2 : 0;
const zoomIndex = ref(defaultZoomIndex);
const zoom = computed(() => zoomLevels[zoomIndex.value]);
const scrollLeft = ref(0);
const scrollTop = ref(0);
const mapBaseWidth = ref(0);
const mapBaseHeight = ref(0);
let viewportWidth = 0;
let viewportHeight = 0;
/** 地图舞台边长：取视口长边 × 缩放倍数（正方形底图铺满矩形视口由滚动平移实现） */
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

/** 展示模式：标注（散点图钉） / 热力图（密度渐变） */
const viewMode = ref<'marker' | 'heatmap'>('marker');
/** 地图面板全屏观看（H5 原生 Fullscreen API，失败时退化为页面内 fixed 全屏浮层） */
const isMapFullscreen = ref(false);
let nativeMapFsActive = false;
/** 全屏切换过渡期间要保住的视口中心地图点（尺寸稳定前可能多次重算） */
let pendingFsAnchor: ZoomAnchor | null = null;
let pendingFsTimer: ReturnType<typeof setTimeout> | null = null;
let viewportResizeObserver: ResizeObserver | null = null;
const showHeatmap = computed(
  () => useCanvasMarkers && viewMode.value === 'heatmap',
);
const showMarkers = computed(() => !showHeatmap.value);

// 水印自适应颜色：每次地图切换/缩放/平移后，按当前可视区域背景亮度重算 40 格颜色
const watermarkTones = ref<WatermarkCellTone[]>(
  Array.from({ length: WATERMARK_COUNT }, () => defaultWatermarkTone()),
);
let watermarkLuma: WatermarkLuma | null = null;
let watermarkLumaUrl = '';
let watermarkTimer: ReturnType<typeof setTimeout> | null = null;
let watermarkRaf: number | null = null;

// 地图卡横向滚动状态（鼠标可点箭头/滚轮，键盘 ←→ 切换选中的地图）
const mapTabsScrollLeft = ref(0);
const mapTabsCanLeft = ref(false);
const mapTabsCanRight = ref(false);
const mapTabsOverflow = ref(false);
let mapTabsMaxScroll = 0;
let mapTabsViewportWidth = 0;

let overviewSeq = 0;
let pointsSeq = 0;

const visibleMaps = computed<MapDeathMapSummary[]>(() => overview.value?.maps ?? []);

const selectedMapMeta = computed<MapDeathMapSummary | null>(
  () => overview.value?.maps.find((m) => m.mapName === selectedMap.value) ?? null,
);
const mapImageUrl = computed(() =>
  assetUrl(pointsMeta.value?.imageUrl ?? selectedMapMeta.value?.imageUrl ?? null),
);
const mapLabel = computed(
  () =>
    pointsMeta.value?.mapLabel ||
    selectedMapMeta.value?.label ||
    i18n.translateMap(selectedMap.value),
);

function markerCountText(m: MapDeathMapSummary): string {
  return t('map.markers', { n: m.myDeaths });
}

function clampMapTabsScroll(value: number): number {
  return Math.max(0, Math.min(mapTabsMaxScroll, value));
}

function updateMapTabsEdges(value = mapTabsScrollLeft.value): void {
  mapTabsCanLeft.value = value > 1;
  mapTabsCanRight.value = value < mapTabsMaxScroll - 1;
  mapTabsOverflow.value = mapTabsMaxScroll > 1;
}

function measureMapTabs(): void {
  try {
    uni.createSelectorQuery()
      .select('.map-tabs')
      .boundingClientRect()
      .select('.map-tabs__inner')
      .boundingClientRect()
      .exec((res: any[]) => {
        const vp = res?.[0] as { width?: number } | null;
        const inner = res?.[1] as { width?: number } | null;
        const vpW = Number(vp?.width) || 0;
        const innerW = Number(inner?.width) || 0;
        if (!vpW || !innerW) return;
        mapTabsViewportWidth = vpW;
        mapTabsMaxScroll = Math.max(0, innerW - vpW);
        mapTabsScrollLeft.value = clampMapTabsScroll(mapTabsScrollLeft.value);
        updateMapTabsEdges();
      });
  } catch {
    /* 小程序/旧端不支持链式查询时忽略，触摸横向滚动仍可通过 @scroll 同步 */
  }
}

function onMapTabsScroll(e: unknown): void {
  const detail = (e as { detail?: { scrollLeft?: number } })?.detail;
  if (!detail || typeof detail.scrollLeft !== 'number') return;
  const left = clampMapTabsScroll(detail.scrollLeft);
  mapTabsScrollLeft.value = left;
  updateMapTabsEdges(left);
}

function scrollMapTabs(dir: -1 | 1): void {
  if (mapTabsMaxScroll <= 0) return;
  const step = Math.max(160, Math.round((mapTabsViewportWidth || 360) * 0.65));
  const next = clampMapTabsScroll(mapTabsScrollLeft.value + dir * step);
  mapTabsScrollLeft.value = next;
  updateMapTabsEdges(next);
}

function scrollSelectedMapTabIntoView(): void {
  if (mapTabsMaxScroll <= 0) return;
  const idx = visibleMaps.value.findIndex(
    (m) => m.mapName === selectedMap.value,
  );
  if (idx < 0) return;
  try {
    uni.createSelectorQuery()
      .select('.map-tabs')
      .boundingClientRect()
      .selectAll('.map-tab')
      .boundingClientRect()
      .exec((res: any[]) => {
        const vp = res?.[0] as { left?: number; width?: number } | null;
        const tabs = res?.[1] as
          | Array<{ left?: number; width?: number }>
          | null;
        if (!vp || !tabs || !tabs[idx]) return;
        const vpLeft = Number(vp.left) || 0;
        const vpW = Number(vp.width) || mapTabsViewportWidth;
        const tabLeft = Number(tabs[idx].left) || 0;
        const tabWidth = Number(tabs[idx].width) || 0;
        const relLeft = tabLeft - vpLeft;
        const relRight = relLeft + tabWidth;
        // 已完整可见时不滚动，避免点击可见地图卡时列表抖动
        if (relLeft >= 12 && relRight <= vpW - 12) return;
        const target = clampMapTabsScroll(
          mapTabsScrollLeft.value +
            relLeft -
            Math.max(12, (vpW - tabWidth) / 2),
        );
        mapTabsScrollLeft.value = target;
        updateMapTabsEdges(target);
      });
  } catch {
    /* ignore */
  }
}

function handleMapTabsKeydown(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  if (typeof document === 'undefined') return;
  const tabs = document.querySelector('.map-tabs') as HTMLElement | null;
  if (!tabs || tabs.offsetParent === null) return;
  const ae = document.activeElement as HTMLElement | null;
  if (
    ae &&
    (ae.tagName === 'INPUT' ||
      ae.tagName === 'TEXTAREA' ||
      ae.tagName === 'SELECT' ||
      ae.isContentEditable)
  ) {
    return;
  }
  const list = visibleMaps.value;
  if (list.length < 2) return;
  const cur = list.findIndex((m) => m.mapName === selectedMap.value);
  const next = (cur < 0 ? 0 : cur) + (e.key === 'ArrowRight' ? 1 : -1);
  if (next < 0 || next >= list.length) return;
  e.preventDefault();
  pickMap(list[next].mapName);
}

function handleMapTabsWheel(e: WheelEvent): void {
  if (!e.deltaY || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  if (mapTabsMaxScroll <= 0) return;
  e.preventDefault();
  const next = clampMapTabsScroll(mapTabsScrollLeft.value + e.deltaY);
  if (next === mapTabsScrollLeft.value) return;
  mapTabsScrollLeft.value = next;
  updateMapTabsEdges(next);
}

function watermarkToneClass(idx: number): string {
  return watermarkTones.value[idx]?.light === false ? 'is-dark' : 'is-light';
}

function watermarkToneStyle(idx: number): Record<string, string> {
  const color = watermarkTones.value[idx]?.color;
  return color ? { color } : {};
}

function updateWatermarkTones(): void {
  if (!useCanvasMarkers || typeof document === 'undefined') return;
  const el = getMapScrollerEl();
  const vw = el?.clientWidth || mapBaseWidth.value || viewportWidth || 0;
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
  if (!useCanvasMarkers || typeof window === 'undefined') return;
  if (watermarkTimer != null || watermarkRaf != null) return;
  watermarkTimer = setTimeout(() => {
    watermarkTimer = null;
    if (typeof window.requestAnimationFrame === 'function') {
      watermarkRaf = window.requestAnimationFrame(() => {
        watermarkRaf = null;
        updateWatermarkTones();
      });
    } else {
      updateWatermarkTones();
    }
  }, delay);
}

async function ensureWatermarkLuma(): Promise<void> {
  if (!useCanvasMarkers) return;
  const url = assetUrl(
    selectedMapMeta.value?.thumbUrl ||
      selectedMapMeta.value?.imageUrl ||
      pointsMeta.value?.imageUrl ||
      null,
  );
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

function onMapScrollForWatermark(): void {
  scheduleWatermarkTones(45);
  scheduleMarkersDraw();
}

/**
 * 后端返回的地图底图是根路径 `/maps/<name>.webp`。
 * H5 的 history base 是 `/n/`，直接当相对路径用会请求 `/n/maps/...` 落回 index.html；
 * 小程序则要求完整域名，所以统一用运行时 baseUrl 拼成绝对地址。
 */
function assetUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  const base = (getPlatform().baseUrl || '').replace(/\/+$/, '');
  if (!base) return url.startsWith('/') ? url : `/${url}`;
  return `${base}${url.startsWith('/') ? url : `/${url}`}`;
}

function measureViewportSize(): Promise<number> {
  return new Promise((resolve) => {
    try {
      uni.createSelectorQuery()
        .select('#death-map-viewport')
        .boundingClientRect((rect) => {
          const info = (Array.isArray(rect) ? rect[0] : rect) as
            | { width?: number; height?: number }
            | null;
          const w = Number(info?.width) || 0;
          const h = Number(info?.height) || 0;
          if (w > 0) {
            viewportWidth = w;
            mapBaseWidth.value = w;
          }
          if (h > 0) {
            viewportHeight = h;
            mapBaseHeight.value = h;
          }
          resolve(viewportWidth);
        })
        .exec();
    } catch {
      resolve(viewportWidth);
    }
  });
}

/** 当前视口宽高（矩形：普通模式 1:1，全屏模式铺满屏幕；底图始终保持 1:1 用滚动平移） */
function currentViewportSize(): { w: number; h: number } {
  if (typeof document !== 'undefined') {
    const vp = document.querySelector('.map-viewport') as HTMLElement | null;
    if (vp && vp.clientWidth && vp.clientHeight) {
      return { w: vp.clientWidth, h: vp.clientHeight };
    }
  }
  const w = viewportWidth || mapBaseWidth.value || 0;
  const h = viewportHeight || mapBaseHeight.value || w;
  return { w, h };
}

interface ZoomAnchor {
  /** 缩放前光标/中心对应的地图归一化坐标 */
  xNorm: number;
  yNorm: number;
  /** 该点在视口内的像素偏移；缺省 = 视口中心 */
  offsetX?: number;
  offsetY?: number;
}

/** 视口中心那个地图点（只保留归一化坐标，全屏/退出后放到新视口中心） */
function currentViewportCenterMapPoint(): ZoomAnchor {
  const c = currentViewportAnchor();
  return { xNorm: c.xNorm, yNorm: c.yNorm };
}

/** 当前视口中心对应的地图坐标（按钮缩放时保持中心视野不动） */
function currentViewportAnchor(): ZoomAnchor {
  const { w, h } = currentViewportSize();
  if (!w || !h) return { xNorm: 0.5, yNorm: 0.5 };
  const content = Math.max(w, h) * zoom.value;
  const sc = getMapScrollerEl();
  const maxX = Math.max(0, content - w);
  const maxY = Math.max(0, content - h);
  const left = Math.max(0, Math.min(maxX, sc ? sc.scrollLeft : scrollLeft.value));
  const top = Math.max(0, Math.min(maxY, sc ? sc.scrollTop : scrollTop.value));
  return {
    xNorm: content > 0 ? (left + w / 2) / content : 0.5,
    yNorm: content > 0 ? (top + h / 2) / content : 0.5,
    offsetX: w / 2,
    offsetY: h / 2,
  };
}

/**
 * 把指定地图坐标放到视口的指定像素偏移处。
 *
 * 舞台是 `max(vw,vh) * zoom` 的正方形，视口只是看图的矩形窗口（全屏时铺满屏幕），
 * 超出部分通过 scrollLeft/scrollTop 平移；滚动范围按宽高分别计算，
 * 不再假设视口是正方形。
 */
async function focusMapAnchor(anchor: ZoomAnchor): Promise<void> {
  let { w, h } = currentViewportSize();
  if (!w || !h) {
    await measureViewportSize();
    ({ w, h } = currentViewportSize());
  }
  if (!w || !h) return;
  const content = Math.max(w, h) * zoom.value;
  const maxX = Math.max(0, content - w);
  const maxY = Math.max(0, content - h);
  const xn = Math.min(1, Math.max(0, anchor.xNorm));
  const yn = Math.min(1, Math.max(0, anchor.yNorm));
  const offX = Math.min(w, Math.max(0, anchor.offsetX ?? w / 2));
  const offY = Math.min(h, Math.max(0, anchor.offsetY ?? h / 2));
  const left = Math.max(0, Math.min(maxX, xn * content - offX));
  const top = Math.max(0, Math.min(maxY, yn * content - offY));
  scrollLeft.value = left;
  scrollTop.value = top;
  // uni scroll-view 的 prop 同步有延迟/可能被内容尺寸变化重置：H5 直接同步真实滚动容器
  const sc = getMapScrollerEl();
  if (sc) {
    sc.scrollLeft = left;
    sc.scrollTop = top;
  }
  scheduleWatermarkTones(90);
  void nextTick(() => scheduleMarkersDraw());
}

/** 把视野中心移到指定归一化坐标（无坐标时移到地图中心） */
async function focusMapAt(xnRaw: number, ynRaw: number): Promise<void> {
  await focusMapAnchor({ xNorm: xnRaw, yNorm: ynRaw });
}

async function focusMapOn(d: MapDeathPoint | null): Promise<void> {
  await focusMapAt(
    d ? Number(d.xNorm) || 0 : 0.5,
    d ? Number(d.yNorm) || 0 : 0.5,
  );
}

function focusCurrentZoom(): void {
  void nextTick(() => {
    const target = selectedDeath.value ?? points.value[0] ?? null;
    void focusMapOn(target);
  });
}

/** 计算鼠标/触摸点相对地图的归一化坐标与视口偏移（滚轮/双击按指针位置放大） */
function zoomAnchorFromEvent(e: {
  clientX?: number;
  clientY?: number;
}): ZoomAnchor | null {
  if (typeof document === 'undefined') return null;
  const rect = document
    .querySelector('.map-markers--hit, .map-heatmap')
    ?.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return null;
  const clientX = e.clientX ?? 0;
  const clientY = e.clientY ?? 0;
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const vp = document
    .querySelector('.map-viewport')
    ?.getBoundingClientRect();
  if (!vp || !vp.width || !vp.height) {
    return { xNorm: x, yNorm: y };
  }
  return {
    xNorm: x,
    yNorm: y,
    offsetX: Math.max(0, Math.min(vp.width, clientX - vp.left)),
    offsetY: Math.max(0, Math.min(vp.height, clientY - vp.top)),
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
  const anchor = zoomAnchorFromEvent(e) ?? currentViewportAnchor();
  zoomIndex.value = next;
  void nextTick(() => {
    void focusMapAnchor(anchor);
  });
}

function onMapDblClick(e: MouseEvent): void {
  if (!points.value.length) return;
  const next = Math.min(zoomLevels.length - 1, zoomIndex.value + 1);
  if (next === zoomIndex.value) return;
  const anchor = zoomAnchorFromEvent(e) ?? currentViewportAnchor();
  zoomIndex.value = next;
  void nextTick(() => {
    void focusMapAnchor(anchor);
  });
}

/** 桌面鼠标拖拽平移（触摸端仍走 scroll-view 原生滚动） */
let panState: {
  startX: number;
  startY: number;
  left: number;
  top: number;
  el: HTMLElement;
  moved: boolean;
} | null = null;
let suppressMapClickUntil = 0;
let mapInteractionBound = false;

function getMapScrollerEl(): HTMLElement | null {
  if (!useCanvasMarkers || typeof document === 'undefined') return null;
  // scroll-view 真正滚动的是内层带 scrollbar-hidden/overflow:auto 的 div
  return document.querySelector(
    '.map-scroller .uni-scroll-view.uni-scroll-view-scrollbar-hidden',
  ) as HTMLElement | null;
}

function onMapMouseDown(e: MouseEvent): void {
  if (!useCanvasMarkers || e.button !== 0 || !canPan.value) return;
  const el = getMapScrollerEl();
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
  scrollLeft.value = st.el.scrollLeft;
  scrollTop.value = st.el.scrollTop;
  if (st.moved) suppressMapClickUntil = Date.now() + 350;
}

function handleNativeWheel(e: WheelEvent): void {
  e.preventDefault();
  onMapWheel(e);
}

function handleNativeDblClick(e: MouseEvent): void {
  e.preventDefault();
  onMapDblClick(e);
}

/** H5 原生监听：uni-app H5 的 view 模板不保证透传 wheel/dblclick/mousedown */
function bindMapInteraction(): void {
  if (!useCanvasMarkers || mapInteractionBound || typeof document === 'undefined') {
    return;
  }
  const vp = document.querySelector('.map-viewport') as HTMLElement | null;
  if (!vp) return;
  vp.addEventListener('wheel', handleNativeWheel, { passive: false });
  vp.addEventListener('dblclick', handleNativeDblClick);
  vp.addEventListener('mousedown', onMapMouseDown);
  const scroller = getMapScrollerEl();
  if (scroller) {
    scroller.addEventListener('scroll', onMapScrollForWatermark, {
      passive: true,
    });
  }
  // 地图卡：鼠标滚轮横向滚动 + 键盘 ←→ 切换地图 + 窗口变化重新量宽度
  const tabsEl = document.querySelector('.map-tabs') as HTMLElement | null;
  if (tabsEl) {
    tabsEl.addEventListener('wheel', handleMapTabsWheel, { passive: false });
  }
  window.addEventListener('keydown', handleMapTabsKeydown);
  window.addEventListener('keydown', onMapFullscreenKeydown);
  document.addEventListener('fullscreenchange', onMapFullscreenChange);
  window.addEventListener('resize', handleMapResize);
  if (typeof ResizeObserver !== 'undefined') {
    const vpEl = document.querySelector('.map-viewport') as HTMLElement | null;
    if (vpEl) {
      viewportResizeObserver = new ResizeObserver(() => {
        const w = vpEl.clientWidth;
        const h = vpEl.clientHeight;
        if (w > 0) {
          viewportWidth = w;
          mapBaseWidth.value = w;
        }
        if (h > 0) {
          viewportHeight = h;
          mapBaseHeight.value = h;
        }
        scheduleWatermarkTones(0);
        scheduleMarkersDraw();
        reapplyPendingFsAnchor();
      });
      viewportResizeObserver.observe(vpEl);
    }
  }
  mapInteractionBound = true;
  void ensureWatermarkLuma();
  scheduleWatermarkTones(0);
  scheduleMarkersDraw();
}

function handleMapResize(): void {
  measureMapTabs();
  scheduleMarkersDraw();
}

function getMapPanelEl(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.getElementById('death-map');
}

/** 等舞台尺寸更新到 DOM 后再对齐滚动（否则滚动范围还是旧的，会被钳到 0/旧值） */
function reapplyPendingFsAnchor(): void {
  if (!pendingFsAnchor) return;
  const anchor = pendingFsAnchor;
  void nextTick(() => {
    if (!pendingFsAnchor) return;
    void focusMapAnchor(anchor);
    if (
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      window.requestAnimationFrame(() => {
        if (pendingFsAnchor) void focusMapAnchor(anchor);
      });
    }
  });
}

function setPendingFsAnchor(anchor?: ZoomAnchor | null): void {
  pendingFsAnchor = anchor ?? null;
  if (pendingFsTimer) {
    clearTimeout(pendingFsTimer);
    pendingFsTimer = null;
  }
  if (pendingFsAnchor) {
    // 全屏动画/停靠可能几帧后才稳定：尺寸一变化（ResizeObserver）就按锚点重新对齐
    pendingFsTimer = setTimeout(() => {
      pendingFsTimer = null;
      pendingFsAnchor = null;
    }, 600);
  }
}

/**
 * 全屏切换后容器尺寸变化：重算视口宽高 / 水印 / canvas 标注层，
 * 并把之前视口中心的那个地图点放回新视口中心（画面不跳）。
 */
function syncAfterFullscreenChange(): void {
  const apply = () => {
    void measureViewportSize().then(() => {
      scheduleWatermarkTones(0);
      scheduleMarkersDraw();
      reapplyPendingFsAnchor();
    });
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
  if (!useCanvasMarkers || typeof document === 'undefined') return;
  const el = getMapPanelEl();
  if (!el) return;
  setPendingFsAnchor(currentViewportCenterMapPoint());
  if (isMapFullscreen.value) {
    if (nativeMapFsActive && document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        /* 原生退出失败仍关闭页面内全屏样式 */
      }
    }
    nativeMapFsActive = false;
    isMapFullscreen.value = false;
    syncAfterFullscreenChange();
    return;
  }
  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
      nativeMapFsActive = document.fullscreenElement === el;
      isMapFullscreen.value = true;
    } else {
      nativeMapFsActive = false;
      isMapFullscreen.value = true;
    }
  } catch {
    // 浏览器拒绝原生全屏（iOS Safari / 嵌入式环境）→ 页面内全屏浮层
    nativeMapFsActive = false;
    isMapFullscreen.value = true;
  }
  syncAfterFullscreenChange();
}

function onMapFullscreenChange(): void {
  const el = getMapPanelEl();
  const active = !!el && typeof document !== 'undefined' && document.fullscreenElement === el;
  if (active) {
    nativeMapFsActive = true;
    if (!isMapFullscreen.value) setPendingFsAnchor(currentViewportCenterMapPoint());
    isMapFullscreen.value = true;
    syncAfterFullscreenChange();
    return;
  }
  if (nativeMapFsActive) {
    setPendingFsAnchor(currentViewportCenterMapPoint());
    nativeMapFsActive = false;
    isMapFullscreen.value = false;
    syncAfterFullscreenChange();
    return;
  }
  syncAfterFullscreenChange();
}

function onMapFullscreenKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !isMapFullscreen.value || nativeMapFsActive) return;
  setPendingFsAnchor(currentViewportCenterMapPoint());
  isMapFullscreen.value = false;
  syncAfterFullscreenChange();
}

async function loadOverview(): Promise<void> {
  const name = nickname.value;
  if (!name) return;
  const seq = ++overviewSeq;
  // 切时间范围/地图时作废尚未返回的旧点位请求
  pointsSeq += 1;
  overviewLoading.value = true;
  error.value = '';
  try {
    const res = await fetchMapDeathOverview(name, {
      from: range.value.from,
      to: range.value.to,
    });
    if (seq !== overviewSeq || name !== nickname.value) return;
    overview.value = res;
    void nextTick(() => {
      bindMapInteraction();
      measureMapTabs();
      scrollSelectedMapTabIntoView();
    });
    if (!res.maps.some((m) => m.mapName === selectedMap.value)) {
      selectedMap.value = res.maps[0]?.mapName ?? '';
      selectedId.value = null;
      points.value = [];
      pointsMeta.value = null;
      zoomIndex.value = defaultZoomIndex;
      scrollLeft.value = 0;
      scrollTop.value = 0;
    }
    if (res.ready && selectedMap.value) {
      await loadPoints();
    } else {
      points.value = [];
      pointsMeta.value = null;
      loading.value = false;
      zoomIndex.value = 0;
      scrollLeft.value = 0;
      scrollTop.value = 0;
    }
  } catch (e) {
    if (seq !== overviewSeq) return;
    error.value = errorText(e);
    overview.value = null;
    points.value = [];
    pointsMeta.value = null;
  } finally {
    if (seq === overviewSeq) overviewLoading.value = false;
  }
}

async function loadPoints(): Promise<void> {
  const name = nickname.value;
  const map = selectedMap.value;
  if (!name || !map) {
    points.value = [];
    pointsMeta.value = null;
    return;
  }
  const seq = ++pointsSeq;
  loading.value = true;
  error.value = '';
  try {
    // 地图页支持时间范围（缺省全部历史）：直接取该地图下对应的死亡标注
    const res = await fetchMapDeathPoints(name, {
      mapName: map,
      from: range.value.from,
      to: range.value.to,
      limit: 5000,
    });
    if (seq !== pointsSeq || map !== selectedMap.value || name !== nickname.value) {
      return;
    }
    points.value = res.deaths;
    pointsMeta.value = {
      mapName: res.mapName,
      mapLabel: res.mapLabel,
      imageUrl: res.imageUrl,
      hasImage: res.hasImage,
      total: res.total,
      returned: res.returned,
      truncated: res.truncated,
    };
    if (res.deaths.length) {
      const keep =
        selectedId.value != null
          ? res.deaths.find((d) => d.id === selectedId.value)
          : null;
      selectedId.value = keep?.id ?? res.deaths[0].id;
      zoomIndex.value = defaultZoomIndex;
    } else {
      selectedId.value = null;
      zoomIndex.value = 0;
    }
    scrollLeft.value = 0;
    scrollTop.value = 0;
    // 等宽度/高度按新 zoom 渲染后量取基础宽度（用于固定大小标注），再把视野对到选中的死亡点
    void nextTick(() => {
      void measureViewportSize().then(() => {
        const target = selectedDeath.value ?? res.deaths[0] ?? null;
        void focusMapOn(target);
        scheduleWatermarkTones(100);
      });
    });
  } catch (e) {
    if (seq !== pointsSeq) return;
    error.value = errorText(e);
    points.value = [];
    pointsMeta.value = null;
    selectedId.value = null;
  } finally {
    if (seq === pointsSeq) loading.value = false;
  }
}

function pickMap(mapName: string): void {
  if (!mapName || mapName === selectedMap.value) return;
  selectedMap.value = mapName;
  selectedId.value = null;
  points.value = [];
  pointsMeta.value = null;
  zoomIndex.value = defaultZoomIndex;
  scrollLeft.value = 0;
  scrollTop.value = 0;
  void loadPoints();
  void nextTick(() => {
    measureMapTabs();
    scrollSelectedMapTabIntoView();
  });
}

/** 时间范围变化：重新拉概览（地图卡数量/统计随区间变）与当前地图点位 */
watch(rangeKey, () => {
  selectedId.value = null;
  void loadOverview();
});

// 地图列表变化（首次加载/时间范围变化）后重算地图卡溢出状态并定位当前选中卡
watch(
  () => visibleMaps.value.map((m) => m.mapName).join('|'),
  () => {
    void nextTick(() => {
      measureMapTabs();
      scrollSelectedMapTabIntoView();
    });
  },
);

// 地图切换 / 缩放 / 点位刷新时：重新加载缩略图亮度并更新水印配色
watch(
  [selectedMap, zoomIndex, mapImageUrl, () => points.value.length, mapBaseWidth],
  () => {
    if (!useCanvasMarkers) return;
    void ensureWatermarkLuma();
    loadBaseImage();
    void nextTick(() => scheduleWatermarkTones(70));
  },
);

// 点位 / 展示模式 / 缩放变化 → 下一帧重绘 canvas 标注层
watch([points, zoomIndex, viewMode, mapBaseWidth], () => {
  if (!useCanvasMarkers) return;
  void nextTick(() => scheduleMarkersDraw());
});

// 当前地图 + 日期范围 + 展示模式写进地址栏/分享卡片 —— 复制链接即可精准回到这张图、这个时间段、这个模式
function currentShareQuery(): Record<string, string> {
  return {
    ...(selectedMap.value ? { map: selectedMap.value } : {}),
    ...(viewMode.value === 'heatmap' ? { view: 'heatmap' } : {}),
    ...dateQueryOf(range.value),
  };
}

function syncMapUrl(): void {
  syncPrettyUrl('/pages/map/map', currentShareQuery());
}

watch([selectedMap, rangeKey], () => {
  if (!nickname.value) return;
  syncMapUrl();
});

function selectDeath(d: MapDeathPoint): void {
  selectedId.value = d.id;
}

function zoomIn(): void {
  if (zoomIndex.value < zoomLevels.length - 1) {
    const anchor = currentViewportAnchor();
    zoomIndex.value += 1;
    void nextTick(() => {
      void focusMapAnchor(anchor);
    });
  }
}

function zoomOut(): void {
  if (zoomIndex.value > 0) {
    const anchor = currentViewportAnchor();
    zoomIndex.value -= 1;
    void nextTick(() => {
      void focusMapAnchor(anchor);
    });
  }
}

function resetZoom(): void {
  zoomIndex.value = defaultZoomIndex;
  focusCurrentZoom();
}

function markerTone(d: MapDeathPoint): string {
  if (d.isSuicide) return 'is-suicide';
  if (d.isTeamKill) return 'is-team';
  return 'is-normal';
}

function setViewMode(mode: 'marker' | 'heatmap'): void {
  if (viewMode.value === mode) return;
  viewMode.value = mode;
  syncMapUrl();
}

function markerStyle(d: MapDeathPoint): { left: string; top: string } {
  const xn = Math.min(1, Math.max(0, Number(d.xNorm) || 0));
  const yn = Math.min(1, Math.max(0, Number(d.yNorm) || 0));
  return {
    left: `${(xn * 100).toFixed(3)}%`,
    top: `${(yn * 100).toFixed(3)}%`,
  };
}

/** H5 用 canvas 视口层渲染标注；小程序无 canvas DOM，退回 DOM 标记 */
const useCanvasMarkers =
  typeof window !== 'undefined' && typeof document !== 'undefined';

/**
 * 标注渲染：覆盖视口的 canvas 层（H5 替代原来的整图 SVG data URI）。
 *
 * 旧实现把全部点位拼成一张 SVG data URI 铺在整张地图上：
 *   · 缩放时（zoom 变化）每次都要重新拼字符串 + btoa 整张图
 *   · 图片按地图实际尺寸栅格化 —— 800% 时是视口宽度的 8 倍见方位图
 *   · 3910 个 <use> 图钉在大画布上重新栅格化/解码非常吃内存，移动端浏览器容易卡顿甚至崩溃
 *
 * 现在用固定为视口尺寸的 canvas 按可见区域重绘：
 *   · 画布大小 = 视口 × DPR（与缩放倍数无关），滚动/缩放不更换位图
 *   · 视口裁剪：屏幕外的点直接跳过，高倍缩放时只画可见部分
 *   · 图钉预渲染成离屏精灵，每个点一次 drawImage
 *   · 滚动/缩放/数据变化用 requestAnimationFrame 合并为每帧一次
 */
const PIN_COLORS = ['#ff4757', '#f5b942', '#8a8f9c'] as const;
const PIN_SPRITE_SIZE = 56; // 局部坐标范围：x[-28,28] × y[-56,0]
/** 密集时整体缩放：>220 点 0.82 倍、>1200 点 0.52 倍（太小描边会糊） */
const PIN_SIZE_DENSE = 0.82;
const PIN_SIZE_DENSE2 = 0.52;
const pinSprites = new Map<string, HTMLCanvasElement>();
let markersCanvas: HTMLCanvasElement | null = null;
let markersRaf = 0;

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
 * 每档只渲染一次。小尺寸下白描边若按比例会小于 1px 而发虚，这里钳到 1 设备像素，
 * 绘制时坐标取整并 1:1 贴图，边缘保持锐利。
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

/**
 * 取得（必要时创建）叠加在地图视口上的 canvas。
 * uni-app H5 的模板没有原生 <canvas> 直出 2D 画布，所以在 H5 侧命令式创建并挂到
 * `.map-viewport` 下；所有样式走内联，避免 scoped CSS 选择不到动态节点。
 */
function ensureMarkersCanvas(): HTMLCanvasElement | null {
  if (!useCanvasMarkers || typeof document === 'undefined') return null;
  const vp = document.querySelector('.map-viewport') as HTMLElement | null;
  if (!vp) return null;
  if (markersCanvas && markersCanvas.parentElement === vp) return markersCanvas;
  const existing = vp.querySelector(
    'canvas.map-markers-canvas',
  ) as HTMLCanvasElement | null;
  if (existing) {
    markersCanvas = existing;
    return existing;
  }
  const c = document.createElement('canvas');
  c.className = 'map-markers-canvas';
  c.setAttribute('aria-hidden', 'true');
  Object.assign(c.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    zIndex: '2',
    display: 'block',
    pointerEvents: 'none',
  });
  vp.appendChild(c);
  markersCanvas = c;
  return c;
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
let baseCanvas: HTMLCanvasElement | null = null;

function pickBaseCacheSize(): number {
  const w = mapBaseWidth.value || viewportWidth || 390;
  const h = mapBaseHeight.value || viewportHeight || w;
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
  scheduleBaseUpgrade(80);
}

function loadBaseImage(): void {
  if (!useCanvasMarkers || typeof document === 'undefined') return;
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

/**
 * 取得（必要时创建）叠加在地图视口最底层的底图 canvas。
 * 与标注 canvas 一样在 H5 侧命令式创建并插到 `.map-viewport` 最前面，
 * 保证绘制顺序在滚动容器（舞台/热力图/命中层）之下。
 */
function ensureBaseCanvas(): HTMLCanvasElement | null {
  if (!useCanvasMarkers || typeof document === 'undefined') return null;
  const vp = document.querySelector('.map-viewport') as HTMLElement | null;
  if (!vp) return null;
  if (baseCanvas && baseCanvas.parentElement === vp) return baseCanvas;
  const existing = vp.querySelector(
    'canvas.map-base-canvas',
  ) as HTMLCanvasElement | null;
  if (existing) {
    baseCanvas = existing;
    return existing;
  }
  const c = document.createElement('canvas');
  c.className = 'map-base-canvas';
  c.setAttribute('aria-hidden', 'true');
  Object.assign(c.style, {
    position: 'absolute',
    left: '0',
    top: '0',
    width: '100%',
    height: '100%',
    zIndex: '0',
    display: 'block',
    pointerEvents: 'none',
  });
  vp.insertBefore(c, vp.firstChild);
  baseCanvas = c;
  return c;
}

/** 从离屏缓存裁剪可见区域画到底图 canvas（不随缩放改变位图尺寸） */
function drawBaseMap(): void {
  if (!useCanvasMarkers || typeof document === 'undefined') return;
  const canvas = ensureBaseCanvas();
  if (!canvas) return;
  const stage = document.querySelector('.map-surface') as HTMLElement | null;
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
  if (!cache || !stage) return;
  const stageRect = stage.getBoundingClientRect();
  const scaleX = bw / cw;
  const scaleY = bh / ch;
  const stageW = stageRect.width * scaleX;
  const stageH = stageRect.height * scaleY;
  if (!stageW || !stageH) return;
  const ox = (stageRect.left - canvasRect.left) * scaleX;
  const oy = (stageRect.top - canvasRect.top) * scaleY;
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

/** 合并同一帧内的多次重绘请求（滚动/缩放/数据变化） */
function scheduleMarkersDraw(): void {
  if (!useCanvasMarkers || typeof window === 'undefined') return;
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
  if (!useCanvasMarkers || typeof document === 'undefined') return;

  // 切到热力图 / 清空数据时把旧标注擦掉（保留 canvas 节点，切回来复用）
  if (!points.value.length || !showMarkers.value) {
    if (markersCanvas && markersCanvas.parentElement) {
      const ctx = markersCanvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, markersCanvas.width, markersCanvas.height);
      }
    }
    return;
  }

  const canvas = ensureMarkersCanvas();
  const hit = document.querySelector('.map-markers--hit') as HTMLElement | null;
  if (!canvas || !hit) return;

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

  const stageRect = hit.getBoundingClientRect();
  const scaleX = bw / cw;
  const scaleY = bh / ch;
  const stageW = stageRect.width * scaleX;
  const stageH = stageRect.height * scaleY;
  if (!stageW || !stageH) return;

  // 地图会滚动/缩放：用相对视口的偏移换算到 canvas 设备像素坐标
  const ox = (stageRect.left - canvasRect.left) * scaleX;
  const oy = (stageRect.top - canvasRect.top) * scaleY;

  const list = points.value;
  const sizeFactor =
    list.length > 1200 ? PIN_SIZE_DENSE2 : list.length > 220 ? PIN_SIZE_DENSE : 1;
  const diameterDevice = 28 * sizeFactor * scaleX;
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

const heatmapUrl = computed(() => {
  if (!useCanvasMarkers) return '';
  return buildHeatmapUrl(points.value);
});

/** H5 点图：按点击位置找最近的死亡点（22px 内） */
function onMapSurfaceClick(e: unknown): void {
  if (suppressMapClickUntil) {
    if (Date.now() < suppressMapClickUntil) {
      suppressMapClickUntil = 0;
      return;
    }
    suppressMapClickUntil = 0;
  }
  if (!points.value.length) return;
  const anyE = e as {
    clientX?: number;
    clientY?: number;
    pageX?: number;
    pageY?: number;
    x?: number;
    y?: number;
    currentTarget?: { getBoundingClientRect?: () => DOMRect };
    changedTouches?: Array<{ clientX?: number; clientY?: number; pageX?: number; pageY?: number }>;
    detail?: { x?: number; y?: number };
  };
  // uni-app H5 的事件对象不保证带 currentTarget，用 DOM 查同尺寸的 SVG 覆盖层
  let rect = anyE.currentTarget?.getBoundingClientRect?.();
  if (!rect && typeof document !== 'undefined') {
    rect =
      document
        .querySelector('.map-markers--hit, .map-heatmap')
        ?.getBoundingClientRect() ?? undefined;
  }
  if (!rect || !rect.width || !rect.height) return;
  const t = anyE.changedTouches?.[0];
  let clientX: number | undefined =
    anyE.clientX ?? t?.clientX ?? anyE.pageX ?? t?.pageX;
  let clientY: number | undefined =
    anyE.clientY ?? t?.clientY ?? anyE.pageY ?? t?.pageY;
  if (clientX == null || clientY == null) {
    const dx = anyE.detail?.x ?? anyE.x;
    const dy = anyE.detail?.y ?? anyE.y;
    if (dx != null && dy != null) {
      clientX = dx - (typeof window !== 'undefined' ? window.scrollX || 0 : 0);
      clientY = dy - (typeof window !== 'undefined' ? window.scrollY || 0 : 0);
    }
  }
  if (clientX == null || clientY == null) return;
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  const threshold = Math.max(0.018, 22 / Math.max(rect.width, rect.height));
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
    selectedId.value = best.id;
  }
}

function victimLabel(d: MapDeathPoint): string {
  if (d.isMine) return t('map.detail.you');
  return d.victimName || t('common.unknown');
}

function killerLabel(d: MapDeathPoint): string {
  if (d.isSuicide) return t('map.detail.suicide');
  return d.killerName || t('map.detail.unknownKiller');
}

function weaponLabel(d: MapDeathPoint): string {
  if (!d.weaponId) return '—';
  return i18n.translateWeapon(d.weaponId);
}

function distanceLabel(d: MapDeathPoint): string {
  if (d.distanceM != null) return t('map.detail.meters', { n: d.distanceM });
  return '—';
}

function shortenId(id: string | null | undefined): string {
  return (id || '').slice(0, 8) || '—';
}

/** 跳到死亡笔记页面并定位到这条死亡发生的本地日期 */
function goMatchDate(d: MapDeathPoint): void {
  const dt = new Date(d.timestamp);
  if (Number.isNaN(dt.getTime())) return;
  const date = dt.toLocaleString('sv-SE', { hour12: false }).slice(0, 10);
  uni.redirectTo({
    url: withNickQuery(`/pages/index/index?date=${encodeURIComponent(date)}`),
  });
}

function reloadAll(): void {
  void loadOverview();
}

const { copyShare } = useShareClipboard();

/** 深链日期已应用到日历：由 rangeKey 监听触发加载，onShow 不再重复请求 */
let deepRangeHandled = false;

onLoad((query) => {
  readNickFromQuery(query);
  const fallback = takeEntryQuery();
  const pick = (k: string) => String(query?.[k] || fallback[k] || '');
  const map = pick('map');
  if (map) selectedMap.value = map;
  if (pick('view') === 'heatmap') viewMode.value = 'heatmap';
  const date = pick('date');
  const from = pick('from');
  const to = pick('to');
  if (date || from || to) {
    const before = rangeKey.value;
    if (date) {
      cal.setDate(date);
    } else {
      cal.setRange(from || to, to || from);
    }
    deepRangeHandled = before !== rangeKey.value;
  }
});

onShareAppMessage(() =>
  shareCard({
    title: nickname.value
      ? t('title.mapDeaths', { nick: nickname.value })
      : t('title.mapDeathsPlain'),
    path: '/pages/map/map',
    query: currentShareQuery(),
  }),
);

usePageTitle(() =>
  nickname.value
    ? t('title.mapDeaths', { nick: nickname.value })
    : t('title.mapDeathsPlain'),
);

onShow(() => {
  const saved = session.restore();
  enableShareMenu();
  syncMapUrl();
  void i18n.load();

  if (!saved) {
    uni.redirectTo({ url: '/pages/landing/landing' });
    return;
  }
  // 借死亡笔记的可用日期/每日场次/吃鸡日给日历上色（失败不影响地图主体）
  if (nickname.value) void dnStore.ensureAvailableDates(nickname.value);
  if (deepRangeHandled) {
    // 深链日期已由 rangeKey 监听触发 loadOverview，这里不重复请求
    deepRangeHandled = false;
    return;
  }
  void loadOverview();
});

onUnmounted(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('fullscreenchange', onMapFullscreenChange);
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onMapFullscreenKeydown);
    if (markersRaf) window.cancelAnimationFrame(markersRaf);
  }
  viewportResizeObserver?.disconnect();
  viewportResizeObserver = null;
  if (pendingFsTimer) {
    clearTimeout(pendingFsTimer);
    pendingFsTimer = null;
  }
  pendingFsAnchor = null;
  if (baseUpgradeTimer) {
    clearTimeout(baseUpgradeTimer);
    baseUpgradeTimer = null;
  }
  baseLoadSeq += 1;
  releaseBaseSource();
  baseCacheCanvas = null;
  baseCacheSize = 0;
  baseCacheUrl = '';
  baseCanvas = null;
  markersRaf = 0;
});
</script>

<style lang="scss" scoped>
/* ---------- 通用状态 ---------- */
.page-sk {
  padding: 14px 2px;
}

.sk-stats {
  display: flex;
  gap: 12px;
  margin-top: 14px;
}

.sk-stat {
  flex: 1;
  text-align: center;
}

.sk-map {
  margin-top: 14px;
  width: 100%;
  padding-top: 100%;
  border-radius: $r-md;
}

.state-card {
  @include card($c-line-2);
  margin-top: 12px;
  padding: 36px 20px;
  text-align: center;
}

.state-title {
  display: block;
  color: $c-text-1;
  font-size: $fs-title;
  font-weight: 700;
  margin-bottom: 6px;
}

.state-sub {
  display: block;
  color: $c-text-3;
  font-size: $fs-caption;
  line-height: 1.6;
}

.state-action {
  margin-top: 14px;
  display: flex;
  justify-content: center;
}

.inline-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid rgba(255, 92, 92, 0.35);
  border-radius: $r-sm;
  background: $c-alarm-bg;
  color: $c-alarm;
  font-size: $fs-caption;
}

/* ---------- 顶部概览 ---------- */
.map-date-wrap {
  margin-bottom: 12px;
}

.map-hero {
  position: relative;
  overflow: hidden;
  margin-bottom: 0;
  padding: 14px;
  border-radius: $r-md;
  border: 1px solid $c-brand-border;
  border-left: 3px solid $c-brand;
  background:
    radial-gradient(circle at 92% 12%, rgba(255, 165, 0, 0.2), transparent 42%),
    linear-gradient(135deg, rgba(255, 165, 0, 0.1) 0%, rgba(0, 0, 0, 0.42) 55%);
  box-sizing: border-box;
}

.hero-main {
  min-width: 0;
}

.hero-title {
  display: block;
  color: $c-brand;
  font-size: $fs-headline;
  font-weight: 700;
  letter-spacing: 2px;
  line-height: 1.2;
}

.hero-sub {
  display: block;
  margin-top: 4px;
  color: $c-text-2;
  font-size: $fs-caption;
  line-height: 1.45;
}

.hero-stats {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}

.hs {
  flex: 1;
  min-width: 0;
  padding: 7px 4px;
  border: 1px solid $c-line-2;
  border-radius: $r-sm;
  background: rgba(0, 0, 0, 0.32);
  text-align: center;
}

.hs-value {
  display: block;
  color: $c-text-1;
  font-size: $fs-title-lg;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}

.hs:first-child .hs-value {
  color: $c-brand;
}

.hs-label {
  display: block;
  margin-top: 2px;
  color: $c-text-3;
  font-size: 10px;
  white-space: nowrap;
}

/* ---------- 地图选择 ---------- */
.map-tabs-wrap {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 10px;
}

.map-tabs {
  flex: 1;
  min-width: 0;
  width: auto;
  white-space: nowrap;
}

.map-tabs-arrow {
  flex: none;
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  border: 1px solid $c-line-2;
  background: rgba(10, 10, 14, 0.86);
  color: $c-text-1;
  font-size: 17px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
}

.map-tabs-arrow.disabled {
  opacity: 0.25;
  pointer-events: none;
}

.map-tabs__inner {
  display: inline-flex;
  padding: 2px 0 4px;
}

.map-tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  margin-right: 8px;
  padding: 6px 10px 6px 6px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: rgba(0, 0, 0, 0.32);
  vertical-align: top;
  box-sizing: border-box;
}

.map-tab.on {
  border-color: $c-brand;
  background: $c-brand-bg;
  box-shadow: 0 0 0 1px rgba(255, 165, 0, 0.25);
}

.map-tab__thumb {
  display: block;
  width: 40px;
  height: 40px;
  border-radius: $r-sm;
  background: $c-bg-3;
  flex-shrink: 0;
}

.map-tab__thumb--noimg {
  display: flex;
  align-items: center;
  justify-content: center;
  color: $c-text-3;
  font-size: 10px;
  letter-spacing: 1px;
}

.map-tab__meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.map-tab__name {
  color: $c-text-1;
  font-size: $fs-body-sm;
  font-weight: 700;
  line-height: 1.2;
  white-space: nowrap;
}

.map-tab.on .map-tab__name {
  color: $c-brand;
}

.map-tab__count {
  color: $c-text-3;
  font-size: 10px;
  line-height: 1.2;
  white-space: nowrap;
}

/* ---------- 全量数据说明 ---------- */
.only-mine-hint {
  display: block;
  margin: 0 0 10px 2px;
  color: $c-text-3;
  font-size: 11px;
  line-height: 1.5;
}

/* ---------- 地图面板 ---------- */
.map-panel {
  width: 92%;
  margin: 0 auto 12px;
  border: 1px solid $c-line-2;
  border-radius: $r-md;
  background: rgba(0, 0, 0, 0.34);
  overflow: hidden;
  box-sizing: border-box;
}

/* 全屏观看：原生 Fullscreen API 与页面内 fixed 浮层共用这套样式（仅 H5）。
   全屏时地图视口铺满屏幕剩余区域（矩形窗口），方形底图保持 1:1 比例 cover 视口，
   多出来的部分用滚动/拖动平移查看，不拉伸底图。 */
.map-panel.is-fullscreen {
  position: fixed;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 9999;
  width: 100vw;
  height: 100vh;
  height: 100dvh;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: #0b0b0b;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.map-panel.is-fullscreen .map-panel__head {
  flex: none;
}

.map-panel.is-fullscreen .map-viewport {
  flex: 1 1 auto;
  width: 100%;
  height: auto;
  padding-top: 0;
  min-height: 0;
  margin: 0;
}

.map-panel.is-fullscreen .map-legend,
.map-panel.is-fullscreen .map-hint {
  flex: none;
}

.map-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid $c-line-1;
  background: rgba(255, 255, 255, 0.02);
}

.mp-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.mp-label {
  color: $c-brand;
  font-size: $fs-body;
  font-weight: 700;
  letter-spacing: 1px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mp-count {
  color: $c-text-3;
  font-size: 11px;
  white-space: nowrap;
}

.map-zoom {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* 标注 / 热力图 模式切换（分段控件） */
.mode-seg {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid $c-line-1;
}

.mode-seg__btn {
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  color: $c-text-2;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
}

.mode-seg__btn.on {
  background: var(--c-brand);
  color: #fff;
}

.zoom-btn {
  width: 26px;
  height: 26px;
  line-height: 25px;
  text-align: center;
  border: 1px solid $c-line-3;
  border-radius: $r-sm;
  background: $c-bg-2;
  color: $c-text-1;
  font-size: 16px;
  box-sizing: border-box;
  user-select: none;
}

.zoom-val {
  min-width: 34px;
  text-align: center;
  color: $c-text-3;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.zoom-reset {
  margin-left: 2px;
  padding: 4px 6px;
  border: 1px solid $c-line-2;
  border-radius: $r-sm;
  color: $c-text-2;
  font-size: 10px;
  line-height: 1.3;
  user-select: none;
}

.zoom-btn.disabled,
.zoom-reset.disabled {
  opacity: 0.35;
}

.map-viewport {
  position: relative;
  width: 100%;
  height: 0;
  padding-top: 100%;
  background: #0b0b0b;
  overflow: hidden;
}

/* 内容超出视口（可拖动/滚动）时显示抓手光标（H5 桌面鼠标） */
.map-viewport.is-zoomed {
  cursor: grab;
}

/* 玩家昵称水印：铺满地图视口且固定不随缩放/平移；z-index 在底图之上、标记层(z2)之下 */
.map-watermark {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 1;
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  grid-template-rows: repeat(10, 1fr);
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}

.map-watermark__item {
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(255, 255, 255, 0.15);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.5px;
  line-height: 1.2;
  white-space: nowrap;
  transform: rotate(-28deg);
  text-shadow: 0 1px 1px rgba(0, 0, 0, 0.24);
}

.map-watermark__item.is-dark {
  text-shadow: 0 1px 1px rgba(255, 255, 255, 0.22);
}

.map-watermark__item.is-long {
  font-size: 10px;
  letter-spacing: 0;
}

.map-scroller {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
}

/* 宽度是 X%，.map-ratio 用自己的宽度撑出 1:1 高度：
   padding-top 的百分比相对 .map-canvas 宽度，所以宽高始终等比，不会只拉宽 */
.map-canvas {
  position: relative;
  width: 100%;
}

.map-ratio {
  position: relative;
  width: 100%;
  height: 0;
  padding-top: 100%;
}

.map-surface {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
}

.map-img {
  display: block;
  width: 100%;
  height: 100%;
}

.map-placeholder {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  box-sizing: border-box;
  background: #151515;
  color: $c-text-3;
  font-size: $fs-caption;
  line-height: 1.6;
  text-align: center;
}

.mp-grid {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.05) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.05) 1px, transparent 1px);
  background-size: 32px 32px;
}

.map-placeholder__text {
  position: relative;
  z-index: 1;
}

.map-markers {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
}

.map-markers--hit {
  overflow: hidden;
  cursor: pointer;
}

.map-markers__svg-img {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
  /* 标记半透明：底图细节（地形/建筑）仍然可见，点位本身仍清晰可点 */
  opacity: 0.72;
}

/* 热力图：密度场 PNG（alpha 已在像素里），不再叠加 opacity，避免二次压暗 */
.map-heatmap {
  cursor: pointer;
}

.map-heatmap__img {
  opacity: 1;
}

/* 死亡图钉：底部尖端对准死亡坐标；圆牌里是白色骷髅 + 类型配色 */
.marker {
  position: absolute;
  width: 32px;
  height: 38px;
  margin: -38px 0 0 -16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  z-index: 2;
  transform-origin: 50% 100%;
  transition: transform 0.12s ease;
  /* 与 SVG 点位同程度半透明，选中标记除外 */
  opacity: 0.72;
}

.marker-pin {
  position: relative;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 2px solid #fff;
  background-color: $c-negative;
  background-image: url("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAB+klEQVR42u2aTa6CMBDHuYEb9yRcwHgDTwAnIF6AxL0b1648Aju27wjdsG/CBYwnwBvM6ygm5PFAhA6dxvklE8NHxvbfls60DQJBEARBECgBgNDY3tjFmDJ2hS7X5tmleTf0vdIrYwdjGqajGx8r31o7B/vk7HuFKeDJWA10oO8T1+6uYTk0m2FhCrIhbvWh3rD51sq7F6H52LmsfFuE0IUAGvigXXztuXFasutzJVxCgJyxAPkS833NWICaND4wzhPgT+K0+9/vd8iyDLbbLazX68cvXuP9scz0kVMKoIb+uaoqiKLoUei/hvfx+Tss+FCUAgy2Wl/B2xUYakUbPhAnApzP58GCvwzfo/ThTIDdbjeq8PgepQ9nAowp+MsofVALoDwQQDmZBhkNgdxJIMToI5g4CYWZTIO0ofC7YcAgEKJNhsakw2PD2DRNe7v0jFB4mZUhGwsi7VZGMbxZELGxJHa73Tpd26slsbmLokVRdMY3iuLVouicZfHj8dgRAEX5mr2B/wIeFMW7yk/dGpuS4LDdGvt0c7Qsy0kJDuvN0U/ihKFwF8VhMc9Tps1z8OmQRO/Yj+N49LUIIAKIACKAlwK0hKgtCFAHviICPE98zhVgH/hMkyypCQIoNsmOxRAZj73+9CROunl28P6csCAIgiAIgiAI7PkFboS6XXFRnbAAAAAASUVORK5CYII=");
  background-repeat: no-repeat;
  background-position: center;
  background-size: 18px 18px;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.65);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
}

.marker-tail {
  width: 0;
  height: 0;
  margin-top: -1px;
  border-left: 6px solid transparent;
  border-right: 6px solid transparent;
  border-top: 9px solid $c-negative;
  filter: drop-shadow(0 0 1px rgba(255, 255, 255, 0.85));
}

.marker.is-team .marker-pin {
  background-color: $c-watch;
}

.marker.is-team .marker-tail {
  border-top-color: $c-watch;
}

.marker.is-suicide .marker-pin {
  background-color: #8a8f9c;
}

.marker.is-suicide .marker-tail {
  border-top-color: #8a8f9c;
}

.marker.headshot .marker-pin {
  box-shadow:
    0 0 0 2px rgba(255, 255, 255, 0.55),
    0 2px 6px rgba(0, 0, 0, 0.65);
}

.marker.dense {
  transform: scale(0.82);
}

.marker.dense2 {
  transform: scale(0.52);
}

.marker.selected {
  /* 选中标记保持完全可见，便于查看单点详情 */
  opacity: 1;
  z-index: 6;
  transform: scale(1.24);
}

.marker.dense.selected {
  transform: scale(1.05);
}

.marker.dense2.selected {
  transform: scale(0.95);
}

.marker.selected .marker-pin,
.marker.headshot.selected .marker-pin {
  box-shadow:
    0 0 0 3px $c-brand,
    0 0 0 5px rgba(0, 0, 0, 0.55),
    0 3px 10px rgba(0, 0, 0, 0.7);
}

.map-overlay {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}

.map-overlay--empty {
  flex-direction: column;
  gap: 6px;
  padding: 24px;
  box-sizing: border-box;
  background: rgba(0, 0, 0, 0.58);
  text-align: center;
}

.mo-title {
  color: $c-text-1;
  font-size: $fs-body;
  font-weight: 700;
}

.mo-sub {
  color: $c-text-3;
  font-size: 11px;
  line-height: 1.55;
}

.map-spinner {
  width: 20px;
  height: 20px;
  border: 2px solid rgba(255, 255, 255, 0.25);
  border-top-color: $c-brand;
  border-radius: 50%;
  animation: map-spin 0.8s linear infinite;
}

@keyframes map-spin {
  to {
    transform: rotate(360deg);
  }
}

.map-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px 12px;
  padding: 8px 10px;
  border-top: 1px solid $c-line-1;
  color: $c-text-2;
  font-size: 11px;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.swatch {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 1px solid #fff;
  background: $c-negative;
  box-sizing: border-box;
}

.swatch--team {
  background: $c-watch;
}

.swatch--suicide {
  background: #8a8f9c;
}

.swatch--headshot {
  background: $c-negative;
  box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.35);
}

.legend-trunc {
  width: 100%;
  color: $c-text-3;
  font-size: 10px;
}

.map-hint {
  display: block;
  padding: 0 10px 8px;
  color: $c-text-3;
  font-size: 10px;
}

/* ---------- 详情卡 ---------- */
.detail-card {
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid $c-line-2;
  border-left: 3px solid $c-brand;
  border-radius: $r-md;
  background:
    linear-gradient(180deg, rgba(255, 165, 0, 0.06) 0%, rgba(0, 0, 0, 0.34) 42%);
  box-sizing: border-box;
}

.detail-card.is-empty {
  border-left-color: $c-line-3;
  background: rgba(0, 0, 0, 0.3);
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.detail-head__main {
  min-width: 0;
}

.detail-eyebrow {
  display: block;
  color: $c-brand;
  font-size: 10px;
  letter-spacing: 1px;
  text-transform: uppercase;
}

.detail-sub {
  display: block;
  margin-top: 2px;
  color: $c-text-3;
  font-size: 11px;
  line-height: 1.4;
}

.detail-tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
  flex-shrink: 0;
}

.detail-kill {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  margin: 10px 0 8px;
}

.dk-victim {
  color: $c-text-1;
  font-size: $fs-title;
  font-weight: 700;
  line-height: 1.25;
}

.dk-word {
  color: $c-text-2;
  font-size: $fs-caption;
}

.dk-killer {
  color: $c-alarm;
  font-size: $fs-title;
  font-weight: 700;
  line-height: 1.25;
  word-break: break-all;
}

.detail-grid {
  display: flex;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid $c-line-1;
}

.dg {
  width: 50%;
  padding: 4px 8px 4px 0;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

@media (min-width: 601px) {
  .dg {
    width: 33.3333%;
  }
}

.dg-k {
  color: $c-text-3;
  font-size: 10px;
}

.dg-v {
  color: $c-text-1;
  font-size: $fs-body-sm;
  line-height: 1.35;
  word-break: break-all;
}

.detail-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 6px;
}

.detail-link {
  color: $c-link;
  font-size: $fs-body-sm;
  font-weight: 600;
  padding: 4px 0;
}

.detail-empty {
  display: block;
  color: $c-text-3;
  font-size: $fs-caption;
}

.map-attribution {
  display: block;
  margin: 2px 0 8px;
  text-align: center;
  color: $c-text-3;
  font-size: 10px;
}
</style>
