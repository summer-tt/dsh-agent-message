# dsh-agent-message 架构设计 v2

> 状态：现役架构与实现合同
>
> 初稿：2026-08-14
>
> 本次修订：2026-12-16（Harness `0.3.0-rc.2` 适配）
>
> 范围：独立 Session 之间的引用、消息投递与传输诊断，含经 Zen 认证的跨 Host 文本投递。

## 1. 设计结论

本插件让一个 Harness Session 向已有或新建的独立 Session 投递消息。

围绕这件事，固定以下边界：

1. Harness 拥有 Session、Agent runtime、Inbox、持久日志、运行状态和可见性；
2. Plugin Host 只拥有目标校验、消息构造、投递选择和必要的传输诊断；
3. Harness 负责会话选择和可选的只读快照。本包 Host 只生产消息、来源投影与回执；本包 Client 只保留插件配置页，relay 显示、发送方跳转与队列展示由独立的 `dsh-agent-message-ui` 插件通过公开 Slot 提供。
4. 引用可以只提供身份，也可以附带快照。两者都不会自动发送消息或唤醒目标。
5. 消息使用 Harness 原生 `UserMessage` 和原生 `MessageId`，不建立第二套消息系统；
6. 本地投递省略模式时，运行中的目标用 `steer`，空闲或离线的目标用 `followup`。
7. 一次通信不得归档、卸载、隐藏或以其他方式改变目标 Session 的产品属性；
8. 回执只证明传输事实，不证明目标任务已完成；
9. 经 Zen 认证的在线 peer 可在全部工作区创建会话，并向全部普通未归档会话投递文本。`inject` 和图片仅支持本地投递。

这份架构优先服从 Harness 的公开对象和生命周期。无法通过公开 seam 稳定实现的能力，不进入当前核心合同。

## 2. 产品边界

### 2.1 当前提供

- 枚举可通信的 Session；
- 通过 Harness 原生 Session Reference 用稳定 `SessionId` 引用目标；
- 在用户明确要求发送，或 Agent 已获得持续编排授权时调用消息工具；
- 使用 `followup`、`steer` 或 `inject` 投递一条原生消息；
- 在消息中保留发送方 Session，使接收方能按需回复；
- 提供可选的传输状态查询；
- 通过独立的 `dsh-agent-message-ui` 插件显示 relay 消息来源和发送方跳转入口；本包 Client 保留插件配置页。

### 2.2 当前不提供

- 不拥有或复制 Session、Agent、Inbox；
- 不因看到 `@B` 就自动向 B 发消息；
- 插件不读取 B 的对话历史来补全引用。
- 不把普通 fork 误判为子代理；
- 不根据 Agent 的 `idle/running` 猜测某项业务是否完成；
- 不要求 B 返回“收到”等传输确认；
- 不自动把 B 的普通回答转发回 A；
- 不建立请求/回复状态机或自动关联；
- 不实现广播、共享任务表或独立 mailbox。

Harness 原生 Session Reference 决定是否读取快照并标注不可信内容。插件不额外提供会话历史读取工具，也不把引用转换成隐式发送。

## 3. 稳定对象与 Owner

### 3.1 对象定义

| 对象 | 定义 | 稳定性 |
|---|---|---|
| Logical Session | 由 `SessionId`、header 和持久日志表示的会话记录 | 配置 persistence 时跨重启稳定 |
| Session ID | `session-...` 形式的唯一地址 | 稳定，是唯一寻址真相源 |
| Session title | 面向用户的显示名称 | 可变，只用于展示 |
| Agent runtime | 当前进程中执行某个 Session 的 Agent | 临时，可处于 running/idle/offline |
| Session Reference | Harness 原生结构化会话引用 | 以完整 `SessionId` 标识，可附带有界只读快照 |
| Relay message | 带插件来源的 Harness 原生 `UserMessage` | 由原生 `MessageId` 唯一标识 |
| Delivery receipt | 对 Inbox 接纳状态的可选诊断 | 只代表传输，不代表业务结果 |

`parentSession` 只表示分叉血缘。普通 fork 即使存在父会话，仍是独立 Session。只有 Harness 明确标记 `origin === "subagent"` 时，才按子代理过滤。

### 3.2 Owner 矩阵

