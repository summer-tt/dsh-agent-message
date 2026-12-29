import assert from 'node:assert/strict'
import test from 'node:test'

const queries = []

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName
    this.dataset = {}
    this.style = {}
    this.textContent = ''
    this.isConnected = true
    this.parentElement = null
    this.previousElementSibling = null
    this.nextElementSibling = null
    const classes = new Set()
    this.classList = {
      add: (...names) => names.forEach((name) => classes.add(name)),
      contains: (name) => classes.has(name),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
    }
    this.attributes = new Map()
  }

  matches() { return false }
  closest() { return null }
  contains() { return false }
  querySelectorAll(selector) { queries.push({ root: this, selector }); return [] }
  querySelector(selector) { queries.push({ root: this, selector }); return null }
  appendChild(child) { child.parentElement = this; return child }
  insertBefore(child, reference) { child.parentElement = this; if (reference) reference.previousElementSibling = child; return child }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  removeAttribute(name) { this.attributes.delete(name) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  hasAttribute(name) { return this.attributes.has(name) }
  remove() { this.isConnected = false }
  click() {}
}

/**
 * 装载客户端模块并提供 0.2.2 形状的 ctx。
 * @param slug - 每个用例独立的模块实例后缀，避免 ESM 缓存串场。
 * @param options.lackingWorkspace - 省略 uiWorkspace 服务，验证静默降级。
 * @param options.imageUrls - 由 uiConversation.imageUrl 解析的 attachmentId → URL；缺省时省略该服务。
 * @param options.cachedImageUrls - 由 uiConversation.peekImageUrl 同步读出的 attachmentId → URL。
 * @param options.imageFailure - imageUrl 对指定 attachmentId 的拒绝原因。
 */
async function harness(slug, options = {}) {
  const cleanups = []
  const sessionSubscribers = []
  const localeSubscribers = []
  const listeners = []
  const registered = []
  const components = []
  const opened = []
  const observers = []
  const configWrites = []
  const configNamespaces = []
  const imageLoads = []
  const factoryRenders = []
  const configForm = {
    getSnapshot: () => ({
      status: 'ready',
      value: { showTechnicalDetails: true },
      base: {},
      user: {},
      revision: 7,
      writable: true,
    }),
    subscribe: () => () => {},
    set: async (field, value) => { configWrites.push({ field, value }); return true },
  }
  const configForms = { get: (namespace) => { configNamespaces.push(namespace); return configForm } }

  const body = new FakeElement('body')
  const head = new FakeElement('head')
  const document = {
    body,
    head,
    documentElement: { lang: 'zh-CN' },
    createElement: (tagName) => new FakeNode(tagName),
    addEventListener: (type, handler) => { listeners.push({ type, handler }) },
    removeEventListener: (type, handler) => {
      const index = listeners.findIndex((entry) => entry.type === type && entry.handler === handler)
      if (index >= 0) listeners.splice(index, 1)
    },
  }

  const previous = {
    document: globalThis.document,
    Element: globalThis.Element,
    MutationObserver: globalThis.MutationObserver,
    window: globalThis.window,
  }

  globalThis.document = document
  globalThis.Element = FakeElement
  globalThis.MutationObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe() {}
    disconnect() {}
  }

  let loaded
  globalThis.window = { __ModuleLoader__: { load: (definition) => { loaded = definition } } }
  await import(`../lib/client.js?runtime-${slug}`)

  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (value) => [value, (next) => options.onState?.(next)],
    useCallback: (callback) => callback,
    useMemo: (factory) => factory(),
    useRef: (current) => ({ current }),
    useId: () => ':fixture:',
    useEffect: callback => { callback() },
    Fragment: Symbol('Fragment'),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  const client = loaded.factory((id) => {
    if (id === 'react') return React
    throw new Error('unexpected client dependency: ' + id)
  })

  const ctx = {
    sessions: {
      refreshProjections: options.refreshProjections,
      subagentAddress: options.subagentAddress,
      using: async (address, { signal }, callback) => {
        signal.throwIfAborted()
        const snapshot = options.openChild?.(address) ?? { openState: 'open', removed: false }
        return callback({ binding: { session: { getSnapshot: () => snapshot } } })
      },
      list: {
        getSnapshot: () => ({ ids: options.ids ?? Object.keys(options.sessions ?? {}),
          byId: options.sessions ?? {}, projectionsBySession: options.projections ?? {}, phase: options.phase ?? 'ready' }),
        subscribe: (callback) => { sessionSubscribers.push(callback); return () => {} },
      },
    },
    locale: {
      getSnapshot: () => ({ active: options.locale ?? 'zh', revision: 0 }),
      bind: options.bindLocale,
      subscribe: (callback) => { localeSubscribers.push(callback); return () => {} },
    },
    slots: {
      inject(name, register) {
        if (options.currentChat === true || name === 'plugins.bundle.config') register()
      },
      register(descriptor, component) { registered.push(descriptor); components.push(component); return () => {} },
    },
    configForms,
    effect(factory) {
      const cleanup = factory()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
  }
  if (options.imageUrls !== undefined) {
    // Mirrors Core uiConversation.imageUrl/peekImageUrl (assembly.ts:312/322): scoped by the
    // caller-supplied sessionId and keyed by attachmentId inside HistoricalImageCache.
    ctx.uiConversation = {
      imageUrl: (sessionId, attachment) => {
        imageLoads.push({ sessionId, attachmentId: attachment.attachmentId })
        const failure = options.imageFailure?.[attachment.attachmentId]
        return failure ? Promise.reject(new Error(failure)) : Promise.resolve(options.imageUrls[attachment.attachmentId])
      },
      peekImageUrl: (_sessionId, attachment) => options.cachedImageUrls?.[attachment.attachmentId],
    }
  }
  ctx.inject = (_deps, callback) => {
    if (options.lackingConfigForms === true) return
    callback({ slots: ctx.slots, configForms })
  }
  if (options.zenSessionTargets) ctx.zenSessionTargets = options.zenSessionTargets
  if (options.zenHostAppearance) ctx.zenHostAppearance = options.zenHostAppearance
  if (options.sidebar) {
    ctx.sidebarRightTabs = { get: kind => kind === 'subagentchat' ? {} : undefined }
    ctx.sidebarRight = { mounted: { getSnapshot: () => options.sidebar.owner }, openResource: options.sidebar.open }
  }
  if (options.lackingWorkspace !== true) {
    ctx.uiWorkspace = { openSession: (sessionId) => { opened.push(sessionId); options.openSession?.(sessionId) } }
  }
  // cordis semantics (vendor/cordis/src/reflect.ts): `ctx.get(name)` is the supported optional read and
  // yields undefined for an absent service; a direct `ctx.<service>` read of a service this plugin did
  // not inject throws, and the slot error boundary then blanks the whole row. Track every such read so
  // a test can prove a component never touches an optional service during its own render.
  const undeclared = []
  // Registered optional services: `ctx.get(name)` resolves them like cordis does for a mounted service.
  // configForms deliberately stays off this root (it only exists inside the ctx.inject child scope),
  // so TechnicalDetails falls back to its recorded setting exactly as in the real composition.
  ctx.get = (name) => (name !== 'configForms' && Object.hasOwn(ctx, name) ? ctx[name] : undefined)
  const injected = new Set(['slots', 'sessions', 'uiWorkspace', 'locale', 'configForms'])
  const guarded = new Proxy(ctx, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && !injected.has(prop) && !(prop in target)) {
        undeclared.push(prop)
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return Reflect.get(target, prop, receiver)
    },
  })

  async function restore() {
    for (const cleanup of cleanups.reverse()) await cleanup()
    globalThis.document = previous.document
    globalThis.Element = previous.Element
    globalThis.MutationObserver = previous.MutationObserver
    globalThis.window = previous.window
  }

  return { client, ctx: guarded, rawCtx: ctx, undeclared, document, body, listeners, registered, components, opened, observers, sessionSubscribers, localeSubscribers, configWrites, configNamespaces, configForm, imageLoads, factoryRenders, restore }
}

/**
 * 框架注入的 Factory seat（对应 Core scoped-slots.tsx:603 的 renderFactorySlot）：
 * 记录调用并返回带标记的节点，让断言能区分“渲染了 gallery”与“没有”。
 * @param factoryRenders - 共享的调用记录数组。
 */
function factorySeat(factoryRenders, missing = []) {
  return (name, input) => {
    factoryRenders.push({ name, input })
    if (missing.includes(name)) return null
    return { type: 'factory:' + name, props: { children: [], ...input } }
  }
}

function renderTree(node) {
  if (Array.isArray(node)) return node.flatMap(renderTree)
  if (node == null || typeof node === 'boolean') return []
  if (typeof node !== 'object') return [node]
  if (typeof node.type === 'function') return renderTree(node.type(node.props))
  return [{ ...node, children: renderTree(node.props.children) }]
}

function findNodes(tree, predicate) {
  return tree.flatMap(node => typeof node !== 'object' ? [] : [
    ...(predicate(node) ? [node] : []), ...findNodes(node.children, predicate),
  ])
}

function textOf(tree) {
  return tree.map(node => typeof node === 'object' ? textOf(node.children) : node).join('')
}

test('跨会话 relay 折叠时显示当前标题和首句，同时保留展开和跳转', async () => {
  const sessions = { 'session-sender': { displayTitle: '当前会话名' } }
  const h = await harness('relay-slot', { currentChat: true, sessions })
  try {
    h.client.apply(h.ctx)
    for (const [name, waking] of [['conversation.chat.turn-trigger.relay', true], ['conversation.chat.context.relay', false]]) {
      const index = h.registered.findIndex(entry => entry.name === name)
      assert.notEqual(index, -1)
      const selector = h.registered[index].select
      const data = { content: [{ type: 'text', text: '<dsh-agent-message>{"senderSessionId":"session-sender"}</dsh-agent-message>\n\n正文。后续详情。' }],
        time: 1000, source: { kind: 'dsh-agent-message', form: 'relay', senderSessionId: 'session-sender', senderTitle: '旧标题' } }
      assert.equal(selector({ message: { ...data, source: { kind: 'user' } } }), null)
      const matched = selector({ message: data })
      assert.equal(matched, data.source)
      const card = h.components[index]({ sessionId: 'session-recipient', message: data, matched, waking })
      const collapsed = renderTree(card)
      assert.match(textOf(collapsed), /来自当前会话名· 正文。/)
      assert.doesNotMatch(textOf(collapsed), /旧标题|后续详情|触发|子 Agent|dsh-agent-message/)
      const [link] = findNodes(collapsed, node => node.props.role === 'link')
      link.props.onClick()
      assert.equal(h.opened.at(-1), 'session-sender')
      const expanded = renderTree({ ...card, props: { ...card.props, disclosure: { expanded: true } } })
      for (const tree of [collapsed, expanded]) {
        const [section] = findNodes(tree, node => node.props.className === 'agent-msg-card')
        assert.equal(section.props['data-turn-start'], waking ? 'true' : undefined)
        const badges = findNodes(tree, node => node.props.className === 'agent-msg-turn-badge')
        assert.deepEqual(badges.map(node => textOf(node.children)), waking ? ['新一轮'] : [])
      }
      const [body] = findNodes(expanded, node => node.props.className === 'agent-msg-card-text')
      assert.equal(textOf(body.children), '正文。后续详情。')
      assert.equal(body.props.tabIndex, 0)
      assert.equal(body.props['aria-label'], '收件正文')
      assert.equal(textOf(expanded).includes('这条消息开启了本轮对话'), waking)
      assert.doesNotMatch(textOf(expanded), /dsh-agent-message|wrong/)
    }
  } finally {
    await h.restore()
  }
})

