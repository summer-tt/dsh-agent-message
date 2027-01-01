#!/usr/bin/env node
/**
 * Two isolated DSH Web Hosts, a private Zen gateway, and a synthetic OpenAI model.
 * Build Zen and its gateway first, then run:
 *   DSH_INSTALL_ROOT=/path/to/release DSH_CORE_ROOT=/path/to/core \
 *   DSH_AGENT_MESSAGE_UI_ROOT=/path/to/dsh-agent-message-ui \
 *   DSH_ZEN_ROOT=/path/to/zen-worktree DSH_CHROMIUM=/path/to/chromium \
 *     node scripts/verify-cross-host.mjs
 * DSH_INSTALL_ROOT contains node_modules/@deepseek-ai/dsh. DSH_CORE_ROOT supplies
 * Playwright from apps/web. The browser's default Chromium also works.
 * DSH_AGENT_MESSAGE_UI_ROOT points to the standalone dsh-agent-message-ui
 * package root staged beside this fork by the browser fixture; this fork does
 * not depend on the display package at runtime.
 * Set DSH_SSH_PEER to run Host A on an SSH peer with the same Node path.
 * DSH_SSH_INSTALL_ROOT overrides Core for Host A, and DSH_SSH_ZEN_DEPS can
 * name a Zen checkout on the SSH peer that already supplies web-push.
 * Host B, the model, the gateway, and Chromium stay local.
 * --zen-composer checks Zen's remote draft. --composers also checks Core's
 * existing-session Composer and requires the Core cross-Host reference build.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Socket } from 'node:dgram'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { Server } from 'node:net'
import { pipeline } from 'node:stream/promises'
import { homedir, hostname, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = fileURLToPath(new URL('../', import.meta.url))
const uiRoot = process.env.DSH_AGENT_MESSAGE_UI_ROOT ? resolve(process.env.DSH_AGENT_MESSAGE_UI_ROOT) : undefined
const profileName = 'cross-host-check'
const provider = 'cross-host-acceptance'
const model = 'cross-host-synthetic'
const explicitModel = { provider, model: 'cross-host-explicit', reasoningEffort: 'high' }
const testExplicitModel = process.env.DSH_TEST_EXPLICIT_MODEL === '1'
const timeout = 30_000
const openTag = '<dsh-agent-message>'
const closeTag = '</dsh-agent-message>'
const startText = 'Cross-host fixture: create a session on B and check delivery.'
const createText = 'Cross-host fixture: reply to A using senderSessionId from this relay.'
const replyText = 'Cross-host fixture: B replied to A using the relay header.'
const wakeText = 'Cross-host fixture: resume an offline session in a different workspace.'
const coldReceiptId = 'fixture-cold-receipt-probe'
const senderTitle = 'FixtureAlphaSource'
const localTitle = 'Cold fixture Session'
const warmText = 'Cross-host fixture: seed the sender Session.'
const warmDone = 'CROSS_HOST_SENDER_READY'
const mentionPrompt = 'Cross-host fixture: only a peer address should reach the model.'
const mentionDone = 'CROSS_HOST_MENTION_OBSERVED'
const finishA = 'CROSS_HOST_A_DONE'
const finishB = 'CROSS_HOST_B_DONE'
const finishReply = 'CROSS_HOST_REPLY_OBSERVED'
const createKey = 'fixture-create-ack-lost'
const replyKey = 'fixture-send-ack-lost'
const peerRoute = '/_dsh/zen-remote/client/peer'

const importFile = file => import(pathToFileURL(file).href)
const redact = text => text.replace(/token=[^\s&"']+/g, 'token=<redacted>')
const textOf = message => typeof message?.content === 'string' ? message.content
  : (message?.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n')

async function waitFor(label, read) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await read()
    if (value) return value
    await delay(75)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

function relayHeader(message, body) {
  const text = textOf(message)
  const end = text.indexOf(closeTag)
  assert.ok(text.startsWith(openTag) && end > openTag.length, 'model received the actual relay header')
  assert.equal(text.slice(end + closeTag.length).trim(), body)
  return JSON.parse(text.slice(openTag.length, end))
}

async function readSessions(root) {
  const result = new Map()
  let paths
  try { paths = await readdir(root, { recursive: true }) } catch (error) {
    if (error.code === 'ENOENT') return result
    throw error
  }
  for (const path of paths.filter(path => /session(?:\.v\d+)?\.jsonl$/.test(path))) {
    const raw = await readFile(join(root, path), 'utf8')
    const [header, ...events] = raw.split('\n').slice(0, -1).filter(Boolean).map(line => JSON.parse(line))
    if (header?.type === 'session') result.set(header.id, events)
  }
  return result
}

function matchingRelays(logs, body) {
  const found = []
  for (const [sessionId, events] of logs) {
    for (const event of events.filter(event => event.type === 'agent/inbox/spliced')) {
      for (const message of event.data.inserted) {
        if (message.source?.kind === 'dsh-agent-message' && textOf(message).endsWith(`\n\n${body}`)) {
          found.push({ sessionId, events, message })
        }
      }
    }
  }
  return found
}

function assertRelay({ sessionId, events, message }, sender, targetSessionId, body) {
  assert.equal(sessionId, targetSessionId)
  assert.equal(message.role, 'user')
  assert.equal(message.source.form, 'relay')
  assert.equal(message.source.targetSessionId, targetSessionId)
  assert.equal(message.source.senderHostId, sender.nodeId)
  assert.equal(message.source.senderHostFingerprint, sender.fingerprint)
  assert.deepEqual(relayHeader(message, body), { senderSessionId: message.source.senderSessionId })
  const delivered = events.filter(event => event.type === 'user/message' && event.data.id === message.id)
  assert.deepEqual(delivered.map(event => event.data), [message], 'one delivery with the exact durable Inbox identity')
  return message.id
}

function modelEndpoint(state, failures) {
  const calls = new Set()
  async function choose(body) {
    const user = body.messages.findLast(message => message.role === 'user'
      && ([startText, createText, replyText, wakeText, warmText, mentionPrompt].some(marker => textOf(message).endsWith(marker))
        || textOf(message).includes('[DSH session target:')))
    const text = textOf(user)
    const explicitRequest = testExplicitModel && (text.endsWith(`\n\n${createText}`) || text.includes('[DSH session target:'))
    assert.equal(body.model, explicitRequest ? explicitModel.model : model)
    if (explicitRequest) assert.equal(body.reasoning_effort, explicitModel.reasoningEffort)
    const tool = id => body.messages.find(message => message.role === 'tool' && message.tool_call_id === `call_${id}`)
    const call = (id, name, args) => {
      assert.ok(body.tools?.some(entry => entry.function?.name === name), `${name} is available to the actual model`)
      assert.ok(!calls.has(id), `${id} executes once`)
      calls.add(id)
      return { tool_calls: [{ index: 0, id: `call_${id}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
    }
    function result(id) {
      const value = textOf(tool(id))
      try { return JSON.parse(value) } catch { throw new Error(`${id} returned ${value}`) }
    }
    function lost(id, key) {
      assert.match(textOf(tool(id)), /FIXTURE_ACK_LOST/)
      assert.ok(textOf(tool(id)).includes(key), `${id} returns the stable requestId for retry`)
    }
    if (text === startText) {
      const args = { peerNodeId: state.B.nodeId, workspaceId: state.B.workspaceId, agentPreset: state.B.preset,
        content: createText, requestId: createKey, ...(testExplicitModel ? { modelSelection: explicitModel } : {}) }
      if (!tool('create_first')) return call('create_first', 'create_session', args)
      lost('create_first', createKey)
      if (!tool('create_retry')) {
        const [row] = await waitFor('B durable Inbox before create retry', async () => {
          const rows = matchingRelays(await state.B.readLogs(), createText)
          return rows.length === 1 && rows
        })
        state.createdBeforeRetry = { sessionId: row.sessionId, messageId: row.message.id }
        return call('create_retry', 'create_session', args)
      }
      const created = result('create_retry')
      assert.equal(created.ok, true)
      assert.equal(created.requestId, createKey)
      assert.equal(created.address, `zr~${state.B.nodeId}~${state.createdBeforeRetry.sessionId}`)
      assert.equal(created.sessionId, state.createdBeforeRetry.sessionId)
      assert.equal(created.messageId, state.createdBeforeRetry.messageId)
      state.created = created
      if (!tool('receipt')) {
        await waitFor('B model invoked after claim', () => calls.has('send_first'))
        return call('receipt', 'check_delivery', { to: created.address, messageId: created.messageId })
      }
      const [receipt] = result('receipt').entries
      assert.equal(receipt.state, 'claimed')
      assert.equal(receipt.messageId, created.messageId)
      if (!tool('missing_create')) return call('missing_create', 'create_session', {
        ...args, workspaceId: 'missing-workspace', requestId: 'fixture-missing-create',
      })
      assert.match(textOf(tool('missing_create')), /NOT_FOUND/)
      const coldTarget = `zr~${state.B.nodeId}~${state.B.coldSessionId}`
      const probe = { to: coldTarget, messageId: coldReceiptId }
      if (!tool('cold_before')) return call('cold_before', 'check_delivery', probe)
      assert.equal(result('cold_before').entries[0].targetRuntimeStatus, 'offline')
      if (!tool('cold_send')) return call('cold_send', 'send_agent_message', {
        to: coldTarget, requestId: 'fixture-wake', content: wakeText,
      })
      assert.match(textOf(tool('cold_send')), /目标收件箱已接纳/)
      if (!tool('cold_after')) {
        const [row] = await waitFor('B claims cold delivery', async () => {
          const rows = matchingRelays(await state.B.readLogs(), wakeText)
          return rows.length === 1 && rows[0].events.some(e => e.type === 'user/message' && e.data.id === rows[0].message.id) && rows
        })
        return call('cold_after', 'check_delivery', { to: coldTarget, messageId: row.message.id })
      }
      assert.equal(result('cold_after').entries[0].state, 'claimed')
      return { content: finishA }
    }
    if (text.endsWith(`\n\n${wakeText}`)) return { content: 'CROSS_HOST_RESUMED' }
    if (text === warmText || text.endsWith(`\n\n${warmText}`)) return { content: warmDone }
    if (text.endsWith(`\n\n${createText}`)) {
      const { senderSessionId } = relayHeader(user, createText)
      assert.equal(senderSessionId, `zr~${state.A.nodeId}~${state.A.sessionId}`)
      const args = { to: senderSessionId, content: replyText, requestId: replyKey, mode: 'followup' }
      if (!tool('send_first')) return call('send_first', 'send_agent_message', args)
      lost('send_first', replyKey)
      if (!tool('send_retry')) {
        const [row] = await waitFor('A durable Inbox before send retry', async () => {
          const rows = matchingRelays(await state.A.readLogs(), replyText)
          return rows.length === 1 && rows
        })
        state.replyBeforeRetry = row.message.id
        await state.retryReply.promise
        return call('send_retry', 'send_agent_message', args)
      }
      assert.match(textOf(tool('send_retry')), /目标收件箱已接纳/)
      assert.ok(textOf(tool('send_retry')).includes(`messageId: ${state.replyBeforeRetry}`))
      return { content: finishB }
    }
    if (text.endsWith(`\n\n${replyText}`)) {
      assert.equal(relayHeader(user, replyText).senderSessionId, `zr~${state.B.nodeId}~${state.createdBeforeRetry.sessionId}`)
      return { content: finishReply }
    }
    if (text.endsWith(mentionPrompt)) {
      assert.ok(text.includes(`[DSH session target: zr~${state.A.nodeId}~${state.A.sessionId}]`))
      const modelText = body.messages.map(textOf).join('\n')
      for (const fixtureHistory of [finishReply, startText]) {
        assert.ok(!modelText.includes(fixtureHistory), 'model input contains no text from the referenced foreign Session history')
      }
      assert.ok(!modelText.includes('dsh-session:'), 'the peer reference is plain text in the real provider request')
      state.mentionObserved = true
      return { content: mentionDone }
    }
    throw new Error(`Unexpected last model input: ${text.slice(0, 150)}`)
  }
  return createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST')
      assert.equal(request.url, '/v1/chat/completions')
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks))
      const delta = await choose(body)
      const frame = (choice, usage) => `data: ${JSON.stringify({
        id: 'chatcmpl-cross-host', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [choice], ...(usage && { usage }),
      })}\n\n`
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(frame({ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }))
      response.end(frame({ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }, {
        prompt_tokens: 12, completion_tokens: 5, total_tokens: 17,
      }) + 'data: [DONE]\n\n')
    } catch (error) {
      failures.push(error.stack ?? String(error))
      response.writeHead(500).end('Unexpected synthetic model request')
    }
  })
}

// This plugin runs only in the generated profiles. Bootstrap uses the real
// Core services to persist workspace and session identities before restart.
const bridgeCode = `
import { readFile, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
export const name = 'cross-host-check'
export function apply(ctx) {
  const root = process.env.DSH_HOME
  const setupPath = join(root, 'setup.json')
  const plan = JSON.parse(process.env.CROSS_HOST_PLAN)
  if (plan.bootstrap) {
    ctx.inject(['workspaceRegistry', 'sessionController', 'agentPresets'], scope => {
      scope.effect(async () => {
        const setup = { hostname: hostname(), preset: scope.get('agentPresets').defaultId }
        const registry = scope.get('workspaceRegistry')
        setup.workspaceId = (await registry.create(plan.workspace)).id
        if (plan.label === 'B') {
          const controller = scope.get('sessionController')
          // Core excludes blank Sessions from @. The resume probe delivers a message to this one.
          const coldWorkspace = await registry.create(plan.coldWorkspace)
          setup.coldSessionId = (await controller.create({ workspaceId: coldWorkspace.id })).sessionId
          await controller.rename({ sessionId: setup.coldSessionId, title: ${JSON.stringify(localTitle)} })
        }
        await writeFile(setupPath, JSON.stringify(setup))
      })
    })
    return
  }
  ctx.inject(['zenRemote'], scope => {
    scope.effect(() => {
      const sessions = scope.get('zenRemote').agentSessions
      if (!sessions) throw new Error('Zen Remote build does not expose agentSessions')
      const invoke = sessions.invoke
      const drop = new Set(plan.dropRequestIds)
      sessions.invoke = async (...args) => {
        const result = await invoke.apply(sessions, args)
        const requestId = args[2]?.requestId
        if (result?.ok === true && drop.delete(requestId)) {
          await writeFile(join(root, 'ack-' + requestId + '.json'), JSON.stringify(result))
          throw Object.assign(new Error('Synthetic lost successful ACK'), { code: 'FIXTURE_ACK_LOST' })
        }
        if (result?.ok === true && requestId === ${JSON.stringify(replyKey)}) {
          const deadline = Date.now() + ${timeout}
          for (;;) {
            try { await readFile(join(root, 'release-reply')); break } catch (error) {
              if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error
            }
            await delay(25)
          }
        }
        return result
      }
      return () => { sessions.invoke = invoke }
    })
  })
  ctx.inject(['sessionController'], scope => {
    scope.effect(async () => {
      const setup = JSON.parse(await readFile(setupPath, 'utf8'))
      if (plan.label !== 'A') return
      const controller = scope.get('sessionController')
      const { sessionId } = await controller.create({ workspaceId: setup.workspaceId })
      await controller.rename({ sessionId, title: ${JSON.stringify(senderTitle)} })
      await writeFile(join(root, 'sender.json'), JSON.stringify({ sessionId }))
    })
  })
}
`

async function reservePort() {
  const reserve = new Server().listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const port = reserve.address().port
  await new Promise((resolvePromise, reject) => reserve.close(error => error ? reject(error) : resolvePromise()))
  return port
}

const shellWord = value => `'${String(value).replaceAll("'", "'\\''")}'`
const shellCommand = words => words.map(shellWord).join(' ')

const sshLauncher = `
const { spawn } = require('node:child_process')
const [workspace, env, ...args] = process.argv.slice(1)
const host = spawn(process.execPath, args, { cwd: workspace, env: JSON.parse(env), stdio: ['ignore', 'inherit', 'inherit'] })
let timer
function stop() {
  if (timer) return
  host.kill('SIGTERM')
  timer = setTimeout(() => host.kill('SIGKILL'), 4000)
  timer.unref()
}
process.stdin.resume()
process.stdin.once('end', stop)
process.once('SIGTERM', stop)
process.once('SIGHUP', stop)
host.once('error', error => { console.error(error); process.exit(1) })
host.once('exit', code => process.exit(code ?? 1))
`

function remotePeer(alias, root, webPushRoot) {
  assert.match(alias, /^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  assert.match(root, /^\/tmp\/dsh-cross-host-[A-Za-z0-9]+$/)
  const sshArgs = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ExitOnForwardFailure=yes']
  let initialized = false
  const exec = (words, options = [], input = 'ignore') => spawn('ssh', [...sshArgs, ...options, alias, shellCommand(words)], {
    stdio: [input, 'pipe', 'pipe'],
  })
  async function collect(child, operation, keepStdout = true) {
    let stdout = ''
    let stderr = ''
    if (keepStdout) child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    const [code] = await once(child, 'close')
    assert.equal(code, 0, `${operation} on ${alias}: ${redact(stderr)}`)
    return stdout
  }
  const run = (operation, ...words) => collect(exec(words), operation)
  const readJson = async file => JSON.parse(await run('read fixture JSON', process.execPath, '-e', `
const { readFile } = require('node:fs/promises');
(${readFixtureJson.toString()})(process.argv[1]).then(result => console.log(JSON.stringify(result ?? null)))
`, file))
  const readText = async file => run('read fixture configuration', process.execPath, '-e',
    "process.stdout.write(require('fs').readFileSync(process.argv[1]))", file)
  const readLogs = async sessions => new Map(JSON.parse(await run('read fixture Session logs', process.execPath, '-e', `
const { readFile, readdir } = require('node:fs/promises');
const { join } = require('node:path');
(${readSessions.toString()})(process.argv[1]).then(result => console.log(JSON.stringify([...result])))
`, sessions)))
  return {
    alias, readJson, readLogs, readText,
    async copy(host) {
      if (!initialized) {
        await run('create private root', 'mkdir', '-m', '700', '--', root)
        initialized = true
        await run('create Host directory', 'mkdir', '-m', '700', '--', host.root)
      }
      const tar = spawn('tar', ['-cf', '-', '--exclude=./home/.dsh/profiles/cross-host-check/node_modules/web-push', '-C', host.root, '.'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const remote = exec(['tar', '-xf', '-', '-C', host.root], [], 'pipe')
      await Promise.all([collect(tar, 'archive fixture', false), collect(remote, 'stage fixture'), pipeline(tar.stdout, remote.stdin)])
      await run('connect fixture web-push dependency', process.execPath, '-e', `
const { createRequire } = require('node:module');
const { dirname, join } = require('node:path');
const fs = require('node:fs');
const [root, target] = process.argv.slice(1);
if (!fs.existsSync(target)) fs.symlinkSync(dirname(createRequire(join(root, 'package.json')).resolve('web-push/package.json')), target, 'junction');
`, webPushRoot, join(host.dshHome, 'profiles', profileName, 'node_modules', 'web-push'))
    },
    spawn(host, args, modelPort, gatewayPort, webPort) {
      const reverse = [modelPort, gatewayPort].filter(Boolean).flatMap(port => ['-R', `127.0.0.1:${port}:127.0.0.1:${port}`])
      const forward = webPort === 0 ? [] : ['-L', `127.0.0.1:${webPort}:127.0.0.1:${webPort}`]
      return exec([process.execPath, '-e', sshLauncher, host.workspace, JSON.stringify(host.env), ...args],
        [...reverse, ...forward], 'pipe')
    },
    async close() {
      if (!initialized) return
      await run('remove private root', process.execPath, '-e', `
const fs = require('node:fs');
const path = process.argv[1];
if (!/^\\/tmp\\/dsh-cross-host-[A-Za-z0-9]+$/.test(path) || fs.realpathSync(path) !== path) process.exit(1);
fs.rmSync(path, { recursive: true });
`, root)
    },
  }
}

async function prepareProfile(root, label, installRoot, zenRoot, modelOrigin, peer) {
  const home = join(root, 'home')
  const dshHome = join(home, '.dsh')
  const profile = join(dshHome, 'profiles', profileName)
  const modules = join(profile, 'node_modules')
  const workspace = join(root, `Workspace-${label}`)
  const coldWorkspace = join(root, 'Cold-Workspace')
  const sessions = join(dshHome, 'sessions')
  const cliManifest = createRequire(join(installRoot, 'package.json')).resolve('@deepseek-ai/dsh/package.json')
  const cliPackage = JSON.parse(await readFile(cliManifest, 'utf8'))
  assert.equal(cliPackage.name, '@deepseek-ai/dsh')
  await Promise.all([workspace, coldWorkspace, modules].map(path => mkdir(path, { recursive: true })))
  assert.ok(uiRoot, 'set DSH_AGENT_MESSAGE_UI_ROOT to the dsh-agent-message-ui package root')
  const srcs = [pluginRoot, uiRoot, zenRoot]
  const dependencies = {}
  for (const src of srcs) {
    const pkg = JSON.parse(await readFile(join(src, 'package.json'), 'utf8'))
    if (src === uiRoot) {
      assert.equal(pkg.name, 'dsh-agent-message-ui', 'DSH_AGENT_MESSAGE_UI_ROOT must point to the dsh-agent-message-ui package root')
    }
    const target = join(modules, pkg.name)
    await mkdir(target)
    dependencies[pkg.name] = pkg.version
    for (const file of ['package.json', 'cordis.patch.yml', 'lib',
      ...(src === uiRoot ? ['locale', 'icon.svg'] : []),
      ...(src === zenRoot ? ['lan-gate.mjs', 'dsh-push.mjs', 'pwa', 'assets'] : [])]) {
      await cp(join(src, file), join(target, file), { recursive: true })
    }
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      const req = createRequire(join(src, 'package.json'))
      await symlink(dirname(req.resolve(`${name}/package.json`)), join(modules, name), 'junction')
    }
  }
  for (const name of ['@deepseek-ai', 'react']) {
    await symlink(join(installRoot, 'node_modules', name), join(modules, name), 'junction')
  }
  const bridge = join(modules, 'cross-host-check')
  await mkdir(bridge)
  await writeFile(join(bridge, 'package.json'), JSON.stringify({ name: 'cross-host-check', type: 'module', main: 'index.js' }))
  await writeFile(join(bridge, 'index.js'), bridgeCode)
  const lanPort = await reservePort()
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
    CROSS_HOST_MODEL_KEY: 'isolated-fake-key',
  }
  return {
    label, root, cli: join(dirname(cliManifest), cliPackage.bin.dsh), version: cliPackage.version,
    dshHome, workspace, sessions, env, peer,
    readPatch: () => peer ? peer.readText(join(profile, 'cordis.patch.yml')) : readFile(join(profile, 'cordis.patch.yml'), 'utf8'),
    readJson: file => peer ? peer.readJson(join(dshHome, file)) : readFixtureJson(join(dshHome, file)),
    readLogs: () => peer ? peer.readLogs(sessions) : readSessions(sessions),
    async config(bootstrap) {
      await writeFile(join(profile, 'package.json'), JSON.stringify({
        name: profileName, private: true, dependencies,
        dsh: { profile: { bundles: [
          '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...(bootstrap ? [] : Object.keys(dependencies)),
        ] } },
      }))
      await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
        { id: 'agent-default-model', config: { provider, model } },
        { id: 'llm-pi-ai', config: { providers: { [provider]: {
          api: 'openai-completions', apiKeyEnv: 'CROSS_HOST_MODEL_KEY', baseURL: `${modelOrigin}/v1`,
          models: [{ id: model, input: ['text'], contextWindow: 65_536, maxTokens: 4096 },
            ...(testExplicitModel ? [{ id: explicitModel.model, input: ['text'], contextWindow: 65_536, maxTokens: 4096,
              reasoningEfforts: { off: null, high: 'high' }, compat: { supportsReasoningEffort: true } }] : [])],
        } } } },
        { id: 'llm-deepseek', disabled: true },
        { id: 'llm-deepseek-account', disabled: true },
        { id: 'deepseek-account', config: {
          platformOrigin: modelOrigin, harnessOrigin: modelOrigin, inferenceOrigin: modelOrigin, allowLoopbackHttp: true,
        } },
        { id: 'session-title-llm', disabled: true },
        { id: 'ui-settings-models', config: { credentialOnboarding: false } },
        { id: 'session-persistence-jsonl', config: { root: sessions, compression: 'none' } },
        ...(!bootstrap ? [
          { id: 'dsh-zen-remote', config: { role: 'peer', port: lanPort, serverName: `Fixture-${label}`, pushEnabled: false } },
        ] : []),
        { insert: [{ id: 'cross-host-check', name: 'cross-host-check' }] },
      ]))
      env.CROSS_HOST_PLAN = JSON.stringify({ bootstrap, label, workspace, coldWorkspace,
        dropRequestIds: label === 'A' ? [createKey] : [replyKey] })
    },
  }
}

async function bootWeb(host, { modelPort, gatewayPort, webPort = 0 } = {}) {
  const args = [host.cli, '--profile', profileName, '--host', '127.0.0.1', '--port', String(webPort), '--no-open']
  await host.peer?.copy(host)
  const child = host.peer
    ? host.peer.spawn(host, args, modelPort, gatewayPort, webPort)
    : spawn(process.execPath, args, { cwd: host.workspace, env: host.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  let startError
  child.once('error', error => { startError = error })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-16_000) })
  const stopped = once(child, 'close').catch(() => {})
  return {
    async url() {
      return new URL(await waitFor(`DSH Web URL for ${host.label}`, () => {
        if (startError) throw startError
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`DSH ${host.label} exited (${child.exitCode ?? child.signalCode})`)
        return output.match(/dsh web: (http:\/\/[^\s]+)/)?.[1]
      }))
    },
    diagnostics: () => redact(output),
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return
      if (host.peer) child.stdin.end()
      else child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 6000)
      try { await stopped } finally { clearTimeout(timer) }
    },
  }
}

async function readFixtureJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
}

async function gatewayFixture(zenRoot, root) {
  const gatewayRoot = join(zenRoot, 'gateway-server')
  const [{ startGateway }, { resolveGatewayConfig }, { seedSession }] = await Promise.all([
    importFile(join(gatewayRoot, 'dist/main.js')),
    importFile(join(gatewayRoot, 'dist/config.js')),
    importFile(join(gatewayRoot, 'test/helpers/fixtures.mjs')),
  ])
  const email = 'admin@example.invalid'
  // The gateway has no bind-address option. Scope the loopback binding override
  // to this private process during startup, while no other listener is starting.
  const tcpListen = Server.prototype.listen
  const udpBind = Socket.prototype.bind
  const originalSecret = process.env.ZR_GATEWAY_SECRET
  const loopback = host => host === '0.0.0.0' ? '127.0.0.1' : host
  let gw
  try {
    delete process.env.ZR_GATEWAY_SECRET
    Server.prototype.listen = function (port, host, ...rest) {
      return tcpListen.call(this, port, loopback(host), ...rest)
    }
    Socket.prototype.bind = function (port, host, ...rest) {
      return udpBind.call(this, port, loopback(host), ...rest)
    }
    gw = await startGateway({ ...resolveGatewayConfig({
      ZR_GATEWAY_DATA_DIR: join(root, 'gateway'),
      ZR_GATEWAY_CERT_DIR: join(root, 'gateway-certs'),
      ZR_GATEWAY_ADMIN_USER: email,
      ZR_GATEWAY_ADMIN_PASSWORD: randomBytes(24).toString('hex'),
      ZR_GATEWAY_ALLOW_SIGNUP: 'false',
      ZR_GATEWAY_AUTO_UPDATE: 'false',
    }), port: 0, udpAltPort: 0 }, { closeBudgetMs: 1000, abortStepBudgetMs: 250, supervisorManaged: false })
  } finally {
    Server.prototype.listen = tcpListen
    Socket.prototype.bind = udpBind
    if (originalSecret !== undefined) process.env.ZR_GATEWAY_SECRET = originalSecret
  }
  try {
    const { cookie } = await seedSession(gw.store, { email, role: 'admin' })
    const request = async (method, path, body) => {
      const res = await fetch(gw.base + path, { method, headers: { cookie, origin: gw.base, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      assert.ok(res.ok, `private gateway ${method} ${path} failed with HTTP ${res.status}`)
      return (await res.json()).data
    }
    await request('PATCH', '/api/v1/admin/settings', { forceRelay: true })
    // Current gateways issue an invitation only when explicitly requested. Allow A, B and the optional viewer.
    const net = await request('POST', '/api/v1/networks', { name: 'cross-host-fixture', admissionMode: 'key', inviteMaxUses: 3 })
    assert.ok(net.joinKey, 'the private gateway issued a test invitation')
    return { port: gw.port, invite: `zr-net+insecure://127.0.0.1:${gw.port}/${net.id}#${net.joinKey}`, close: () => gw.close() }
  } catch (error) {
    await gw.close()
    throw error
  }
}

async function createPage(browser, url) {
  assert.equal(url.hostname, '127.0.0.1')
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1680, height: 1000 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(timeout)
  await page.route('**/*', route => new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort())
  return page
}