| 对象或决策 | Owner | 插件权限 |
|---|---|---|
| Session ID、header、event log | Harness | 查询，不维护平行真相源 |
| Session 是否归档、是否出现在侧边栏 | Harness / 用户 | 不修改 |
| Agent runtime 和运行状态 | Harness | 观察，通过公开 Agent API 投递 |
| Inbox 和消息认领 | Harness Agent | 提交消息，读取可证明的传输事实 |
| Session Reference | Harness | 绑定 Session ID，按引用模式处理快照及显示 |
| 是否发送、选择何种模式 | 用户意图或已授权编排职责 | Agent 解释意图，Host 校验模式 |
| Relay source 和消息正文 | Plugin Host | 从真实调用上下文构造 |
| 业务回答内容 | 接收方 Agent | 按收到的正文执行；插件不代答 |

## 4. 分层架构

```mermaid
flowchart LR
  U["用户"] --> C["Harness Client<br/>原生引用、relay 显示与导航"]
  C --> A["当前 Agent A<br/>理解完整请求"]
  A --> P["Plugin Host<br/>校验、构造、投递"]
  P --> H["Harness<br/>Session、Agent、Inbox、日志"]
  H --> B["目标 Agent B<br/>执行消息正文"]
```

### 4.1 Client

Harness 负责会话选择、稳定 ID 和可选的快照。客户端渲染分为两部分：

- `dsh-agent-message-ui`：将 relay 投影为可见 Agent 消息卡片，渲染输入框队列预览、摘要与编辑，以及 `send_agent_message`、`send_message` 的独立时间线卡片；从 typed relay source 解析完整发送方 `SessionId`，点击或键盘操作消息来源时调用 Harness 导航。它只消费现有消息与公开服务，不保存消息或回执，不注册工具或配置页。
- 本包 Client：只保留 `plugins.bundle.config` 插件配置页（`showTechnicalDetails`），不注册展示 Slot，不扫描或改写页面 DOM。

展示插件不注册 `@` source，不决定发送，不选择投递模式，不制造传输状态，也不改变消息协议；未安装或停用时，消息与队列回退为 Harness 默认展示。

### 4.2 当前 Agent A

A 根据用户完整句子判断动作：

- “分析 B 的最近讨论”是读取意图，不是发送；
- “告诉 B 完成后提交 draft PR”是发送意图；
- “立即纠正 B 当前的错误”是发送并选择 `steer`；
- “不打断 B，补充这份背景”是发送并选择 `inject`。

引用交互由 Harness 原生 Client 完成；relay 发送方导航由 Plugin Client 完成，均不通过消息工具实现。

工具描述只需告诉模型：当当前请求，或用户已经授予的编排职责，明确要求向其他 Agent 或 Session 传递信息时调用。无需加入全局、持续干扰每轮推理的复杂判断提示词。

### 4.3 Plugin Host

Host 负责：

1. 从工具执行上下文派生真实 `senderSessionId`；
2. 校验调用方是独立 Session，且目标存在、未归档、不是自身且不是子代理；
3. 校验所选投递模式当前可用；
4. 使用 Harness `createUserMessage()` 创建原生消息；
5. 通过公开 Agent API 投递；
6. 返回 `accepted` 和原生 `messageId`；
7. 可选地查询精确消息的传输状态。

模型不能传入或伪造 sender、MessageId、目标运行状态和回执状态。

为防止两个 Agent 因误判形成持续互发，同一对 Session（不分方向）采用进程内滚动窗口：60 秒最多成功或正在进行 10 次投递。第 11 次在写入目标 Inbox 前拒绝；投递失败会释放预留额度，Harness 进程重启后窗口清空。该保险丝不建立请求/回复状态机，也不解释消息正文。

### 4.4 Harness

Harness 是以下事实的唯一 Owner：

- Session 的持久记录、归档与可见性；
- Agent runtime 的创建、运行和空闲；
- Inbox 的 next-turn / next-step 队列；
- 原生消息身份和持久日志；
- `followup`、`steer`、`inject`、`resume` 的实际调度。

插件不得直接追加核心 Inbox 事件，不得调用私有 wake 方法，也不得维护第二份 pending mailbox。

