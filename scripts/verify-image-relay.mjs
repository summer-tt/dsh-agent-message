#!/usr/bin/env node
/**
 * Native image relay acceptance against an installed DSH Web build.
 *
 *   DSH_INSTALL_ROOT=/path/to/release DSH_CORE_ROOT=/path/to/core \
 *   DSH_AGENT_MESSAGE_UI_ROOT=/path/to/dsh-agent-message-ui \
 *     node scripts/verify-image-relay.mjs [--text-only | --history-pressure]
 *
 * DSH_INSTALL_ROOT contains node_modules/@deepseek-ai/dsh. DSH_SOURCE_ROOT
 * overrides it with a Core source worktree after `pnpm run build:artifacts`.
 * DSH_CORE_ROOT
 * supplies Playwright from apps/web. DSH_CHROMIUM may name a compatible
 * Chromium executable if Playwright's default browser is unavailable.
 * DSH_AGENT_MESSAGE_UI_ROOT points to the standalone dsh-agent-message-ui
 * package root staged beside this fork by the browser fixture; this fork does
 * not depend on the display package at runtime.
 * --text-only exercises the isolated runner and text relay baseline.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const uiRoot = process.env.DSH_AGENT_MESSAGE_UI_ROOT ? resolve(process.env.DSH_AGENT_MESSAGE_UI_ROOT) : undefined
const installRoot = resolve(process.env.DSH_INSTALL_ROOT ?? join(homedir(), '.local/share/dsh/dotfile/releases/v0.2.2-fix-391693996bbe'))
const coreRoot = resolve(process.env.DSH_CORE_ROOT ?? process.env.DSH_SOURCE_ROOT ?? join(pluginRoot, '../../../deepseek-harness'))
const timeout = 20_000
const provider = 'relay-acceptance'
const model = 'relay-vision'
const toolName = 'send_agent_message'
const png = [
  { name: 'relay-red.png', width: 32, base64: 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAAJElEQVR4nGP4z8BAU0Rb00ctGLVg1IJRC0YtGLVg1IJRC6iGAC4e/R+E9CDMAAAAAElFTkSuQmCC' },
  { name: 'relay-blue.png', width: 48, base64: 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAM0lEQVR4nO3OQQ0AAAgEIKPbXFt4PtgIQFXPL/mBkJCQUHogJCQklB4ICQkJpQdCQkK3FnxI+nnmm1qFAAAAAElFTkSuQmCC' },
]
const earlierImage = {
  name: 'earlier-recipient.png', width: 24,
  base64: 'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAHklEQVR4nGNg+M9AHTRq0KhBowaNGjRq0KhBA28QAMbdPd+iAqX8AAAAAElFTkSuQmCC',
}
const targetPrompt = 'Image relay fixture: initialize recipient'
const textPrompt = 'Image relay fixture: send text baseline'
const imagePrompt = 'Image relay fixture: send the second image, then the first'
const textRelay = 'Synthetic relay text baseline'
const imageRelay = 'Synthetic relay with ordered images.\n① Second image first.\n② First image last.'
const targetReady = 'RECIPIENT_READY'
const targetAck = 'RECIPIENT_ACCEPTED'
const senderAck = 'SENDER_FINISHED'

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function contentOf(message) {
  return typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : message?.content ?? []
}

function contains(message, text) {
  return contentOf(message).some(block => block.type === 'text' && block.text.includes(text))
}

async function waitFor(label, read, ms = timeout) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const result = await read()
    if (result) return result
    await delay(75)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function startModelEndpoint({ destination, requests, failures }) {
  // Real llm-pi-ai writes OpenAI Completions requests here. This server only
  // chooses the next model response. The Host still executes actual tools.
  return createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST')
      assert.equal(request.url, '/v1/chat/completions')
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      assert.equal(body.model, model)
      requests.push(body)
      const latest = body.messages.findLast(message => message.role === 'user'
        && [targetPrompt, textPrompt, imagePrompt, textRelay, imageRelay].some(text => contains(message, text)))
      assert.ok(latest, 'model request includes one of the synthetic prompts')
      const image = contains(latest, imagePrompt)
      const sending = image || contains(latest, textPrompt)
      const callId = image ? 'call_relay_image' : 'call_relay_text'
      const afterTool = body.messages.some(message => message.role === 'tool' && message.tool_call_id === callId)
      const emitTool = sending && !afterTool
      const delta = { role: 'assistant' }
      if (emitTool) {
        assert.ok(body.tools?.some(tool => tool.function?.name === toolName), 'the actual tool is advertised to the model')
        const args = { to: destination.id, content: image ? imageRelay : textRelay, mode: 'followup' }
        assert.ok(args.to, 'recipient was created before sending')
        if (image) args.images = [2, 1].map(imageIndex => ({ messageId: 'current-turn', imageIndex }))
        delta.tool_calls = [{ index: 0, id: callId, type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }]
      } else {
        delta.content = sending ? senderAck : contains(latest, targetPrompt) ? targetReady : targetAck
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const frame = (choice, usage) => `data: ${JSON.stringify({
        id: 'chatcmpl-relay', object: 'chat.completion.chunk', created: 1, model, choices: [choice], ...(usage && { usage }),
      })}\n\n`
      response.write(frame({ index: 0, delta, finish_reason: null }))
      response.end(frame({ index: 0, delta: {}, finish_reason: emitTool ? 'tool_calls' : 'stop' }, {
        prompt_tokens: 12, completion_tokens: 5, total_tokens: 17,
      }) + 'data: [DONE]\n\n')
    } catch (error) {
      failures.push(error.message)
      response.writeHead(500).end('Unexpected synthetic model request')
    }
  })
}

async function stagePluginPackage(sourceRoot, modules) {
  const pkg = JSON.parse(await readFile(join(sourceRoot, 'package.json'), 'utf8'))
  assert.equal(typeof pkg.name, 'string', `${sourceRoot} must declare a package name`)
  const target = join(modules, pkg.name)
  await mkdir(target, { recursive: true })
  for (const entry of ['package.json', 'cordis.patch.yml', 'lib', 'locale', 'icon.svg']) {
    await cp(join(sourceRoot, entry), join(target, entry), { recursive: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  return pkg
}

async function prepareProfile(root, modelPort, historyPressure) {
  const home = join(root, 'home')
  const dshHome = join(home, '.dsh')
  const sessions = join(dshHome, 'sessions')
  const profile = join(dshHome, 'profiles', 'relay-check')
  const workspace = join(root, 'workspace')
  const modules = join(profile, 'node_modules')
  const releaseRequire = createRequire(join(installRoot, 'package.json'))
  const cliManifest = process.env.DSH_SOURCE_ROOT
    ? join(resolve(process.env.DSH_SOURCE_ROOT), 'apps/cli/package.json')
    : releaseRequire.resolve('@deepseek-ai/dsh/package.json')
  const cliPackage = JSON.parse(await readFile(cliManifest, 'utf8'))
  assert.equal(cliPackage.name, '@deepseek-ai/dsh')
  const cli = join(dirname(cliManifest), cliPackage.bin.dsh)
  await Promise.all([mkdir(workspace), mkdir(modules, { recursive: true })])
  // Stage this fork and the standalone display plugin under the isolated
  // profile so the installed Core resolves their peers. Do not use the
  // worktree's older dev-dependency copies.
  const pluginPackage = await stagePluginPackage(pluginRoot, modules)
  assert.ok(uiRoot, 'set DSH_AGENT_MESSAGE_UI_ROOT to the dsh-agent-message-ui package root')
  const uiPackage = await stagePluginPackage(uiRoot, modules)
  assert.equal(uiPackage.name, 'dsh-agent-message-ui', 'DSH_AGENT_MESSAGE_UI_ROOT must point to the dsh-agent-message-ui package root')
  const coreModules = process.env.DSH_SOURCE_ROOT ? join(dirname(cliManifest), 'node_modules') : join(installRoot, 'node_modules')
  const packageScope = join(modules, '@deepseek-ai')
  await mkdir(packageScope, { recursive: true })
  const peers = new Set([
    ...Object.keys(pluginPackage.peerDependencies ?? {}),
    ...Object.keys(uiPackage.peerDependencies ?? {}),
  ])
  for (const name of peers) {
    await symlink(join(coreModules, name), join(modules, name), 'junction')
  }
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    name: 'relay-check', private: true,
    dependencies: { [pluginPackage.name]: pluginPackage.version, [uiPackage.name]: uiPackage.version },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', pluginPackage.name, uiPackage.name] } },
  }))
  // JSON is a YAML subset. All endpoints and session paths are private to this run.
  const modelOrigin = `http://127.0.0.1:${modelPort}`
  await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
    { id: 'agent-default-model', config: { provider, model } },
    { id: 'llm-pi-ai', config: { providers: { [provider]: {
      api: 'openai-completions', apiKeyEnv: 'RELAY_ACCEPTANCE_KEY', baseURL: `${modelOrigin}/v1`,
      models: [{ id: model, input: ['text', 'image'], contextWindow: 65_536, maxTokens: 4096 }],
      ...(historyPressure && { maxRequestImages: 2, imageOffloadCountQuantum: 2 }),
    } } } },
    { id: 'llm-deepseek', disabled: true },
    { id: 'llm-deepseek-account', disabled: true },
    { id: 'deepseek-account', config: {
      platformOrigin: modelOrigin, harnessOrigin: modelOrigin, inferenceOrigin: modelOrigin, allowLoopbackHttp: true,
    } },
    { id: 'session-title-llm', disabled: true },
    { id: 'ui-settings-models', config: { credentialOnboarding: false } },
    { id: 'session-persistence-jsonl', config: { root: sessions, compression: 'none' } },
  ]))
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.local/state'),
    DSH_HOME: dshHome,
    DSH_TELEMETRY_DISABLED: '1',
    RELAY_ACCEPTANCE_KEY: 'isolated-fake-key',
  }
  return { cli, version: cliPackage.version, workspace, sessions, env }
}

function bootWeb(profile) {
  const child = spawn(process.execPath, [profile.cli, '--profile', 'relay-check', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd: profile.workspace, env: profile.env, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let startError
  child.once('error', error => { startError = error })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output = (output + data).slice(-24_000) })
  const stopped = once(child, 'close').catch(() => {})
  return {
    async url() {
      return waitFor('isolated DSH Web URL', () => {
        if (startError) throw startError
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`DSH Web exited (${child.exitCode ?? child.signalCode})`)
        return output.match(/dsh web: (http:\/\/[^\s]+)/)?.[1]
      }, 40_000)
    },
    diagnostics() {
      return output.replace(/token=[^\s&"']+/g, 'token=<redacted>')
    },
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
      try { await stopped } finally { clearTimeout(timer) }
    },
  }
}

async function connectWorkspace(page, workspace) {
  await page.getByRole('button', { name: 'Add workspace', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  await dialog.getByRole('button', { name: 'Edit path' }).click()
  const editor = dialog.getByRole('textbox', { name: 'Edit path' })
  await editor.fill(workspace)
  await editor.press('Enter')
  await dialog.getByRole('button', { name: 'Open', exact: true }).click()
  await composer(page).waitFor()
}

function composer(page) {
  return page.locator('[data-composer-input][contenteditable="true"]').first()
}

async function sendPrompt(page, text, files = []) {
  if (files.length > 0) {
    await page.locator('input[type="file"][multiple]').setInputFiles(files.map(file => ({
      name: file.name, mimeType: 'image/png', buffer: Buffer.from(file.base64, 'base64'),
    })))
    for (const file of files) {
      await page.locator('button[aria-busy="false"]', { has: page.getByRole('img', { name: file.name, exact: true }) }).waitFor()
    }
  }
  const response = page.waitForResponse('**/api/session/prompt')
  await composer(page).fill(text)
  await composer(page).press('Enter')
  const received = await response
  const rpc = await received.json()
  assert.equal(rpc.result?.ok, true, `prompt rejected: ${JSON.stringify(rpc.result?.error)}`)
  return received.request().postDataJSON().payload.args.request.sessionId
}