async function openBrowser(page, url) {
  await page.goto(url.href)
  const notice = page.getByRole('dialog', { name: 'Preview Notice' })
  await notice.getByRole('button', { name: 'Continue', exact: true }).click()
  await notice.waitFor({ state: 'hidden' })
  return page
}

async function joinPeer(page, url, invite) {
  const response = await page.request.post(new URL(`${peerRoute}/join`, url).href, {
    headers: { origin: url.origin }, data: { inviteUri: invite },
  })
  const body = await response.json()
  assert.equal(body.ok, true, `Zen gateway join failed with ${response.status()} (${body.error?.code})`)
}

async function openSession(page, workspaceId, sessionId) {
  const workspace = page.locator(`[data-row-key="workspace:${workspaceId}"]`)
  await workspace.waitFor()
  if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
  await page.locator(`[data-row-key="session:${sessionId}"]`).click()
  await page.locator(`[data-conversation-session="${sessionId}"]`).waitFor()
}

async function findCard(page, direction, text, state = '') {
  const filter = state ? `[data-state="${state}"]` : ''
  const card = page.locator(`.agent-msg-card[data-direction="${direction}"]${filter}`)
    .filter({ hasText: text.slice(0, 25) }).first()
  await card.waitFor({ state: 'attached' })
  if (!await card.isVisible()) {
    const turn = await card.evaluate(element => element.closest('[data-chat-turn]')?.dataset.chatTurn)
    const expanded = page.locator(`[data-turn-process="${turn}"][aria-expanded="false"]`)
    if (await expanded.isVisible()) await expanded.click()
    const group = card.locator('xpath=ancestor::*[@data-chat-group-key][1]')
    const header = group.locator('[data-process-activity][aria-expanded="false"]').first()
    if (await header.isVisible()) await header.click()
  }
  await card.waitFor()
  return card
}

