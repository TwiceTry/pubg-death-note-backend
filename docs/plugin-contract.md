# 插件契约：框架给什么 / 插件还什么

> 这不是教程（怎么写一个插件看 [`plugins.md`](./plugins.md)），
> 而是**双向约定**：哪些事框架负责、哪些事插件负责、哪些事谁都不许干。
>
> 写新插件时对照第二章，review 时对照第三章。

---

## 一、框架给插件提供什么

### 1.1 管线分析场景

| 提供物 | 具体内容 | 实现在哪 |
|---|---|---|
| **触发时机** | 三种 `scope` 各自的调用点，插件不用关心谁调的 | `match-ingest.service` / `scheduled-task.service` |
| **输入上下文** | `ctx`：遥测 / matchData / matchId / playedAt / focusUserIds / userId / nickname | `analyzer.interface.ts` |
| **上游产出** | `ctx.deps` —— `requires` 里列过的保证有值 | `analysis-runner.service` |
| **调度保证** | `order` 排序；指定子集时 `requires` 自动补齐依赖 | `selectAnalyzers` |
| **失败隔离** | 一个插件抛错不影响同批其他插件 | `runAll` 的 try/catch |
| **连带跳过** | 依赖的插件失败了，自己也跳过（`skipped: 'dependency-failed'`） | `runAll` 的依赖检查 |
| **执行次数** | 每场（每场×每人 / 每人）**只调一次** —— 但跨次重跑不保证 | — |
| **耗时估算** | `costPerMatch` 累加给 preview；超阈值触发跳过快筛 | `PipelineService` |

**框架不提供**：重试、事务、并发控制、内存上限。这些是插件的责任。

### 1.2 展示层场景

| 提供物 | 怎么声明 | 落在哪里 | 状态 |
|---|---|---|---|
| 玩家详情「每场分析」列 | `summary: 'count' | 'flag' | 'none'` | `buildAnalysis` | ⚠️ 渲染是硬编码的，新插件显示「—」 |
| 客户端完整页面 | `clientTab: { key, label, order }` + 前端 `plugins/xxx/` | `ClientLayout` + `registry.ts` | ✅ |
| 管理端插件页条目 | 自动（读 `all()`） | `PluginsView` | ✅ |
| 定时任务下拉 | `schedulable: true` | `ScheduledTaskView` | ✅ |
| 「产出表」展示 | `tables: string[]` | 插件页 | ✅ |
| 「清空数据」按钮 | `purge(): Promise<number>` | 插件页 + `POST /pipeline/plugins/:name/purge` | ✅ |
| 全局 / 玩家级开关 | `enabled` + `core` | 两处，减法模型 | ✅ |

---

## 二、插件必须给框架什么

### 2.1 管线分析

| 义务 | 具体要求 | 不做的后果 |
|---|---|---|
| **幂等** | 同一场跑两次结果一样。做法通常是「先按维度删、再插」 | 定时任务重跑会翻倍；`rebuild` 会出脏数据 |
| **声明 `tables`** | 只列**自己写**的表（SQL 表名，不是 Prisma model 名） | 插件页显示不全，「清空」会漏表 |
| **声明 `requires`** | 依赖谁的输出就写谁 | 数据依赖不满足时会拿到 `undefined` |
| **不吞异常** | 出错就抛，框架记 `ok: false` | 吞掉会让下游误以为「跑成功了但没数据」 |
| **输出要声明类型** | `declare module` 往 `AnalyzerOutputs` 里加 | 下游只能手动 `as`，改名时静默错 |
| **`costPerMatch`** | 拿不准就别填（估错不如不估） | preview 只能按默认值估 |

### 2.2 展示层

| 义务 | 具体要求 | 不做的后果 |
|---|---|---|
| **`summary` 必须显式声明** | 含 `'none'`。纯后台统计必须写 `none` | 默认 `count`，玩家详情多一列空数字 |
| **`clientTab.key` 与前端 registry 对齐** | 后端声明 key，前端 `CLIENT_PLUGINS` 里注册同一个 key | 前端过滤掉，用户点不到 |
| **数据按「玩家 / 按场」可查** | 展示层靠它拼页面 | 拼不出页面，只能自己写 raw SQL |

---

## 三、数据访问规范

### 3.1 三类数据

