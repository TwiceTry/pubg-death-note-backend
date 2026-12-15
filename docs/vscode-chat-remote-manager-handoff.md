# VS Code Chat Remote Manager 插件开发交接文档

- 文档日期：2026-12-11
- 文档状态：调研完成，待外部 agent 接手
- 当前实现状态：**未开始正式实现**。此前仅做过调研与环境探测；曾尝试生成本地脚手架，但已停止，不应视为已落地代码。
- 建议保存路径：`docs/vscode-chat-remote-manager-handoff.md`

---

## 1. 项目定位

目标不是做一个普通项目内插件，而是做一个**顶层管理级 VS Code 客户端插件 / 控制系统**。

它要解决的场景是：

- VS Code 的对话和项目绑定；
- VS Code 可能连接本地项目，也可能连接远程主机上的项目；
- 用户希望在外部 Web / 手机端能够：
  - 查看并切换主机；
  - 查看并切换项目；
  - 查看项目下的不同对话；
  - 阅读聊天内容；
  - 发送消息；
  - 处理审批；
  - 切换模型与提供商；
  - 浏览文件内容 / 编辑器状态。

一句话概括：

> 做一个可安装在本机 VS Code 客户端的顶层管理扩展，并在远程主机侧按需安装 worker 扩展，用安全本地 HTTP/WebSocket bridge 对外暴露管理、浏览、对话和审批能力。公网访问由用户自行内网穿透，不在插件内实现。

---

## 2. 背景与现状

### 2.1 当前会话环境

当前会话所在机器：

- OS：Linux
- 当前工作区：`/home/twist/items/pubg-death-note-backend`
- 当前 VS Code Server：约 `1.150.0`
- 当前已在 Remote SSH / VS Code Server 环境中
- SSH `22` 端口开放
- `code` 命令是 remote-cli，不是完整 standalone CLI
- `code tunnel --help`、`code serve-web --help` 没有正常暴露完整官方子命令能力
- 本机有 Node.js / npm / TypeScript 工具链

重要限制：

> 当前会话在远程主机上，不适合作为主要开发环境。  
> 外部 agent 应在本地机器或独立仓库中开发；当前远程主机只作为联调目标环境或运行时环境。

建议：

- 不要直接在当前 `pubg-death-note-backend` 仓库里开发该插件；
- 新建独立仓库或独立目录，例如：
  - `vscode-chat-remote-manager`
  - `vscode-chat-bridge`
- 当前项目只作为测试用的一个远程 workspace。

---

## 3. 调研结论

### 3.1 插件市场 / 官方能力调研

没有发现能完整满足需求的现成插件。

相关扩展 ID：

```vscode-extensions
nedonatelli.sidecar-ai,github.copilot-chat,ms-vscode-remote.remote-ssh,anthropic.claude-code
```

补充结论：

- `nedonatelli.sidecar-ai`：名字里有 SideCar，但定位是本地/外部模型驱动的 coding agent，不是“远程管理 VS Code Chat 会话”的桥接插件。
- `github.copilot-chat`：本地环境里内置 Copilot Chat / Copilot 扩展存在，命令很多，但没有稳定公开 API 暴露完整会话内容与审批接管。
- `ms-vscode-remote.remote-ssh`：负责远程开发连接，不提供 chat 管理桥。
- `anthropic.claude-code`：是另一套 AI coding agent，不是本需求的管理层插件。

### 3.2 官方 Agent Plugins / VS Code API

官方 Agent Plugins 支持：

- skills；
- MCP servers；
- hooks；
- custom agents；
- slash commands；
- custom instructions；
- automation templates；
- canvases（预览能力）。

但它**不直接提供**“读取并控制当前 VS Code Chat 会话”的顶层 API。

补充边界：

- `Chat participants` API 已标记为 deprecated，不建议作为新方案基础。
- `vscode.lm.selectChatModels()` 可查询暴露给扩展 LM API 的模型，但不保证等于 Copilot Chat UI 当前模型列表。
- `vscode.lm.tools` 可查询语言模型工具信息，但不提供完整审批控制。
- `vscode.commands.getCommands(true)` 里可以看到很多 Copilot 命令，但公开命令的副作用不稳定，不应假定可以“自动发送并拿到流”。