test('跨 Host 消息卡显示发送会话及 Host，避免打开同名本地会话', async () => {
  const host = 'aabbccdd'
  const from = `zr~${host}~session-sender`
  const h = await harness('cross-host-relay-slot', { currentChat: true, sessions: { 'session-sender': { displayTitle: '本地同 ID 会话' } } })
  try {
    h.client.apply(h.ctx)
    const index = h.registered.findIndex(entry => entry.name === 'conversation.chat.turn-trigger.relay')
    const message = {
      time: 1000,
      content: [{ type: 'text', text: `<dsh-agent-message>{"senderSessionId":"${from}"}</dsh-agent-message>\n\n远端正文。` }],
      source: { kind: 'dsh-agent-message', form: 'relay', senderSessionId: from, senderHostId: host, senderTitle: '远端会话' },
    }
    const matched = h.registered[index].select({ message })
    const card = renderTree(h.components[index]({ sessionId: 'session-target', message, matched, waking: true }))
    assert.match(textOf(card), /来自远端会话/)
    assert.equal(findNodes(card, n => n.props.className === 'agent-msg-host')[0].props['aria-label'], '来源主机 aabbccdd')
    assert.doesNotMatch(textOf(card), /本地同 ID 会话|dsh-agent-message|无法打开此会话/)
    assert.equal(findNodes(card, node => node.props.role === 'link').length, 0)
  } finally {
    await h.restore()
  }
})

test('跨 Host 卡片只使用 Zen 已验证且当前列出的地址，投递状态独立于打开权限', async () => {
  const hostId = 'aabbccdd'
  const nativeId = 'session-twin'
  const peerId = `zr~${hostId}~${nativeId}`
  const fingerprint = hostId + '00'.repeat(28)
  const owner = 'zr~12345678~session-owner'
  let address = peerId
  let verified = true
  const options = { currentChat: true, sessions: {
    [nativeId]: { title: '本机同 ID' }, [peerId]: { title: 'Zen 目录现名' },
  }, ids: [nativeId], zenSessionTargets: {
    openAddress: (host, id, key) => verified && host === hostId && id === nativeId &&
      (key === undefined || key === fingerprint) ? address : undefined,
    hostLabel: id => id === peerId ? '工作主机 B' : '本机',
  } }
  const h = await harness('verified-cross-host-cards', options)
  try {
    h.client.apply(h.ctx)
    const renderReceived = (sourceOverride = {}) => renderRelay(h, 'conversation.chat.context.relay', { sessionId: owner, message: {
      content: [{ type: 'text', text: '跨 Host 正文' }],
      source: { kind: 'dsh-agent-message', form: 'relay', senderSessionId: peerId, senderHostId: hostId,
        senderTitle: '投递时的发送方标题', senderHostFingerprint: fingerprint, ...sourceOverride },
    } })
    const renderTool = h.components[h.registered.findIndex(entry => entry.key === 'send_agent_message')]
    const renderSent = (phase, meta = {}) => renderTree(renderTool({ sessionId: owner, phase,
      block: { args: { complete: key => key === 'to', text: () => peerId },
        meta: { to: peerId, targetTitle: '投递时的收件方标题', targetHostId: hostId, ...meta } },
      useDisclosure: () => ({ expanded: false }),
    }))
    const links = tree => findNodes(tree, node => node.props.role === 'link')
    const verifyPlain = (tree, expected) => {
      assert.match(textOf(tree), expected)
      assert.doesNotMatch(textOf(tree), /无法打开此会话|本机同 ID|Zen 目录现名|工作主机 B/)
      assert.equal(links(tree).length, 0)
    }
    verifyPlain(renderReceived(), /投递时的发送方标题/)
    verifyPlain(renderSent('preparing'), /zr~aabbccdd~session-twin.*发送中/)
    verifyPlain(renderSent('result'), /投递时的收件方标题.*收件箱已接收/)

    options.ids.push(peerId)
    for (const tree of [renderReceived(), renderSent('preparing'), renderSent('result', { targetHostFingerprint: fingerprint })]) {
      assert.match(textOf(tree), /Zen 目录现名/)
      assert.match(findNodes(tree, n => n.props.className === 'agent-msg-host')[0].props['aria-label'], /主机 工作主机 B$/)
      assert.equal(links(tree).length, 1)
      links(tree)[0].props.onClick()
    }
    assert.deepEqual(h.opened, [peerId, peerId, peerId])
    verifyPlain(renderReceived({ senderHostFingerprint: hostId + 'ff'.repeat(28) }), /投递时的发送方标题/)
    verifyPlain(renderSent('result', { targetHostFingerprint: hostId + 'ff'.repeat(28) }), /收件箱已接收/)
    verifyPlain(renderReceived({ senderHostId: '12345678' }), /投递时的发送方标题/)

    const beforeRevocation = links(renderReceived())[0]
    verified = false
    beforeRevocation.props.onClick()
    assert.equal(h.opened.length, 3)
    verifyPlain(renderReceived(), /投递时的发送方标题/)
    verified = true
    address = nativeId
    links(renderReceived())[0].props.onClick()
    assert.equal(h.opened.at(-1), nativeId, 'Zen may verify that the sender is native to the presentation Host')
  } finally {
    await h.restore()
  }
})

test('主机图标使用经 Zen 验证的展示地址，别名和主题颜色与跳转权限分离', async () => {
  const remote = 'zr~1234abcd~target'
  const lookups = []
  let route = remote
  const style = { label: '工作机', path: 'M2 3h8v8H2Z', light: '#123456', dark: '#abcdef' }
  const h = await harness('host-appearance', {
    currentChat: true, sessions: { [remote]: { title: '检查' }, target: { title: '本地检查' } },
    zenSessionTargets: { openAddress: () => route, hostLabel: () => '目录名' },
    zenHostAppearance: { subscribe: () => () => {}, getSnapshot: id => { lookups.push(id); return style } },
  })
  try {
    h.client.apply(h.ctx)
    const component = h.components[h.registered.findIndex(entry => entry.key === 'send_agent_message')]
    const render = (to = 'zr~aabbccdd~target', sessionId = 'src') => renderTree(component({ sessionId,
      phase: 'result', block: { meta: { to, messageId: 'id-1', mode: 'steer', targetRuntimeStatus: 'running' } },
      useDisclosure: () => ({ expanded: true }) }))
    const card = render()
    assert.equal(lookups.at(-1), '1234abcd')
    assert.equal(findNodes(card, n => n.props.d === style.path).length, 2)
    assert.equal(findNodes(card, n => n.props['aria-label'] === '目标主机 工作机').length, 1)
    assert.match(textOf(card), /发往检查.*工作机.*投递详情.*投递模式.*steer.*running.*id-1/)
    assert.equal(findNodes(card, n => n.props['data-turn-start'] || n.props.className === 'agent-msg-turn-badge').length, 0)
    assert.equal(findNodes(card, n => n.props.className === 'agent-msg-card-receipt')[0].props.hidden, true)
    route = 'target'
    render()
    assert.equal(lookups.at(-1), 'local')
    render('target', 'zr~1234abcd~src')
    assert.equal(lookups.at(-1), '1234abcd')
    route = undefined
    lookups.length = 0
    const offline = render()
    assert.deepEqual(lookups, [])
    assert.doesNotMatch(textOf(offline), /工作机|目录名|本地检查/)
    assert.match(textOf(offline), /收件箱已接收.*aabbccdd/)
    assert.equal(findNodes(offline, n => n.props.role === 'link').length, 0)
  } finally {
    await h.restore()
  }
})

test('发送中只显示扫光状态，长短消息和旧记录展开后都保留完整正文', async () => {
  const h = await harness('delivery-card', { currentChat: true, locale: 'en', sessions: { to: { title: 'Review' } } })
  try {
    h.client.apply(h.ctx)
    const component = h.components[h.registered.findIndex(entry => entry.key === 'send_agent_message')]
    const render = (content, phase, over = {}) => renderTree(component({ sessionId: 'src', phase,
      block: { args: { complete: () => true, text: key => key === 'to' ? 'to' : content },
        meta: { messageId: 'receipt-1' }, ...over }, useDisclosure: () => ({ expanded: true }) }))
    for (const text of ['Done.', 'First.\n① Keep this list.\n② ' + '正文'.repeat(1024)]) {
      const pending = render(text, 'running')
      assert.equal(textOf(findNodes(pending, n => n.props.className === 'agent-msg-card-text')), text)
      assert.equal(textOf(findNodes(pending, n => n.props.className === 'agent-msg-card-status')), 'Sending')
      assert.doesNotMatch(textOf(pending), /Accepted by inbox|receipt-1/)
      assert.equal(findNodes(pending, n => n.props['aria-label'] === 'Waiting for the inbox receipt')[0].props.disabled, true)
      const result = render(text, 'result')
      assert.equal(textOf(findNodes(result, n => n.props.className === 'agent-msg-card-text')), text)
      assert.match(textOf(result), /Accepted by inbox/)
      const failed = render(text, 'result', { isError: true, error: { code: 'interrupted' } })
      assert.match(textOf(failed), /Sending was interrupted/)
      assert.doesNotMatch(textOf(failed), /Accepted by inbox|receipt-1/)
    }
  } finally {
    await h.restore()
  }
})