async function checkCard(page, direction, text, receipt) {
  const card = await findCard(page, direction, text, receipt === undefined ? '' : 'accepted')
  await card.locator('.agent-msg-card-toggle').click()
  await card.getByText(text, { exact: true }).waitFor()
  assert.ok(!(await card.textContent()).includes(openTag), 'rendered card hides relay protocol delimiters')
  if (receipt !== undefined) {
    assert.match(await card.locator('.agent-msg-card-status').textContent(), /Accepted by inbox|收件箱已接收/)
    assert.equal(await card.locator('.agent-msg-card-receipt code').textContent(), receipt)
  }
  return card
}

async function assertPlainEndpoint(card) {
  const title = card.locator('.agent-msg-card-title')
  assert.equal(await title.getByRole('link').count(), 0, 'an unshared Session has no opening link')
  assert.equal(await title.getByRole('status').count(), 0, 'navigation does not report a delivery error')
}

async function checkHostAppearance(page, card) {
  const glyph = card.locator('.agent-msg-host-icon').first()
  const button = card.locator('.agent-msg-host')
  const toggle = card.locator('.agent-msg-card-toggle')
  const color = () => glyph.evaluate(el => getComputedStyle(el).color)
  const expectedColor = theme => glyph.evaluate((el, theme) => {
    const hex = getComputedStyle(el).getPropertyValue(`--agent-msg-host-${theme}`).trim()
    return /^#[0-9a-f]{6}$/i.test(hex) ? `rgb(${hex.slice(1).match(/../g).map(pair => parseInt(pair, 16)).join(', ')})` : ''
  }, theme)
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  assert.equal(await color(), await expectedColor('light'))
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await waitFor('the open card uses Zen dark theme colors', async () => await color() === await expectedColor('dark'))
  await toggle.click()
  await page.mouse.move(0, 0)
  const neutral = await card.locator('.agent-msg-direction').evaluate(el => getComputedStyle(el).color)
  await waitFor('the collapsed idle icon is neutral', async () => await color() === neutral)
  await button.hover()
  const tip = card.locator('.agent-msg-tooltip')
  await tip.waitFor()
  assert.equal(await color(), await expectedColor('dark'))
  assert.equal(await tip.textContent(), await button.getAttribute('aria-label'))
  await button.click()
  await page.mouse.move(0, 0)
  assert.equal(await tip.isVisible(), true, 'click pins a host hint that hover already opened')
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await page.emulateMedia({ reducedMotion: null, colorScheme: null })
  await toggle.click()
}