### 3.3 Sidecar PR 参考

GitHub Copilot Chat 社区有一个未合并的 Sidecar PR：

> `feat: Sidecar; mobile bridge for Copilot Chat on-the-go access`

思路：

- 本地 HTTP + WebSocket bridge；
- Azure Dev Tunnel；
- 手机扫码打开 PWA；
- 同步聊天列表、历史、流式输出；
- 手机发送消息回桌面 Copilot Chat。

状态：

- prototype / RFC；
- 未合并；
- 原 `vscode-copilot-chat` 仓库已归档；
- 只能作为架构参考，不能作为稳定可用插件依赖。

---

## 4. 核心需求清单

### 4.1 P0：必须实现

#### A. 顶层管理扩展

- 不依赖某个具体 workspace 才能运行；
- `onStartupFinished` 激活；
- 没有打开项目时也能启动管理面；
- 维护一个全局项目注册表；
- 区分：
  - 本机 VS Code 客户端；
  - 不同远程主机；
  - 每台主机上的不同项目路径。

建议数据模型：

```ts
Host {
  id: string
  name: string
  kind: 'local' | 'remote'
  remoteName?: string
}

Project {
  id: string
  hostId: string
  name: string
  path: string
  lastOpenedAt?: number
}

Conversation {
  id: string
  hostId: string
  projectId: string
  provider: string
  title: string
  updatedAt: number
  status: 'active' | 'archived' | 'unknown'
}
```

注意：

- VS Code 公开 API 不提供稳定的“最近打开项目列表”。
- 第一版不要依赖读取 VS Code 内部 `storage.json`。
- 第一版建议使用：
  - 当前 workspace；
  - 手工注册项目；
  - 用户选择的目录；
  - 后续再考虑内部存储探测。

#### B. 主机 / 项目切换

需要支持：

- 列出本机 + 已注册远程主机；
- 列出每台主机上的项目；
- 选择某个项目；
- 打开 / 切换项目；
- 最好通过 `vscode.openFolder(uri, forceNewWindow)`。

边界：

- UI 侧扩展不能天然读取远程文件系统；
- 远程项目内容需要远程 worker 提供；
- 本地管理面和远程 worker 需要有明确通信机制。

#### C. 聊天内容浏览

需要支持：

- 列出项目下会话；
- 查看某个会话的消息；
- 查看消息状态；
- 查看工具调用 / 进度 / 引用 / diff 等结构化内容。

关键边界：

> VS Code 当前没有稳定公开 API 允许第三方扩展读取 Copilot Chat 当前内部会话内容。  
> 因此必须分等级实现：
>
> - Level 0：只能看到由本插件自己维护的会话；
> - Level 1：通过其他扩展注册 adapter 暴露会话；
> - Level 2：针对特定 harness / Copilot 内部存储做私有适配，不稳定，风险高。

#### D. 发送消息 / 继续对话

需要支持：

- 从外部 Web / PWA 输入消息；
- 转发到 VS Code 聊天；
- 最好能看到流式返回。

现实边界：

- 稳定公开 API 不能保证“把消息塞进 Copilot Chat 并自动发送且拿到流”。
- 可行方式：
  - 自己的 adapter 处理对话；
  - 或调用 VS Code 命令把 prompt 打开到聊天框，但用户仍需手动提交；
  - 或做特定 harness 私有集成，但非长期稳定方案。

#### E. 审批处理

需要支持：

- 列出待审批事项；
- 批准 / 拒绝；
- 展示审批标题、内容、风险说明、来源工具；
- 审批状态回写到对话流。

关键边界：

> 不能绕过 VS Code 本身的 host approval。  
> 外部审批只能用于：
>
> - 本插件 / 自有 MCP tool 的审批流程；
> - 明确注册 adapter 的审批流程；
> - 由 agent plugin hook 主动暂停并等待外部决策的流程。

对于 Copilot 内置工具审批，当前没有稳定公开 API 可接管。

#### F. 模型与提供商切换

需要支持：