test('消息卡时间使用浏览器本地日期和 Chat 词条，当天省略日期，跨年保留年份', async () => {
  const now = Date.now
  const previousZone = process.env.TZ
  process.env.TZ = 'America/New_York'
  const options = { currentChat: true, locale: 'zh' }
  const consulted = []
  options.bindLocale = namespace => (key, { y, m, d }) => {
    consulted.push([namespace, key])
    if (options.locale === 'zh') return key === 'clock.md' ? `${m}月${d}日` : `${y}年${m}月${d}日`
    return key === 'clock.md' ? `${m}/${d}` : `${y}-${m}-${d}`
  }
  let h
  try {
    h = await harness('message-clock', options)
    h.client.apply(h.ctx)
    const render = (time, kind = 'dsh-agent-message') => {
      const source = { kind, form: 'relay', senderSessionId: 'session-sender' }
      const message = { time, source, content: [{ type: 'text', text: '正文。' }] }
      const tree = renderRelay(h, 'conversation.chat.context.relay', { sessionId: 'session-recipient', message, waking: false })
      return findNodes(tree, node => node.type === 'time')[0]
    }
    // At this instant UTC is already December 2, but the browser is still on December 1.
    Date.now = () => Date.parse('2026-12-02T04:50:00Z')
    const today = Date.parse('2026-12-02T00:52:00Z')
    const todayClock = render(today)
    assert.equal(textOf(todayClock.children), '19:52')
    assert.equal(todayClock.props.dateTime, '2026-12-02T00:52:00.000Z')
    assert.equal(consulted.length, 0)
    assert.equal(textOf(render(Date.parse('2026-12-01T00:52:00Z'), 'agent-message').children), '11月30日 19:52')
    assert.equal(textOf(render(Date.parse('2025-12-31T14:05:00Z')).children), '2025年12月31日 09:05')
    assert.deepEqual(consulted, [['chat', 'clock.md'], ['chat', 'clock.ymd']])
    options.locale = 'en'
    assert.equal(textOf(render(Date.parse('2026-12-01T00:52:00Z')).children), '11/30 19:52')
    assert.equal(textOf(render(Date.parse('2025-12-31T14:05:00Z')).children), '2025-12-31 09:05')
    // Spring-forward day has 23 hours. A timestamp 23h30 earlier is on the preceding local date.
    Date.now = () => Date.parse('2026-03-09T03:45:00Z')
    assert.equal(textOf(render(Date.parse('2026-03-08T04:15:00Z')).children), '3/7 23:15')
    assert.equal(render(Infinity), undefined)
    assert.equal(render(9e15), undefined)
    assert.equal(render(null), undefined)
  } finally {
    Date.now = now
    if (previousZone === undefined) delete process.env.TZ
    else process.env.TZ = previousZone
    await h?.restore()
  }
})

test('typed 收件按消息所属 Zen Host 跳转，拒绝其他 Host、同名会话和残留目录行', async () => {
  const sender = 'zen-conversation-54c025b5-fa0c-43c1-8a66-5ed4d0bfe181'
  const recipient = 'zr~b9e78f8e~session-4780b60f-a06a-4cfd-a006-3ae9e8cb1f2e'
  const target = `zr~b9e78f8e~${sender}`
  const remoteTwin = `zr~ffffffff~${sender}`
  const ids = [sender, remoteTwin, 'session-same-title']
  const options = { currentChat: true, phase: 'pending', ids, sessions: {
    [sender]: { title: '本机同 ID' }, [remoteTwin]: { title: '另一 Host 同 ID' },
    'session-same-title': { title: '投递时标题' },
  } }
  const h = await harness('typed-remote-sender', options)
  try {
    h.client.apply(h.ctx)
    const message = { content: [{ type: 'text', text: '正文' }], time: 1000 }
    for (const name of ['conversation.chat.turn-trigger.relay', 'conversation.chat.context.relay']) {
      const index = h.registered.findIndex(entry => entry.name === name)
      const render = (senderSessionId = sender, sessionId = recipient) => {
        const data = { ...message, source: { kind: 'dsh-agent-message', form: 'relay', senderSessionId, senderTitle: '投递时标题' } }
        const matched = h.registered[index].select({ message: data })
        return renderTree(h.components[index]({ message: data, matched, sessionId }))
      }
      const links = tree => findNodes(tree, node => node.props.role === 'link')
      options.phase = 'pending'
      const pending = render()
      assert.match(textOf(pending), /投递时标题.*正在加载会话目录/)
      assert.equal(links(pending).length, 0)
      options.phase = 'ready'
      const unlisted = render()
      assert.match(textOf(unlisted), /投递时标题/)
      assert.doesNotMatch(textOf(unlisted), /无法打开此会话|本机同 ID|另一 Host 同 ID/)
      assert.match(textOf(render('missing', 'local-owner')), /无法打开此会话/)
      assert.equal(links(unlisted).length, 0)
      options.sessions[target] = { title: '修改协调者的发送方' }
      ids.push(target)
      const available = render()
      assert.match(textOf(available), /修改协调者的发送方/)
      links(available)[0].props.onClick()
      assert.equal(h.opened.at(-1), target)
      const openedCount = h.opened.length
      ids.pop()
      const staleUpdates = []
      options.onState = value => staleUpdates.push(value)
      links(available)[0].props.onClick()
      delete options.onState
      assert.deepEqual(staleUpdates, [], '旧链接不能留下重连后仍显示的失败状态')
      assert.equal(h.opened.length, openedCount)
      const disconnected = render()
      assert.equal(links(disconnected).length, 0)
      assert.doesNotMatch(textOf(disconnected), /无法打开此会话/)
      ids.push(target)
      links(render())[0].props.onClick()
      assert.equal(h.opened.length, openedCount + 1)
      assert.equal(h.opened.at(-1), target)
      ids.pop()
      assert.equal(links(render(remoteTwin)).length, 0)
      assert.equal(links(render(sender, null)).length, 0)
      delete options.sessions[target]
    }
  } finally {
    await h.restore()
  }
})

test('收发卡片分开展示发送中、收件箱接纳和失败，详情保留正文、原因和回执', async () => {
  const updates = []
  const h = await harness('tool-slot', { currentChat: true, onState: next => updates.push(next) })
  try {
    h.client.apply(h.ctx)
    const index = h.registered.findIndex(entry => entry.name === 'tool.call.toolview' && entry.key === 'send_agent_message')
    assert.notEqual(index, -1)
    const component = h.components[index]
    const useDisclosure = () => ({ expanded: true })
    const block = { args: { complete: () => true, text: key => ({ to: 'session-target', content: '原始正文' })[key] }, time: 1000 }
    const pending = textOf(renderTree(component({ phase: 'preparing', block, useDisclosure })))
    assert.match(pending, /发送中/)
    assert.doesNotMatch(pending, /已接收|原始正文/)
    const accepted = renderTree(component({ phase: 'result', block: { ...block,
      meta: { messageId: 'message-123', mode: 'steer', targetRuntimeStatus: 'idle', showTechnicalDetails: false },
    }, useDisclosure }))
    assert.match(textOf(accepted), /收件箱已接收.*原始正文.*message-123/)
    assert.doesNotMatch(textOf(accepted), /投递模式/)
    const [body] = findNodes(accepted, node => node.props.className === 'agent-msg-card-text')
    assert.equal(textOf(body.children), '原始正文')
    assert.equal(body.props.tabIndex, 0)
    assert.equal(body.props['aria-label'], '发件正文')
    const [copy] = findNodes(accepted, node => node.type === 'button' && node.props['aria-label'] === '复制消息 ID')
    const clipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
    const copied = []
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async value => copied.push(value) } })
    try {
      await copy.props.onClick()
      assert.deepEqual(copied, ['message-123'])
      assert.equal(updates.at(-1), 'copied')
      Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: undefined })
      await copy.props.onClick()
      assert.deepEqual(updates.slice(-2), [true, 'failed'], 'manual selection opens automatically when the clipboard is unavailable')
    } finally {
      if (clipboard) Object.defineProperty(globalThis.navigator, 'clipboard', clipboard)
      else delete globalThis.navigator.clipboard
    }
    const failed = textOf(renderTree(component({ phase: 'result', block: { ...block, isError: true,
      content: [{ type: 'text', text: '目标会话已归档。' }], meta: { messageId: 'message-123' },
    }, useDisclosure })))
    assert.match(failed, /发送消息失败.*目标会话已归档/)
    assert.doesNotMatch(failed, /已接收|message-123/)
  } finally {
    await h.restore()
  }
})

test('发件按当前 Zen Host 解析目标，旧记录随正确会话目录更新', async () => {
  const raw = 'zen-conversation-9ac6dc7b-6a77-49a6-a09a-f7b44f0c2209'
  const target = `zr~1234abcd~${raw}`
  const sessions = { [raw]: { title: '本机同 ID' }, [`zr~ffffffff~${raw}`]: { title: '另一 Host 同 ID' } }
  const calls = []
  const projections = {}
  const options = { currentChat: true, sessions, projections, phase: 'pending',
    refreshProjections: async id => { calls.push(id) },
  }
  const h = await harness('host-scoped-target', options)
  try {
    h.client.apply(h.ctx)
    const renderCard = h.components[h.registered.findIndex(entry => entry.key === 'send_agent_message')]
    const block = { args: { complete: key => key === 'to', text: () => raw }, time: 1000 }
    const render = (over = {}, sessionId = 'zr~1234abcd~source') => renderTree(renderCard({
      phase: 'result', block: { ...block, ...over }, sessionId, useDisclosure: () => ({ expanded: false }),
    }))
    const initial = render()
    assert.match(textOf(initial), new RegExp(raw))
    assert.doesNotMatch(textOf(initial), /本机同 ID|另一 Host 同 ID/)
    assert.match(textOf(initial), /正在加载会话目录/)
    assert.equal(findNodes(initial, node => node.props.role === 'link').length, 0)
    assert.deepEqual(calls, [])
    options.phase = 'ready'
    sessions[target] = { displayTitle: 'workspace' }
    const available = render()
    assert.match(textOf(available), /workspace/)
    assert.deepEqual(calls, [target])
    findNodes(available, node => node.props.role === 'link')[0].props.onClick()
    assert.deepEqual(h.opened, [target])
    projections[target] = { values: { title: 'dsh-worker' } }
    assert.match(textOf(render()), /dsh-worker/)
    sessions[target] = { title: 'dsh-worker renamed', displayTitle: 'dsh-worker renamed' }
    assert.match(textOf(render()), /dsh-worker renamed/)
    const failure = render({ isError: true, content: [{ type: 'text', text: '已归档' }] })
    assert.match(textOf(failure), /dsh-worker renamed.*发送消息失败/)
    assert.match(textOf(render({}, 'local-source')), /本机同 ID/)
    delete sessions[target]
    delete projections[target]
    const resultOnly = render({ args: { complete: () => false }, meta: { to: raw, targetTitle: '投递时标题', messageId: 'receipt-1' } })
    assert.match(textOf(resultOnly), /投递时标题/)
    assert.doesNotMatch(textOf(resultOnly), /无法打开此会话|本机同 ID|另一 Host 同 ID/)
    assert.equal(findNodes(resultOnly, node => node.props.role === 'link').length, 0)
    findNodes(available, node => node.props.role === 'link')[0].props.onClick()
    assert.deepEqual(h.opened, [target])
    sessions[target] = { title: '恢复访问' }
    findNodes(render(), node => node.props.role === 'link')[0].props.onClick()
    assert.deepEqual(h.opened, [target, target])
    const virtualInput = `zr~ffffffff~${raw}`
    const invalid = render({ isError: true, args: { complete: () => true, text: () => virtualInput } })
    assert.match(textOf(invalid), /发送消息失败/)
    assert.equal(findNodes(invalid, node => node.props.role === 'link').length, 0)
    assert.doesNotMatch(textOf(invalid), /另一 Host 同 ID/)
  } finally {
    await h.restore()
  }
})

