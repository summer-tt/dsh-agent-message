import assert from 'node:assert/strict'
import test from 'node:test'

// Agent Message UI 独立插件接管消息与队列展示后，fork Client 只能保留自身配置页：
// 不注册两个 Chat relay Slot、三个队列 Slot 或两个 toolview 位置，也不扫描/改写 DOM。
// 旧 fork 目前仍注册这些展示位置，这些用例应因“旧 fork 仍渲染”而 RED，而不是缺包。

const DISPLAY_SLOTS = [
  'conversation.chat.turn-trigger.relay',
  'conversation.chat.context.relay',
  'conversation.input.queue.preview',
  'conversation.input.queue.summary',
  'conversation.input.queue.editor',
]
const TOOLVIEW_KEYS = ['send_agent_message', 'send_message']
const DISPLAY_STYLE = /agent-msg-card|agent-msg-queue|agent-msg-tooltip|agent-msg-session-link|data-agent-msg-relay-card|data-context-relay-sender/

class FakeElement {
  constructor(tagName = 'div') {
    this.tagName = tagName
    this.dataset = {}
    this.style = {}
    this.textContent = ''
    this.isConnected = true
    this.parentElement = null
    this.children = []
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
  querySelectorAll() { return [] }
  querySelector() { return null }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child }
  insertBefore(child, reference) { child.parentElement = this; return child }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  removeAttribute(name) { this.attributes.delete(name) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  hasAttribute(name) { return this.attributes.has(name) }
  remove() {
    this.isConnected = false
    if (this.parentElement) {
      const index = this.parentElement.children.indexOf(this)
      if (index >= 0) this.parentElement.children.splice(index, 1)
    }
  }
}

async function harness(slug, { lackingConfigForms = false } = {}) {
  const cleanups = []
  const disposers = []
  const registered = []
  const components = []
  const listeners = []
  const observers = []
  const styles = []
  let bodyQueries = 0

  const body = new FakeElement('body')
  body.querySelectorAll = () => { bodyQueries += 1; return [] }
  const head = new FakeElement('head')
  const document = {
    body,
    head,
    documentElement: { lang: 'zh-CN', dataset: {} },
    createElement: (tagName) => {
      const element = new FakeElement(tagName)
      if (tagName === 'style') styles.push(element)
      return element
    },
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
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this) }
    observe() {}
    disconnect() { this.disconnected = true }
  }
  globalThis.window = { __ModuleLoader__: { load: (definition) => { loaded = definition } } }

  let loaded
  await import(`../lib/client.js?separation-${slug}`)
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (value) => [value, () => {}],
    useCallback: (callback) => callback,
    useMemo: (factory) => factory(),
    useRef: (current) => ({ current }),
    useId: () => ':fixture:',
    useEffect: (callback) => { callback() },
    Fragment: Symbol('Fragment'),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  const client = loaded.factory((id) => {
    if (id === 'react') return React
    throw new Error('unexpected client dependency: ' + id)
  })

  const configForm = {
    getSnapshot: () => ({ status: 'ready', value: { showTechnicalDetails: true }, writable: true }),
    subscribe: () => () => {},
    set: async () => true,
  }
  const configForms = { get: () => configForm }
  const slots = {
    inject(name, register) {
      // 模拟所有 Slot 都已经在 Core 中声明：旧 fork 会在这里立刻注册展示组件。
      register()
    },
    register(descriptor, component) {
      registered.push(descriptor)
      components.push(component)
      const dispose = () => {
        const index = registered.indexOf(descriptor)
        if (index >= 0) { registered.splice(index, 1); components.splice(index, 1) }
      }
      disposers.push(dispose)
      return dispose
    },
  }
  const ctx = {
    slots,
    sessions: {
      list: { getSnapshot: () => ({ ids: [], byId: {}, projectionsBySession: {}, phase: 'ready' }), subscribe: () => () => {} },
    },
    locale: {
      getSnapshot: () => ({ active: 'zh', revision: 0 }),
      subscribe: () => () => {},
    },
    uiWorkspace: { openSession: () => {} },
    effect(factory) {
      const cleanup = factory()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    inject(deps, callback) {
      if (lackingConfigForms) return
      callback({ slots, configForms })
    },
  }
  ctx.get = (name) => (name !== 'configForms' && Object.hasOwn(ctx, name) ? ctx[name] : undefined)

  async function dispose() {
    for (const disposeSlot of disposers.splice(0).reverse()) disposeSlot()
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  }

  async function restore() {
    await dispose()
    globalThis.document = previous.document
    globalThis.Element = previous.Element
    globalThis.MutationObserver = previous.MutationObserver
    globalThis.window = previous.window
  }

  return {
    client, ctx, document, body, head, listeners, observers, styles, registered, components,
    get bodyQueries() { return bodyQueries },
    dispose, restore,
  }
}