- 列出当前可用模型；
- 列出 provider；
- 选择模型；
- 选择 provider；
- 按项目 / 会话记住选择。

可用基础：

- `vscode.lm.selectChatModels()`；
- `vscode.lm.tools`；
- `github.copilot.chat.openModelPicker` 命令可尝试打开模型选择器。

边界：

- `selectChatModels()` 只能看到暴露给扩展 LM API 的模型；
- 不能保证等于 Copilot Chat UI 当前模型列表；
- 不能保证能编程设置 Copilot Chat 当前会话模型；
- 第一版应做到：
  - 自有 adapter 的模型切换完整可用；
  - Copilot UI 模型切换仅打开 picker，并记录“不支持编程设置”的能力状态。

---

### 4.2 P1：重要但可后置

- 文件内容浏览；
- 工作区文件树；
- 已打开 tab 列表；
- diff 查看；
- git status 查看；
- 会话搜索；
- 会话导出；
- 审批审计日志；
- 多用户 / 多设备配对；
- 模型能力标记：tool calling、image input、max tokens。

---

### 4.3 P2：可选

- 语音输入；
- 截图附件；
- 手机 push；
- QR 配对；
- 会话摘要；
- 自动化任务调度；
- 远程终端浏览；
- 多 agent 编排视图。

---

## 5. 推荐架构

建议拆成三个部分，而不是一个单体扩展。

### 5.1 `manager` 扩展：本地 UI-side

安装位置：

- 本机 VS Code 客户端负责 UI 的 extension host；
- `extensionKind: ["ui"]`。

职责：

- 状态栏入口；
- 启动 / 停止 bridge；
- 保存 token；
- 展示连接信息；
- 管理本地项目 registry；
- 提供 Web UI；
- 与远程 worker 通信；
- 对外暴露 HTTP/WebSocket。

### 5.2 `worker` 扩展：远程 workspace-side

安装位置：

- 远程主机 VS Code Server；
- `extensionKind: ["workspace"]`。

职责：

- 读取远程 workspace；
- 读取文件；
- 执行命令；
- 收集远程项目信息；
- 托管远程 adapter；
- 将远程状态同步给 manager。

### 5.3 `bridge-core` 共享协议

职责：

- TypeScript 类型；
- REST 路由定义；
- WebSocket 事件定义；
- adapter interface；
- token / permission 模型；
- 能力协商协议。

### 5.4 Web / PWA

职责：

- 主机列表；
- 项目列表；
- 会话列表；
- 聊天窗口；
- 审批面板；
- 模型 / provider 切换；
- 文件浏览；
- 状态展示。

---

## 6. Adapter 接口要求

因为稳定公开 API 不足，adapter 是核心抽象。

建议定义：

```ts
interface ChatRemoteAdapter {
  name: string;

  listProjects?(): Promise<Project[]>;
  openProject?(projectId: string): Promise<void>;

  listConversations?(projectId: string): Promise<Conversation[]>;
  getConversation?(conversationId: string): Promise<ConversationDetail | null>;

  sendPrompt?(
    conversationId: string,
    prompt: string,
    options?: any
  ): Promise<void>;

  cancelPrompt?(conversationId: string): Promise<void>;

  listApprovals?(): Promise<Approval[]>;
  resolveApproval?(
    approvalId: string,
    decision: 'approve' | 'deny'
  ): Promise<void>;

  listModels?(): Promise<ModelInfo[]>;
  setModel?(modelId: string): Promise<void>;

  listProviders?(): Promise<ProviderInfo[]>;
  setProvider?(providerId: string): Promise<void>;

  onEvent?(listener: (event: BridgeEvent) => void): DisposableLike;
}
```

第一版至少提供：

- `stubAdapter`：用于开发和验收；
- `vscodeLmAdapter`：基于 `vscode.lm`；
- `copilotCommandAdapter`：尽量调用公开命令，但明确标注受限能力。

---

## 7. 外部访问与鉴权

用户明确要求：

> 对远程访问不做要求，可以先暴露端口并提供访问方式 / 鉴权方式。公网访问用户自己内网穿透。

所以插件只做本地 bridge。

### 7.1 默认配置

