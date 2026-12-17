import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'

// The tooltip is driven the same way client-source.test.js drives isMessageCardSurfaceClick: the two
// functions are compiled out of lib/client.js with a minimal stateful React stub and fake geometry, so the
// hover/focus/timer lifecycle is regression-tested without a browser or a copy of the DOM.

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** A tiny React stub with hook slots keyed by call order, enough for one component instance. */
function reactStub() {
  const slots = []
  const pending = []
  const cleanups = []
  let cursor = 0
  let dirty = false
  const sameDeps = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) {
      const index = cursor++
      slots[index] ??= initial
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; dirty = true }]
    },
    useRef(initial) {
      const index = cursor++
      slots[index] ??= { current: initial }
      return slots[index]
    },
    useId: () => ':tooltip:',
    useEffect(effect, deps) {
      const index = cursor++
      if (sameDeps(deps, slots[index]?.deps)) return
      slots[index] = { deps }
      pending.push(() => { cleanups[index]?.(); cleanups[index] = effect() })
    },
  }
  let attach = () => {}
  return {
    React,
    /** Commit order mirrors React: render, attach refs, run effects, and re-render until state settles. */
    render(component, props) {
      let tree
      for (let pass = 0; pass < 5; pass += 1) {
        cursor = 0
        dirty = false
        pending.length = 0
        tree = component(props)
        attach(tree)
        for (const effect of pending.splice(0)) effect()
        if (!dirty) return tree
      }
      throw new Error('state did not settle after 5 renders')
    },
    onCommit(callback) { attach = callback },
    get dirty() { return dirty },
    flush: () => { for (const cleanup of cleanups) cleanup?.() },
  }
}

function renderTree(node) {
  if (Array.isArray(node)) return node.flatMap(renderTree)
  if (node == null || typeof node === 'boolean') return []
  if (typeof node !== 'object') return [node]
  if (typeof node.type === 'symbol') return renderTree(node.props.children)
  if (typeof node.type === 'function') return renderTree(node.type(node.props))
  return [{ ...node, children: renderTree(node.props.children) }]
}

const find = (tree, className) => tree.find((node) => typeof node === 'object' && node.props.className === className) ?? null

/**
 * Compile PreviewText and its helpers out of the Client source with explicit fake globals.
 * Positional arguments follow the parameter list one for one.
 */
function compilePreview(React, env) {
  const start = source.indexOf('const pointerInput = { fallback: false }')
  const end = source.indexOf('function previewContent')
  assert.ok(start > 0 && end > start, 'tooltip helpers must sit right above previewContent')
  const names = ['React', 'document', 'window', 'setTimeout', 'clearTimeout', 'ResizeObserver', 'h']
  const values = [React, env.document, env.window, env.timers.setTimeout.bind(env.timers), env.timers.clearTimeout.bind(env.timers),
    globalThis.ResizeObserver, React.createElement]
  return compileFunction(`${source.slice(start, end)}\nreturn PreviewText`, names)(...values)
}

function environment({ clipped = true } = {}) {
  const documentListeners = []
  const windowListeners = []
  const observers = []
  const timers = { next: 0, pending: new Map(),
    setTimeout(callback, delay) { const id = ++this.next; this.pending.set(id, { callback, at: this.now + delay }); return id },
    clearTimeout(id) { this.pending.delete(id) },
    now: 0,
    tick(ms) {
      this.now += ms
      for (const [id, timer] of [...this.pending].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > this.now) continue
        this.pending.delete(id)
        timer.callback()
      }
    } }
  const anchor = { scrollWidth: clipped ? 240 : 80, clientWidth: 80,
    getBoundingClientRect: () => ({ left: 100, right: 180, top: 300, bottom: 318 }) }
  const bubble = { style: {}, dataset: {}, isConnected: true, open: false,
    getBoundingClientRect: () => ({ width: 200, height: 26 }),
    matches(selector) { assert.equal(selector, ':popover-open'); return this.open },
    showPopover() { this.open = true }, hidePopover() { this.open = false } }
  const document = { documentElement: { dataset: {} },
    addEventListener: (type, handler, capture) => { documentListeners.push({ type, handler, capture }) },
    removeEventListener: (type, handler, capture) => {
      const index = documentListeners.findIndex((entry) => entry.type === type && entry.handler === handler && entry.capture === capture)
      if (index >= 0) documentListeners.splice(index, 1)
    } }
  const window = { innerWidth: 1280, innerHeight: 800, hover: true,
    matchMedia() { return { matches: this.hover } },
    addEventListener: (type, handler) => { windowListeners.push({ type, handler }) },
    removeEventListener: (type, handler) => {
      const index = windowListeners.findIndex((entry) => entry.type === type && entry.handler === handler)
      if (index >= 0) windowListeners.splice(index, 1)
    } }
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this) }
    observe(target) { this.target = target }
    disconnect() { this.disconnected = true }
  }
  return { document, window, timers, observers, anchor, bubble, documentListeners, windowListeners }
}