回执只归属于发出消息的调用会话。批量查询按发送方和目标筛选内存记账。本地和跨 Host 查询都重放完整的 `next-turn` 和 `next-step` 队列，保留继承消息占据的位置。以消息首次插入的位置判断归属。Core 重排队列时会把整段消息重新插入，继承消息仍归属于父会话。只有目标会话自有的首次插入事件可以证明归属，还须核对 relay 来源。在线读取 `Session.readEvents(0, seq)`，离线读取逻辑会话快照，跨 Host 回执使用持久日志。以 `inheritedEventCount` 区分自有事件，旧合同兼容 `header.seedLength`。继承边界无法判定时明确报错。

## 5. Harness 原生 `@` Session Reference 语义

同 Host 引用提供稳定的 `SessionId`，可直接用于投递。上游 Core 的原生引用附带有界、只读且标记为不可信的快照。支持双模式的 Core fork 用 `@B` 仅引用身份，用 `@@B` 附带快照。Zen peer 地址只用于投递。引用本身不授权发送，也不唤醒或修改目标会话。

插件不注册自己的 `@` source，不解析标题寻址，也不实现第二套读取或引用 UI。

| 示例 | 语义 | 是否发送消息 |
|---|---|---|
| `总结 @@B 最近的讨论` | 使用 Harness 已提供的快照分析 | 否 |
| `总结 @B 最近的讨论` | 如有快照则使用。缺少必要历史时提示用户附带上下文重新引用，禁止擅自向 B 索取历史 | 否 |
| `@B 告诉他最后提交 PR draft 就停止` | 定向发送新任务 | 是，省略 `mode` 时按目标运行状态选择 |
| `@B 立即纠正当前错误` | 介入运行中的任务 | 是，steer |
| `@B 把这份资料补充给他，不要打断` | 补充运行中上下文 | 是，inject |

Host 不扫描 Agent 生成的正文中的 `@...` 自动路由。只有一次显式工具调用才能产生消息，而且该调用必须来自当前用户的明确发送要求，或用户已经授予的持续编排职责。这样从结构上避免 A、B 因自然语言引用相互触发。

## 6. 消息合同

### 6.1 原生消息

Relay 使用 Harness 原生 `UserMessage`：

```json
{
  "id": "Harness MessageId",
  "role": "user",
  "source": {
    "kind": "dsh-agent-message",
    "form": "relay",
    "protocolVersion": 1,
    "senderSessionId": "session-a",
    "targetSessionId": "session-b",
    "senderTitle": "发送方标题快照"
  }
}
```

约束：

- `role: user` 是 Harness 当前使消息进入模型上下文的原生消息形态，不表示来源是真人；
- 真实来源由 typed source 的 `kind`、`form` 和 `senderSessionId` 表达；
- `senderTitle` 只是显示快照，身份仍是完整 `senderSessionId`；
- `targetSessionId` 供 Host/UI 校验和投影，不授权目标执行高风险动作；
- 一条 relay 只有一个 Harness 原生 `MessageId`，不再生成 envelope ID。
- `<dsh-agent-message>` 是 Host 保留协议标签，Agent 提交的消息正文不得嵌套该标签。

### 6.2 模型可见来源

当前 Harness 不会自动把自定义 typed source 完整展开给模型。因此 Host 在正文首行生成一个最小来源投影，使 B 能知道回复地址。

最小必要信息只有：

```text
<dsh-agent-message>{"senderSessionId":"session-a"}</dsh-agent-message>
```

不把 `messageId`、`targetSessionId`、自动回复标记或业务状态机等信息塞进模型上下文。typed source 仍是 Host/UI 的权威事实；正文首行只是当前 Harness 能力下的兼容投影。

## 7. 三种投递模式

三种模式都表示“给 B 一条信息”，差别只在调度方式。

| 模式 | 用户语义 | 目标状态 | Harness 行为 |
|---|---|---|---|
| `followup` | 排队的新任务 | running / idle / offline | running 时等待当前任务结束后形成独立 turn；idle 时立即开始；offline 时先 `resume` 再投递 |
| `steer` | 尽快处理消息 | running / idle / offline | 离线时先恢复。运行中在最近可处理的步骤边界领取，空闲时唤醒目标并在新 turn 的第一步领取 |
| `inject` | 不改变当前目标，只补充背景 | **仅 running** | 插入 next-step，不额外 wake，在下一步骤读取 |

规则：

