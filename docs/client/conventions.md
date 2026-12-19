# 客户端目录与命名规范

> 2026-12-19 按 `docs/client-frontend-audit.md` §8 的整改落成文。
> 当时的基线：74 个源文件 / 12,363 行（`client-core/src` 4,330 行、`client-uni/src` 8,033 行）。

## 一、目录结构

```
client-core/src/                平台无关（stores + api + transport + utils + i18n）
├── api/                        后端接口（只写路径与参数）
├── stores/                     pinia setup store（death-note / calendar / session / i18n）
├── transport/                  请求中间层（http / uni.request / 云函数 / 自动降级）
├── utils/                      纯函数：时间/距离/模式/档位文案
└── i18n/                       词典（zh-CN / zh-CN-mp / en）+ t()

client-uni/src/                 uni-app 壳（H5 / 抖音 / 微信）
├── components/                 组件（全部 `Mp*` 前缀）
├── pages/<域>/<页面>.vue       页面
├── composables/                组合式函数（`useXxx.ts`）
├── platform/                   ClientPlatform 实现
└── root                        App.vue / main.ts / bootstrap.ts / entry-path.ts /
                                url-sync.ts / share.ts / share-card.ts / fonts.ts /
                                pages.json / manifest.json / uni.scss / env.d.ts
```

## 二、命名约定

| 类别 | 约定 | 说明 / 例外 |
|---|---|---|
| 组件 | `components/MpPascalCase.vue` | 20/20 都带 `Mp` |
| 页面 | `pages/<域>/<lower>.vue` | 目录重名页（`index/index.vue`、`sniping/sniping.vue`）也算合规；**新页面尽量让文件名 ≠ 目录名**（如 `ranking.vue`） |
| 组合式函数 | `composables/useXxx.ts` | `useShareClipboard` / `useSnipingDateRange` / `usePageTitle` |
| 工具模块 | kebab-case `.ts` | `url-sync.ts`、`share-card.ts` |
| store | `defineStore('kebab-case')` | `death-note`、`calendar-sniping`、`session`、`i18n` |
| 常量 | `UPPER_SNAKE_CASE` | `CACHE_TTL_MS`、`PAGE_SIZE` |
| 类型 / 接口 | `PascalCase` | 通用领域类型放 `client-core/src/types.ts`；API 专属类型放对应 `api/*.ts` 并 export（60 个无重名） |
| emits 事件 | kebab-case | `select-date`、`open-suspect` |
| 本地化词典 | BCP47：`zh-CN.ts` / `zh-CN-mp.ts` | |
| 脚本 | kebab-case | `client-uni/scripts/` 目前是 `.mjs` ×3 + `smoke-api.ts` ×1（Bun 跑）；新增优先 `.mjs`，要 import TS 才用 `.ts` |

**合理例外**（不改）：`cloudfunctions/api-proxy/index.js`（云函数要求 CommonJS）、
`client-core/i18n/文案替换对照表.csv`（中文名，历史原因已跟踪）、`env.d.ts` / `uni.scss`（平台约定名）。

## 三、职责边界（容易混的两对）

| 文件 | 职责 | 不要 |
|---|---|---|
| `client-uni/src/share.ts` | 分享**入口与参数**：`readNickFromQuery` / `shareCard` / `enableShareMenu` | 不要画图 |
| `client-uni/src/share-card.ts` | 分享**卡片数据 + canvas 预渲染**（`statsCache` / `tempFiles`） | 不要处理 query |
| `client-core/src/api/sniping.ts` | 接口（`fetchXxx`） | 不放展示 helper（文案/评分） |
| `client-core/src/utils/sniping.ts` | 档位文案 / 可疑度换算 / 事实句子（纯展示） | 不发请求 |

## 四、导出边界

- `client-core/src/index.ts` 是 barrel（`@core` 引入）。新增 api 模块记得加
  `export * from './api/<name>'`（`api/identity` 于 2026-12-19 补上）。
- 子路径 `@core/api/xxx` 也能用（旧代码在这样引）；新代码优先走 `@core` barrel。
- 不留「死文件」：无引用的模块直接删（如 `api/shard-query.ts`，2026-12-19 删除；
  shard 已由 `resolve` / 分享链路承担）。

## 五、SFC 规范（现状基线）

- 全部 `<script setup lang="ts">`（27/27）；无 Options API / mixins
- props 用类型化 `defineProps<{...}>()`；emits 用 `defineEmits<{...}>()`
- 样式 `<style scoped>`（唯一例外 `App.vue` 全局样式）
- `class` 只有 `ApiError` / `TransportError`（`client-core/src/errors.ts`）
- 不用 `enum`：用联合类型 / `as const` 替代

## 六、留下次迭代（暂不做）

| 事项 | 说明 |
|---|---|
| 大文件拆分 | `MpMatchAnalysis.vue` 935 行、`suspect.vue` 823、`ranking.vue` 808、`MpCalendar.vue` 500 |
| 页面改名统一 | `sniping/sniping.vue` 等目录重名页改动大收益低，暂不做 |
| `: any` 收敛 | 32 处 `: any` / 12 处 `as any`（多在 transport / API 解包层） |
| `shallowRef` | 现在全 `ref`（41），无性能诉求先不用 |
