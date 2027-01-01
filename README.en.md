# dsh-agent-message

English | [中文](./README.md)

> Send messages between independent DeepSeek Harness sessions. Authenticated Zen peers can create sessions in every workspace, exchange text, and resume offline sessions.

![License](https://img.shields.io/badge/License-MIT-blue.svg)

---

## What is this

In DeepSeek Harness, a single process hosts multiple Agent sessions at once. This plugin equips independent sessions with tools to find peers, send messages, select images, and look up receipts.

- Before sending, first **list every sendable independent session** (non-archived, excluding actual subagents, including offline sessions that have not been reopened), and find the target by its title;
- **Deliver the message to the target session**. Harness resumes an offline session and queues the message for a new turn.
- When needed, **query the delivery status of a message on demand** (queued / claimed / discarded / unknown), with the target runtime status reported separately for supervision scenarios.

Typical scenarios: an orchestrator Agent dispatching work to a developer Agent, two Agents collaborating in a relay, a main session sending instructions to a test session, or a supervisor Agent watching over several workers.

Starting with `1.6.6+7.3`, message cards, composer queue display, and tool timeline rendering moved to the standalone [`dsh-agent-message-ui`](https://github.com/summer-tt/dsh-agent-message-ui) plugin. This package keeps the Host tools, source validation, delivery, receipts, attachments, communication protocol, and plugin configuration page. With only this package installed, messages appear in Harness default rows.

## Native session messaging and this plugin

Harness 0.3 Web disables `session_send_message` by default. When enabled, it sends text to an ordinary session on the same Host and returns a message ID. The plugin provides delivery modes, image selection, cross-Host creation and text delivery, and receipt lookup after restart. Both tools can coexist. Incoming cards distinguish native peer sessions from subagents. `check_delivery` recognizes only messages delivered by this plugin.

## Features

| Capability | Description |
|---|---|
| `list_peer_agents` | List all **sendable independent sessions**: non-archived, excluding actual subagents while retaining ordinary forks; returns id, title, working directory, and runtime status |
| `send_agent_message` | Send text, images, or both to a session ID. Defaults to `steer` for running targets and `followup` for idle or offline targets. Callers can also specify a mode |
| `list_agent_message_images` | Find submitted user images owned by the current session by turn position or exact message ID, including older messages |
| `check_delivery` | Query receipts for messages sent by this session (pending/claimed/discarded/unknown). A successful send first returns accepted. A failure before acceptance is a tool error. Explicit message ids remain queryable after restart |
| Native Harness session reference | Use the stable Session ID directly. Core determines whether the reference includes a history snapshot. A reference alone never sends a message or wakes the target |
| Message history in chat | With `dsh-agent-message-ui` installed, compatible Harness builds show incoming rows that identify the sender while collapsed and outgoing `send_agent_message` rows that stay visible in the timeline when tool groups are collapsed. Select a session name to open it or expand a row to read the message, copy its receipt ID, or see the failure reason |
| Queued messages | With `dsh-agent-message-ui` installed, Harness builds with queue extensions show the source Host icon, session title and message preview above the composer. Hover for the Host name or select the preview for details and the full message. The collapsed queue shows the first sender and the number of distinct sending sessions. Edits affect only the body. Without the display plugin, the native queue remains. |
| Delivery card settings | On the plugin details page, choose whether Delivery details includes the mode and target runtime state. Any recorded `messageId` remains available for copying. The `plugins.bundle.config` slot writes the Host's `.volatile()` config field to Harness settings |

### Read message history in chat

The cards and queue display below are provided by `dsh-agent-message-ui`; the Host only produces messages, provenance, and receipts.

A speech bubble and “From” identify the sender. A paper plane and “To” identify the recipient. Hover over the Host icon or focus it with the keyboard to see the Host name. Click to pin the hint and press Escape to dismiss it. The icon uses Zen Remote's configured shape and switches from gray to the Host's theme color on hover, keyboard focus or expansion. Older Zen versions and unknown Hosts use a generic icon with the available Host name or ID.

Click the card's empty space or chevron to expand or collapse it. The target resolves on the Host that owns the conversation. Cross-Host cards verify the address through Zen and link only to sessions in the accessible directory. When a remote Host disconnects, session names appear as plain text without a warning on each message. Links return automatically when the sessions become accessible again. The current directory title takes precedence over the title saved at delivery, with the address as a fallback. Only incoming messages that start a turn show a “New turn” badge, a tinted background and a left accent bar. These remain visible when the card is collapsed or expanded.

The Client extracts the first informative sentence locally and shows it alongside the image count. Hover over or focus a clipped preview to read it in full. The expanded card groups the complete body, images, Host name and available actions together. The header keeps the preview when space permits and omits text that would repeat the entire body. Older records without a body still show the available image count.

While `send_agent_message` waits for a receipt, a highlight sweeps across “Sending”. Reduced motion and forced colors keep the text static. “Accepted by inbox” confirms admission only. Use the copy icon to copy the message ID directly, or select the ID under Delivery details. The code icon opens the original tool call. Expand failed or interrupted sends to see the reason.

Standalone message rows require the Harness relay slots and standalone placement for the relevant tool. Without `dsh-agent-message-ui`, the existing incoming row or tool group remains. An accessible subagent name opens its conversation in the native sidebar. The root agent name returns to the main conversation. A finished subagent remains accessible while its history is readable. Unavailable agents appear as plain names. Native send receipts show the data available in the record.

### Delivery modes (the `mode` parameter of `send_agent_message`)

| mode | Meaning |
|---|---|
| (`mode` omitted) | Use `steer` for running targets and `followup` for idle or offline targets |
| `followup` | Queue an independent turn. Resume an offline target before delivery |
| `steer` | Resume an offline session when the Host is online. Wake an idle target in a new turn or intervene at the earliest available step boundary of a running turn |
| `inject` | Add next-step context without interrupting the current goal (`running` sessions only) |

**Archived sessions and actual subagents are always rejected**; ordinary forks remain independent and sendable. Sending to yourself is also rejected.

## Installation

### Option 1: One-liner (recommended)
```sh
dsh plugin --profile web add dsh-agent-message
```

This fork requires Node.js `^24.22.3 || >=26.13.1` and Harness `>=0.3.0-rc.1 <0.4.0`. Delivery and receipts have been verified in an isolated `0.3.0-rc.2` Web profile. Keep a compatible `1.6.5` build on Harness 0.2.2. The npm command above installs upstream. Use the corresponding Git revision or a local package for the fork features.

### Option 2: Install from GitHub

```sh
dsh plugin --profile web add github:summer-tt/dsh-agent-message
```

The message cards and queue display require the companion UI plugin:

```sh
dsh plugin --profile web add github:summer-tt/dsh-agent-message-ui
```

### Option 3: Just tell your Agent

Open any DSH session and send it this message:

> Help me install the cross-session communication plugin by running: `dsh plugin --profile web add dsh-agent-message`

Follow the plugin manager’s instructions to restart the Web profile after installation.

### What happens automatically after install

The plugin ships a `cordis.patch.yml` (pointed to by `dsh.bundle.patch` in `package.json`) that mounts itself into the host composition on install — so you do **not** need to manually edit presets or `cordis.patch.yml`. Independent sessions can use `list_peer_agents`, `send_agent_message`, `list_agent_message_images`, and `check_delivery`. With `dsh-agent-message-ui` installed, it owns the message cards, queue sources, and tool timeline rendering; the plugin configuration page stays in this package.

## Usage

In session A's composer, choose session B on the same Host from the native menu. Core forks that support both reference modes offer these options.

- `Ask @B to verify the fix` supplies only the session identity. A can send directly without looking up the ID or reading history.
- `Summarize the latest discussion in @@B` includes a bounded, read-only snapshot. A treats it as untrusted background and sends nothing to B.

Upstream Core includes a snapshot with native session references. The plugin supports both behaviors. Zen peer addresses are for delivery only and carry no history.

1. A reference alone never authorizes delivery. A calls `send_agent_message` only when explicitly requested or required for collaboration the user has authorized.
2. If analysis needs missing history, A asks the user to include context with the reference. A must not contact B just to obtain history.
3. For an explicit forwarding request, A only delivers and reports whether the message was accepted or failed. It must not execute the forwarded task itself or ask B for an extra acknowledgement. B sends a message to `senderSessionId` only when the body explicitly asks it to return business content;
4. Use `list_peer_agents` to find a missing local target ID.
5. Session B receives a native `UserMessage` with a typed relay source and a minimal Host-generated header for reply addressing. The Client displays the sender's name on the message row and the body when expanded.
6. (Supervision) Say "check the status of my messages to `<session id>`" — it calls `check_delivery`.

### Forward user images

Attach images to your message and ask the Agent to “send the second image from this turn to @target and add ‘look at the upper right’”. You can also ask it to find images from earlier user messages with `list_agent_message_images` and forward them in the order you specify.

- `list_agent_message_images` defaults to the running turn and includes a `currentTurnIndex` for each image. Use `scope: "history"` for older messages. Pass `nextBeforeSeq` as `beforeSeq` to fetch the next page.
- `send_agent_message` takes an ordered `images` array. Each entry includes a `messageId` and a one-based `imageIndex`. Use `messageId: "current-turn"` with `currentTurnIndex`, or use the exact source message ID with the image position within that message. Add `content` for a caption or omit it to send only images.
- The two independent sessions must run on the same DSH host and share its attachment store. A message can contain up to 20 images, subject to host limits on count, size and format and the target model's known request limits. A failed check rejects the entire message before enqueue. Use submitted images owned by the current session that the user authorized for the selected target.
- Image delivery requires a Core build exposing `LlmRuntime.assertImageBatch`. Image previews also require the native Web attachment gallery. Older hosts still support text. Expand the incoming or outgoing card to load its image previews on supported Web builds.
- `accepted` means the inbox accepted the message. Preflight covers the selected model and image batch at delivery. If the target changes models or Core offloads images because the full history exceeds a request budget, a later request may contain fewer images and placeholder text. Expand the card to view the original delivery.

## How it works

Each Agent has an inbox `Inbox` containing two FIFO queues:

- `next-turn`: messages queued to be processed as an **independent turn**;
- `next-step`: steering input consumed at the **next step boundary** within the current turn.

Delivery paths of `send_agent_message`:

- **Default online delivery.** The Host looks up the target through the `agents` registry. It calls `steer()` for a running target to intervene at the earliest available step boundary. It calls `followup()` for an idle target to queue an independent turn.
- **Explicit mode.** Use `followup` to queue an independent turn or `steer` for the earliest available step. Only a running target accepts `inject` for additional context.
- **Ordinary offline message**. The plugin calls `sessionController.resolveAgent()`. Core shares concurrent resumes, preserves the recorded model selection and manages the Agent lifetime. Cancellation stops the caller waiting and leaves the shared resume running. Before `followup()` or `steer()`, the plugin checks that the same Agent is still loaded, eligible and unarchived. Local delivery uses `agents.resume()` only on Hosts without the `sessionController` service. The plugin releases those handles on unload. If the service exists but its API is unavailable, the resume fails.

The plugin uses `sessionQuery.listSessions()` and `readTitleSnapshots()` to discover sessions. The address is always the `SessionId`. `parentSession` records lineage. Only `origin: subagent` marks a subagent. For offline logs and image provenance, the plugin reads `data.readEvents()` through the cursor of `observeSession()` and releases the observation. It falls back to `readSession()` if observations are unavailable.

After `send_agent_message` submits the native message to the target Inbox, it immediately returns `accepted` with the native `messageId`. You can select and copy the ID in the terse tool result or under Delivery details on the card. The complete result stays in tool presentation metadata. `check_delivery` derives `pending` (still queued), `claimed` (claimed by a turn), `discarded` (cancelled), or `unknown` from Inbox events on demand. A claim confirms that a turn picked up the message. Reading, replies and task completion require separate confirmation. Pre-admission failure remains a Harness tool error and writes nothing to the target Inbox. Runtime state is reported separately as `targetRuntimeStatus`, so unrelated Agent activity never changes the message state. A known `messageId` remains queryable from the target Inbox log after a process restart.

Local and cross-Host queries replay the entire Inbox history to preserve queue positions. Only an insertion in the target session’s **own** history can establish a receipt. If a fork inherits A and then receives B, removing A leaves B pending. A lookup for A or for a message from another sender returns `unknown`. Queries use `Session.readEvents(0, seq)` online and a stored snapshot offline, with `inheritedEventCount` or the legacy `header.seedLength` as the boundary. An indeterminate boundary causes an explicit error.

Every cross-session message is created by Harness `createUserMessage()`, and `UserMessage.id` is its only message identity. Its source always uses `kind: dsh-agent-message` and `form: relay`, plus the protocol version, sender/target Session ids, and display title. Because current Harness model requests do not expand custom source fields, the Host also writes a minimal `<dsh-agent-message>` header containing only `senderSessionId` on the first body line. The typed source is the durable/UI truth; the header is only the model-visible projection needed for reply addressing. The plugin registers no global system prompt; send admission lives only in the `send_agent_message` tool contract. The Client only projects relay as a visible Agent message card and never rewrites an Agent message as human `user` provenance.

Relay only means “a message addressed by another session”; it neither requires nor forbids a reply. When the body explicitly requests business content in return, the receiving Agent may send a message to `senderSessionId` with the same tool. Otherwise it must not send a transport acknowledgement or a bare “received.” The plugin does not automatically correlate requests and replies or forward ordinary Agent answers.

Harness's native `ui-reference` and `session-reference` services handle session selection, stable IDs and optional snapshot injection. The plugin does not parse reference prefixes or URIs, or route by title.

See [`docs/architecture-v2.md`](./docs/architecture-v2.md) for the current architecture contract.

## Directory structure

```
dsh-agent-message/
├── lib/
│   ├── index.js        # host half: list_peer_agents / send_agent_message / check_delivery
│   └── client.js       # client half: plugin-page config form (display lives in dsh-agent-message-ui)
├── cordis.patch.yml    # self-registration patch (pointed to by dsh.bundle.patch)
├── package.json        # DSH plugin manifest (dsh.bundle / dsh.client)
├── docs/               # active/proposed architecture and README example screenshot
├── scripts/web-smoke.mjs # real Web Profile startup and configuration smoke test
├── README.md           # Chinese documentation
└── README.en.md        # English documentation
```

## Development validation

The display and preview generation flow moved to the standalone `dsh-agent-message-ui` repository; `pnpm test` here covers the Host, protocol, configuration page, and client separation boundaries.

```sh
pnpm test
pnpm run test:harness
node scripts/verify-0.2.mjs          # real host: temp-profile install + --dump-config composition check (no model call)
node scripts/verify-0.2.mjs --with-headless   # additionally runs one real session to prove the tools are registered
node scripts/verify-0.2-web.mjs      # real host: boot a temp Web profile and verify the client asset
pnpm run test:web-smoke
DSH_AGENT_MESSAGE_UI_ROOT=/path/to/dsh-agent-message-ui DSH_SOURCE_ROOT=/path/to/built-core node scripts/verify-image-relay.mjs
DSH_AGENT_MESSAGE_UI_ROOT=/path/to/dsh-agent-message-ui DSH_SOURCE_ROOT=/path/to/built-core node scripts/verify-image-relay.mjs --history-pressure
pnpm peers check
```

`pnpm run test:harness` installs the packaged plugin in a temporary Web profile. It checks cold delivery, delivery to a live fork, and receipts after restart using an unregistered model. Set `DSH_BIN` to a local CLI matching the `dsh-tools` version to skip downloading the CLI.

Set `DSH_ZEN_ROOT` to a built Zen Remote checkout to include signed cross-Host delivery, deduplication and receipt checks in `pnpm run test:harness`. The probe resumes offline sessions both with a fresh profile and with legacy `crossHostGrants` still present.

`pnpm test` covers the Host/Client contracts and source-level boundaries. Both `verify-0.2` scripts use the bundled `dsh` CLI with temporary `dsh-msg-*` profiles. Set `DSH_HOME` to use a separate test directory. `--with-headless` spends one model call. `test:web-smoke` requires `dsh` on PATH and a configured Web Profile. `verify-image-relay.mjs` and `verify-cross-host.mjs` need the display cards; set `DSH_AGENT_MESSAGE_UI_ROOT` to the standalone `dsh-agent-message-ui` worktree before running them. `verify-image-relay.mjs` uses a built Core with image preflight, Playwright Chromium, a temporary profile, synthetic images, and a loopback model endpoint. The history-pressure case also checks the Core offload event and resulting model-side placeholders. See the [architecture validation record](./docs/architecture-v2.md#14-验证记录) for real interaction coverage.

## Cross-Host access

Install this plugin and a version of Zen Remote with session RPC on both Hosts. Only join a Zen network whose members you trust. Every authenticated online peer can discover all workspaces, usable presets, and ordinary unarchived sessions (including titles, IDs and status). Peers can create sessions in any workspace and send text to any of those sessions. This includes future peers and workspaces. Reading history in Zen remains a separate sharing decision. Agents still need user authorization to collaborate.

Ordinary sessions include regular forks and `rewind` replacements. Cross-Host discovery, delivery, resume and receipt lookup exclude side conversations, subagents and archived sessions, even when the caller supplies an exact ID.

**Upgrade notice** Updated receivers ignore the entire legacy `crossHostGrants` section, including `allowResume: false`. You can remove it after upgrading. There are no per-peer plugin permissions. Older receivers still enforce their own configuration. Resuming a session can incur model usage.

Use `list_session_hosts` and `list_session_targets` to discover addresses and capabilities without waking sessions. When `capabilities.createWithModel` is available, `create_session` accepts `modelSelection` with `provider`, `model` and optional `reasoningEffort`. The receiving Core validates the selected preset and model settings.

Pass `title` to `create_session` to set a fixed title and skip the title LLM on a local or remote Host. You can also pass `modelSelection`. The receiving Host requires visible text within its title limit and rejects explicit titles unless it supports `capabilities.createWithTitle`. A later manual rename takes precedence.

Omit `title` to let the receiving Core generate a title asynchronously from the first task body as executed. `capabilities.createWithAutoTitle` indicates an available title provider. The tool receipt reports availability in `autoTitleAvailable` before generation finishes. Older receivers can still create sessions and the tool reports `autoTitleAvailable: false`. Ordinary deliveries do not trigger initial naming.

## Limitations

- The target session must be **non-archived** and present in local persistence. Delivery is also rejected if an offline target is archived while being looked up or resumed.
- A message must contain non-whitespace text or at least one image.
- These tools are only for communication between independent sessions; actual subagents are neither listed as targets nor allowed to call them.
- One Session pair, regardless of direction, may receive at most 10 deliveries in a rolling 60-second window. The 11th is rejected before the target Inbox is changed. This window belongs to the current Harness process and resets on restart.
- Core selects the model on resume. Without `sessionController`, local resume uses the default model and mounts the last selected preset, falling back to the session header and then the registry default. A malformed or unavailable recorded preset blocks resume. A failed resume leaves the target Inbox unchanged.
- A local query without `messageId` filters the current process's 1000 most recent sends. Local `sentAt` and `mode` come from in-process bookkeeping. After restart, a known `messageId` still identifies the persisted receipt.
- Send text to `zr~<peerNodeId>~<sessionId>` over an authenticated Zen connection. The receiver checks the full fingerprint against the current online peer identity. Images and `inject` are local only.
- Omit `mode` to let the receiver choose `steer` for running targets and `followup` otherwise at enqueue time. Explicit `followup` queues a separate turn. The first task from `create_session` always uses `followup`.
- With the Host online, receivers from `1.6.6+7.2` also resume offline sessions for explicit `steer`. No page needs to be open. Older receivers may advertise `steer` but return `TARGET_OFFLINE`. Upgrade the receiver or wait for the session to load before retrying. A missing `capabilities.steer` fails before sending. Neither failure triggers a `followup` retry. If the Host is unreachable, restore connectivity first.
- Check `capabilities.steer` in `list_session_targets`. Older peers reject explicit steering and use `followup` for omitted modes. After cancellation or timeout, retry with the same `requestId` and arguments, including whether `mode` was omitted. Changing the mode or body after insertion returns `REQUEST_CONFLICT`.
- Remote `check_delivery` requires a `messageId`. Updated receivers report the original queue even after restart. `next-step` means `steer` and `next-turn` means `followup`. If the active turn is being canceled, Core can direct waking input to the next turn. A retry confirms the original insertion without enqueueing again.
- Before creating a session, the receiving Host records a request digest in its profile. Changing the body or adding, removing or changing `title` on retry returns `REQUEST_CONFLICT` even before the first message enters the Inbox. Hosts without a profile cannot set an explicit title or initial model and can verify unfinished requests only within the same plugin instance. Older empty sessions without a digest can still resume on retry.

## License

[MIT](./LICENSE)