1. 省略 `mode` 时，由 Host 在投递时读取目标运行状态。运行中的目标用 `steer`，空闲或离线的目标用 `followup`。
2. Agent 根据用户意图指定模式。例如要求排入独立 turn 时指定 `followup`，只补充上下文时指定 `inject`。
3. Host 校验目标是否支持显式指定的模式。空闲和离线会话支持 `steer` 和 `followup`。Client 展示的状态只作参考。
4. `steer` 在 Harness 可处理的最近步骤边界介入。`inject` 将上下文排入下一步骤，且不会唤醒目标。

跨 Host 使用 Zen 的 `list` 和 `send`。显式 `steer` 先检查 `capabilities.steer`，再将正文放入 `steerContent` 并省略 `content`，确保即使接收端在两次调用之间退回旧版，也会因缺少正文而拒绝请求。新发送端把省略的工具参数编码为 `mode: "auto"`。旧发送端没有模式字段，接收端保留其 `followup` 语义。

接收端将 Zen RPC 提供的节点 ID 和完整指纹与当前在线 peer 核对。所有通过认证的 peer 都能发现工作区、可用 preset 和普通未归档会话，无需逐个配置。Core 负责校验创建请求中的 preset 和模型。查询回执仍须匹配原发送节点指纹和发送会话。会话历史分享沿用 Zen 自己的规则。

跨 Host 的列表、投递、恢复和回执查询统一按会话头判断目标类型。只允许 `origin` 缺省或为 `rewind` 的未归档会话，普通 fork 的 `parentSession` 不影响投递。

接收端在目标会话的串行队列中复核 peer 身份和 Agent 实例。新消息省略模式或指定 `followup`、`steer` 时均可自动恢复离线会话。旧接收端返回 `TARGET_OFFLINE` 时保持原模式并提示升级。请求摘要区分自动选择和两种显式模式，`followup` 兼容原摘要。消息 ID 的计算方式保持不变。重试以首次入箱记录确定实际模式，即使目标已离线也可核对持久回执。Core 在取消中的 turn 不再接收新输入时可能将唤醒消息排入 `next-turn`，此时回执显示 `followup`。

## 8. Cold Session 与生命周期

### 8.1 正确流程

```mermaid
stateDiagram-v2
  [*] --> Offline: 只有持久 Logical Session
  Offline --> Running: resume + followup
  Running --> Idle: turn 完成
  Idle --> Running: 后续 followup
  Idle --> [*]: Harness 或插件生命周期结束
```

当目标未加载时：

1. 确认目标未归档且投递方式为 `followup`。
2. 调用 `sessionController.resolveAgent(sessionId)`，由 Core 合并并发恢复请求并保留目标的模型选择。调用方取消时立即停止等待，共享恢复可以继续。
3. 复查调用仍然有效、`agents.get(sessionId)` 仍指向同一 Agent、目标未归档且允许接收消息。
4. 调用 `agent.followup(message)`。
5. 目标完成后保持 Harness 中正常的 idle loaded 状态；
6. 后续消息优先通过 `agents.get(sessionId)` 复用它。

### 8.2 生命周期约束