async function readSessions(root) {
  let paths
  try { paths = await readdir(root, { recursive: true }) } catch (error) {
    if (error.code === 'ENOENT') return new Map()
    throw error
  }
  const logs = new Map()
  for (const path of paths.filter(path => /session(?:\.v\d+)?\.jsonl$/.test(path))) {
    const raw = await readFile(join(root, path), 'utf8')
    // The writer may have appended part of its last line during this read.
    const rows = raw.split('\n').slice(0, -1).filter(Boolean).map(line => JSON.parse(line))
    const [header, ...events] = rows
    if (header?.type === 'session') logs.set(header.id, { raw, events })
  }
  return logs
}

function imageRefs(message) {
  return message.content.filter(block => block.type === 'image').map(block => block.attachment)
}

function checkRecipient(log, senderId, recipientId, relayText, refs) {
  const matches = message => message.source?.kind === 'dsh-agent-message' && contains(message, relayText)
  const insertions = []
  const claimed = []
  const inbox = []
  for (const event of log.events) {
    if (event.type !== 'agent/inbox/spliced' || event.data.target !== 'next-turn') continue
    const { start, removedCount, inserted, outcome } = event.data
    const removed = inbox.splice(start, removedCount ?? 0, ...inserted)
    insertions.push(...inserted.filter(matches))
    if (outcome !== 'canceled') claimed.push(...removed.filter(matches))
  }
  assert.equal(insertions.length, 1, 'one durable next-turn Inbox insertion')
  const [message] = insertions
  assert.deepEqual(claimed, [message], 'the exact Inbox occurrence was claimed once')
  assert.equal(message.role, 'user')
  assert.equal(message.source.form, 'relay')
  assert.equal(message.source.senderSessionId, senderId)
  assert.equal(message.source.targetSessionId, recipientId)
  assert.deepEqual(imageRefs(message), refs, 'Inbox contains the selected durable references in order')
  const delivered = log.events.flatMap(event => event.type === 'user/message' && matches(event.data) ? [event.data] : [])
  assert.deepEqual(delivered, [message], 'the Session history contains the same relay identity, source and blocks')
  return message.id
}