async function shareFixtureSession({ page, url }, sessionId) {
  const response = await page.request.post(new URL('/_dsh/zen-remote/admin/shares', url).href, {
    headers: { origin: url.origin }, data: { action: 'share', sessionId },
  })
  assert.equal(response.ok(), true, `share fixture Session HTTP ${response.status()}`)
  assert.equal((await response.json()).ok, true)
}

async function promptFixtureSession({ page, url }, sessionId, text) {
  const response = await page.request.post(new URL('/api/session/prompt', url).href, {
    headers: { origin: url.origin, 'content-type': 'application/json' },
    data: {
      type: 'client-request', rpcId: `fixture-warm-${randomUUID()}`, method: 'session/prompt',
      payload: { args: { request: {
        requestId: `fixture-warm-prompt-${randomUUID()}`,
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      } } },
    },
  })
  assert.equal(response.ok(), true, `fixture prompt HTTP ${response.status()}`)
  const body = await response.json()
  assert.equal(body.result?.ok, true, `fixture prompt failed: ${body.result?.error?.code} ${body.result?.error?.message}`)
  assert.equal(body.result.value?.accepted, true)
}

async function fixtureSessionList({ page, url }) {
  const response = await page.request.post(new URL('/api/session/list', url).href, {
    headers: { origin: url.origin, 'content-type': 'application/json' },
    data: {
      type: 'client-request', rpcId: `fixture-list-${randomUUID()}`, method: 'session/list',
      payload: { args: { _request: {} } },
    },
  })
  assert.equal(response.ok(), true, `fixture session list HTTP ${response.status()}`)
  const body = await response.json()
  assert.equal(body.result?.ok, true, `fixture session list failed: ${body.result?.error?.code} ${body.result?.error?.message}`)
  return body.result.value.items
}