- Core 管理 `resolveAgent()` 返回的 Agent。插件卸载时不得释放这些 Agent。
- 仅当 Host 未组合 `sessionController` 服务时，本地投递才使用 `agents.resume()`。服务存在但缺少 `resolveAgent()` 或拒绝恢复时，直接终止投递。插件只合并正在执行的恢复请求。恢复后从 `agents` 查询在线目标，空闲时保持加载。
- Core 将 `agents.resume()` 创建的 Agent 生命周期绑定到调用方的 Cordis fiber。首次本地恢复时，插件创建独立子 fiber，使用它的上下文恢复 Agent。Cordis 并行清理同级 effect，因此插件用同一个 generator effect 按逆序执行清理，先停止接纳并等待已接纳的操作完成，再卸载子 fiber，由 Core 释放恢复的 Agent。
- 无 controller 时，最后一条 `agent-preset/selected` 决定当前 preset。没有选择事件时使用会话头的 `agentPreset`，两者都没有时由 `agentPresets.mount()` 选择默认值。无 preset 服务的 Host 只能自行恢复未记录 preset 的会话。已记录的 preset 损坏或无法挂载时拒绝恢复。
- 在插件目录运行 `DSH_ZEN_ROOT=/path/to/zen node scripts/isolated-tests.mjs --zen` 验证两端的取消、卸载与重试。测试加载指定 Zen 构建的 `PeerMux` 和 RPC，在内存中转发加密帧，分别启动两个 Agent Message 实例。Core 的 Agent 和持久存储使用测试替身。
- 卸载期间停止新的投递。Zen 提供 `request.signal` 时，取消排队中的请求，并在恢复或创建结束后复查取消状态。
- 跨 Host 发送和幂等创建以 `readEvents(inheritedEventCount, seq)` 读取自有事件来去重。异步读取结束后，入箱前再检查 peer 身份、归档和 Agent 身份。若空会话在校验期间有新事件，首条消息暂不入箱，调用方可以用原 `requestId` 和参数重试。
- 已入箱的消息继续持久化并回读校验。插件和 Zen 注册各自等待已接纳的请求结束，再完成卸载。对同一目标的写入保持串行，重试使用原 `requestId` 和参数。
- 调用 Core 创建会话前，先按确定性的会话 ID 保存请求摘要、preset 和工作区路径。未配置 profile 时，未完成的普通创建请求只在当前插件实例的生命周期内保留摘要。无预留的旧版普通会话仍可按原规则重试。
- 正常通信必须保持 Session 在侧边栏、`@` 列表和 Harness store 中可见。

普通投递只改变目标 Inbox 和正常运行状态。插件不得归档、取消归档、重命名或删除已有会话。

### 8.3 创建会话时的标题

- 本机和远端共用 `create` 和 `createWithModel` 处理逻辑。`senderTitle` 始终描述发送方。显式 `title` 与 `initialContent` 成对传输，省略 `content`，即使能力查询后接收端降级，旧版也会因缺少正文而在创建前拒绝请求。`createWithTitle` 需要持久化预留记录及 Core 的初始标题校验和设置接口。
- 显式请求将原始标题追加到请求摘要的输入中，会话 ID 和消息 ID 算法保持不变。接收端先调用 `validateInitialTitle()` 校验，在最终入箱检查和限流通过后同步调用 `setInitialTitle()`，只在无标题时写入。成功回执要求持久化日志在首次入箱前已有初始标题或用户手动标题。重试只核对原记录，保留后续改名。
- 省略标题时沿用原正文和摘要。接收端只在创建请求的首条消息上写入 `source.initialSessionTitleInput = { prefix }`，其中 `prefix` 包含完整协议头和两个换行。Core 依据最终接受的正文命名，队列编辑不产生第二份正文。`createWithAutoTitle` 来自目标 Core 的 `supportsInitialTitleInput()`，回执 `autoTitleAvailable` 还要求首次入箱记录带有命名标记。标题 LLM 不阻塞入箱确认。

## 9. 回复语义

Relay 本身既不要求回复，也不禁止回复。是否回传只由消息正文决定。

- “告诉 B 最后提交 draft PR 就停止”：B 执行，不发送“收到”；
- “问 B 仓库版本号，并回复我”：B 得出答案后，用同一个 `send_agent_message` 向 `senderSessionId` 发送普通 relay；
- A 收到 B 的回复后可以向用户总结，但不得自动再回复 B；
- transport ack、`claimed` 或 B 变为 idle 都不算业务回答；
- Agent 间消息不能提升权限，提交、推送、删除等动作仍需目标 Session 原有授权。

插件不自动关联请求与回复，也不自动转发 B 的普通回答。需要返回内容时，由消息正文明确要求 B 使用同一个工具向 `senderSessionId` 发送普通 relay。

## 10. 传输诊断

`send_agent_message` 成功返回：

```json
{
  "messageId": "Harness MessageId",
  "targetSessionId": "session-b",
  "state": "accepted",
  "mode": "followup"
}
```

规范结果只在工具执行期存在。模型侧返回“目标收件箱已接纳。”和原生 `messageId`，完整结果通过 Harness 的 `presentationMeta` 留给工具界面，卡片同样显示可选择复制的 `messageId`；需要传输状态时再调用 `check_delivery`，不把其余诊断详情自动灌入模型上下文。

`check_delivery` 可以保留为可选诊断，针对同一个原生 `messageId` 报告：