```
① 公共表      Match / user_matches / users / death_note_generations
              —— 任何插件可读，不用声明

② 自己的表    声明在 tables 里，自己读写

③ 别人的表    要读就声明在 reads 里，而且只能在「展示层」读
```

**判断标准**：这张表是「业务事实」还是「某个分析的结果」？

```
Match / user_matches / users   业务事实        公共
kill_events                    遥测的持久化形式  ← 灰色，见 3.3
sniper_*                       狙击分析的结论   自己的
```

### 3.2 分层约束

| 层 | 允许读 | 为什么 |
|---|---|---|
| **分析层**（`analyze*` 调用链） | 自己的 `tables` + 公共表 + `deps` | 保证「同样的输入 → 同样的结论」，不受其他插件状态影响 |
| **展示层**（查询服务） | 上面 + `reads` 里声明的 | 页面要拼跨插件的数据（「用什么武器杀的」只有 kill_events 有） |

**分析层里读别人的表是错的**——应该通过 `deps` 拿。举例：

```ts
// ✗ 错：分析时直接查别人的表
const kills = await this.prisma.client.killEvent.findMany({ where: { matchId } })

// ✅ 对：从上游拿
readonly requires = ['kills']
const { killCount } = ctx.deps.kills
```

### 3.3 `kill_events` 是灰色地带

它名义上是 `kills` 插件的产出（`tables: ['KillEvent']`），但本质是**遥测的持久化形式**——比 `sniper_*` 更接近业务数据。

正因为如此：

- `sniping` 的展示层读它 3 次（击杀距离 / 武器 / 反杀统计）——**目前没声明，靠约定**
- 关掉 `kills` 后表还在，但**不再更新** → 展示层拿到旧数据

**待办**：要么把它提升为「公共表」（框架负责写，插件只读），要么在 `reads` 里显式声明。

### 3.4 空表规范（还没实现）

```ts
readonly tables = ['sniper_*']       // 已有：我写哪些
readonly reads?: string[]            // 待加：我读哪些别人的
```

有了 `reads` 之后可以做两件事：

1. 插件页显示「读 / 写」，关插件前知道影响面
2. **静态检查脚本**：扫 `prisma.client.<model>`，对照声明，不一致就报错

**运行时隔离**（`ctx.db` 只暴露白名单）暂时不做——2 个插件、1 个作者，不值得。

---

## 四、边界：谁都不能越

### 插件不能

```
✗ 改框架表的结构（Match / user_matches / users）
✗ 假设别的插件存在（除非写进 requires）
✗ 在 analyze* 里查别人的表（用 deps）
✗ 在 purge() 里删别人的数据
✗ 在展示层之外读别人的表
```

### 框架不能

```
✗ 依赖某个非 core 插件的具体表
✗ 在契约里加「必须实现」的方法（可选方法才有演进空间）
✗ 替插件保证幂等（框架不知道业务语义）
✗ 因为某插件失败就中断整条管线
```

---

## 五、现状对照

| 条款 | 状态 |
|---|---|
| 三种 scope 的 ctx | ✅ |
| `deps` 数据流 + 依赖失败跳过 | ✅ |
| `tables` / `purge()` / `core` | ✅ |
| `clientTab` + 前端 registry | ✅ |
| 定时任务 `stage_run` + `recentDays` | ✅ |
| `reads` 声明 | ❌ 字段未加 |
| 静态检查脚本 | ❌ 未做 |
| 玩家详情列的通用渲染 | ⚠️ 硬编码（`buildAnalysis` 里 `if (name === 'kills')`） |
| `kill_events` 的归属定性 | ⚠️ 灰色，待定 |
| 运行时数据隔离 | ❌ 有意不做 |

---

## 六、review 一个插件的顺序

```
□ core 判断对了吗？关掉它系统会怎样？
□ scope 选对了吗？（match / match_user / user）
□ 幂等实现了吗？（重跑一次看数据翻不翻倍）
□ tables 只列了自己写的吗？
□ requires 和「实际读的 deps」一致吗？
□ analyze* 里有没有查别人的表？
□ summary 显式声明了吗？（尤其纯统计类要写 none）
□ 有 clientTab 的话，前端 registry 加了没？
□ costPerMatch 填的是实测值吗？
□ purge() 会不会删掉「游标类」数据导致下次全量重跑？
```
