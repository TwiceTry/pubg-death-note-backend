# PUBG Death Note 管理端前端

管理后台（`/admin/*`）的 Vue 3 + Vite 单页应用。

> **客户端不在这里。** 客户端（死亡笔记 / 交手记录 / 狙击分析）已经搬到
> `client-uni/`（uni-app，一套代码编译 H5 + 抖音/微信小程序），业务层在
> `client-core/`。老链接 `/n/:nickname` 由后端 302 到 `/m/#/?n=昵称`。
> 详见 `docs/client/miniapp.md`。

## 命令

```bash
npm install
npm run dev      # http://localhost:5173/admin （/api 代理到线上后端）
npm run build    # → ../public （后端静态托管在 /）
```

联调本地后端：

```bash
VITE_API_PROXY=http://localhost:3000 npm run dev
```

## 结构

```
src/
├── api/
│   ├── http.ts        fetch 封装（统一注入 X-Timezone）
│   ├── errors.ts      ApiError（code / detail / status）
│   ├── types.ts       管理端类型（Task / DeathNoteRecord …）
│   ├── admin.ts       管理接口（拼 API_BASE + x-admin-token）
│   └── game-data.ts   游戏字典（管理端也用：地图/模式中文名）
├── components/admin/ui/   设计系统 Ad*（AdPage / AdTable / AdTag …）
├── composables/           useTaskPolling / useQueryFilters / useConfirm / useAdminToast / useFormat
├── stores/                admin（token）/ tasks / i18n
├── styles/                admin-tokens.css（令牌）+ admin-base.css（原子类）
├── views/admin/           9 个页面
└── router/index.ts        只有 /admin 分支，`/` → `/admin`
```

页面设计、设计系统规则见 `docs/admin/frontend.md`；
接口见 `docs/admin/api.md`。

## 约定

- **所有请求走 `apiFetch`**（`api/http.ts`），不要在页面里裸 `fetch`
- **通用外观只写在组件里**，页面 scoped 样式只放本页特有布局
- **一种动作一种按钮**：一屏只有一个 `primary`
- 管理端与客户端是两套设计系统，不共用组件、不共用 CSS 令牌