test('session_send_message 在两处 relay 卡片都按独立会话跳转，不显示子代理标签', async () => {
  const h = await harness('native-session-relay', { currentChat: true, sessions: { 'peer-id': { displayTitle: '独立会话' } } })
  try {
    h.client.apply(h.ctx)
    const message = {
      source: { kind: 'agent-message', form: 'relay', senderSessionId: 'peer-id' },
      content: [{ type: 'text', text: 'Session peer-id sent a message: ' }, { type: 'text', text: '请复核。' }],
    }
    for (const slot of ['conversation.chat.turn-trigger.relay', 'conversation.chat.context.relay']) {
      const tree = renderRelay(h, slot, { sessionId: 'local', message, waking: false })
      assert.match(textOf(tree), /来自独立会话/)
      assert.match(textOf(tree), /请复核。/)
      assert.doesNotMatch(textOf(tree), /子 Agent|Session peer-id/)
      const [link] = findNodes(tree, node => node.props.role === 'link')
      link.props.onClick()
      assert.equal(h.opened.at(-1), 'peer-id')
    }
  } finally {
    await h.restore()
  }
})

test('原生 relay 共用卡片并按持久发送方 ID 跳转，展开保留真实正文', async () => {
  const source = { kind: 'agent-message', form: 'relay', senderSessionId: 'child-id' }
  const openedAside = []
  const stateUpdates = []
  let childState = { openState: 'open', removed: false }
  const projections = { 'child-id': { state: 'ready', values: { subagent: { mode: 'continuable' } } } }
  const h = await harness('native-relay', { currentChat: true, ids: ['root-id'], sessions: { 'root-id': { title: '会话标题' } }, projections,
    onState: next => stateUpdates.push(next), openChild: () => childState,
    sidebar: { owner: 'root-id', open: (...args) => openedAside.push(args) },
    subagentAddress: id => id === 'child-id' ? { childSessionId: id, parentSessionId: 'root-id', mode: 'continuable' } : undefined })
  try {
    h.client.apply(h.ctx)
    const content = [{ type: 'text', text: 'Agent reviewer/checker sent a message: ' },
      { type: 'text', text: 'Agent lead sent a message: 这是业务正文。继续处理。' }]
    const props = { sessionId: 'root-id', message: { source, content, time: 1000 }, waking: true }
    const tree = renderRelay(h, 'conversation.chat.turn-trigger.relay', props)
    assert.match(textOf(tree), /来自reviewer\/checker子 Agent· Agent lead sent a message: 这是业务正文。/)
    assert.match(textOf(tree), /继续处理。.*这条消息开启了本轮对话/)
    assert.doesNotMatch(textOf(tree), /reviewer\/checker sent a message:/)
    await findNodes(tree, node => node.props.role === 'link')[0].props.onClick()
    assert.deepEqual(h.opened, [])
    assert.deepEqual(openedAside, [['dsh-resource://subagentchat/session/child-id?parent=root-id&mode=continuable',
      { kind: 'subagentchat', preferNewPane: true }]])
    // The history can disappear after the directory projection advertised it.
    childState = { openState: 'error', removed: true }
    await findNodes(tree, node => node.props.role === 'link')[0].props.onClick()
    assert.equal(openedAside.length, 1)
    assert.equal(stateUpdates.at(-1), 'child-id')
    projections['child-id'] = { state: 'ready', values: {} }
    const deleted = renderRelay(h, 'conversation.chat.turn-trigger.relay', props)
    assert.match(textOf(deleted), /来自reviewer\/checker/)
    assert.doesNotMatch(textOf(deleted), /无法打开此会话/)
    assert.equal(findNodes(deleted, node => node.props.role === 'link').length, 0)
    const lead = renderRelay(h, 'conversation.chat.turn-trigger.relay', { ...props, sessionId: 'child-id',
      message: { ...props.message, source: { ...source, senderSessionId: 'root-id' },
        content: [{ type: 'text', text: 'Agent lead sent a message: ' }, { type: 'text', text: '继续处理。' }] } })
    assert.doesNotMatch(textOf(lead), /会话标题|子 Agent/)
    await findNodes(lead, node => node.props.role === 'link')[0].props.onClick()
    assert.deepEqual(h.opened, ['root-id'])
    const old = renderRelay(h, 'conversation.chat.context.relay', { ...props, waking: false, message: { source, time: 1000 } }, { expanded: false })
    assert.equal(findNodes(old, node => node.props.className === 'agent-msg-card-preview').length, 0)
    assert.match(textOf(old), /来自child-id子 Agent/)
  } finally {
    await h.restore()
  }
})

test('原生发件用实际调用参数与子 Agent 目录，保留原工具详情和失败状态', async () => {
  const catalog = (id, name) => ({ values: { subagentCatalog: [{ id, name, mode: 'continuable' }] } })
  const root = 'zr~1234abcd~root-id'
  const reviewer = 'zr~1234abcd~reviewer-id'
  const checker = 'zr~1234abcd~checker-id'
  const projections = { [root]: catalog(reviewer, 'reviewer') }
  const lookups = []
  const openedAside = []
  const sessions = { [root]: {}, [reviewer]: { origin: 'subagent', parentId: root },
    [checker]: { origin: 'subagent', parentId: reviewer }, 'reviewer/checker': { title: '本机同名会话' },
    'zr~1234abcd~unrelated': { title: '同一 Host 的其他会话' } }
  const subagentAddress = id => sessions[id]?.parentId ? { childSessionId: id, parentSessionId: sessions[id].parentId, mode: 'continuable' } : undefined
  const h = await harness('native-send', { currentChat: true, sessions, ids: [root], projections, subagentAddress,
    refreshProjections: async id => { lookups.push(id) },
    sidebar: { owner: root, open: (...args) => openedAside.push(args) } })
  try {
    h.client.apply(h.ctx)
    const index = h.registered.findIndex(entry => entry.name === 'tool.call.toolview' && entry.key === 'send_message')
    assert.equal(h.registered[index].priority, -10)
    const renderCard = h.components[index]
    const args = fields => ({ complete: key => Object.hasOwn(fields, key), text: key => fields[key] })
    const block = { args: args({ agent: 'reviewer/checker', message: '第一句。第二句。' }), callTime: 1000, time: 2000,
      content: [{ type: 'text', text: 'message delivered to agent reviewer/checker' }] }
    let inspected = false
    const render = (over = {}, phase = 'result', expanded = true) => renderTree(renderCard({
      sessionId: root, toolName: 'send_message', phase, block: { ...block, ...over },
      inspect: () => { inspected = true }, useDisclosure: () => ({ expanded }),
    }))
    const pendingDirectory = render()
    assert.deepEqual(lookups, [reviewer])
    assert.equal(findNodes(pendingDirectory, node => node.props.role === 'link').length, 0)
    assert.doesNotMatch(textOf(pendingDirectory), /无法打开此会话/)
    projections[reviewer] = catalog(checker, 'checker')
    render()
    assert.deepEqual(lookups, [reviewer, checker])
    projections[checker] = { state: 'ready', values: { subagent: { mode: 'continuable' } } }
    const accepted = render()
    assert.match(textOf(accepted), /reviewer\/checker.*子 Agent· 第一句。.*已发送.*第一句。第二句。.*message delivered to agent reviewer\/checker/)
    assert.doesNotMatch(textOf(accepted), /收件箱已接收/)
    assert.doesNotMatch(textOf(accepted), /本机同名会话/)
    assert.equal(findNodes(accepted, n => n.props['aria-label'] === '复制消息 ID').length, 0)
    assert.equal(findNodes(accepted, node => node.type === 'time')[0].props.dateTime, new Date(1000).toISOString())
    await findNodes(accepted, node => node.props.role === 'link')[0].props.onClick()
    const nativeAddress = `dsh-resource://subagentchat/session/${encodeURIComponent(checker)}?${new URLSearchParams({ parent: reviewer, mode: 'continuable' })}`
    assert.deepEqual(openedAside, [[nativeAddress, { kind: 'subagentchat', preferNewPane: true }]])
    assert.deepEqual(h.opened, [])
    findNodes(accepted, node => node.props.className === 'agent-msg-card-inspect')[0].props.onClick()
    assert.equal(inspected, true)

    const legacy = render({ args: args({ agent_id: 'checker-id' }), content: [] })
    assert.equal(findNodes(legacy, node => node.props.className === 'agent-msg-card-preview').length, 0)
    await findNodes(legacy, node => node.props.role === 'link')[0].props.onClick()
    const legacyVirtual = render({ args: args({ agent_id: checker }), content: [] })
    await findNodes(legacyVirtual, node => node.props.role === 'link')[0].props.onClick()
    assert.deepEqual(openedAside.map(([address]) => address), [nativeAddress, nativeAddress, nativeAddress])
    const oldTeamReceipt = render({ args: args({ target: 'reviewer/checker', message: '历史正文。' }),
      content: [{ type: 'text', text: '{"messageId":"message-demo-team-1","status":"accepted"}' }] })
    assert.match(textOf(oldTeamReceipt), /reviewer\/checker.*历史正文。.*message-demo-team-1/)
    const failed = render({ isError: true, content: [{ type: 'text', text: '目标已归档。' }] })
    assert.match(textOf(failed), /子 Agent· 第一句。.*发送消息失败.*目标已归档。/)
    assert.doesNotMatch(textOf(failed), /收件箱已接收|已发送/)
    assert.equal(findNodes(failed, n => n.props['aria-label'] === '复制消息 ID').length, 0)
    assert.match(textOf(render({}, 'preparing', false)), /发送中/)
    assert.doesNotMatch(textOf(render({}, 'preparing', false)), /第一句。|收件箱已接收/)
    const unrelated = render({ args: args({ agent: 'unrelated' }), isError: true })
    assert.equal(findNodes(unrelated, node => node.props.role === 'link').length, 0)
    assert.doesNotMatch(textOf(unrelated), /无法打开此会话/)
    projections[checker] = { state: 'error', error: { code: 'subagent/not-found' }, values: {} }
    assert.equal(findNodes(render(), node => node.props.role === 'link').length, 0)
    projections[reviewer] = catalog('zr~ffffffff~checker-id', 'checker')
    assert.equal(findNodes(render(), node => node.props.role === 'link').length, 0)
  } finally {
    await h.restore()
  }
})

function dispatch(listeners, type, event) {
  const entry = listeners.filter((item) => item.type === type).pop()
  assert.ok(entry, `no ${type} listener registered`)
  entry.handler(event)
}

function senderEvent(link) {
  const target = new FakeElement('span')
  target.closest = (selector) => (link.matches(selector) ? link : null)
  const event = {
    target,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() { event.defaultPrevented = true },
    stopPropagation() { event.propagationStopped = true },
  }
  return event
}

test('会话或语言变化只刷新已识别的发送方链接，不重新扫描整个页面', async () => {
  const h = await harness('refresh')
  try {
    h.client.apply(h.ctx)
    queries.length = 0
    h.sessionSubscribers[0]()
    h.localeSubscribers[0]()

    assert.deepEqual(queries.filter(({ root }) => root === h.body), [])
  } finally {
    await h.restore()
  }
})

