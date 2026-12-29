// Loaded only by the temporary Web profile in verify-harness.mjs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

export const name = 'agent-message-integration'
export const inject = ['agents', 'tools', 'sessionController', 'sessionQuery']

// A deliberately unregistered provider lets the real Inbox claim messages offline.
const selection = { provider: 'integration-offline', model: 'fixture' }

function assertSingleWake(events, id) {
  const index = events.findIndex(event => event.type === 'agent/inbox/spliced' && event.data.inserted.some(m => m.id === id))
  assert.ok(index >= 0)
  const after = events.slice(index)
  assert.equal(after.filter(event => event.type === 'turn/start').length, 1)
  const messages = after.filter(event => event.type === 'user/message' && event.data.id === id)
  assert.equal(messages.length, 1)
  return messages[0].data
}

// The peer uses Zen's signed transport, while the receiver uses the installed
// plugin and real Core persistence. Only the transport between peers is in memory.
async function verifyPeer(ctx, receiver, phase) {
  const { connectZenPair } = await import('./zen-pair.mjs')
  const cleanup = []
  try {
    const [a, b] = await connectZenPair({ after: fn => cleanup.push(fn), signal: AbortSignal.timeout(5000) }, process.env.DSH_ZEN_ROOT)
    ctx.provide('zenRemote', b)
    await new Promise(resolve => setImmediate(resolve))
    const invoke = (operation, payload) => a.agentSessions.invoke(b.nodeId, operation, payload)
    const listed = await invoke('list', {})
    assert.equal(listed.sessions.find(row => row.id === receiver)?.state, 'offline')
    const ids = { senderSessionId: 'session-peer', targetSessionId: receiver }
    const payload = { ...ids, senderTitle: 'Zen', requestId: phase, ...(phase === 'peer'
      ? { steerContent: phase, mode: 'steer' } : { content: phase, mode: 'followup' }) }
    const sent = await invoke('send', payload)
    assert.equal(sent.state, 'accepted', JSON.stringify(sent))
    assert.equal(sent.mode, payload.mode)
    assert.equal((await invoke('send', payload)).messageId, sent.messageId)
    const agent = ctx.agents.get(receiver)
    assert.equal(agent.model.current()?.model, selection.model)
    await agent.whenIdle()
    assert.equal((await invoke('delivery', { ...ids, messageId: sent.messageId })).state, 'claimed')
    const message = assertSingleWake(await agent.session.readEvents(), sent.messageId)
    assert.equal(message.source.senderHostFingerprint, b.agentSessions.peers()[0].peerFingerprint)
  } finally {
    for (const close of cleanup) await close()
  }
}

async function verify(ctx) {
  const cwd = process.env.DSH_HOME
  const state = join(cwd, 'test-sessions.json')
  const phase = process.env.DSH_MSG_PHASE
  const controller = ctx.sessionController
  for (const tool of ['list_peer_agents', 'list_agent_message_images', 'list_session_hosts', 'list_session_targets',
    'create_session', 'send_agent_message', 'check_delivery']) {
    assert.equal(ctx.tools.get(tool)?.host, 'independent', tool)
  }

  if (phase === 'create') {
    const { sessionId: sender } = await controller.create({ cwd })
    const { sessionId: receiver } = await controller.create({ cwd })
    ctx.agents.get(receiver).model.select(selection)
    await writeFile(state, JSON.stringify({ sender, receiver }))
    return
  }

  const session = JSON.parse(await readFile(state, 'utf8'))
  const { sender, receiver } = session
  const { agent } = await controller.resolveAgent(sender)
  assert.ok(agent)
  assert.equal(ctx.agents.get(receiver), undefined)
  if (phase === 'peer' || phase === 'peer-legacy') return verifyPeer(ctx, receiver, phase)

  async function call(name, args) {
    const { results } = await ctx.tools.execute({
      agent, signal: AbortSignal.timeout(10_000),
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
    })
    const { result } = results[0]
    assert.equal(result.isError, false, name + ': ' + result.error?.message)
    return result.value
  }

  async function receipt(to, messageId) {
    const { entries } = await call('check_delivery', { to, messageId })
    assert.equal(entries[0].messageId, messageId)
    return entries[0].state
  }

  if (phase === 'restart') {
    assert.equal(await receipt(receiver, session.parentMessage), 'claimed')
    assert.equal(await receipt(receiver, session.nativeMessage), 'unknown')
    assert.equal(await receipt(session.fork, session.parentMessage), 'unknown')
    assert.equal(await receipt(session.fork, session.childMessage), 'claimed')
    assert.equal(ctx.agents.get(receiver), undefined)
    assert.equal(ctx.agents.get(session.fork), undefined)
    const sent = await call('send_agent_message', { to: receiver, content: 'Cold steer', mode: 'steer' })
    assert.equal(sent.mode, 'steer')
    await ctx.agents.get(receiver).whenIdle()
    assert.equal(await receipt(receiver, sent.messageId), 'claimed')
    assertSingleWake(await ctx.agents.get(receiver).session.readEvents(), sent.messageId)
    return
  }

  assert.equal(phase, 'deliver')
  const peers = await call('list_peer_agents', {})
  assert.equal(peers.find(row => row.id === receiver)?.status, 'offline')

  async function send(to, content) {
    const sent = await call('send_agent_message', { to, content })
    assert.equal(sent.state, 'accepted')
    assert.equal(sent.mode, 'followup')
    assert.ok(sent.messageId)
    const target = ctx.agents.get(to)
    assert.equal(target.model.current()?.model, selection.model)
    for (let attempt = 0; attempt < 100 && target.status === 'running'; attempt++) await wait(50)
    assert.equal(await receipt(to, sent.messageId), 'claimed', content)
    return sent.messageId
  }

  session.parentMessage = await send(receiver, 'Cold delivery')
  const parent = ctx.agents.get(receiver).session
  const { sessionId: fork } = await controller.fork({ sessionId: receiver, atSeq: parent.seq - 1 })
  assert.ok(ctx.agents.get(fork).session.inheritedEventCount > 0)
  assert.equal(await receipt(fork, session.parentMessage), 'unknown')
  session.fork = fork
  session.childMessage = await send(fork, 'Online delivery to fork')

  // The native tool uses the subagent relay source kind with a Session prefix.
  // Its ID cannot be used to claim a receipt from this plugin.
  const native = await call('session_send_message', { session_id: receiver, message: 'Native peer delivery' })
  session.nativeMessage = native.message_id
  assert.ok(session.nativeMessage)
  const message = (await parent.readEvents()).filter(event => event.type === 'agent/inbox/spliced')
    .flatMap(event => event.data.inserted).find(item => item.id === session.nativeMessage)
  assert.equal(message.source.kind, 'agent-message')
  assert.equal(message.source.form, 'relay')
  assert.equal(message.source.senderSessionId, sender)
  assert.equal(message.content[0].text, `Session ${sender} sent a message: `)
  assert.equal(await receipt(receiver, session.nativeMessage), 'unknown')
  await writeFile(state, JSON.stringify(session))
}

export function apply(ctx) {
  // Run after the loader has mounted the complete Web composition.
  setImmediate(async () => {
    try {
      await verify(ctx)
      console.log('DSH_MSG_PASS')
    } catch (error) {
      console.error(error)
      console.log('DSH_MSG_FAIL')
    }
  })
}