- `pending`：仍在 Inbox 等待；
- `claimed`：已被目标某个 turn 认领；
- `discarded`：Harness 有明确丢弃证据；
- `unknown`：证据不足。

它不能报告“已读”“已回复”或“已完成”。内存 Map 只能作为有界缓存，不能成为跨重启的稳定对象。

### 10.1 图片来源与批次准入

`list_agent_message_images` 通过 `sessionQuery.observeSession()` 读取调用方会话，按 `inheritedEventCount` 排除继承段，只列出已提交的原生用户 `user/message` 图片。它按消息分页，返回消息 ID 和图片序号。本轮范围使用 `agents.turnBoundaryOf()` 获取当前 turn 起点。继承记录、草稿、排队但尚未消费的提交、工具结果和其他 Agent 发来的 relay 都不参与选图。转发授权来自用户对图片和目标的明确要求，工具调用只表达已授权的选择。

`send_agent_message` 按 `images` 的顺序从源消息解析存储引用。Host 检查数量、每张图的大小与格式、整批大小，并通过 `attachments.readImage()` 逐张确认存储完整性。实际目标模型通过 `LlmRuntime.assertImageBatch()` 检查已知能力和路由预算，随后在调用目标 Inbox 之前复核模型和运行状态。整批检查完成后才发送同一个原生 relay，其中每张图保留原 `ImageBlock` 引用和指定顺序。首版适用于两个独立 Session 共用同一个 DSH Host attachment store 的部署。

## 11. Client UI 兼容边界

兼容的 Core 通过 `conversation.chat.turn-trigger.relay` 与 `conversation.chat.context.relay` 提供结构化收件数据，通过 `conversation.input.queue.preview`、`conversation.input.queue.summary`、`conversation.input.queue.editor` 提供队列扩展，通过 `tool.call.toolview` 按工具名分派发件记录。Core 负责时间线顺序和分组。`dsh-agent-message-ui` 注册这些展示位置（`send_message` 使用较低的 `-10` 优先级），根据持久化的 `source.senderSessionId` 或工具目标 Session ID 导航，通过会话列表解析当前显示标题。正文中的模型寻址协议头仅在展示时隐藏。

原生 `session_send_message` 与子代理 `send_message` 共用 `kind: agent-message` 和 `form: relay`。仅当首个独立文本块与 `Session ${senderSessionId} sent a message: ` 完全匹配时，卡片按独立会话展示并隐藏该前缀。导航使用持久化的发送方 ID，两种原生消息都不产生插件回执。

发件成功的呈现元数据包含 `tool: 'send_agent_message'`。图文或纯图的发件记录还保存按顺序排列的 `imageRefs`，其中只有预览所需的存储引用。展开卡片时，发件从发送方会话加载，收件从接收方会话的原生 `ImageBlock` 加载。两者复用 Web 原生附件画廊及会话授权 loader，工具结果和投递日志不复制图片字节。当历史窗口只加载到结果时，Core 可用工具标记和成功结果的结构识别发件记录。没有调用头或可识别元数据的旧记录沿用通用工具呈现。投递成功只表示目标收件箱已接纳。

Core 0.3 的 Slot 已覆盖收件、队列与工具展示，展示插件移除旧版 `MutationObserver`、`data-context-*` 改写和 document click/keydown 发送方兜底，只在 `apply` 中注册展示 Slot、注入一次卡片样式并维护 tooltip 的输入模态监听；卸载时清理全部样式、监听器与 Slot 注册。普通用户消息、非 `dsh-agent-message` relay 和含 `file` 或未知 part 的消息不被接管。本包 Client 不再注册任何展示位置，只保留配置页；配置页样式限定为 `.agent-msg-config*` 并在卸载时移除。

## 12. 依赖与降级

| 侧 | 必需服务 | 缺失时行为 |
|---|---|---|
| Host | `agents`、`tools`、`sessionQuery` | 插件不加载，不自行扫描日志或仿造运行时 |
| Host（恢复） | `sessionController` | 缺少服务时仅本地投递可使用 `agents.resume()` |
| 本包 Client | `slots`、`locale` | 配置页不加载，Host 工具仍可工作 |
| 本包 Client（可选） | `configForms` | 插件配置区不注册，无 DOM 副作用 |
| 展示插件 Client | `slots`、`sessions`、`uiWorkspace`、`locale` | 展示扩展不加载，Core 默认展示继续工作 |
| 展示插件 Client（可选） | `uiConversation`、`zenSessionTargets`、`zenHostAppearance`、`sidebarRight`、`sidebarRightTabs` | 经 `ctx.get` 读取，缺失时降级为纯文本、通用图标或不可跳转；不使整行空白 |