test('注入 0.2.2 的运行时服务，只注册插件页配置表单', async () => {
  const h = await harness('inject')
  try {
    assert.deepEqual(h.client.inject, ['slots', 'sessions', 'uiWorkspace', 'locale'])
    h.client.apply(h.ctx)

    assert.equal(h.registered.length, 1)
    assert.equal(h.registered[0].name, 'plugins.bundle.config')
    assert.equal(h.registered[0].key, 'dsh-agent-message')
    assert.equal(typeof h.registered[0].inject, 'function')
  } finally {
    await h.restore()
  }
})

test('configForms 缺失时跳过插件配置入口，其余 Client 能力不受影响', async () => {
  const h = await harness('no-config-forms', { lackingConfigForms: true })
  try {
    h.client.apply(h.ctx)
    assert.equal(h.registered.length, 0)
    assert.equal(h.components.length, 0)
    assert.equal(h.observers.length, 1)
  } finally {
    await h.restore()
  }
})

test('0.2.2 插件详情页渲染 Host Config 开关并写入 settings 文档', async () => {
  const h = await harness('config-form')
  try {
    h.client.apply(h.ctx)

    const configComponent = h.components[0]
    const injected = h.registered[0].inject()
    assert.deepEqual(h.configNamespaces, ['agent-message'])
    assert.equal(injected.liveForm, h.configForm)

    assert.equal(configComponent({ view: 'summary' }), null)

    const page = configComponent({ view: 'page', liveForm: injected.liveForm })
    assert.equal(page.type, 'div')
    const [title, bodyElement] = page.props.children[0]
    assert.equal(title.type, 'h4')
    assert.equal(typeof bodyElement.type, 'function')
    const body = bodyElement.type(bodyElement.props)
    const [toggle] = body.props.children[0]
    assert.equal(toggle.type, 'label')
    const [input] = toggle.props.children[0]
    assert.equal(input.type, 'input')
    assert.equal(input.props.checked, true)
    assert.equal(input.props.disabled, false)
    await input.props.onChange({ target: { checked: false } })
    assert.deepEqual(h.configWrites, [{ field: 'showTechnicalDetails', value: false }])
  } finally {
    await h.restore()
  }
})

test('点击或键盘激活旧版发送方链接只打开所属 Zen Host 的精确 ID', async () => {
  const id = 'zen-conversation-sender'
  const targetId = `zr~b9e78f8e~${id}`
  const options = { phase: 'pending', sessions: {
    [targetId]: { title: '实际发送方' }, [id]: { title: '本机同 ID' }, 'session-unrelated': { title: '实际发送方' },
  } }
  const h = await harness('navigate', options)
  try {
    h.client.apply(h.ctx)

    const relay = mountLegacyRelay(h, `zr~b9e78f8e~session-recipient`, id)
    const link = relay.querySelector('[data-context-relay-sender]')
    assert.equal(link.getAttribute('role'), null)
    assert.match(link.textContent, /正在加载会话目录/)
    options.phase = 'ready'
    h.sessionSubscribers[0]()
    assert.equal(link.getAttribute('role'), 'link')
    assert.match(link.textContent, /实际发送方/)
    assert.doesNotMatch(link.textContent, /本机同 ID/)

    const click = senderEvent(link)
    dispatch(h.listeners, 'click', click)
    assert.deepEqual(h.opened, [targetId])
    assert.equal(click.defaultPrevented, true)
    assert.equal(click.propagationStopped, true)

    const keydown = senderEvent(link)
    keydown.key = 'Enter'
    dispatch(h.listeners, 'keydown', keydown)
    assert.deepEqual(h.opened, [targetId, targetId])

    options.ids = [id, 'session-unrelated']
    dispatch(h.listeners, 'click', senderEvent(link))
    assert.deepEqual(h.opened, [targetId, targetId])
    assert.equal(link.getAttribute('role'), null)
    assert.equal(link.getAttribute('tabindex'), null)
    assert.match(link.textContent, /实际发送方/)
    assert.doesNotMatch(link.textContent, /无法打开此会话/)
    dispatch(h.listeners, 'keydown', keydown)
    assert.deepEqual(h.opened, [targetId, targetId])
    options.ids.push(targetId)
    h.sessionSubscribers[0]()
    assert.equal(link.getAttribute('role'), 'link')
    assert.equal(link.getAttribute('tabindex'), '0')
  } finally {
    await h.restore()
  }
})

test('uiWorkspace 缺失时发送方跳转静默降级', async () => {
  const h = await harness('degrade', { lackingWorkspace: true, sessions: { 'session-sender': {} } })
  try {
    h.client.apply(h.ctx)

    const relay = mountLegacyRelay(h, 'session-recipient', 'session-sender')
    const link = relay.querySelector('[data-context-relay-sender]')
    const event = senderEvent(link)
    dispatch(h.listeners, 'click', event)

    assert.deepEqual(h.opened, [])
    assert.equal(link.getAttribute('role'), null)
    assert.equal(event.defaultPrevented, false)
  } finally {
    await h.restore()
  }
})

/** 支持属性/类选择器的最小树节点，用于验证 0.2.x turn-trigger 渲染路径。 */
class FakeNode extends FakeElement {
  constructor(tagName = 'div') {
    super(tagName)
    this.children = []
    this.selectorMatches = []
    this.closestMap = {}
  }

  matches(selector) { return this.selectorMatches.includes(selector) || matchesSelector(this, selector) }

  closest(selector) { return this.matches(selector) ? this : (this.closestMap[selector] ?? this.parentElement?.closest(selector) ?? null) }

  appendChild(child) { child.parentElement = this; this.children.push(child); return child }

  insertBefore(child, reference) {
    child.parentElement = this
    const index = this.children.indexOf(reference)
    this.children.splice(index < 0 ? this.children.length : index, 0, child)
    return child
  }

  querySelector(selector) { return this.findAll(selector)[0] ?? null }

  querySelectorAll(selector) { return this.findAll(selector) }

  findAll(selector) {
    const found = []
    const visit = (node) => {
      for (const child of node.children ?? []) {
        if (matchesSelector(child, selector)) found.push(child)
        visit(child)
      }
    }
    visit(this)
    return found
  }
}

function matchesSelector(node, selector) {
  const attribute = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(selector)
  if (attribute !== null) {
    const value = node.attributes?.get(attribute[1])
    return attribute[2] === undefined ? value !== undefined : value === attribute[2]
  }
  const className = /^\.([a-z-]+)$/.exec(selector)
  if (className !== null) return node.classList.contains(className[1])
  return false
}

function mountLegacyRelay(h, conversationId, senderId) {
  const conversation = new FakeNode()
  if (conversationId) conversation.setAttribute('data-conversation-session', conversationId)
  const relay = new FakeNode()
  relay.setAttribute('data-context-form', 'relay')
  const text = new FakeNode('pre')
  text.setAttribute('data-context-text', '')
  text.textContent = `<dsh-agent-message>${JSON.stringify({ senderSessionId: senderId })}</dsh-agent-message>\n\n正文`
  relay.appendChild(text)
  conversation.appendChild(relay)
  h.observers[0].callback([{ addedNodes: [conversation], removedNodes: [] }])
  return relay
}

test('注入 relay 使用独立的滚动正文，其他注入来源保持原样', async () => {
  const h = await harness('injected-card', { sessions: { 'session-sender': {} } })
  try {
    h.client.apply(h.ctx)
    const payload = '第一行 **Markdown 保持原文**\n' + '/very-long-path'.repeat(60) + '\n' + '长中文正文\n'.repeat(100)
    const text = new FakeNode('pre')
    text.setAttribute('data-context-text', '')
    text.textContent = '<dsh-agent-message>{"senderSessionId":"session-sender"}</dsh-agent-message>\n\n' + payload
    const body = new FakeNode()
    body.setAttribute('data-context-injection-body', '')
    body.setAttribute('data-context-form', 'relay')
    body.setAttribute('data-conversation-session', 'session-recipient')
    body.appendChild(text)
    const other = new FakeNode()
    other.setAttribute('data-context-injection-body', '')
    other.setAttribute('data-context-form', 'relay')
    const otherText = new FakeNode('pre')
    otherText.setAttribute('data-context-text', '')
    otherText.textContent = 'Other plugin relay'
    other.appendChild(otherText)
    const added = { addedNodes: [body, other], removedNodes: [] }
    h.observers[0].callback([added])
    h.observers[0].callback([added]) // The protocol header has already been removed.

    assert.equal(text.textContent, payload)
    assert.equal(body.getAttribute('data-agent-msg-relay-card'), 'true')
    assert.equal(body.hasAttribute('data-turn-trigger'), false)
    assert.equal(text.getAttribute('tabindex'), '0')
    assert.equal(body.querySelectorAll('[data-context-relay-sender]').length, 1)
    const sender = body.querySelector('[data-context-relay-sender]')
    assert.equal(sender.getAttribute('role'), 'link')
    assert.equal(sender.dataset.agentMsgSessionId, 'session-sender')
    assert.equal(other.hasAttribute('data-agent-msg-relay-card'), false)
    assert.equal(otherText.hasAttribute('tabindex'), false)
    assert.equal(otherText.textContent, 'Other plugin relay')
  } finally {
    await h.restore()
  }
})

test('0.2.x turn-trigger 里的 relay 被剥离协议头并补出发送方链接', async () => {
  const h = await harness('trigger', { sessions: { 'session-sender': {} } })
  try {
    h.client.apply(h.ctx)

    const text = new FakeNode('pre')
    text.setAttribute('data-context-text', '')
    text.textContent = '<dsh-agent-message>{"senderSessionId":"session-sender"}</dsh-agent-message>\n\n端到端正文'
    const content = new FakeNode('div')
    content.appendChild(text)
    const bodyNode = new FakeNode('div')
    bodyNode.appendChild(content)
    const row = new FakeNode('section')
    row.setAttribute('data-turn-trigger', '')
    row.setAttribute('data-conversation-session', 'session-recipient')
    row.appendChild(bodyNode)

    assert.equal(h.observers.length, 1)
    h.observers[0].callback([{ addedNodes: [bodyNode], removedNodes: [] }])

    assert.equal(text.textContent, '端到端正文')
    assert.equal(text.dataset.agentMsgRelayBody, 'true')
    assert.equal(text.hasAttribute('tabindex'), false)
    assert.equal(row.getAttribute('data-agent-msg-relay-card'), 'true')
    const line = content.children.find((child) => child.hasAttribute?.('data-context-relay-sender') === true)
    assert.ok(line, 'sender line must be inserted above the relay body')
    assert.equal(line.dataset.agentMsgSessionId, 'session-sender')
    assert.equal(line.getAttribute('role'), 'link')
    assert.match(line.textContent, /session-sender/)
  } finally {
    await h.restore()
  }
})

const PNG = { attachmentId: 'sha256:' + 'a1'.repeat(32), mediaType: 'image/png', bytes: 120, width: 640, height: 480, name: 'shot.png' }
const JPEG = { attachmentId: 'sha256:' + 'b2'.repeat(32), mediaType: 'image/jpeg', bytes: 90, width: 320, height: 240 }
const relaySource = { kind: 'dsh-agent-message', form: 'relay', senderSessionId: 'session-sender', senderTitle: '发送方' }

