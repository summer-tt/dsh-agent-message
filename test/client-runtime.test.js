import assert from 'node:assert/strict'
import test from 'node:test'

// fork 只保留 Host Config 插件配置页；消息与队列展示由独立的 dsh-agent-message-ui 插件接管。
// 这里保留原配置页的运行时测试，并断言 fork 装载/卸载不产生展示或 DOM 副作用。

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
  removeChild(child) {
    const index = this.children.indexOf(child)
    if (index >= 0) this.children.splice(index, 1)
    child.parentElement = null
    return child
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)) }
  removeAttribute(name) { this.attributes.delete(name) }
  getAttribute(name) { return this.attributes.get(name) ?? null }
  hasAttribute(name) { return this.attributes.has(name) }
  remove() {
    this.isConnected = false
    this.parentElement?.removeChild(this)
  }
}

function renderTree(node) {
  if (Array.isArray(node)) return node.flatMap(renderTree)
  if (node == null || typeof node === 'boolean') return []
  if (typeof node !== 'object') return [node]
  if (typeof node.type === 'function') return renderTree(node.type(node.props))
  return [{ ...node, children: renderTree(node.props.children) }]
}

function textOf(tree) {
  return tree.map((node) => typeof node === 'object' ? textOf(node.children) : node).join('')
}

async function harness(slug, options = {}) {
  const cleanups = []
  const disposers = []
  const registered = []
  const components = []
  const listeners = []
  const observers = []
  const styles = []
  const configWrites = []
  const configNamespaces = []
  let bodyQueries = 0

  const body = new FakeElement('body')
  body.querySelectorAll = () => { bodyQueries += 1; return [] }
  const head = new FakeElement('head')
  const document = {
    body,
    head,
    documentElement: { lang: 'zh-CN', dataset: {} },
    createElement: (tagName) => {
      const node = new FakeElement(tagName)
      if (tagName === 'style') styles.push(node)
      return node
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
  let loaded
  globalThis.window = { __ModuleLoader__: { load: (definition) => { loaded = definition } } }
  await import(`../lib/client.js?fork-config-${slug}`)

  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (value) => [value, (next) => options.onState?.(next)],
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

  const slots = {
    inject(_name, register) {
      const disposer = register()
      if (typeof disposer === 'function') disposers.push(disposer)
    },
    register(descriptor, component) {
      registered.push(descriptor)
      components.push(component)
      return () => {
        const index = registered.indexOf(descriptor)
        if (index >= 0) { registered.splice(index, 1); components.splice(index, 1) }
      }
    },
  }
  const ctx = {
    slots,
    sessions: {
      list: { getSnapshot: () => ({ ids: [], byId: {}, projectionsBySession: {}, phase: 'ready' }), subscribe: () => () => {} },
    },
    locale: {
      getSnapshot: () => ({ active: options.locale ?? 'zh', revision: 0 }),
      bind: options.bindLocale,
      subscribe: () => () => {},
    },
    uiWorkspace: { openSession: () => {} },
    effect(factory) {
      const cleanup = factory()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    inject(_deps, callback) {
      if (options.lackingConfigForms === true) return
      callback({ slots, configForms })
    },
  }
  ctx.get = (name) => (name !== 'configForms' && Object.hasOwn(ctx, name) ? ctx[name] : undefined)

  async function dispose() {
    for (const disposeSlot of disposers.splice(0).reverse()) await disposeSlot()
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
    client, moduleId: loaded.id, moduleFactory: loaded.factory, ctx, document, body, head, listeners, observers, styles,
    configWrites, configNamespaces, configForm, registered, components,
    get bodyQueries() { return bodyQueries },
    dispose, restore,
  }
}

function assertConfigOnlyStyles(h) {
  for (const style of h.styles) {
    assert.doesNotMatch(style.textContent ?? '', DISPLAY_STYLE, 'fork styles must be limited to its own config page')
  }
}

test('fork Client 只注入配置页所需服务，apply 仅注册插件配置表单', async () => {
  const h = await harness('config-only')
  try {
    assert.deepEqual(h.client.inject, ['slots', 'locale'])
    h.client.apply(h.ctx)

    assert.deepEqual(h.registered.map((entry) => [entry.name, entry.key]), [['plugins.bundle.config', 'dsh-agent-message']])
    assert.equal(h.components.length, 1)
    assert.equal(typeof h.registered[0].inject, 'function')
    assert.equal(h.observers.length, 0, 'fork must not run the old display observer')
    assert.equal(h.listeners.length, 0, 'fork must not install display document listeners')
    assert.equal(h.bodyQueries, 0, 'fork must not scan the document body')
    assertConfigOnlyStyles(h)
  } finally {
    await h.restore()
  }
})

test('configForms 缺失时跳过插件配置入口，且不留下展示或 DOM 副作用', async () => {
  const h = await harness('no-config-forms', { lackingConfigForms: true })
  try {
    h.client.apply(h.ctx)
    assert.equal(h.registered.length, 0)
    assert.equal(h.components.length, 0)
    assert.equal(h.observers.length, 0)
    assert.equal(h.listeners.length, 0)
    assert.equal(h.bodyQueries, 0)
    assertConfigOnlyStyles(h)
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

test('配置文案跟随界面语言，卸载清理监听器与样式且重复装载不累积', async () => {
  const options = { locale: 'zh' }
  const h = await harness('config-locale', options)
  try {
    h.client.apply(h.ctx)
    const pageText = () => textOf(renderTree(
      h.components[0]({ view: 'page', liveForm: h.registered[0].inject().liveForm }),
    ))
    assert.match(pageText(), /投递卡片/)
    assert.match(pageText(), /在投递结果卡片中显示技术细节/)
    options.locale = 'en'
    assert.match(pageText(), /Delivery card/)
    assert.match(pageText(), /Show technical details on delivery result cards/)

    assert.equal(h.listeners.length, 0)
    await h.dispose()
    assert.equal(h.registered.length, 0)
    assert.equal(h.listeners.length, 0)
    assert.equal(h.styles.filter((style) => style.isConnected).length, 0, 'unload removes the config style element')
    assert.ok(h.observers.every((observer) => observer.disconnected))

    h.client.apply(h.ctx)
    assert.equal(h.registered.length, 1)
    assert.equal(h.registered[0].name, 'plugins.bundle.config')
    assert.ok(h.styles.filter((style) => style.isConnected).length <= 1, 'reload does not accumulate style elements')
    assertConfigOnlyStyles(h)
  } finally {
    await h.restore()
  }
})