async function checkPlainSessionTarget(editor, rawTarget) {
  const address = `[DSH session target: ${rawTarget}]`
  await waitFor(`plain Session target ${address}`, async () => {
    const text = await editor.evaluate(element => element.value ?? element.textContent)
    return text.includes(address)
  })
  assert.equal(await editor.locator('[data-composer-chip]').count(), 0, 'cross-Host reference inserts plain text')
}

async function checkCoreComposer(page, state) {
  const editor = page.locator('[data-composer-input][contenteditable="true"]').first()
  const candidates = page.locator('[data-trigger-menu] [role="option"]')
  const local = candidates.filter({ hasText: localTitle })
  const remote = candidates.filter({ hasText: senderTitle }).filter({ hasText: 'Fixture-A' })
  await editor.fill('@')
  await local.waitFor()
  await remote.waitFor()
  await local.click()
  await editor.locator('[data-composer-chip]').filter({ hasText: localTitle }).waitFor()
  await editor.fill(`@${senderTitle}`)
  await remote.click()
  await editor.locator('[data-composer-chip]').filter({ hasText: senderTitle }).waitFor()
  assert.ok(!(await editor.textContent()).includes('[DSH session target:'))
  await editor.press('End')
  await editor.press('Space')
  await page.keyboard.insertText(mentionPrompt)
  await waitFor('mention fixture text in Composer', async () => (await editor.textContent()).includes(mentionPrompt))
  state.mentionObserved = false
  await editor.press('Enter')
  await waitFor('B sends the peer address to the provider', () => state.mentionObserved)
  await page.getByText(mentionDone, { exact: true }).last().waitFor()
  assert.equal(state.mentionObserved, true)
  console.log('PASS native Composer lists peer and local Sessions at @, sends only the plain peer address to the model')
}