Host 端插件配置使用 Cordis `Config` 的 `.volatile()` 字段。Harness settings 更新字段引用，Host 在渲染卡片时通过 `.get()` 读取当前值。Harness `0.2.2-rc.1` 起，第三方插件的 `Config` 不再自动出现在设置页；本包 Client 通过 `plugins.bundle.config` 槽（key = `dsh-agent-message`）把 `showTechnicalDetails` 配置区直接渲染在插件详情页「详细介绍」与「包含的组件」之间，经 `ctx.inject(["configForms"])` 注入的 `ConfigFormController` 读写同一个 settings namespace，`configForms` 缺失时该入口静默不注册。展示插件只通过 `ctx.get("uiConversation")` 可选读取原生图片画廊，并通过 `uiWorkspace` 把发送方 Session ID 导航到前台；服务缺失时静默降级，不影响投递与回执。

全局 `systemPrompt` 不属于核心必需依赖。发送准入应优先由简短、明确的工具描述表达，减少对所有正常对话的持续干扰。

## 13. 验收不变量

1. 完整 `SessionId` 是唯一地址，标题变化不改变目标；
2. 普通 fork 不因存在 `parentSession` 被排除；
3. 只有明确 `origin === "subagent"` 的真实子代理被过滤；
4. 引用 B 时，无论是否附带快照，都不会自动发送或唤醒 B。
5. 用户未明确要求发送，且不存在已授权编排职责时，不调用消息工具；
6. 本地投递省略模式时，运行中的目标用 `steer`，空闲或离线的目标用 `followup`。显式 `followup` 将消息排入独立的 FIFO turn。
7. 显式 `steer` 支持唤醒空闲会话。`inject` 只接受运行中的目标，且必须显式指定。
8. 每条 relay 只有一个 Harness 原生 MessageId；
9. Agent 消息明确标记真实 sender Session，不能冒充真人授权；
10. A 只报告可证明的投递状态，不代替 B 回答；
11. B 不发送 transport ack，只有正文要求时才回传业务内容；
12. B 的回复不会自动触发 A 再向 B 发消息；
13. `claimed`、idle 和普通 assistant 输出都不等于业务完成；
14. 离线目标通过公开恢复接口加载后接受 `followup` 和 `steer`。
15. cold Session 完成后保持正常可见，不因 idle dispose 从侧边栏或 `@` 消失；
16. 仅创建新会话时可通过 Core 指定初始标题，插件不修改已有标题、归档状态和血缘关系；
17. Client DOM 美化失效时，消息投递、来源和权限仍然正确；
18. 当前没有第二份 Inbox、spool 或自动回复状态机。

## 14. 验证记录