function displayRegistrations(h) {
  return h.registered.filter((entry) =>
    DISPLAY_SLOTS.includes(entry.name) ||
    (entry.name === 'tool.call.toolview' && TOOLVIEW_KEYS.includes(entry.key)))
}

function assertConfigOnlyStyles(h) {
  for (const style of h.styles) {
    assert.doesNotMatch(style.textContent ?? '', DISPLAY_STYLE, 'fork styles must be limited to its own config page')
  }
}

test('fork Client 不再占用任何消息或队列渲染位置，只注册自己的插件配置页', async () => {
  const h = await harness('fork-only-config')
  try {
    h.client.apply(h.ctx)

    assert.deepEqual(displayRegistrations(h), [], 'fork must not compete with the UI plugin for relay, queue, or toolview slots')
    assert.deepEqual(h.registered.map((entry) => [entry.name, entry.key]), [['plugins.bundle.config', 'dsh-agent-message']])
    assert.equal(h.components.length, 1)

    // 旧 fork 会在 apply 时扫描 body、挂 MutationObserver 和 document 监听器，并注入样式。
    assert.equal(h.observers.length, 0, 'fork must not run the legacy DOM fallback observer')
    assert.equal(h.listeners.length, 0, 'fork must not install display-only document listeners')
    assertConfigOnlyStyles(h)
    assert.equal(h.bodyQueries, 0, 'fork must not scan the document body for relay or sender nodes')
  } finally {
    await h.restore()
  }
})

test('停用 UI 插件时 fork 不接管展示，默认消息由 Core 回退；缺少 configForms 时无副作用', async () => {
  const h = await harness('fork-default-fallback', { lackingConfigForms: true })
  try {
    h.client.apply(h.ctx)

    assert.deepEqual(h.registered, [], 'without configForms the fork has nothing to register; display slots stay free for Core defaults')
    assert.equal(h.observers.length, 0)
    assert.equal(h.listeners.length, 0)
    assertConfigOnlyStyles(h)
    assert.equal(h.bodyQueries, 0)
  } finally {
    await h.restore()
  }
})

test('fork Client 卸载后不残留监听器或样式，重复装载仍只注册配置页', async () => {
  const h = await harness('fork-clean-unload')
  try {
    h.client.apply(h.ctx)
    assert.deepEqual(displayRegistrations(h), [])
    assert.deepEqual(h.registered.map((entry) => entry.name), ['plugins.bundle.config'])

    await h.dispose()
    assert.deepEqual(h.registered, [])
    assert.equal(h.listeners.length, 0, 'unload leaves no document listeners')
    assert.equal(h.styles.filter((style) => style.isConnected).length, 0, 'unload removes any injected style element')
    assert.ok(h.observers.every((observer) => observer.disconnected), 'unload disconnects any observer')

    h.client.apply(h.ctx)
    assert.deepEqual(h.registered.map((entry) => entry.name), ['plugins.bundle.config'])
    assert.equal(h.listeners.length, 0)
    assert.ok(h.styles.filter((style) => style.isConnected).length <= 1, 'reload does not accumulate style elements')
    assertConfigOnlyStyles(h)
  } finally {
    await h.restore()
  }
})