async function checkZenDraftComposer(page, state) {
  const workspace = page.getByRole('treeitem', { name: /Workspace-B.*Fixture-B/ })
  await workspace.hover()
  await workspace.getByRole('button', { name: /New session in .*Workspace-B/ }).click()
  const editor = page.locator('[data-zen-remote="new-conversation-text"]')
  await editor.fill(`@${senderTitle}`)
  const menu = page.locator('[data-zen-remote="new-conversation-completion"]')
  await menu.getByRole('option', { name: new RegExp(`^${senderTitle} Local`) }).click()
  await checkPlainSessionTarget(editor, `zr~${state.A.nodeId}~${state.A.sessionId}`)
  console.log('PASS Zen remote draft selects a local Session and inserts the address usable by the selected peer')
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: DSH_AGENT_MESSAGE_UI_ROOT=... DSH_INSTALL_ROOT=... DSH_CORE_ROOT=... DSH_ZEN_ROOT=... [DSH_CHROMIUM=...] [DSH_SSH_PEER=...] node scripts/verify-cross-host.mjs [--zen-composer | --composers]')
    return
  }
  const [composerTest, ...extra] = process.argv.slice(2)
  assert.ok(extra.length === 0 && [undefined, '--zen-composer', '--composers'].includes(composerTest), 'unexpected argument; see --help')
  assert.ok(process.env.DSH_ZEN_ROOT, 'set DSH_ZEN_ROOT to the built Zen worktree')
  assert.ok(process.env.DSH_CORE_ROOT, 'set DSH_CORE_ROOT for Playwright')
  assert.ok(uiRoot, 'set DSH_AGENT_MESSAGE_UI_ROOT to the dsh-agent-message-ui package root')
  const installRoot = resolve(process.env.DSH_INSTALL_ROOT ?? (process.env.DSH_INSTALL_DIR
    ? join(process.env.DSH_INSTALL_DIR, '../../..') : join(homedir(), '.local/share/dsh/dotfile/current')))
  const sshInstallRoot = resolve(process.env.DSH_SSH_INSTALL_ROOT ?? installRoot)
  const zenRoot = resolve(process.env.DSH_ZEN_ROOT)
  const { chromium } = createRequire(join(resolve(process.env.DSH_CORE_ROOT), 'apps/web/package.json'))('playwright')
  const { ensurePeerIdentity } = await importFile(join(zenRoot, 'lib/state-store.js'))
  const sshAlias = process.env.DSH_SSH_PEER
  const scratch = sshAlias ? '/tmp' : tmpdir()
  const root = await mkdtemp(join(scratch, 'dsh-cross-host-'))
  const remoteDependencies = process.env.DSH_SSH_ZEN_DEPS ?? (dirname(dirname(zenRoot)).endsWith('/dsh-zen-remote')
    ? dirname(dirname(zenRoot)) : zenRoot)
  let peer
  const state = { retryReply: Promise.withResolvers() }
  const failures = []
  const pageErrors = []
  const pages = []
  const endpoint = modelEndpoint(state, failures)
  const webs = []
  let browser
  let gateway
  try {
    endpoint.listen(0, '127.0.0.1')
    await once(endpoint, 'listening')
    const modelPort = endpoint.address().port
    const modelOrigin = `http://127.0.0.1:${modelPort}`
    if (sshAlias) peer = remotePeer(sshAlias, root, remoteDependencies)
    const labels = ['A', 'B']
    const hosts = await Promise.all(labels.map(label => prepareProfile(
      join(root, label), label, label === 'A' && peer ? sshInstallRoot : installRoot,
      zenRoot, modelOrigin, label === 'A' ? peer : undefined,
    )))
    await Promise.all(hosts.map(async host => {
      await host.config(true)
      const web = await bootWeb(host, { modelPort })
      webs.push(web)
      try {
        await web.url()
        const setup = await waitFor(`${host.label} Workspace bootstrap`, () => host.readJson('setup.json'))
        const { nodeId, publicKeyHex } = ensurePeerIdentity(join(host.dshHome, 'zen-remote-state.json'))
        const fingerprint = createHash('sha256').update(Buffer.from(publicKeyHex, 'hex')).digest('hex')
        assert.match(nodeId, /^[0-9a-f]{8}$/)
        assert.match(fingerprint, /^[0-9a-f]{64}$/)
        assert.equal(fingerprint.slice(0, 8), nodeId)
        state[host.label] = { ...setup, nodeId, fingerprint, readLogs: host.readLogs }
      } finally {
        await web.close()
      }
    }))
    assert.notEqual(state.A.nodeId, state.B.nodeId)
    assert.equal(state.B.hostname, hostname())
    if (peer) assert.notEqual(state.A.hostname, state.B.hostname, 'SSH runs Host A on a different machine')
    gateway = await gatewayFixture(zenRoot, root)
    browser = await chromium.launch({ executablePath: process.env.DSH_CHROMIUM, timeout })
    const peers = await Promise.all(hosts.map(async (host, index) => {
      await host.config(false)
      const web = await bootWeb(host, { modelPort, gatewayPort: gateway.port, webPort: host.peer ? await reservePort() : 0 })
      webs.push(web)
      const url = await web.url()
      const page = await createPage(browser, url)
      pages[index] = page
      page.on('pageerror', error => pageErrors.push(error.message))
      if (index === 0) await openBrowser(page, url)
      else {
        // Exchange the Web token for a cookie without mounting the app, which
        // can otherwise activate the persisted Session before the resume probe.
        assert.equal((await page.request.get(url.href)).ok(), true)
      }
      await joinPeer(page, url, gateway.invite)
      return { page, url }
    }))
    const [A, B] = peers
    await Promise.all(peers.map(async ({ page, url }, index) => {
      let last
      try {
        await waitFor(`${labels[index]} sees the Zen peer online`, async () => {
          const response = await page.request.get(new URL(`${peerRoute}/status`, url).href)
          last = await response.json()
          assert.equal(response.ok(), true, `${labels[index]} Zen status HTTP ${response.status()}`)
          return last.forceRelay === true && last.peers?.some(peer => peer.nodeId === state[labels[1 - index]].nodeId && peer.path === 'relay')
        })
      } catch (error) {
        console.error(`Zen ${labels[index]} state`, JSON.stringify({ gateway: last?.gatewayState, peers: last?.peers }))
        throw error
      }
    }))
    const { sessionId } = await waitFor('A sender creation', () => hosts[0].readJson('sender.json'))
    const originalB = await hosts[1].readLogs()
    state.A.sessionId = sessionId
    // Core hides blank Sessions from the sidebar. Send the first real prompt
    // through the Host so the sender Session is listed before opening it.
    await promptFixtureSession(A, sessionId, warmText)
    await waitFor('A sender Session finishes the fixture prompt', async () => {
      const events = (await hosts[0].readLogs()).get(sessionId) ?? []
      return events.some(event => event.type === 'assistant/message' && textOf(event.data?.message).includes(warmDone))
    })
    const senderRow = await waitFor('A sender Session becomes visible', async () => {
      const row = (await fixtureSessionList(A)).find(item => item.sessionId === sessionId)
      return row?.blank === false && row.running === false ? row : undefined
    })
    assert.equal(senderRow.blank, false)
    await openSession(A.page, state.A.workspaceId, sessionId)
    const composer = A.page.locator('[data-composer-input][contenteditable="true"]').first()
    const promptResult = A.page.waitForResponse('**/api/session/prompt')
    await composer.fill(startText)
    await composer.press('Enter')
    const rpc = await (await promptResult).json()
    assert.equal(rpc.result?.ok, true)
    await A.page.getByText(finishA, { exact: true }).waitFor()
    await A.page.getByText(finishReply, { exact: true }).waitFor()
    const beforeBrowserB = await hosts[1].readLogs()
    assert.deepEqual([...beforeBrowserB.keys()].sort(), [...originalB.keys(), state.created.sessionId].sort(),
      'a missing workspace leaves no additional Session log before the browser can create a draft')
    await openBrowser(B.page, B.url)
    await openSession(B.page, state.B.workspaceId, state.created.sessionId)
    state.retryReply.resolve()
    try {
      const pending = await findCard(B.page, 'sent', replyText, 'pending')
      await assertPlainEndpoint(pending)
      assert.match(await pending.locator('.agent-msg-card-status').textContent(), /Sending|发送中/)
      const sending = pending.locator('.agent-msg-sending')
      await B.page.emulateMedia({ reducedMotion: 'no-preference' })
      assert.equal(await sending.evaluate(el => getComputedStyle(el).animationName), 'agent-msg-sweep')
      await B.page.emulateMedia({ reducedMotion: 'reduce' })
      assert.equal(await sending.evaluate(el => getComputedStyle(el).animationName), 'none')
      assert.notEqual(await sending.evaluate(el => getComputedStyle(el).color), 'rgba(0, 0, 0, 0)')
      await B.page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' })
      assert.equal(await sending.evaluate(el => getComputedStyle(el).animationName), 'none')
      await B.page.emulateMedia({ reducedMotion: null, forcedColors: null })
      await pending.locator('.agent-msg-card-toggle').click()
      assert.equal(await pending.locator('.agent-msg-actions button:disabled').count(), 1)
      assert.equal(await pending.locator('.agent-msg-card-receipt code').count(), 0)
      await pending.locator('.agent-msg-card-toggle').click()
    } finally {
      await writeFile(join(hosts[1].dshHome, 'release-reply'), '')
    }
    console.log('PASS the unshared target remains plain during an in-flight send')
    const logsB = await waitFor('B persisted successful send result', async () => {
      const logs = await hosts[1].readLogs()
      return logs.get(state.created.sessionId)?.some(event => event.type === 'tool/result'
        && event.data.message?.toolCallId === 'call_send_retry') && logs
    })
    const logsA = await hosts[0].readLogs()
    await B.page.getByText(finishB, { exact: true }).waitFor()
    const creates = matchingRelays(logsB, createText)
    const replies = matchingRelays(logsA, replyText)
    assert.equal(creates.length, 1, 'create retry leaves one recipient Session and one durable Inbox insertion')
    assert.equal(replies.length, 1, 'send retry leaves one durable Inbox insertion')
    assert.equal(creates[0].message.source.senderSessionId, `zr~${state.A.nodeId}~${state.A.sessionId}`)
    assert.equal(replies[0].message.source.senderSessionId, `zr~${state.B.nodeId}~${state.created.sessionId}`)
    const createMessageId = assertRelay(creates[0], state.A, state.created.sessionId, createText)
    const replyMessageId = assertRelay(replies[0], state.B, state.A.sessionId, replyText)
    if (testExplicitModel) {
      const { parse } = createRequire(join(installRoot, 'package.json'))('yaml')
      const patch = parse(await hosts[1].readPatch())
      assert.deepEqual(patch.find(row => row.id === 'agent-default-model').config, { provider, model })
      console.log('PASS explicit model and reasoning effort reached the remote provider with the profile default intact')
    }
    const lostCreateAck = await hosts[0].readJson(`ack-${createKey}.json`)
    const lostReplyAck = await hosts[1].readJson(`ack-${replyKey}.json`)
    assert.equal(lostCreateAck?.messageId, createMessageId)
    assert.equal(lostCreateAck?.sessionId, state.created.sessionId)
    assert.equal(lostReplyAck?.messageId, replyMessageId)
    const sendReceipt = logsB.get(state.created.sessionId).find(event => event.type === 'tool/result'
      && event.data.message?.toolCallId === 'call_send_retry')?.data.meta
    assert.equal(sendReceipt?.messageId, replyMessageId)
    assert.equal(sendReceipt?.to, `zr~${state.A.nodeId}~${state.A.sessionId}`)
    assert.equal(sendReceipt?.requestId, replyKey)
    assert.equal(sendReceipt?.state, 'accepted')
    assert.equal(sendReceipt?.targetHostFingerprint, state.A.fingerprint)
    assert.ok(originalB.has(state.B.coldSessionId), 'resume probe targets an existing persisted Session')
    const resumed = matchingRelays(logsB, wakeText)
    assert.equal(resumed.length, 1)
    assertRelay(resumed[0], state.A, state.B.coldSessionId, wakeText)
    const receivedOnB = await checkCard(B.page, 'received', createText)
    const sentOnB = await checkCard(B.page, 'sent', replyText, replyMessageId)
    const receivedOnA = await checkCard(A.page, 'received', replyText)
    await Promise.all([receivedOnB, sentOnB, receivedOnA].map(assertPlainEndpoint))
    await checkHostAppearance(B.page, sentOnB)
    console.log('PASS Zen glyph, theme colors, hover and pinned tooltip, motion and forced colors')
    console.log(`PASS Core ${hosts[1].version}: two Hosts over private Zen (A=${state.A.hostname}, B=${state.B.hostname}), A creates B, B replies to the authenticated relay address`)
    console.log('PASS committed create/send ACK loss, stable retry identity, one durable insertion per operation, and claimed receipt')
    console.log('PASS unshared send/receive cards stay plain while preserving titles, Inbox acceptance and the matching receipt')

    await shareFixtureSession(A, state.A.sessionId)
    const remoteA = `zr~${state.A.nodeId}~${state.A.sessionId}`
    for (const card of [receivedOnB, sentOnB]) {
      const link = card.getByRole('link').filter({ hasText: senderTitle })
      await link.waitFor()
      const hostLabel = await waitFor('the card shows the verified source Host', async () => {
        const label = await card.locator('.agent-msg-host').getAttribute('aria-label')
        return label && /Fixture-A/.test(label) ? label : undefined
      })
      assert.match(hostLabel, /Fixture-A/)
      await link.click()
      await B.page.locator(`[data-conversation-session="${remoteA}"]`).waitFor()
      await openSession(B.page, state.B.workspaceId, state.created.sessionId)
    }
    console.log('PASS sharing exposes the verified current title and opens the exact remote Session from sent and received cards')

    await shareFixtureSession(B, state.created.sessionId)
    const remoteB = `zr~${state.B.nodeId}~${state.created.sessionId}`
    const linkToB = receivedOnA.getByRole('link')
    await linkToB.click()
    const remoteConversation = A.page.locator(`[data-conversation-session="${remoteB}"]`)
    await remoteConversation.waitFor()
    const remoteSent = remoteConversation.locator('.agent-msg-card[data-state="accepted"]').filter({ hasText: replyText.slice(0, 25) }).last()
    await remoteSent.getByRole('link').filter({ hasText: senderTitle }).click()
    await A.page.locator(`[data-conversation-session="${state.A.sessionId}"]`).waitFor()
    console.log('PASS a card viewed on a remote history opens the authenticated destination as a native Session when local')

    if (composerTest === '--composers' && testExplicitModel) {
      // C presents a session on B and inserts a target on A, as a Desktop with two mounted peers does.
      const viewer = await prepareProfile(join(root, 'C'), 'C', installRoot, zenRoot, modelOrigin)
      await viewer.config(false)
      const web = await bootWeb(viewer, { modelPort, gatewayPort: gateway.port })
      webs.push(web)
      const url = await web.url()
      const page = await createPage(browser, url)
      pages.push(page)
      page.on('pageerror', error => pageErrors.push(error.message))
      await openBrowser(page, url)
      await joinPeer(page, url, gateway.invite)
      await waitFor('C authenticates both mounted Hosts', async () => {
        const response = await page.request.get(new URL('/_dsh/zen-remote/client/session-hosts', url).href)
        const { value } = await response.json()
        return [state.A.nodeId, state.B.nodeId].every(nodeId => value?.some(row =>
          row.hostId === nodeId && row.peerNodeId === nodeId && row.state === 'online'))
      })
      await openSession(page, `zr~${state.B.nodeId}~${state.B.workspaceId}`, remoteB)
      const editor = page.locator('[data-composer-input][contenteditable="true"]').first()
      await editor.fill(`@${senderTitle}`)
      await page.locator('[data-trigger-menu] [role="option"]').filter({ hasText: senderTitle }).click()
      const chip = editor.locator('[data-composer-chip]').filter({ hasText: senderTitle })
      await chip.waitFor()
      assert.doesNotMatch(await chip.textContent(), /address unavailable/iu)
      await editor.press('End')
      await editor.press('Space')
      await page.keyboard.insertText(mentionPrompt)
      await editor.press('Enter')
      await page.getByText(mentionDone, { exact: true }).waitFor()
      assert.equal(state.mentionObserved, true)
      console.log('PASS third Host opens a remote Composer and inserts the verified address of another remote Host')
    }

    if (composerTest !== undefined) {
      const hostDirectory = '/_dsh/zen-remote/client/session-hosts'
      await waitFor('Zen draft capability for B', async () => {
        const response = await A.page.request.get(new URL(hostDirectory, A.url).href)
        const result = await response.json()
        return result.value?.some(row => row.hostId === state.B.nodeId && row.state === 'online' && row.supportsCreateDraft === true)
      })
      await A.page.reload()
      if (composerTest === '--composers') await checkCoreComposer(B.page, state)
      await checkZenDraftComposer(A.page, state)
    }
    assert.deepEqual(failures, [])
    assert.deepEqual(pageErrors, [])
  } catch (error) {
    for (const failure of new Set(failures)) console.error(redact(failure))
    for (const page of pages) {
      if (page?.url() !== 'about:blank') {
        const tree = await page?.locator('body').ariaSnapshot({ timeout: 1500 }).catch(() => '')
        if (tree) console.error(redact(tree.slice(0, 4500)))
      }
    }
    for (const web of webs) console.error(web.diagnostics())
    throw error
  } finally {
    try {
      await Promise.all([browser?.close(), ...webs.map(web => web.close())])
      await Promise.all([peer?.close(), gateway?.close()])
    } finally {
      if (endpoint.listening) {
        const stopped = once(endpoint, 'close')
        endpoint.close()
        endpoint.closeAllConnections()
        await stopped
      }
      assert.equal(dirname(root), scratch)
      await rm(root, { recursive: true, force: true })
    }
  }
}

main().catch(error => {
  console.error(redact(error.stack ?? String(error)))
  process.exitCode = 1
})