function mount(PreviewText, stub, env) {
  stub.onCommit((raw) => {
    const tree = renderTree(raw)
    const anchorNode = find(tree, 'agent-msg-card-preview-text')
    const bubbleNode = find(tree, 'agent-msg-tooltip')
    anchorNode.props.ref.current = env.anchor
    if (bubbleNode) bubbleNode.props.ref.current = env.bubble
  })
  const render = () => {
    const tree = renderTree(stub.render(PreviewText, { label: '· 正文' }))
    return { anchorNode: find(tree, 'agent-msg-card-preview-text'), bubbleNode: find(tree, 'agent-msg-tooltip') }
  }
  return { render, get dirty() { return stub.dirty }, flush: stub.flush }
}

test('截断摘要：hover 延迟 200ms 与键盘 focus 各自独立触发，气泡是锚点的兄弟并经 Popover top layer 展示', () => {
  const env = environment()
  const stub = reactStub()
  const PreviewText = compilePreview(stub.React, env)
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  try {
    const view = mount(PreviewText, stub, env)
    let { anchorNode, bubbleNode } = view.render()
    assert.equal(anchorNode.props.tabIndex, 0)
    assert.equal(anchorNode.props['data-agent-msg-clipped'], '')
    assert.equal(bubbleNode, null, 'nothing shows before hover or focus')

    // Keyboard focus shows immediately and is linked by aria-describedby.
    anchorNode.props.onFocus()
    ;({ anchorNode, bubbleNode } = view.render())
    assert.equal(bubbleNode.props.role, 'tooltip')
    assert.equal(bubbleNode.props.popover, 'manual')
    assert.equal(anchorNode.props['aria-describedby'], bubbleNode.props.id)
    assert.equal(env.bubble.open, true, 'the bubble is promoted to the top layer')
    assert.equal(env.bubble.style.visibility, 'visible')
    assert.equal(env.bubble.dataset.side, 'top')
    assert.equal(bubbleNode.children.join(''), '· 正文')

    // Hover and focus are independent: leaving the pointer while focused keeps the bubble; Escape closes it.
    anchorNode.props.onPointerEnter({ pointerType: 'mouse' })
    anchorNode.props.onPointerLeave({ pointerType: 'mouse' })
    assert.ok(view.render().bubbleNode, 'focus alone keeps the bubble after pointer leave')
    const escape = env.documentListeners.filter((entry) => entry.type === 'keydown' && entry.capture).pop()
    let prevented = false
    escape.handler({ key: 'Escape', preventDefault() { prevented = true }, stopPropagation() {} })
    assert.equal(prevented, true)
    assert.equal(view.render().bubbleNode, null, 'Escape withdraws the bubble')
    assert.equal(env.bubble.open, false)
    assert.equal(env.documentListeners.filter((entry) => entry.type === 'keydown' && entry.capture).length, 0, 'the Escape listener leaves with the bubble')

    // Hover waits 200ms; leaving before it fires cancels the pending show.
    anchorNode.props.onPointerEnter({ pointerType: 'mouse' })
    env.timers.tick(199)
    assert.equal(view.dirty, false, 'no state change before the delay elapses')
    env.timers.tick(1)
    assert.ok(view.render().bubbleNode, 'the bubble opens after 200ms')
    anchorNode.props.onPointerEnter({ pointerType: 'mouse' })
    anchorNode.props.onPointerLeave({ pointerType: 'mouse' })
    env.timers.tick(500)
    assert.equal(view.render().bubbleNode, null, 'pointer leave withdraws and cancels the pending show')
    anchorNode.props.onPointerEnter({ pointerType: 'touch' })
    env.timers.tick(500)
    assert.equal(view.render().bubbleNode, null, 'touch never hovers')

    // A pointer press makes the following focus silent; a key press hands focus back to the keyboard.
    env.document.documentElement.dataset.inputModality = 'pointer'
    anchorNode.props.onFocus()
    assert.equal(view.render().bubbleNode, null, 'focus after a pointer press stays silent')
    env.document.documentElement.dataset.inputModality = 'keyboard'
    anchorNode.props.onFocus()
    assert.ok(view.render().bubbleNode, 'keyboard focus shows')
    anchorNode.props.onBlur()
    assert.equal(view.render().bubbleNode, null, 'blur without hover withdraws')

    // The measure observer keeps the Tab stop honest: fitting text loses the stop and the attribute.
    env.anchor.scrollWidth = env.anchor.clientWidth
    env.observers.at(-1).callback()
    ;({ anchorNode } = view.render())
    assert.equal(anchorNode.props.tabIndex, undefined)
    assert.equal(anchorNode.props['data-agent-msg-clipped'], undefined)
    anchorNode.props.onFocus()
    assert.equal(view.render().bubbleNode, null, 'unclipped text never shows a bubble')
    view.flush()
    assert.equal(env.timers.pending.size, 0, 'unmount leaves no pending show timer')
    assert.equal(env.windowListeners.length, 0, 'unmount removes the resize listener')
  } finally {
    if (previousObserver) Object.defineProperty(globalThis, 'ResizeObserver', previousObserver)
    else delete globalThis.ResizeObserver
  }
})