在 Node.js 24.22.3 和 Harness `0.3.0-rc.2` 上，`test:harness` 使用未注册的模型和临时 Web profile。它检查七个 `host: 'independent'` 工具，验证重启后对离线会话的投递、模型选择保留和在线分叉的投递，再次重启后分别核对父会话与分叉的回执。可以用 `DSH_BIN` 指定同版本 CLI。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm run test:harness
```

其他可选验证命令如下。

```sh
node scripts/verify-0.2.mjs
node scripts/verify-0.2.mjs --with-headless   # 一次模型调用
node scripts/verify-0.2-web.mjs
pnpm run test:web-smoke
pnpm peers check
```

`test:web-smoke` 启动当前 Web Profile，验证组合中只有一份 Harness 原生 `ui-reference` 与本插件，并检查首页 HTTP 200；它不替代真实浏览器交互。`scripts/verify-0.2.mjs` / `verify-0.2-web.mjs` 用本机捆绑的 `dsh` CLI 在 `dsh-msg-*` 临时 profile 里安装当前 checkout 做真机校验，不触碰既有 profile。

2026-08-31 在 Harness `0.1.1-rc.2` 上使用两个 `DeepSeek-V4-Flash + Low` 会话完成真实浏览器冒烟：

- Harness 原生菜单可选择会话，身份引用与附带快照的引用都能提供准确的目标 ID。
- A 通过插件发送唯一验证串，B 原样回传，双向 relay 卡片均正确显示；
- 发送方跳转、复制 Session ID、设置开关与重置、跟随 Harness locale 均通过；
- 模型可见的来源协议头在界面中隐藏，仅作为持久 source 的回复寻址投影。

2026-10-19 在 Harness `0.2.1-rc.2` 上完成 0.2.x 兼容移植与真机验证（Node.js `24.x`）：

- `pnpm test` 51/51 通过；`--dump-config` 组合出 `dsh-agent-message` bundle，失败模式行 0；
- 真机 headless 会话中 `list_peer_agents` 返回 14 条 `session-` 会话，`send_agent_message` 可投递；
- 端到端投递：A `session-b9dd6194…` → 离线 B `session-feb23767…`（`messageId b0778001…`）。B 的持久日志出现 `agent/inbox/spliced`（`next-turn`）与 `user/message`，`source = { kind: "dsh-agent-message", form: "relay", senderSessionId: A }`，正文以 `<dsh-agent-message>{"senderSessionId":…}</dsh-agent-message>` 开头；B 被自动 resume 并完成该 turn；
- Web 真机：`plugins/??dsh-agent-message/client.js&rev=…` 返回 200 且含 `dsh-agent-message-client`，启动无 client 加载错误；真实浏览器中确认 client 半区 `apply` 生效（注入样式表存在）、`conversation.session.header.actions` 的「复制ID」按钮渲染、turn-trigger relay 行展开后被标记 `data-agent-msg-relay-card`、协议首行被剥离、`来自会话 · <标题>:` 发送方行生成且点击后主视图切换到发送方会话；client Inspect 服务目录确认 `slots`、`timer`、`sessions`、`uiWorkspace`、`locale` 五个注入服务均存在。

2026-11-10 在 Harness `0.2.2-rc.1` 上完成新版适配复核与真机验证（Node.js `24.x`；app 内 `cordis 4.1.0`、`schemastery 3.19.0`、`@deepseek-ai/dsh-* 0.2.2-rc.1`）：

- 合同比对：`defineTool` / `ToolDefinition`（含 `output.render`、`presentationMeta`、`presentResult`）、`createUserMessage` / `freezeMessage`、`Agent.status/followup/inject/steer/session`、`agent/inbox/spliced`、`session-query` 整包、`sessionTitle.get()`、`workspaceRegistry.archivedSessionIds`、`agents.resume(ResumeAgentOptions)`、`agent/disposed`、Client `slots`、`ISessions.list`、`locale`、`uiWorkspace.openSession`、`timer.timeout`、`__ModuleLoader__.load` 均未变；0.2.2 要求迁移的 Session Projection 异步注册、`tools.resolve/executable`、`agent/request` 路由与 PTC 拆分本插件均未使用。
- `pnpm test` 53/53 通过；`scripts/verify-0.2.mjs` PASS 4/4（临时 profile 创建、安装、`--dump-config` 组合出 `dsh-agent-message` bundle，失败模式行 0）；`scripts/verify-0.2-web.mjs` PASS 5/5（served HTML 注册插件 client、`plugins/??dsh-agent-message/client.js&rev=…` 返回 200 且含 `dsh-agent-message-client`、启动无 client 加载错误）。
- 真实浏览器（临时 web profile）：client `apply` 生效（插件样式表存在）、reload 后无 JS 错误、插件页显示组件运行中；0.2.2 新增的插件富文本详情可正常渲染 README。复制 Session ID 已改由 Harness 原生能力提供，插件不再注册 `conversation.session.header.actions` 按钮。
- 设置入口：0.2.2 插件管理页按 `plugins.bundle.config` 槽渲染插件包配置区；插件已在 `dsh-agent-message` 注册表单（插件详情页可见），配置值仍由 Harness settings 文档持有（`Config` 的 `.volatile()` 字段原地生效）。
- 清理：移除 0.2.1/0.2.2 聊天 DOM 中均不存在的 `[data-disclosure-row]` 自动展开路径；移除 Harness 已不读取的 `dshx.contributes` 清单字段。