/** 按 Core 的 Factory seat 调用记录取第一条 gallery 调用（conversation.images.content）。 */
function galleryCalls(h) {
  return h.factoryRenders.filter((call) => call.name === 'conversation.images.content')
}

/**
 * 渲染一个已匹配的收件 relay 卡片。RelayCard 自己持有 disclosure 状态，所以展开态沿用
 * 既有 relay 测试的做法：对返回的卡片元素覆盖 disclosure 后再渲染。
 * @param h - harness。
 * @param slotName - relay 链 slot 名。
 * @param props - message / sessionId / waking。
 * @param options.expanded - 是否展开。
 * @param options.missing - 未注册的 Factory 名（模拟未挂载 ui-attachment）。
 */
function renderRelay(h, slotName, props, { expanded = true, missing = [] } = {}) {
  const index = h.registered.findIndex(entry => entry.name === slotName)
  const matched = h.registered[index].select({ message: props.message })
  const card = h.components[index]({ ...props, matched, renderFactorySlot: factorySeat(h.factoryRenders, missing) })
  return renderTree(expanded ? { ...card, props: { ...card.props, disclosure: { expanded: true } } } : card)
}

test('收件 relay 的原生 image parts 只在展开后经 Core 画廊按序惰性加载', async () => {
  const h = await harness('relay-images', { currentChat: true, sessions: { 'session-sender': {} },
    imageUrls: { [PNG.attachmentId]: 'blob:png', [JPEG.attachmentId]: 'blob:jpeg' } })
  try {
    h.client.apply(h.ctx)
    const message = { time: 1000, source: relaySource, content: [
      { type: 'image', attachment: PNG }, { type: 'text', text: '正文' }, { type: 'image', attachment: JPEG },
    ] }
    const props = { sessionId: 'session-recipient', message, waking: false }
    const index = h.registered.findIndex(entry => entry.name === 'conversation.chat.context.relay')
    assert.equal(h.registered[index].select({ message }), relaySource, 'image parts must not disqualify the relay source')

    const collapsed = renderRelay(h, 'conversation.chat.context.relay', props, { expanded: false })
    assert.equal(galleryCalls(h).length, 0, 'collapsed card must not render the gallery')
    assert.deepEqual(h.imageLoads, [], 'collapsed card must not start an image read')
    assert.match(textOf(collapsed), /正文· 2 张图片/)
    assert.doesNotMatch(textOf(collapsed), /blob:/)
    assert.equal(findNodes(collapsed, node => node.props.className === 'agent-msg-card-text').length, 0)

    const expanded = renderRelay(h, 'conversation.chat.context.relay', props)
    const [gallery] = galleryCalls(h)
    assert.ok(gallery, 'expanded card renders the native gallery')
    assert.equal(gallery.input.align, 'start', 'received images align with the sender side')
    assert.deepEqual(gallery.input.images, [{ attachment: PNG }, { attachment: JPEG }], 'ordered durable refs, no bytes')
    assert.equal(typeof gallery.input.loadImage, 'function')
    assert.equal(typeof gallery.input.loadImage.peek, 'function', 'Core always exposes peekImageUrl beside imageUrl')
    assert.equal(gallery.input.loadImage.peek(PNG), undefined, 'an empty Core cache peeks to undefined without a read')
    assert.deepEqual(h.imageLoads, [], 'peek never starts a read')
    // The loader is scoped to the card's own conversation and keyed by the durable reference only.
    assert.equal(await gallery.input.loadImage(PNG), 'blob:png')
    assert.deepEqual(h.imageLoads, [{ sessionId: 'session-recipient', attachmentId: PNG.attachmentId }])
    assert.match(textOf(expanded), /正文/)
    const [body] = findNodes(expanded, node => node.props.className === 'agent-msg-card-body')
    const [frame] = findNodes(expanded, node => node.props['data-agent-msg-images'] !== undefined)
    assert.ok(frame, 'gallery frame carries the stable preview selector')
    assert.equal(String(frame.props['data-agent-msg-image-count']), '2')
    // Inside the expanded body, the gallery seat precedes the text region, matching the input order.
    const bodyChildren = findNodes(body.children, node => node === frame || node.props?.className === 'agent-msg-card-text')
    assert.equal(bodyChildren[0], frame, 'images precede the relay text in input order')
  } finally {
    await h.restore()
  }
})

test('收件画廊复用 Core 会话缓存，loader 带 peek，跳过重复读取', async () => {
  const h = await harness('relay-images-cache', { currentChat: true, sessions: { 'session-sender': {} },
    imageUrls: { [PNG.attachmentId]: 'blob:png' }, cachedImageUrls: { [PNG.attachmentId]: 'blob:png' } })
  try {
    h.client.apply(h.ctx)
    renderRelay(h, 'conversation.chat.turn-trigger.relay', { sessionId: 'zr~b9e78f8e~session-recipient', waking: true,
      message: { time: 1000, source: relaySource, content: [{ type: 'text', text: '触发正文' }, { type: 'image', attachment: PNG }] } })
    const [gallery] = galleryCalls(h)
    assert.equal(typeof gallery.input.loadImage.peek, 'function', 'Core exposes peekImageUrl, so the gallery can paint without a read')
    assert.equal(gallery.input.loadImage.peek(PNG), 'blob:png', 'peek reads the card session\'s Core cache')
    assert.deepEqual(h.imageLoads, [], 'peek never starts a read')
  } finally {
    await h.restore()
  }
})

test('uiConversation 缺失时收件卡片保留正文并提示无法预览，不渲染画廊', async () => {
  const h = await harness('relay-images-no-loader', { currentChat: true, sessions: { 'session-sender': {} } })
  try {
    h.client.apply(h.ctx)
    const tree = renderRelay(h, 'conversation.chat.context.relay', { sessionId: 'session-recipient', waking: false,
      message: { time: 1000, source: relaySource, content: [{ type: 'image', attachment: PNG }, { type: 'text', text: '正文' }] } })
    assert.equal(galleryCalls(h).length, 0)
    assert.match(textOf(tree), /正文/)
    assert.match(textOf(tree), /当前 Harness 未提供图片预览/)
  } finally {
    await h.restore()
  }
})

test('ui-attachment 未注册画廊 Factory 时收件卡片静默退化为纯文本', async () => {
  const h = await harness('relay-images-no-factory', { currentChat: true, sessions: { 'session-sender': {} },
    imageUrls: { [PNG.attachmentId]: 'blob:png' } })
  try {
    h.client.apply(h.ctx)
    const tree = renderRelay(h, 'conversation.chat.context.relay', { sessionId: 'session-recipient', waking: false,
      message: { time: 1000, source: relaySource, content: [{ type: 'image', attachment: PNG }, { type: 'text', text: '正文' }] } },
    { missing: ['conversation.images.content'] })
    assert.equal(galleryCalls(h).length, 1, 'the root Factory is still consulted')
    assert.equal(findNodes(tree, node => node.props['data-agent-msg-images'] !== undefined).length, 0, 'no empty frame is left behind')
    assert.doesNotMatch(textOf(tree), /factory:conversation|blob:/)
    assert.match(textOf(tree), /正文/)
  } finally {
    await h.restore()
  }
})

test('收件 image part 缺少 attachment、或 ref 无 attachmentId 时只在画廊层过滤，卡片与正文保留', async () => {
  const h = await harness('relay-images-invalid', { currentChat: true, sessions: { 'session-sender': {} },
    imageUrls: { [PNG.attachmentId]: 'blob:png' } })
  try {
    h.client.apply(h.ctx)
    const message = { time: 1000, source: relaySource, content: [
      { type: 'image', data: 'base64-bytes-must-not-be-read' }, { type: 'image', attachment: { mediaType: 'image/png' } },
      { type: 'text', text: '正文' }, { type: 'image', attachment: null }, { type: 'image', attachment: PNG },
    ] }
    const index = h.registered.findIndex(entry => entry.name === 'conversation.chat.context.relay')
    assert.equal(h.registered[index].select({ message }), relaySource, 'stale image parts must not disqualify the relay')
    const tree = renderRelay(h, 'conversation.chat.context.relay', { sessionId: 'session-recipient', message, waking: false })
    const [gallery] = galleryCalls(h)
    assert.deepEqual(gallery.input.images, [{ attachment: PNG }], 'only durable references reach the gallery')
    assert.doesNotMatch(JSON.stringify(gallery.input), /base64-bytes/)
    assert.match(textOf(tree), /正文/, 'the valid text still renders')
    assert.equal(findNodes(tree, node => node.props['data-agent-msg-images'] !== undefined).length, 1, 'the valid image still previews')

    // A relay of images only has no text region, so it leaves no empty focusable body behind.
    const imageOnly = { time: 1000, source: relaySource, content: [{ type: 'image', attachment: PNG }] }
    const imageOnlyTree = renderRelay(h, 'conversation.chat.context.relay', { sessionId: 'session-recipient', message: imageOnly, waking: false })
    assert.equal(findNodes(imageOnlyTree, node => node.props.className === 'agent-msg-card-text').length, 0)
    assert.equal(findNodes(imageOnlyTree, node => node.props['data-agent-msg-images'] !== undefined).length, 1)
    const [imageOnlyPreview] = findNodes(imageOnlyTree, node => node.props.className === 'agent-msg-card-preview-text')
    assert.equal(textOf(imageOnlyPreview.children), '· 1 张图片')
    // Parts this card cannot render (files, unknown blocks) still defer to the native context row.
    assert.equal(h.registered[index].select({ message: { ...message, content: [{ type: 'file', attachment: { name: 'a.txt' } }] } }), null)
  } finally {
    await h.restore()
  }
})

test('卡片渲染期只经 ctx.get 可选读取 uiConversation，直接访问会让整行空白', async () => {
  const h = await harness('relay-images-optional-service', { currentChat: true, sessions: { 'session-sender': {} },
    imageUrls: { [PNG.attachmentId]: 'blob:png' }, cachedImageUrls: { [PNG.attachmentId]: 'blob:png' } })
  try {
    h.client.apply(h.ctx)
    const message = { time: 1000, source: relaySource, content: [{ type: 'text', text: '正文' }, { type: 'image', attachment: PNG }] }
    const props = { sessionId: 'session-recipient', message, waking: false }
    // Both the collapsed row and the expanded row render without touching the undeclared service.
    renderRelay(h, 'conversation.chat.context.relay', props, { expanded: false })
    renderRelay(h, 'conversation.chat.context.relay', props)
    const [{ input }] = galleryCalls(h)
    assert.equal(typeof input.loadImage, 'function')
    // The native MessageImage calls peek then load inside the expanded body; both stay on the resolved
    // service reference and never re-read ctx.uiConversation.
    assert.equal(input.loadImage.peek(PNG), 'blob:png')
    assert.equal(await input.loadImage(PNG), 'blob:png')
    assert.deepEqual(h.undeclared, [], 'no `ctx.uiConversation` read outside ctx.get')
  } finally {
    await h.restore()
  }
})