test('滚动或 resize 后锚点离开视口、或不再截断时撤回气泡，而不是悬在视口边缘', () => {
  const env = environment()
  const stub = reactStub()
  const PreviewText = compilePreview(stub.React, env)
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  try {
    const view = mount(PreviewText, stub, env)
    const { anchorNode } = view.render()
    anchorNode.props.onFocus()
    assert.ok(view.render().bubbleNode)
    // A scroll re-fits against the fresh anchor rect and keeps a visible bubble positioned.
    env.anchor.getBoundingClientRect = () => ({ left: 100, right: 180, top: 310, bottom: 328 })
    env.documentListeners.find((entry) => entry.type === 'scroll').handler()
    assert.equal(env.bubble.style.top, '276px', 'top placement = anchor.top - gap - height')
    // The anchor scrolled out of the viewport: withdraw.
    env.anchor.getBoundingClientRect = () => ({ left: 100, right: 180, top: -40, bottom: -22 })
    env.documentListeners.find((entry) => entry.type === 'scroll').handler()
    assert.equal(view.render().bubbleNode, null)
    assert.equal(env.bubble.open, false)
  } finally {
    if (previousObserver) Object.defineProperty(globalThis, 'ResizeObserver', previousObserver)
    else delete globalThis.ResizeObserver
  }
})

test('placePreviewBubble 优先上方，空间不足时换到下方、右侧、左侧，并始终留在 12px 视口边距内', () => {
  const start = source.indexOf('function placePreviewBubble')
  const end = source.indexOf('function PreviewText')
  const placeFor = (innerWidth, innerHeight) => compileFunction(`${source.slice(start, end)}\nreturn placePreviewBubble`,
    ['window'])({ innerWidth, innerHeight })
  const anchor = { left: 100, right: 180, top: 300, bottom: 318 }
  assert.deepEqual(placeFor(1280, 800)(anchor, 200, 26, 8), { side: 'top', left: 40, top: 266 })
  assert.deepEqual(placeFor(1280, 800)({ left: 100, right: 180, top: 20, bottom: 38 }, 200, 26, 8), { side: 'bottom', left: 40, top: 46 })
  assert.equal(placeFor(340, 64)({ left: 60, right: 100, top: 18, bottom: 36 }, 200, 26, 8).side, 'right')
  // Nothing fits: keep the preferred side, cap the oversized bubble, and clamp inside the margins.
  assert.deepEqual(placeFor(240, 60)({ left: 100, right: 160, top: 20, bottom: 36 }, 200, 26, 8), { side: 'top', left: 28, top: 12 })
  assert.equal(placeFor(320, 800)(anchor, 400, 26, 8).left, 12)
})

test('tooltip 不 require Harness Client 包、不向 document.body 追加节点；气泡样式改写 UA [popover] 的 inset/margin/border', () => {
  assert.doesNotMatch(source, /require\("@deepseek-ai\//)
  assert.doesNotMatch(source, /createPortal|document\.body\.appendChild/)
  const preview = source.slice(source.indexOf('function PreviewText'), source.indexOf('function previewContent'))
  assert.match(preview, /ref: anchor, "aria-describedby": position === null \? undefined : id/)
  assert.match(preview, /h\("span", \{ \.\.\.events, className: "agent-msg-card-preview-text"/)
  assert.match(preview, /h\("button", \{ \.\.\.events, type: "button", className: "agent-msg-host"/)
  assert.match(preview, /tabIndex: clipped \? 0 : undefined/)
  assert.match(preview, /React\.useEffect\(\(\) => cancelShow, \[\]\)/)
  const css = source.slice(source.indexOf('const css = `'), source.indexOf('const tag = document.createElement("style")'))
  const rule = /\.agent-msg-tooltip \{[^}]*\}/.exec(css)?.[0]
  for (const declaration of ['position: fixed', 'inset: auto', 'margin: 0', 'border: 0',
    'background: var(--dsw-alias-tooltip-bg)', 'color: var(--dsw-alias-tooltip-label)']) {
    assert.ok(rule.includes(declaration), declaration)
  }
  assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgb\(|translateY/, 'token colors only, and placement needs no transform')
  // Clicking the summary still toggles the card: its tabindex must not make it a "native control".
  assert.match(source, /"\[tabindex\]:not\(\.agent-msg-card-preview-text\)"/)
})
