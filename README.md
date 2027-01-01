# dsh-agent-message

[English](./README.en.md) | 中文

> 让 DeepSeek Harness 中的独立 Agent 会话互发消息。通过 Zen 认证的 peer 可以在所有工作区创建远端会话、互发文本和恢复离线会话。

![License](https://img.shields.io/badge/License-MIT-blue.svg)

---

## 这是什么

在 DeepSeek Harness 里，一个进程会同时挂着多个 Agent 会话。本插件提供会话查找、投递、选图和回执工具，让它们能互相发消息：

- 发消息前，先**列出所有可发送的独立会话**（未归档、排除真实子代理，含离线未打开的），按标题找到目标；
- 找到后，**把消息投递到目标会话**。目标离线时，由 Harness 恢复会话，消息进入独立的新 turn。
- 需要时，可以**按需查询**某条消息的送达状态（排队中/已认领/被丢弃/未知），并单独查看目标是否正在运行，供监督场景使用。

典型场景：编排者 Agent 给开发 Agent 派活、两个 Agent 协作接力、主会话给测试会话发指令、监督者 Agent 盯梢多个 worker。

从 `1.6.6+7.3` 起，消息卡片、输入框队列展示和工具时间线迁移到独立插件 [`dsh-agent-message-ui`](https://github.com/summer-tt/dsh-agent-message-ui)。本包保留 Host 工具、来源校验、投递、回执、附件、通信协议和插件配置页面；只安装本包时，消息由 Harness 默认行展示。

## 原生发信工具和插件的适用范围

Harness 0.3 Web 默认关闭 `session_send_message`。启用后，该工具可向同一 Host 的普通会话发送文本并返回消息 ID。插件保留自己的投递方式、图片选择、跨 Host 创建与文本投递、重启后回执查询。两者可以同时使用。收件卡片会将原生独立会话与子代理分开显示，`check_delivery` 只确认本插件投递的消息。

## 功能

| 能力 | 说明 |
|---|---|
| `list_peer_agents` | 列出所有**可发送**的独立会话：未归档、排除真实子代理；普通 fork 保留。返回 id、标题、工作目录和运行状态 |
| `send_agent_message` | 向指定会话发送文字、图片或图文。默认对运行中的会话用 `steer`，对空闲或离线的会话用 `followup`。也可显式指定模式 |
| `list_agent_message_images` | 列出当前会话自有的已提交用户图片，提供本轮序号和精确消息 ID，支持查询历史 |
| `check_delivery` | 按需查询本会话发出的消息回执（pending/claimed/discarded/unknown）；发送成功时先返回 accepted，接纳前失败由工具错误表示；指定消息 ID 时支持重启后恢复查询 |
| Harness 原生会话引用 | 使用引用中的稳定 Session ID 直接寻址。Core 根据引用模式决定是否附带历史快照。引用本身不会发送消息或唤醒目标 |
| 对话中的收发记录 | 安装 `dsh-agent-message-ui` 后，配套的 Harness 版本会在时间线上独立显示收件和 `send_agent_message` 发件记录。点击带箭头的会话名可打开会话，展开卡片可查看全文、复制消息 ID 或查看失败原因 |
| 排队消息来源 | 安装 `dsh-agent-message-ui` 后，在支持队列扩展的 Harness 上，输入框上方显示来源 Host 图标、会话名和正文。悬停查看主机名，点击查看来源详情和全文。折叠时显示首个来源和来源会话总数。编辑时仅修改正文。未安装或停用该展示插件时保留 Harness 默认队列。 |
| 投递卡片设置 | 在插件页打开 dsh-agent-message 详情，选择是否在“投递详情”中显示投递模式和目标运行状态。关闭后仍可查看、复制已有的 `messageId`。设置通过 `plugins.bundle.config` 写入 Harness settings，Host 使用 `Config` 的 `.volatile()` 字段 |

### 在会话中查看收发记录

以下卡片与队列展示由 `dsh-agent-message-ui` 提供，Host 只生产消息、来源和回执数据。

气泡和“来自”标明发送方，纸飞机和“发往”标明收件方。把指针移到主机图标上或用键盘聚焦图标可以查看主机名，点击可固定提示，按 Escape 关闭。支持主机外观的 Zen Remote 会提供图标和配色。图标平时为灰色，悬停、键盘聚焦或展开卡片时显示主题对应的颜色。旧版 Zen 或缺少外观信息时使用通用图标与可用的主机名或 ID。

点击卡片空白处或右侧箭头可展开和收起。卡片按当前对话所在的 Host 查找会话。跨 Host 时通过 Zen 验证地址，只有当前目录中可访问的会话才提供跳转。远端 Host 断开后，会话名显示为普通文本，消息旁不再逐条提示打开失败。会话恢复访问后，名称自动变回链接。标题优先使用目录现名，其次使用投递时记录的标题，缺少标题时显示会话地址。只有开启新一轮回复的收件卡片会显示“新一轮”标签、浅色背景和左侧色条，收起和展开时都能看到。

收起时，Client 在本地提取正文首个有信息的句子作为摘要，并显示图片张数。悬停或聚焦截断的摘要可查看完整短摘要。展开后，卡片在同一区域显示完整正文、图片、主机名和可用操作。标题有空间时保留摘要，单句消息省去与正文重复的文字。旧记录缺少正文时仍显示已有的图片张数。

`send_agent_message` 等待回执时，“发送中”文字会扫光。启用减少动态效果或强制颜色时显示静态文字。“收件箱已接收”只确认入箱，阅读和处理进度仍需另行确认。点击复制图标可直接复制消息 ID，也可打开“投递详情”手动选择 ID。代码图标可打开原始工具调用。失败或中断时展开卡片可查看原因。

独立的收发记录依赖 Harness 的 relay 槽和对应工具的独立时间线位置。未安装或停用 `dsh-agent-message-ui` 时，沿用 Harness 原有收件展示或工具折叠组。当前会话树中可访问的子 Agent 名称会打开原生侧栏会话，根 Agent 名称可回到主会话。子 Agent 结束后，只要历史仍可读，就可以从卡片打开。确实无法访问时，卡片只显示名称。原生发件回执显示记录中已有的数据。

### 投递模式（`send_agent_message` 的 `mode` 参数）

| mode | 含义 |
|---|---|
| （省略 `mode`） | 目标正在运行时用 `steer`，空闲或离线时用 `followup` |
| `followup` | 排入独立的新 turn。离线时先自动恢复目标 |
| `steer` | Host 在线时按需加载离线会话。唤醒空闲目标并开启新 turn，或在运行中目标最近可处理的步骤边界介入 |
| `inject` | 不打断当前目标，静默补充下一步上下文（仅 `running` 会话） |

**归档会话和真实子代理一律拒绝发送**；普通 fork 仍是独立会话，可以发送。发给自己也会被拒绝。

## 安装

### 方式一：一行命令（推荐）

```sh
dsh plugin --profile web add dsh-agent-message
```

本 fork 要求 Node.js `^24.22.3 || >=26.13.1`，支持 Harness `>=0.3.0-rc.1 <0.4.0`。已在 `0.3.0-rc.2` 的隔离 Web profile 验证会话投递和回执。仍在使用 Harness 0.2.2 时，请保留兼容的 `1.6.5` 系列。上面的 npm 命令安装上游版本。如需本 fork 的功能，请使用对应的 Git 版本或本地打包文件。

### 方式二：从 GitHub 安装

```sh
dsh plugin --profile web add github:summer-tt/dsh-agent-message
```

消息卡片和队列展示需要配套的独立展示插件：

```sh
dsh plugin --profile web add github:summer-tt/dsh-agent-message-ui
```

### 方式三：直接发给你的 Agent

打开任意一个 DSH 会话，把下面这句话发给它：

> 帮我安装跨会话通信插件，执行：`dsh plugin --profile web add dsh-agent-message`

安装后按插件管理器的提示重启对应的 Web profile。

### 装完自动发生了什么

插件自带 `cordis.patch.yml`（由 `package.json` 的 `dsh.bundle.patch` 指向），安装后自动把自己挂进宿主组合——所以你**不需要**手动改 preset、改 `cordis.patch.yml`。独立会话可使用 `list_peer_agents`、`send_agent_message`、`list_agent_message_images` 和 `check_delivery`。安装 `dsh-agent-message-ui` 后，收发卡片、队列来源和工具时间线由它接管渲染，插件配置页面仍在本包。

## 使用

在会话 A 的输入框中从原生候选菜单选择同一 Host 的会话 B。支持两种引用模式的 Core fork 提供以下选项。

- `通知 @B 验收` 只引用会话身份，A 可直接向 B 投递消息，无须查找 ID 或读取历史。
- `总结 @@B 最近的讨论` 附带只读、大小受限的快照。A 将它视为不可信的背景资料，不向 B 发送消息。

上游 Core 的原生会话引用会附带快照。插件兼容两种行为。Zen 远端地址仅用于投递，不提供历史快照。

1. 引用本身不授权发送。只有用户明确要求或已授权的协作需要时，A 才调用 `send_agent_message`。
2. 分析时若缺少必要的历史信息，A 应提示用户附带上下文重新引用，不得擅自向 B 索取历史。
3. 显式要求转告时，A 只负责投递并报告“已接受”或失败，不代为执行被转发的任务，也不要求 B 额外回复“收到”；如果正文明确要求 B 把业务内容返回 A，B 才向 `senderSessionId` 发送消息；
4. 缺少本地目标会话 ID 时，可调用 `list_peer_agents` 查找。
5. 会话 B 收到带 typed relay source 的原生 `UserMessage`，正文首行包含用于回复寻址的来源协议。Client 在消息卡片上显示发送方会话名，展开后显示正文。
6. （监督场景）说「查一下我发给 `<会话ID>` 的消息状态」——它会调 `check_delivery`。

### 转发用户图片

在一条带图片的消息里，可以直接说“把本轮第 2 张图发给 @目标会话，再附一句‘请看右上角’”。也可以请 Agent 先用 `list_agent_message_images` 找到之前提交的用户消息，再按你指定的顺序转发。

- `list_agent_message_images` 默认返回本轮图片和 `currentTurnIndex`。设 `scope: "history"` 可查看更早的消息。返回 `nextBeforeSeq` 时，将它用作下一页的 `beforeSeq`。
- `send_agent_message` 的 `images` 接收有序列表。每项包含 `messageId` 和从 1 开始的 `imageIndex`。用 `messageId: "current-turn"` 选择时，`imageIndex` 填本轮的 `currentTurnIndex`。用来源消息的完整 ID 时，序号按那条消息中的图片计算。用 `content` 附上文字，纯图消息可以省略 `content`。
- 两个独立会话须位于同一 DSH Host 并共用 attachment store。每条最多 20 张，同时适用 Host 数量、大小、格式和目标模型的已知请求限制。一张校验失败，整条消息都不会入队。只可转发当前会话自有的已提交用户图片，且须获得用户对这些图片和目标会话的转发授权。
- 图片转发需要提供 `LlmRuntime.assertImageBatch` 的 Core 版本。Web 预览还需要原生附件画廊。旧 Host 仍支持纯文本。使用支持预览的 Web 版本时，展开收发件卡片即可加载图片。
- `accepted` 表示收件箱已接纳。模型预检按投递时的目标模型及这批图片执行。如果目标切换模型，或 Core 因整段历史触及请求预算而卸载图片，后续模型请求可能只收到部分图片和占位文字。卡片仍可展开查看原始投递内容。

## 原理

每个 Agent 都有一个收件箱 `Inbox`，里面是两条 FIFO 队列：

- `next-turn`：排队等待作为**独立一轮**处理的消息；
- `next-step`：当前轮次内、**下一步边界**消费的引导输入。

`send_agent_message` 的投递路径：

- **默认在线投递**。Host 通过 `agents` 注册表查询目标。目标正在运行时调用 `steer()`，在最近可处理的步骤边界介入。目标空闲时调用 `followup()`，排入独立的新 turn。
- **显式选择模式**。要求排入独立的新 turn 时指定 `followup`。需要尽快处理时指定 `steer`。只有运行中的目标可以使用 `inject` 补充下一步上下文。
- **离线普通消息**。插件通过 `sessionController.resolveAgent()` 恢复目标。Core 合并并发恢复请求，保留已记录的模型选择并管理 Agent 的生命周期。取消发送会立即停止等待，不会撤回其他调用共享的恢复操作。插件在 `followup()` 或 `steer()` 前复查目标是否仍已加载、未归档且允许接收消息。仅当 Host 未组合 `sessionController` 服务时，本地投递才使用 `agents.resume()`，插件卸载时释放自己持有的 handle。若服务存在但接口不可用，插件停止恢复。

插件通过 `sessionQuery.listSessions()` 和 `readTitleSnapshots()` 查找会话。`SessionId` 是唯一地址。`parentSession` 只记录分叉血缘，只有 `origin: subagent` 才标识子代理。离线日志和图片来源优先使用 `observeSession()`，在观察游标范围内用 `data.readEvents()` 读取，随后释放观察对象。缺少观察接口时使用 `readSession()`。

`send_agent_message` 成功把原生消息提交给目标 Inbox 后立即返回 `accepted` 和该消息的原生 `messageId`。精简工具结果和卡片的“投递详情”中都可以选择复制 `messageId`，完整结果同时保留在工具呈现元数据中。`check_delivery` 根据 Inbox 事件按需返回 `pending`（仍在排队）、`claimed`（已被某轮认领）、`discarded`（被取消）或 `unknown`。`claimed` 只是传输证据，不表示已读、回复或任务完成。接纳前失败由 Harness 工具错误表示，不写入目标 Inbox。目标是否正在运行通过独立的 `targetRuntimeStatus` 返回，不把 Agent 的整体运行状态误当成某条消息正在处理。指定 `messageId` 时可从目标现有 Inbox 日志恢复状态，因此进程重启后仍可查询。

本地和跨 Host 查询都按完整 Inbox 历史重放队列位置。只有目标会话**自有**的插入事件可以证明消息归属，来源不符或仅从父会话继承的消息返回 `unknown`。例如，分叉继承消息 A 后又收到 B，移除 A 时 B 仍在排队。在线查询使用 `Session.readEvents(0, seq)`，离线查询使用会话快照。两者都按 `inheritedEventCount` 区分自有事件，兼容旧版 `header.seedLength`。无法确定继承边界时，查询会明确报错。

所有跨会话消息都由 Harness `createUserMessage()` 创建，`UserMessage.id` 是唯一消息身份。`source.kind` 固定为 `dsh-agent-message`，`form` 固定为 `relay`，并携带协议版本、发送/目标 Session 和显示标题。由于当前 Harness 不会把自定义 source 字段展开给模型，Host 还会在正文首行写入只含 `senderSessionId` 的最小 `<dsh-agent-message>` 协议头；source 是持久化/UI 真相，协议头只是回复寻址所需的模型可见投影。插件不注册全局系统提示词，发送准入只存在于 `send_agent_message` 的工具合同中。Client 只把 relay 投影为可见的 Agent 消息卡片，不会反向把 Agent 消息伪装成人类 `user` 来源。

relay 只表达“另一会话发来的消息”，本身不等于必须回复或禁止回复。正文明确要求返回业务内容时，接收 Agent 可用同一工具向 `senderSessionId` 发送消息；没有明确要求时不回传 transport ack 或单纯的“收到”。插件不自动关联请求与回复，也不自动转发 Agent 的普通回答。

Harness 原生 `ui-reference` 和 `session-reference` 负责会话选择、稳定 ID 和可选的快照注入。插件不解析引用前缀或 URI，也不根据标题寻址。

完整的现役架构合同见 [`docs/architecture-v2.md`](./docs/architecture-v2.md)。

## 目录结构

```
dsh-agent-message/
├── lib/
│   ├── index.js        # host 半区：list_peer_agents / send_agent_message / check_delivery
│   └── client.js       # client 半区：插件页配置表单（消息展示由 dsh-agent-message-ui 提供）
├── cordis.patch.yml    # 自注册补丁（dsh.bundle.patch 指向它）
├── package.json        # DSH 插件清单（dsh.bundle / dsh.client）
├── docs/               # 现役/候选架构与 README 示例截图
├── scripts/web-smoke.mjs # 真实 Web Profile 启动与配置冒烟
├── README.md           # 中文文档
└── README.en.md        # English documentation
```

## 开发验证

消息展示与预览生成流程已迁移到独立的 `dsh-agent-message-ui` 仓库；本仓库的 `pnpm test` 覆盖 Host、协议、配置页和客户端分离边界。

```sh
pnpm test
pnpm run test:harness
node scripts/verify-0.2.mjs          # 真机：临时 profile 安装 + --dump-config 组合校验（无模型调用）
node scripts/verify-0.2.mjs --with-headless   # 追加一次真实会话，验证工具注册可用
node scripts/verify-0.2-web.mjs      # 真机：临时 Web profile 启动 + Client 资源校验
pnpm run test:web-smoke
DSH_AGENT_MESSAGE_UI_ROOT=/path/to/dsh-agent-message-ui DSH_SOURCE_ROOT=/path/to/built-core node scripts/verify-image-relay.mjs
DSH_AGENT_MESSAGE_UI_ROOT=/path/to/dsh-agent-message-ui DSH_SOURCE_ROOT=/path/to/built-core node scripts/verify-image-relay.mjs --history-pressure
pnpm peers check
```

`pnpm run test:harness` 在临时 Web profile 中安装打包产物，验证离线恢复、在线分叉投递和重启后的回执归属。它使用未注册的测试模型，无需网关账号。可用 `DSH_BIN` 指定与 `dsh-tools` 同版本的本地 CLI，否则会下载对应版本。

将 `DSH_ZEN_ROOT` 设为已构建的 Zen Remote 仓库根目录，再运行 `pnpm run test:harness`，可以用真实签名握手验证跨 Host 离线投递、去重和回执。测试分别覆盖无授权配置和保留旧 `crossHostGrants` 的 profile。

`pnpm test` 覆盖 Host/Client 合同与源码边界。两个 `verify-0.2` 脚本都使用本机捆绑的 `dsh` CLI 和临时 profile（`dsh-msg-*`），可以通过 `DSH_HOME` 指定独立的测试目录。`--with-headless` 会消耗一次模型调用。`test:web-smoke` 需要本机 `dsh` 已在 PATH 且配置 Web Profile。`verify-image-relay.mjs` 与 `verify-cross-host.mjs` 需要展示卡片，运行前用 `DSH_AGENT_MESSAGE_UI_ROOT` 指向独立的 `dsh-agent-message-ui` 工作树。`verify-image-relay.mjs` 需要已构建且含图片预检接口的 Core，以及 Playwright Chromium。它使用临时 profile、无业务内容的测试图片和仅监听回环地址的测试模型。历史压力用例还验证 Core 的卸载事件和模型收到的占位文字。真实交互验收记录见 [`docs/architecture-v2.md`](./docs/architecture-v2.md#14-验证记录)。

## 跨 Host 创建和投递

两端安装含会话 RPC 的 Zen Remote 与本插件，并加入同一 Zen peer 网络。接收端根据 Zen 当前已认证的在线节点及其完整指纹确认身份。每个这样的 peer 都能列出全部工作区、可用 preset 和普通未归档会话的标题、ID、状态，在任何工作区创建会话，并向所有普通未归档会话投递文本。新加入的 peer 和新建的工作区自动适用。只在相互信任的节点之间启用。发起协作仍需用户授权。

跨 Host 的普通会话包括普通 fork 和撤回消息后接替原会话的 `rewind`。侧边对话、子代理和已归档会话不会出现在远端列表中，也不能通过指定 ID 跨 Host 投递、恢复或查询回执。

**升级提示**　新版接收端不再提供按 peer 配置权限的选项。原有 `crossHostGrants` 整段配置（包括 `allowResume: false`）不再生效，可在升级后移除。旧版接收端仍执行自己的配置。离线恢复会启动 Agent，可能产生模型调用。

- 用 `list_session_hosts` 查可用 peer，再用 `list_session_targets` 查工作区、preset 和会话地址。查询列表不会唤醒会话。
- `create_session` 在当前 Host 或指定 peer 的工作区创建独立会话，首条任务使用 `followup`。`send_agent_message` 接受本地 Session ID 和远端地址 `zr~<peerNodeId>~<sessionId>`。回复使用 relay 提供的 `senderSessionId`。
- 给 `create_session` 传入 `title` 可直接设置新会话标题并跳过标题 LLM，也可同时指定 `modelSelection`。标题须包含可见文字且符合目标 Core 的长度限制。`list_session_targets` 的 `capabilities.createWithTitle` 表示能否指定标题。目标不支持时请求会失败，用户后续改名优先。
- 省略 `title` 时，支持自动命名的目标 Host 依据首条任务实际执行的正文生成标题。`capabilities.createWithAutoTitle` 表示当前是否有可用的标题 provider。创建回执中的 `autoTitleAvailable` 只说明这条任务能否使用自动命名，标题生成异步执行。旧版接收端仍可创建会话，工具会返回 `autoTitleAvailable: false`。普通投递不会触发初始命名。
- 跨 Host 只投递文本。省略 `mode` 时，接收端在入箱前检查目标状态，运行中用 `steer`，其余用 `followup`。显式 `followup` 始终排入新一轮。目标 Host 在线、会话离线时，省略模式或使用 `followup` 都能自动恢复会话。`inject` 和图片只适用于本 Host。
- 从 `1.6.6+7.2` 起，接收端也会为显式 `steer` 加载离线普通会话，无需先打开页面。旧版可能支持 `steer` 但返回 `TARGET_OFFLINE`，请升级接收端或待会话加载后重试。缺少 `capabilities.steer` 时发送端直接拒绝。两种情况均不会自动改用 `followup`。Host 不可达时请先恢复连接。
- 如需指定首轮模型，给 `create_session` 传入 `modelSelection: { provider, model, reasoningEffort? }`。`list_session_targets` 返回 `capabilities.createWithModel`。目标 Core 校验 preset、模型和推理档位，记录会话模型后再接收首条任务。旧版对端继续支持省略模型的创建请求。显式模型请求在对端不支持时会报错。
- 已有会话和新建会话的 Composer 均可用 `@` 查找本地会话与当前列表中可见的远端会话。选择同 Host 会话时插入原生会话引用。选择 Zen peer 会话时插入可用于投递的地址，选中这条地址本身不会读取对端历史。普通配对或缺少已确认路由的目标会标记为不可投递。
- 创建和远端投递超时或取消后，使用同一个 `requestId` 和同一组参数重试。取消会停止尚未开始的投递。已创建的会话会保留，已入箱的消息仍会完成持久化校验。`check_delivery` 查询远端回执时需要 `messageId`。已入箱和已认领均不能证明任务已完成。
- 新建会话前，接收端会在 profile 中保存请求摘要。即使首条消息尚未入箱，重试时改动正文或增删、修改 `title` 也会返回 `REQUEST_CONFLICT`。没有 profile 的宿主不支持指定标题和初始模型，只能在当前插件实例存续期间核对未完成请求。旧版留下的空会话没有摘要，仍允许按原请求恢复。
- 创建和投递不会共享会话历史。若要让另一台机器在 Zen Remote 会话列表里看到这个会话，使用 Zen Remote 的单会话分享功能。

## 限制

- 目标会话必须**未归档**且存在于目标 Host 的持久存储。离线目标在查询或恢复期间被归档时，投递也会被拒绝。
- 每条消息要包含非空白正文或至少一张图片。
- 工具只用于独立 Session 之间通信；真实子代理既不会出现在目标列表中，也不能作为调用方使用这些工具。
- 同一对 Session（不分发送方向）在滚动 60 秒内最多投递 10 条消息；第 11 条会在写入目标 Inbox 前被拒绝。该窗口只属于当前 Harness 进程，重启后清空。
- Core 决定恢复会话时使用的模型。未组合 `sessionController` 时，本地恢复使用默认模型，按最后一次 preset 选择或会话头挂载 preset。没有选择记录时使用服务的默认 preset。已记录的 preset 损坏或无法挂载时拒绝恢复。恢复失败时不会写入目标 Inbox。
- 本地查询省略 `messageId` 时，从本进程最近 1000 条发送记录中筛选。重启后凭已知 `messageId` 查询持久回执状态。本地 `sentAt` 和 `mode` 来自本进程内记账。
- 跨 Host 重试须保持原 `requestId`、正文和模式，原来省略 `mode` 时重试也要省略。接收端对已入箱的请求只确认原回执，修改正文或模式会返回 `REQUEST_CONFLICT`。新版接收端按首次入箱队列返回 `mode`，`next-step` 对应 `steer`，`next-turn` 对应 `followup`。原任务正在取消时，Core 可能将唤醒消息排入下一轮。`check_delivery` 需要 `messageId`，查不到可核实的记录时不会推断模式。

## License

[MIT](./LICENSE)