```json
{
  "chatRemoteBridge.enabled": true,
  "chatRemoteBridge.host": "127.0.0.1",
  "chatRemoteBridge.port": 4317,
  "chatRemoteBridge.requireToken": true,
  "chatRemoteBridge.allowWorkspaceRead": true,
  "chatRemoteBridge.allowPrompt": true
}
```

### 7.2 鉴权

必须支持：

- token 存 `ExtensionContext.secrets`；
- 首次启动自动生成 32-byte random token；
- `Authorization: Bearer <token>`；
- 备用 header：`x-chat-bridge-token`；
- timing-safe compare；
- token 不写日志；
- Web UI 不泄露 token 给无关页面。

### 7.3 安全边界

- 默认只监听 `127.0.0.1`；
- `0.0.0.0` 允许配置但必须显示警告；
- 文件读取设置大小上限；
- 路径必须限制在 workspace root 内；
- destructive action 默认关闭；
- 所有审批操作必须有审计日志；
- CORS 默认限制，生产不要 `*`。

---

## 8. 推荐 API 草案

### 8.1 管理类

```http
GET  /health
GET  /api/status
GET  /api/capabilities
```

### 8.2 主机与项目

```http
GET  /api/hosts
GET  /api/projects
POST /api/projects
POST /api/projects/:id/open
```

### 8.3 工作区浏览

```http
GET  /api/projects/:id/tree?path=...
GET  /api/projects/:id/file?path=...
GET  /api/projects/:id/tabs
```

### 8.4 对话

```http
GET  /api/projects/:id/conversations
GET  /api/conversations/:id
GET  /api/conversations/:id/messages
POST /api/conversations/:id/prompt
POST /api/conversations/:id/cancel
```

### 8.5 审批

```http
GET  /api/approvals
POST /api/approvals/:id/approve
POST /api/approvals/:id/deny
```

### 8.6 模型 / provider

```http
GET  /api/models
GET  /api/providers
POST /api/models/active
POST /api/providers/active
```

### 8.7 WebSocket 事件

```ts
project.opened
project.changed
conversation.created
conversation.updated
conversation.message.delta
conversation.message.completed
approval.requested
approval.resolved
model.changed
provider.changed
bridge.token.rotated
```

---

## 9. 当前技术边界，必须写进实现文档

外部 agent 不能假设以下能力存在：

1. **不能假设能读取 Copilot Chat 内部当前会话。**
2. **不能假设能接管 Copilot 内置工具审批。**
3. **不能假设能编程设置 Copilot Chat 当前模型。**
4. **不能假设 Chat Participant API 是长期方案。**
5. **不能假设 UI extension 和 workspace extension 天然共享内存。**
6. **不能依赖 `code tunnel` / `code serve-web` 当前环境可用。**
7. **不能把 token、聊天内容、文件内容写进日志。**

正确策略：

- 一切未知能力都通过 capability negotiation 暴露；
- 不支持的能力明确返回 `supported: false`；
- 用 adapter 抽象差异；
- 第一版先做 stub / 自有 adapter 完整闭环；
- Copilot 内部适配作为 spike，不作为 P0 保证。

---

## 10. 开发任务拆分

### Task 0：能力验证 spike

目标：

在目标 VS Code 版本中验证哪些命令可用。

至少验证：

- `vscode.version`
- `vscode.env.remoteName`
- `vscode.workspace.workspaceFolders`
- `vscode.commands.getCommands(true)` 中所有 chat/model/agent 相关命令
- `await vscode.lm.selectChatModels()`
- `vscode.window.tabGroups.all`

特别关注命令：

- `workbench.action.chat.open`
- `github.copilot.chat.openModelPicker`
- 其他 chat / session / approval 相关命令。

输出：

- capability matrix；
- 每个能力标为：
  - stable public API；
  - public command but side effects uncertain；
  - private/unsupported；
  - requires adapter。

---

### Task 1：独立项目初始化

- 新建独立仓库；
- 添加依赖：
  - `@types/vscode`
  - `@types/node`
  - `typescript`
  - `@vscode/vsce`
  - 可选 `esbuild`；
- 创建：
  - `manager` extension；
  - `worker` extension；
  - `packages/core`；
  - `web` PWA。