function checkOffload(log, request) {
  const historyIndex = log.events.findIndex(event => event.type === 'user/message' && contains(event.data, targetPrompt))
  const relayIndex = log.events.findIndex(event => event.type === 'user/message' && contains(event.data, imageRelay))
  assert.ok(historyIndex >= 0 && relayIndex > historyIndex)
  const dropped = log.events.flatMap(event => event.type === 'image/offload' ? event.data.targets : [])
  assert.deepEqual(dropped, [
    { seq: historyIndex, imageIndexes: [0] },
    { seq: relayIndex, imageIndexes: [0] },
  ], 'Core offloaded the older user image and the first image in the relay')
  const placeholders = request.messages.flatMap(message => contentOf(message)).filter(block =>
    block.type === 'text' && block.text.includes('image omitted to fit request image limits;'))
  assert.equal(placeholders.length, 2, 'the adapter projected both omissions as placeholders')
  assert.ok(placeholders[0].text.includes(earlierImage.name))
  assert.ok(placeholders[1].text.includes(png[1].name))
}

function checkModelRequest(requests, relayText, expectedFiles) {
  const request = requests.find(body => body.messages.some(message => message.role === 'user' && contains(message, relayText)))
  assert.ok(request, 'recipient reached the real adapter endpoint')
  const pos = request.messages.findIndex(message => message.role === 'user' && contains(message, relayText))
  const blocks = contentOf(request.messages[pos]).filter(block => block.type === 'image_url')
  const actual = blocks.map(block => {
    const data = block.image_url?.url?.match(/^data:image\/png;base64,(.+)$/)?.[1]
    assert.ok(data, 'recipient request image block contains inline PNG bytes')
    return digest(Buffer.from(data, 'base64'))
  })
  assert.deepEqual(actual, expectedFiles.map(file => digest(Buffer.from(file.base64, 'base64'))), 'recipient model saw the expected image bytes in order')
  return request
}

