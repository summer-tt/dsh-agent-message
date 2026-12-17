import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

test('Client 只注入 0.2.2 存在的运行时服务，文案跟随 Harness locale', () => {
  assert.match(source, /const inject = \["slots", "sessions", "uiWorkspace", "locale"\]/)
  assert.match(source, /ctx\.locale\.getSnapshot\(\)/)
  assert.match(source, /React\.useSyncExternalStore/)
  assert.doesNotMatch(source, /document\.documentElement\.lang|navigator\.language/)
})

test('0.2.2 插件详情页注册 Host Config 表单，不再自建设置卡片', () => {
  assert.doesNotMatch(source, /settingsScope/)
  assert.doesNotMatch(source, /settings\.plugin\.item/)
  assert.doesNotMatch(source, /AgentMessageSettingsCard/)
  assert.doesNotMatch(source, /AGENT_MESSAGE_SETTINGS_NAMESPACE/)
  assert.match(source, /plugins\.bundle\.config/)
  assert.match(source, /CONFIG_BUNDLE_KEY = "dsh-agent-message"/)
  assert.match(source, /ctx\.inject\(\["configForms"\]/)
  assert.match(source, /configForms\.get\(CONFIG_NAMESPACE\)/)
  assert.match(source, /CONFIG_NAMESPACE = "agent-message"/)
  assert.match(source, /showTechnicalDetails/)
})

test('@会话引用完全复用 Harness 原生 source', () => {
  assert.doesNotMatch(source, /registerSource/)
  assert.doesNotMatch(source, /inputTriggers/)
  assert.doesNotMatch(source, /session\.prompt/)
  assert.doesNotMatch(source, /agent-message-session/)
})

test('relay 保持 Agent 来源，同时投影为可见消息卡片', () => {
  assert.match(source, /function prepareRelayCards/)
  assert.match(source, /data-agent-msg-relay-card/)
  assert.match(source, /data-context-form="relay"/)
  assert.match(source, /data-context-relay-sender/)
  assert.doesNotMatch(source, /data-disclosure-row/)
  assert.match(source, /<dsh-agent-message>/)
  assert.match(source, /raw\.slice\(end \+ "<\/dsh-agent-message>"\.length\)\.trimStart\(\)/)
  assert.doesNotMatch(source, /source\.kind\s*=\s*["']user["']/)
})

test('relay 来源支持鼠标及键盘打开完整 Session ID', () => {
  assert.match(source, /dataset\.agentMsgSessionId/)
  assert.match(source, /setAttribute\("role", "link"\)/)
  assert.match(source, /event\.key !== "Enter" && event\.key !== " "/)
  assert.match(source, /ctx\.uiWorkspace\.openSession\(sessionId\)/)
  assert.doesNotMatch(source, /ctx\.sessions\.open/)
  assert.match(source, /document\.addEventListener\("click", openSender\)/)
  assert.match(source, /document\.removeEventListener\("click", openSender\)/)
})

test('会话导航服务缺失时静默降级，不抛错', () => {
  assert.match(source, /typeof ctx\.uiWorkspace\?\.openSession !== "function"/)
})

test('卡片点击与箭头共用 disclosure，箭头保留原生 button 语义', () => {
  const card = source.slice(source.indexOf('function MessageCard'), source.indexOf('function messageBody'))
  assert.match(card, /h\("section",[^}]+onClick: \(event\) => \{ if \(isMessageCardSurfaceClick\(event\)\) disclosure\.toggle\(\)/)
  assert.match(card, /h\("button", \{ type: "button", className: "agent-msg-card-toggle", onClick: disclosure\.toggle,\s+"aria-expanded": disclosure\.expanded, "aria-controls": bodyId/)
  assert.match(card, /h\("div", \{ id: bodyId, className: "agent-msg-card-body", hidden: !disclosure\.expanded/)
})

test('卡片允许普通主键点击留白，保留控件及正文的原生交互', () => {
  const helper = source.slice(source.indexOf('const messageCardNativeClickSelector'), source.indexOf('function MessageCard'))
  class Target {
    constructor(selector = '', parent = null) {
      this.selector = selector
      this.parent = parent
    }

    closest(selectorList) {
      if (selectorList.split(', ').includes(this.selector)) return this
      return this.parent?.closest(selectorList) ?? null
    }

    contains(target) {
      return this === target || (target.parent !== null && this.contains(target.parent))
    }
  }
  const eligible = compileFunction(`${helper}\nreturn isMessageCardSurfaceClick`, ['Element'])(Target)
  const outer = new Target('[tabindex]')
  const card = new Target('', outer)
  card.ownerDocument = { getSelection: () => null }
  const event = { currentTarget: card, target: new Target('', card), button: 0, detail: 1 }
  assert.equal(eligible(event), true)
  assert.equal(eligible({ ...event, target: card }), true)
  for (const selector of ['button', 'a[href]', '[role="link"]', '.agent-msg-card-text', '.agent-msg-card-note', '.agent-msg-card-error', '.agent-msg-card-receipt code', '.agent-msg-card-receipt [role=status]']) {
    const control = new Target(selector, card)
    const nestedTarget = new Target('', control)
    assert.equal(eligible({ ...event, target: nestedTarget }), false, selector)
  }
  for (const override of [{ button: 2 }, { detail: 0 }, { defaultPrevented: true }, { ctrlKey: true },
    { metaKey: true }, { shiftKey: true }, { altKey: true }, { target: outer }]) {
    assert.equal(eligible({ ...event, ...override }), false, Object.keys(override)[0])
  }

  const selection = { isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: target => target === card }) }
  card.ownerDocument.getSelection = () => selection
  assert.equal(eligible(event), false, 'selection intersects the card')
  selection.getRangeAt = () => ({ intersectsNode: () => false })
  assert.equal(eligible(event), true, 'selection is outside the card')
})

test('0.2.x turn-trigger 渲染路径也剥离协议头并补出发送方', () => {
  assert.match(source, /function stripRelayHeader/)
  assert.match(source, /\[data-turn-trigger\]/)
  assert.match(source, /function ensureRelaySender/)
  assert.match(source, /insertBefore\(line, text\)/)
})

test('Client 文案跟随界面语言且卸载后可恢复原生发送方标签', () => {
  assert.match(source, /uiText\("来自会话 · ", "From Session · "\)/)
  assert.match(source, /uiText\("打开发送方会话", "Open sender session"\)/)
  assert.match(source, /element\.textContent = element\.dataset\.agentMsgOriginalText/)
})

test('移除 DOM 子树时只查询其中的插件节点，不遍历全部已跟踪元素', () => {
  const cleanup = source.slice(source.indexOf('function cleanupRoots'), source.indexOf('function restoreSender'))
  assert.match(cleanup, /querySelectorAll\(senderSelector\)/)
  assert.doesNotMatch(cleanup, /sessionLinks\.forEach/)
})

test('图片预览复用 Core 原生画廊与会话作用域 loader，不读 bytes、不建平行缓存', () => {
  // The root-scoped official gallery (ui-attachment), rendered through the framework Factory seat.
  assert.match(source, /renderFactorySlot\("conversation\.images\.content"/)
  assert.doesNotMatch(source, /registerFactory|ImageGallery|<img/)
  // uiConversation is optional and is only read through ctx.get inside the expanded body. A direct
  // `ctx.uiConversation` read throws in cordis (vendor/cordis/src/reflect.ts:152) and blanks the row.
  const loader = source.slice(source.indexOf('function conversationLoader'), source.indexOf('function ImagePreview'))
  assert.match(loader, /ctx\.get\?\.\("uiConversation"\)/)
  assert.match(loader, /imageUrl\(sessionId, attachment\)/)
  assert.match(loader, /peekImageUrl\(sessionId, attachment\)/)
  assert.doesNotMatch(source, /ctx\.uiConversation\b/)
  const relayCard = source.slice(source.indexOf('function RelayCard'), source.indexOf('function DeliveryActions'))
  assert.doesNotMatch(relayCard, /conversationLoader\(/, 'the row render must not resolve the loader; the expanded body does')
  assert.doesNotMatch(source, /readAttachment|session\/attachment|createObjectURL|localStorage/)
  // The sent card forwards the Chat-owned Gateway loader from its toolview owner instead of rebuilding it.
  const sent = source.slice(source.indexOf('function SentCard'), source.indexOf('for (const slot of relaySlots)'))
  assert.match(sent, /loadImage\b/)
  assert.doesNotMatch(sent, /uiConversation|conversationLoader/)
  // Only durable refs reach the gallery; relay selection args and inline bytes never do.
  assert.match(source, /type === 'image' && typeof part\.attachment\?\.attachmentId === 'string'/)
  assert.doesNotMatch(source, /\.data\b.*base64/)
})