test('发件卡片按 meta.imageRefs 顺序在展开后经 Chat 授权的 loadImage 渲染画廊', async () => {
  const h = await harness('sent-images', { currentChat: true })
  try {
    h.client.apply(h.ctx)
    const renderCard = h.components[h.registered.findIndex(entry => entry.key === 'send_agent_message')]
    const loaded = []
    const loadImage = async (attachment) => { loaded.push(attachment.attachmentId); return 'blob:' + attachment.attachmentId.slice(7, 9) }
    const block = { args: { complete: () => true, text: key => ({ to: 'session-target', content: '原始正文' })[key] }, time: 1000,
      meta: { messageId: 'message-123', to: 'session-target', imageRefs: [JPEG, PNG] } }
    const render = (expanded, over = {}) => renderTree(renderCard({ sessionId: 'session-source', phase: 'result', block: { ...block, ...over },
      loadImage, renderFactorySlot: factorySeat(h.factoryRenders), useDisclosure: () => ({ expanded }) }))

    const collapsed = render(false)
    assert.match(textOf(collapsed), /原始正文· 2 张图片/)
    const oldWithoutBody = render(false, { args: { complete: () => false } })
    assert.match(textOf(oldWithoutBody), /· 2 张图片/)
    assert.doesNotMatch(textOf(oldWithoutBody), /原始正文/)
    assert.equal(galleryCalls(h).length, 0, 'collapsed card must not render the gallery')
    assert.deepEqual(loaded, [])

    const expanded = render(true)
    const [gallery] = galleryCalls(h)
    assert.ok(gallery)
    assert.equal(gallery.input.align, 'end', 'sent images align with the sending side')
    assert.deepEqual(gallery.input.images, [{ attachment: JPEG }, { attachment: PNG }], 'imageRefs stay in delivery order')
    assert.equal(gallery.input.loadImage, loadImage, 'the Chat-owned Gateway loader is forwarded, never rebuilt')
    assert.deepEqual(h.imageLoads, [], 'the sent card never calls uiConversation itself')
    assert.match(textOf(expanded), /原始正文/)
    assert.ok(findNodes(expanded, node => node.props['data-agent-msg-images'] !== undefined).length === 1)
  } finally {
    await h.restore()
  }
})

test('发件卡片的图片选择参数不渲染画廊，失败态保留 imageRefs 也不预览', async () => {
  const h = await harness('sent-images-args', { currentChat: true })
  try {
    h.client.apply(h.ctx)
    const renderCard = h.components[h.registered.findIndex(entry => entry.key === 'send_agent_message')]
    const renderFactorySlot = factorySeat(h.factoryRenders)
    const args = { complete: () => true, text: key => ({ to: 'session-target', content: '正文',
      images: [{ messageId: 'm1', imageIndex: 1 }] })[key] }
    renderTree(renderCard({ sessionId: 'session-source', phase: 'preparing', block: { args, time: 1000 },
      loadImage: async () => 'blob:x', renderFactorySlot, useDisclosure: () => ({ expanded: true }) }))
    assert.equal(galleryCalls(h).length, 0, 'arg selections carry no bytes and must not be previewed')
    const failed = renderTree(renderCard({ sessionId: 'session-source', phase: 'result', loadImage: async () => 'blob:x', renderFactorySlot,
      block: { args, time: 1000, isError: true, content: [{ type: 'text', text: '目标会话已归档。' }],
        meta: { messageId: 'message-123', to: 'session-target', imageRefs: [PNG] } }, useDisclosure: () => ({ expanded: true }) }))
    assert.equal(galleryCalls(h).length, 0, 'a failed send offers no preview')
    assert.match(textOf(failed), /发送消息失败.*目标会话已归档/)
  } finally {
    await h.restore()
  }
})

function queueSlotDescriptor(h, name) {
  const index = h.registered.findIndex(entry => entry.name === name)
  assert.notEqual(index, -1, `${name} must be registered`)
  return { descriptor: h.registered[index], component: h.components[index] }
}

function queueRelayMessage({ id = 'queue-message-1', body = '队列正文第一句。后续详情。', source = {}, header, content } = {}) {
  const senderSessionId = source.senderSessionId ?? 'session-sender'
  const protocol = header ?? JSON.stringify({ senderSessionId })
  return {
    id,
    time: 1000,
    source: {
      kind: 'dsh-agent-message',
      form: 'relay',
      protocolVersion: 1,
      senderSessionId,
      targetSessionId: 'session-recipient',
      senderTitle: '投递时的发送方标题',
      ...source,
    },
    content: content ?? [{ type: 'text', text: `<dsh-agent-message>${protocol}</dsh-agent-message>\n\n${body}` }],
  }
}

function renderQueueSlot(h, name, owner, runtime = {}) {
  const { descriptor, component } = queueSlotDescriptor(h, name)
  const matched = descriptor.select(owner)
  assert.ok(matched, `${name} selector must match the relay owner`)
  return renderTree(component({ ...owner, ...runtime, matched, renderFactorySlot: factorySeat(h.factoryRenders) }))
}

function humanText(tree) {
  const parts = []
  const visit = (node) => {
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (typeof node !== 'object') {
      parts.push(String(node))
      return
    }
    if (typeof node.props?.['aria-label'] === 'string') parts.push(node.props['aria-label'])
    if (typeof node.props?.title === 'string') parts.push(node.props.title)
    visit(node.children)
  }
  visit(tree)
  return parts.join('\n')
}

test('队列链槽只接管 dsh-agent-message relay，不拦截普通消息或原生 relay', async () => {
  const h = await harness('queue-relay-slots', { currentChat: true })
  try {
    h.client.apply(h.ctx)
    const preview = queueSlotDescriptor(h, 'conversation.input.queue.preview')
    const summary = queueSlotDescriptor(h, 'conversation.input.queue.summary')
    const editor = queueSlotDescriptor(h, 'conversation.input.queue.editor')
    for (const { descriptor } of [preview, summary, editor]) {
      assert.equal(typeof descriptor.select, 'function')
    }

    const relay = queueRelayMessage()
    const ordinary = { ...relay, source: { kind: 'user' } }
    const editorOwner = { message: relay, value: relay.content[0].text, onEdit() {}, renderEditor: () => null }
    assert.notEqual(preview.descriptor.select({ message: relay, single: true }), null)
    assert.notEqual(summary.descriptor.select({ messages: [relay] }), null)
    assert.notEqual(editor.descriptor.select(editorOwner), null)

    for (const source of [
      { kind: 'user' },
      { kind: 'agent-message', form: 'relay', senderSessionId: 'session-sender' },
      { kind: 'dsh-agent-message', form: 'relay' },
    ]) {
      const message = { ...relay, source }
      assert.equal(preview.descriptor.select({ message, single: true }), null, `preview must decline ${source.kind}`)
      assert.equal(summary.descriptor.select({ messages: [message] }), null, `summary must decline ${source.kind}`)
      assert.equal(editor.descriptor.select({ ...editorOwner, message }), null, `editor must decline ${source.kind}`)
    }
    assert.equal(summary.descriptor.select({ messages: [] }), null)
    assert.notEqual(summary.descriptor.select({ messages: [ordinary, relay] }), null,
      'summary must still match a mixed queue containing a relay')
  } finally {
    await h.restore()
  }
})

test('队列预览验证地址后显示 Host 图标和当前真实标题，并剥离协议头', async () => {
  const hostId = 'aabbccdd'
  const nativeId = 'zen-conversation-11111111-2222-4333-8444-555555555555'
  const peerId = `zr~${hostId}~${nativeId}`
  const fingerprint = hostId + '00'.repeat(28)
  const style = { label: '工作机甲', path: 'M2 3h8v8H2Z', light: '#123456', dark: '#abcdef' }
  const lookups = []
  const h = await harness('queue-preview-verified', {
    currentChat: true,
    ids: [peerId, nativeId, 'session-cwd-only'],
    sessions: {
      [peerId]: { title: '当前真实标题', displayTitle: '当前真实标题' },
      [nativeId]: { title: '本机同 ID 会话', displayTitle: '本机同 ID 会话' },
      'session-cwd-only': { title: '', displayTitle: '/workspace/only-cwd' },
    },
    zenSessionTargets: {
      openAddress: (host, id, key) => host === hostId && id === nativeId && key === fingerprint ? peerId : undefined,
      hostLabel: () => '目录主机名',
    },
    zenHostAppearance: {
      subscribe: () => () => {},
      getSnapshot: (id) => {
        lookups.push(id)
        return id === hostId ? style : undefined
      },
    },
  })
  try {
    h.client.apply(h.ctx)
    const message = queueRelayMessage({
      body: '第一句正文。第二句详情。',
      source: {
        senderSessionId: peerId,
        senderHostId: hostId,
        senderHostFingerprint: fingerprint,
        senderTitle: '旧标题快照',
      },
    })
    const tree = renderQueueSlot(h, 'conversation.input.queue.preview', { message, single: true },
      { sessionId: 'session-recipient' })
    const text = textOf(tree)
    assert.match(text, /当前真实标题/)
    assert.match(text, /第一句正文。/)
    assert.doesNotMatch(text, /旧标题快照|本机同 ID 会话|dsh-agent-message|senderSessionId/)
    assert.ok(findNodes(tree, (node) => node.props?.d === style.path).length > 0, 'verified Host uses its appearance glyph')
    assert.match(humanText(tree), /工作机甲/)
    assert.ok(lookups.includes(hostId))
    assert.ok(findNodes(tree, (node) => typeof node.props?.title === 'string' &&
      node.props.title.includes('工作机甲') && node.props.title.includes('当前真实标题')).length > 0,
    'QueueSource hover title must include both the Host name and the complete title')
    const hostLabel = findNodes(tree, (node) => node.props?.role === 'img' &&
      typeof node.props?.['aria-label'] === 'string' && node.props['aria-label'].includes('工作机甲'))
    assert.ok(hostLabel.length > 0, 'preview Host glyph exposes the Host name through a role=img aria-label')
    assert.doesNotMatch(hostLabel[0].props['aria-label'], /当前真实标题/, 'Host glyph aria-label describes only the Host')

    const cwdOnly = queueRelayMessage({
      body: '仅目录路径的正文。',
      source: { senderSessionId: 'session-cwd-only', senderTitle: '投递时快照标题' },
    })
    const cwdText = textOf(renderQueueSlot(h, 'conversation.input.queue.preview', { message: cwdOnly, single: true }))
    assert.match(cwdText, /投递时快照标题/)
    assert.doesNotMatch(cwdText, /\/workspace\/only-cwd|dsh-agent-message/)
  } finally {
    await h.restore()
  }
})