function cards(page, direction) {
  return page.locator(`.agent-msg-card[data-direction="${direction}"]`)
}

async function revealCard(page, card) {
  await card.waitFor({ state: 'attached' })
  if (await card.isVisible()) return
  const turn = await card.evaluate(element => element.closest('[data-chat-turn]')?.dataset.chatTurn)
  if (turn !== undefined) {
    const turnToggle = page.locator(`[data-turn-process="${turn}"]`)
    if (await turnToggle.isVisible() && await turnToggle.getAttribute('aria-expanded') === 'false') await turnToggle.click()
  }
  const group = card.locator('xpath=ancestor::*[@data-chat-group-key][1]')
  const header = group.locator('[data-process-activity]').first()
  if (await header.isVisible() && await header.getAttribute('aria-expanded') === 'false') await header.click()
  await card.waitFor()
}

async function checkCardSizes(card, expanded, mixed) {
  const metrics = await card.evaluate((row, expanded) => {
    const previous = row.style.width
    const header = row.querySelector('.agent-msg-card-header')
    const visible = selector => {
      const element = row.querySelector(selector)
      return !!element && getComputedStyle(element).visibility === 'visible' && element.getBoundingClientRect().width > 0
    }
    try {
      return [280, 340, 390, 500, 510, 656, 900].map(width => {
        row.style.width = `${width}px`
        return { width, overflow: header.scrollWidth - header.clientWidth, rowOverflow: row.scrollWidth - row.clientWidth,
          preview: visible('.agent-msg-card-preview-text'), images: visible('.agent-msg-card-preview-images'),
          clock: visible('time'), link: visible('.agent-msg-card-link span'),
          status: row.dataset.direction === 'received' || visible('.agent-msg-card-status'),
          footer: expanded && visible('.agent-msg-origin span') }
      })
    } finally { row.style.width = previous }
  }, expanded)
  for (const metric of metrics) {
    const context = `card layout ${JSON.stringify(metric)}`
    assert.ok(metric.overflow <= 1 && metric.rowOverflow <= 1 && metric.clock && metric.link && metric.status, context)
    if (expanded) assert.ok(metric.footer, context)
    else assert.ok(metric.preview && (!mixed || metric.images), context)
  }
}