---

### Task 2：Bridge server

- HTTP server；
- WebSocket server；
- token auth；
- CORS；
- health；
- static Web UI；
- 统一错误格式；
- 审计日志。

---

### Task 3：Workspace / project API

- 列 workspace folders；
- 文件树；
- 文件读取；
- 已打开 tabs；
- 当前 editor；
- 路径穿越防护；
- 文件大小限制。

---

### Task 4：Adapter framework

- adapter interface；
- adapter registry；
- stub adapter；
- 事件广播；
- capability negotiation。

---

### Task 5：Chat API

- 会话列表；
- 会话详情；
- 消息列表；
- 发送消息；
- 取消；
- 流式事件；
- Copilot command fallback。

---

### Task 6：Approval API

- approval registry；
- approve / deny；
- audit log；
- stub tool approval；
- MCP tool / extension tool 示例。

---

### Task 7：Model / provider API

- 列出 LM 模型；
- 列出 provider；
- 当前选择状态；
- adapter setModel；
- Copilot openModelPicker fallback。

---

### Task 8：Web UI

- PWA shell；
- project switcher；
- conversation list；
- chat view；
- approval panel；
- file browser；
- model/provider selector；
- connection settings。

---

### Task 9：Remote worker

- 远程主机安装说明；
- workspace-side API；
- 本地 manager ↔ 远程 worker 通信；
- hostId / projectId 绑定；
- 重连与状态同步。

---

### Task 10：打包与文档

- `.vsix` 打包；
- 安装说明；
- 权限说明；
- 安全说明；
- 内网穿透说明；
- 不支持能力清单。

---

## 11. 验收标准

第一版 PoC 至少应满足：

1. 本机 VS Code 启动后，bridge 默认监听 `127.0.0.1:4317`。
2. 未带 token 访问 `/api/*` 返回 `401`。
3. 带 token 可以访问 `/api/status`。
4. Web UI 可以显示：
   - 当前主机；
   - 当前 workspace；
   - 已注册项目。
5. 可以选择项目并查看：
   - 文件树；
   - 文件内容；
   - 已打开 tabs。
6. stub adapter 下可以：
   - 列出多个会话；
   - 切换会话；
   - 查看消息；
   - 发送消息；
   - 收到模拟流式输出；
   - 处理审批。
7. 模型列表至少能显示 `vscode.lm.selectChatModels()` 返回的模型。
8. 对 Copilot 内部聊天内容 / 审批 / 模型切换，如果无法稳定支持，必须返回明确 unsupported，而不是假装支持。
9. 默认不监听 `0.0.0.0`。
10. token 不出现在日志和 Web 页面源码中。

---

## 12. 给外部 agent 的硬约束

请外部 agent 务必遵守：

- 不要在远程当前 workspace 内直接开发主代码；
- 先建独立仓库；
- 不要把当前后端项目当成插件项目；
- 不要依赖未验证的 Copilot 私有 API；
- 不要使用无鉴权 WebSocket；
- 不要读取或输出 `.env`、token、凭据；
- 不要把 bridge 默认暴露到公网；
- 不要把不支持的能力包装成支持；
- 所有能力必须走 capability negotiation；
- 第一版优先做“稳定公开 API + stub adapter + 明确边界”，不要一上来攻 Copilot 内部存储。

---

## 13. 建议外部 agent 的第一步

建议第一步只做一个 spike，不要马上写完整产品：

> 在干净的本地 VS Code 环境里，创建一个最小扩展，打印：
>
> - `vscode.version`
> - `vscode.env.remoteName`
> - `vscode.workspace.workspaceFolders`
> - `vscode.commands.getCommands(true)` 中所有 chat/model/agent 相关命令
> - `await vscode.lm.selectChatModels()`
> - `vscode.window.tabGroups.all`
>
> 然后输出一份能力矩阵，再决定 P0 实现范围。

这个 spike 做完，才能判断：

- Copilot 会话读取到底能做到哪一层；
- 模型切换是否能编程完成；
- 审批是否有公开入口；
- 本地 manager 与远程 worker 该怎么通信。