test('队列预览在地址未验证时不读取 Host 外观或本机同名标题，快照标题与短 ID 兜底', async () => {
  const hostId = 'aabbccdd'
  const nativeId = 'zen-conversation-11111111-2222-4333-8444-555555555555'
  const peerId = `zr~${hostId}~${nativeId}`
  const fingerprint = hostId + '00'.repeat(28)
  const style = { label: '工作机甲', path: 'M2 3h8v8H2Z', light: '#123456', dark: '#abcdef' }
  const lookups = []
  const h = await harness('queue-preview-unverified', {
    currentChat: true,
    ids: [peerId],
    sessions: {
      [peerId]: { title: '目录里的标题', displayTitle: '目录里的标题' },
      [nativeId]: { title: '本机同 ID 会话', displayTitle: '本机同 ID 会话' },
    },
    zenSessionTargets: {
      openAddress: () => undefined,
      hostLabel: () => '目录主机名',
    },
    zenHostAppearance: {
      subscribe: () => () => {},
      getSnapshot: (id) => {
        lookups.push(id)
        return style
      },
    },
  })
  try {
    h.client.apply(h.ctx)
    const message = queueRelayMessage({
      body: '未验证地址正文。',
      source: {
        senderSessionId: peerId,
        senderHostId: hostId,
        senderHostFingerprint: fingerprint,
        senderTitle: '投递时快照标题',
      },
    })
    const tree = renderQueueSlot(h, 'conversation.input.queue.preview', { message, single: false },
      { sessionId: 'session-recipient' })
    const text = textOf(tree)
    assert.match(text, /投递时快照标题/)
    assert.match(text, /未验证地址正文。/)
    assert.doesNotMatch(text, /目录里的标题|本机同 ID 会话|工作机甲|目录主机名|dsh-agent-message|senderSessionId/)
    assert.equal(findNodes(tree, (node) => node.props?.d === style.path).length, 0)
    assert.deepEqual(lookups, [], 'unverified peers must not reach the appearance service')

    const local = queueRelayMessage({
      body: '本地短 ID 正文',
      source: { senderSessionId: 'session-abcdef1234567890', senderTitle: '' },
    })
    const localText = textOf(renderQueueSlot(h, 'conversation.input.queue.preview', { message: local, single: true }))
    assert.ok(localText.includes('会话 #abcdef12'), 'missing title falls back to the localized short ID')
    assert.doesNotMatch(localText, /session-abcdef1234567890|dsh-agent-message/)
    assert.match(localText, /本地短 ID 正文/)

    const remote = queueRelayMessage({
      body: '远端短 ID 正文',
      source: { senderSessionId: peerId, senderHostId: hostId, senderTitle: '' },
    })
    const remoteText = textOf(renderQueueSlot(h, 'conversation.input.queue.preview', { message: remote, single: true }))
    assert.ok(remoteText.includes('会话 #11111111'), 'missing remote title falls back to the localized short ID')
    assert.doesNotMatch(remoteText, new RegExp(peerId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))

    const localDigest = 'a1b2c3d4'.repeat(8)
    const remoteDigest = '9f8e7d6c'.repeat(8)
    for (const [senderSessionId, short] of [
      [`session-dsh-agent-message-${localDigest}`, 'a1b2c3d4'],
      [`zr~${hostId}~session-dsh-agent-message-${remoteDigest}`, '9f8e7d6c'],
    ]) {
      const digestMessage = queueRelayMessage({ body: '摘要会话短 ID 正文', source: { senderSessionId, senderTitle: '' } })
      const digestText = textOf(renderQueueSlot(h, 'conversation.input.queue.preview', { message: digestMessage, single: true }))
      assert.ok(digestText.includes(`会话 #${short}`), `generated session ID uses the first 8 digest characters: ${short}`)
      assert.doesNotMatch(digestText, /dsh-agen/)
      assert.doesNotMatch(digestText, new RegExp(senderSessionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    }
  } finally {
    await h.restore()
  }
})

test('队列来源缺标题时按界面语言显示短 ID', async () => {
  const h = await harness('queue-short-id-en', { currentChat: true, locale: 'en' })
  try {
    h.client.apply(h.ctx)
    const message = queueRelayMessage({
      body: 'English short ID body',
      source: { senderSessionId: 'session-abcdef1234567890', senderTitle: '' },
    })
    const text = textOf(renderQueueSlot(h, 'conversation.input.queue.preview', { message, single: true }))
    assert.ok(text.includes('Session #abcdef12'), 'English UI uses the localized short ID')
    assert.doesNotMatch(text, /session-abcdef1234567890|dsh-agent-message/)
    assert.match(text, /English short ID body/)
  } finally {
    await h.restore()
  }
})

test('折叠队列摘要展示首个 relay 图标和标题，按完整地址统计来源并保持非交互', async () => {
  const hostA = 'aabbccdd'
  const hostB = '12345678'
  const fingerprintA = hostA + '00'.repeat(28)
  const fingerprintB = hostB + '11'.repeat(28)
  const nativeId = 'zen-conversation-11111111-2222-4333-8444-555555555555'
  const peerA = `zr~${hostA}~${nativeId}`
  const peerB = `zr~${hostB}~${nativeId}`
  const styleA = { label: '工作机甲', path: 'M2 3h8v8H2Z', light: '#123456', dark: '#abcdef' }
  const styleB = { label: '工作机乙', path: 'M4 4h8v8H4Z', light: '#654321', dark: '#fedcba' }
  const h = await harness('queue-summary-hosts', {
    currentChat: true,
    ids: [peerA, peerB],
    sessions: {
      [peerA]: { title: '同名会话', displayTitle: '同名会话' },
      [peerB]: { title: '同名会话', displayTitle: '同名会话' },
      [nativeId]: { title: '本机同 ID 会话', displayTitle: '本机同 ID 会话' },
    },
    zenSessionTargets: {
      openAddress: (host, id, key) => {
        if (host === hostA && id === nativeId && (key === undefined || key === fingerprintA)) return peerA
        if (host === hostB && id === nativeId && (key === undefined || key === fingerprintB)) return peerB
        return undefined
      },
      hostLabel: () => '目录主机名',
    },
    zenHostAppearance: {
      subscribe: () => () => {},
      getSnapshot: (id) => id === hostA ? styleA : id === hostB ? styleB : undefined,
    },
  })
  try {
    h.client.apply(h.ctx)
    const ordinary = { id: 'queue-user-1', time: 900, source: { kind: 'user' }, content: [{ type: 'text', text: '普通用户排队消息' }] }
    const messageA = queueRelayMessage({
      id: 'queue-a1',
      body: '来自甲的正文',
      source: { senderSessionId: peerA, senderHostId: hostA, senderHostFingerprint: fingerprintA, senderTitle: '旧标题' },
    })
    const duplicateA = queueRelayMessage({
      id: 'queue-a2',
      body: '同一发送方的第二条正文',
      source: { senderSessionId: peerA, senderHostId: hostA, senderHostFingerprint: fingerprintA, senderTitle: '旧标题' },
    })
    const messageB = queueRelayMessage({
      id: 'queue-b1',
      body: '来自乙的正文',
      source: { senderSessionId: peerB, senderHostId: hostB, senderHostFingerprint: fingerprintB, senderTitle: '旧标题' },
    })
    const tree = renderQueueSlot(h, 'conversation.input.queue.summary', {
      messages: [ordinary, messageA, duplicateA, messageB],
    })
    const visible = textOf(tree)
    const accessible = humanText(tree)
    assert.match(accessible, /工作机甲/)
    assert.match(accessible, /同名会话/)
    assert.doesNotMatch(accessible, /旧标题|本机同 ID 会话|dsh-agent-message|senderSessionId/)
    assert.ok(findNodes(tree, (node) => node.props?.d === styleA.path).length > 0, 'summary uses the first relay sender glyph')
    assert.ok(findNodes(tree, (node) => typeof node.props?.title === 'string' &&
      node.props.title.includes('工作机甲') && node.props.title.includes('同名会话')).length > 0,
    'summary QueueSource hover title must include both the Host name and the complete title')
    assert.match(visible, /2/, 'distinct full sender addresses count both Hosts but neither ordinary messages nor the duplicate sender')
    assert.doesNotMatch(visible, /11111111|普通用户排队消息/)

    const singleMixed = renderQueueSlot(h, 'conversation.input.queue.summary', {
      messages: [ordinary, messageA],
    })
    const singleVisible = textOf(singleMixed)
    assert.match(humanText(singleMixed), /同名会话/)
    assert.ok(findNodes(singleMixed, (node) => node.props?.d === styleA.path).length > 0)
    assert.match(singleVisible, /1/, 'a mixed queue counts only its relay source, not the ordinary message')
    assert.doesNotMatch(singleVisible, /11111111|普通用户排队消息/)

    assert.equal(findNodes(tree, (node) => node.type === 'button' || node.type === 'a').length, 0,
      'collapsed summary must not contain interactive elements')
    assert.equal(findNodes(tree, (node) => node.props?.role === 'link' || node.props?.role === 'button').length, 0)
    assert.equal(findNodes(tree, (node) => node.props?.onClick !== undefined).length, 0)
    assert.equal(findNodes(tree, (node) => node.props?.tabIndex !== undefined).length, 0)
  } finally {
    await h.restore()
  }
})

test('旧内联编辑隐藏协议头，保留原始前缀并同时回传裸正文', async () => {
  const h = await harness('queue-relay-editor', { currentChat: true })
  try {
    h.client.apply(h.ctx)
    const prefix = '<dsh-agent-message>{"senderSessionId":"session-sender"}</dsh-agent-message>\r\n\r\n'
    const body = '原始正文第一行\n第二行'
    const value = prefix + body
    const source = {
      kind: 'dsh-agent-message',
      form: 'relay',
      protocolVersion: 1,
      senderSessionId: 'session-sender',
      targetSessionId: 'session-recipient',
      senderTitle: '发送方',
    }
    const message = { id: 'queue-message-1', time: 1000, source, content: [{ type: 'text', text: value }] }
    const edits = []
    const editors = []
    const renderEditor = (editorBody, onEdit) => {
      editors.push({ body: editorBody, onEdit })
      return { type: 'div', props: { 'data-test-editor': '', children: [editorBody] } }
    }
    const onEdit = (raw, bareBody) => { edits.push({ raw, body: bareBody }) }

    const tree = renderQueueSlot(h, 'conversation.input.queue.editor', {
      message, value, onEdit, renderEditor,
    })
    assert.ok(editors.length >= 1)
    assert.equal(editors[0].body, body)
    assert.equal(editors[0].body.includes('dsh-agent-message'), false)
    assert.match(textOf(tree), /原始正文第一行/)
    assert.doesNotMatch(textOf(tree), /dsh-agent-message|senderSessionId/)

    editors[0].onEdit('修改后的正文')
    assert.deepEqual(edits.at(-1), { raw: prefix + '修改后的正文', body: '修改后的正文' })
    editors[0].onEdit('')
    assert.deepEqual(edits.at(-1), { raw: prefix, body: '' }, 'empty body stays empty while its protocol prefix is preserved')

    renderQueueSlot(h, 'conversation.input.queue.editor', {
      message, value: prefix + '修改后的正文', onEdit, renderEditor,
    })
    assert.equal(editors.at(-1).body, '修改后的正文')
    editors.at(-1).onEdit('再次修改')
    assert.deepEqual(edits.at(-1), { raw: prefix + '再次修改', body: '再次修改' })
  } finally {
    await h.restore()
  }
})