async function checkCard(page, card, text, files, reads, scope, { cold = false, receiptId } = {}) {
  await revealCard(page, card)
  const toggle = card.locator('.agent-msg-card-toggle')
  const scopedReads = () => reads.filter(read => read.sessionId === scope && read.attachment.width !== earlierImage.width)
  const seen = scopedReads().length
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await card.locator('img').count(), 0, 'collapsed card has no gallery images')
  await checkCardSizes(card, false, files.length > 0)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  if (cold) assert.equal(seen, 0, 'the recipient made no relay attachment requests before expansion')
  assert.equal(scopedReads().length, seen, 'the card made no attachment requests while collapsed')
  await toggle.click()
  const body = card.locator('.agent-msg-card-text')
  await body.waitFor()
  assert.equal(await body.textContent(), text)
  assert.equal(await body.innerText(), text, 'message line breaks survive the compact layout')
  await checkCardSizes(card, true, files.length > 0)
  if (files.length === 0) assert.equal(await card.locator('.agent-msg-card-preview').count(), 0, 'a one-line body is not repeated')
  else assert.equal(await body.locator('.agent-msg-point').count(), 2)
  if (receiptId !== undefined) {
    assert.equal(await card.getAttribute('data-state'), 'accepted', 'sender shows the Inbox acceptance state')
    const details = card.getByRole('button', { name: 'Delivery details' })
    assert.equal(await card.locator('.agent-msg-card-receipt').isVisible(), false)
    await details.press('Enter')
    await card.locator('.agent-msg-card-receipt code').waitFor()
    assert.equal(await card.locator('.agent-msg-card-receipt code').textContent(), receiptId, 'sender displays the exact Inbox ID')
    await details.press('Space')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  }
  if (files.length > 0) {
    const images = card.locator('[data-variant="tile"] img')
    await waitFor('decoded native gallery images', async () => {
      const widths = await images.evaluateAll(elements => elements.map(image => image.naturalWidth))
      return widths.length === files.length && widths.every(width => width > 0) ? widths : false
    }).then(widths => assert.deepEqual(widths, files.map(file => file.width), 'native gallery preserves selection order'))
  } else {
    assert.equal(await card.locator('img').count(), 0, 'text baseline has no gallery')
  }
  if (cold) {
    assert.deepEqual(scopedReads().map(read => read.attachment.width).sort(), files.map(file => file.width).sort(),
      'expanded recipient card reads each image under its own Session scope')
  } else {
    assert.equal(scopedReads().length, seen, 'expanded sender card reuses its original upload cache')
  }
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await card.locator('img').count(), 0)
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log('Usage: node scripts/verify-image-relay.mjs [--text-only | --history-pressure]\nSet DSH_AGENT_MESSAGE_UI_ROOT for the display plugin, DSH_INSTALL_ROOT or DSH_SOURCE_ROOT for Core, DSH_CORE_ROOT for Playwright, and DSH_CHROMIUM for the browser.')
    return
  }
  assert.ok(args.length === 0 || (args.length === 1 && ['--text-only', '--history-pressure'].includes(args[0])), 'unexpected command arguments')
  assert.ok(uiRoot, 'set DSH_AGENT_MESSAGE_UI_ROOT to the dsh-agent-message-ui package root')
  const textOnly = args.includes('--text-only')
  const historyPressure = args.includes('--history-pressure')
  const { chromium } = createRequire(join(coreRoot, 'apps/web/package.json'))('playwright')
  const root = await mkdtemp(join(tmpdir(), 'dsh-image-relay-'))
  const requests = []
  const failures = []
  const destination = {}
  const endpoint = startModelEndpoint({ destination, requests, failures })
  let web
  let browser
  let page
  const consoleErrors = []
  try {
    endpoint.listen(0, '127.0.0.1')
    await once(endpoint, 'listening')
    const profile = await prepareProfile(root, endpoint.address().port, historyPressure)
    web = bootWeb(profile)
    const url = new URL(await web.url())
    assert.equal(url.hostname, '127.0.0.1')
    browser = await chromium.launch({ executablePath: process.env.DSH_CHROMIUM, timeout })
    page = await browser.newPage({ locale: 'en-US', viewport: { width: 1680, height: 1000 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(timeout)
    // Prevent the fresh browser from contacting account, catalog or analytics services.
    await page.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort())
    const pageErrors = []
    const reads = []
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text().split('\n')[0].slice(0, 400))
    })
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/session/attachment') reads.push(request.postDataJSON().payload.args.request)
    })
    await page.goto(url.href)
    const notice = page.getByRole('dialog', { name: 'Preview Notice' })
    await notice.getByRole('button', { name: 'Continue', exact: true }).click()
    await notice.waitFor({ state: 'hidden' })
    await connectWorkspace(page, profile.workspace)
    destination.id = await sendPrompt(page, targetPrompt, historyPressure ? [earlierImage] : [])
    await page.getByText(targetReady, { exact: true }).waitFor()
    await page.getByRole('button', { name: 'New session', exact: true }).last().click()
    await page.getByText(targetReady, { exact: true }).waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Select model, current relay-vision', exact: true }).waitFor()
    const senderId = await sendPrompt(page, textPrompt)
    assert.notEqual(senderId, destination.id)
    await page.getByText(senderAck, { exact: true }).waitFor()
    const logs = await waitFor('persisted text relay', async () => {
      const current = await readSessions(profile.sessions)
      return current.get(destination.id)?.events.some(event => event.type === 'user/message' && contains(event.data, textRelay)) && current
    })
    const textId = checkRecipient(logs.get(destination.id), senderId, destination.id, textRelay, [])
    await waitFor('recipient text adapter request', () => requests.some(body => body.messages.some(message => contains(message, textRelay))))
    checkModelRequest(requests, textRelay, [])
    await checkCard(page, cards(page, 'sent').last(), textRelay, [], reads, senderId, { receiptId: textId })
    if (!textOnly) {
      assert.equal(await sendPrompt(page, imagePrompt, png), senderId)
      await page.getByText(senderAck, { exact: true }).nth(1).waitFor()
      const imageLogs = await waitFor('committed image relay and tool receipt', async () => {
        const current = await readSessions(profile.sessions)
        const senderReceipt = current.get(senderId)?.events.some(event => event.type === 'tool/result'
          && event.data.message?.toolCallId === 'call_relay_image')
        const recipient = current.get(destination.id)?.events ?? []
        return senderReceipt && recipient.some(event => event.type === 'user/message' && contains(event.data, imageRelay))
          && (!historyPressure || recipient.some(event => event.type === 'image/offload')) && current
      })
      const senderLog = imageLogs.get(senderId)
      const recipientLog = imageLogs.get(destination.id)
      for (const log of [senderLog, recipientLog]) {
        for (const file of [...png, earlierImage]) {
          assert.ok(!log.raw.includes(file.base64), 'both persisted logs hold image references without raw PNG payloads')
        }
      }
      const source = senderLog.events.find(event => event.type === 'user/message' && contains(event.data, imagePrompt))?.data
      assert.equal(source?.source.kind, 'user', 'synthetic files were admitted as a real DSH user message')
      const refs = imageRefs(source)
      assert.deepEqual(refs.map(ref => ({ name: ref.name, width: ref.width, mediaType: ref.mediaType })),
        png.map(({ name, width }) => ({ name, width, mediaType: 'image/png' })), 'both source files were durably admitted')
      const orderedRefs = refs.toReversed()
      const relayId = checkRecipient(recipientLog, senderId, destination.id, imageRelay, orderedRefs)
      const result = senderLog.events.find(event => event.type === 'tool/result' && event.data.meta?.messageId === relayId)
      assert.ok(result, 'the real tool result records the recipient Inbox ID')
      assert.deepEqual(result.data.meta.imageRefs, orderedRefs.map(({ attachmentId, mediaType, bytes, width, height }) =>
        ({ attachmentId, mediaType, bytes, width, height })), 'sent presentation metadata has durable references in order')
      await waitFor('recipient adapter request', () => requests.some(body => body.messages.some(message => contains(message, imageRelay))))
      const request = checkModelRequest(requests, imageRelay, historyPressure ? [png[0]] : png.toReversed())
      if (historyPressure) checkOffload(recipientLog, request)
      await checkCard(page, cards(page, 'sent').last(), imageRelay, png.toReversed(), reads, senderId, { receiptId: relayId })
    }
    await cards(page, 'sent').last().getByRole('link', { name: /Open target session/ }).click()
    await page.locator(`[data-conversation-session="${destination.id}"]`).waitFor()
    await checkCard(page, cards(page, 'received').first(), textRelay, [], reads, destination.id, { cold: true })
    if (!textOnly) await checkCard(page, cards(page, 'received').last(), imageRelay, png.toReversed(), reads, destination.id, { cold: true })
    assert.deepEqual(pageErrors, [], 'Chromium reported no uncaught application errors')
    assert.deepEqual(consoleErrors.filter(message => message.includes('slot') && message.includes('crashed')), [],
      'Chromium slot rendering reported no crashes')
    assert.deepEqual(failures, [], 'the loopback model endpoint reported no invalid requests')
    console.log(`PASS Core ${profile.version}: real text tool → Inbox → persisted relay → adapter → Chromium cards`)
    if (!textOnly) console.log('PASS real PNG submission → ordered native Inbox refs → tool metadata → adapter PNG bytes → collapsed and expanded Chromium galleries')
    if (historyPressure) console.log('PASS recipient history pressure → durable image/offload → model request placeholders and remaining PNG')
  } catch (error) {
    if (failures.length > 0) console.error('Loopback model failures:', failures)
    if (consoleErrors.length > 0) console.error('Chromium console errors:', consoleErrors.slice(-10))
    if (page) {
      console.error((await page.locator('body').ariaSnapshot().catch(() => '')).slice(0, 4500))
      const transcript = page.locator('[data-chat-flow-kind], [data-conversation-session], [data-slot-error], .agent-msg-card')
      console.error(await transcript.evaluateAll(elements => elements.map(element => ({
        kind: element.getAttribute('data-chat-flow-kind'),
        scope: element.getAttribute('data-conversation-session'),
        direction: element.getAttribute('data-direction'),
        hidden: element.getAttribute('hidden'),
        slotError: element.getAttribute('data-slot-error'),
        text: element.textContent.slice(0, 72),
      }))).catch(() => []))
    }
    if (web) console.error(web.diagnostics())
    throw error
  } finally {
    try {
      await Promise.all([browser?.close(), web?.close()])
    } finally {
      if (endpoint.listening) {
        endpoint.close()
        endpoint.closeAllConnections()
        await once(endpoint, 'close')
      }
      await rm(root, { recursive: true, force: true })
    }
  }
}

main().catch(error => {
  console.error(String(error.stack ?? error).replace(/token=[^\s&"']+/g, 'token=<redacted>'))
  process.exitCode = 1
})
