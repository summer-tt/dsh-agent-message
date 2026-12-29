const assert = require('node:assert/strict')
const { test } = require('node:test')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createReservations } = require('../lib/create-reservations.js')
const { createCrossHostHandlers } = require('../lib/cross-host.js')

const peerNodeId = 'abababab'
const peerFingerprint = 'ab'.repeat(32)
const sender = { senderSessionId: 'session-sender', senderTitle: 'Sender' }
const sendPayload = { ...sender, requestId: 'request-1', targetSessionId: 'session-target', content: 'Please run the task.' }
const createPayload = { ...sender, requestId: 'create-1', workspaceId: 'workspace-a', content: 'Please run the first task.' }

function makeHost(profileDir) {
  const live = new Map()
  const sessions = new Map()
  const workspaces = new Map()
  const archivedSessionIds = []
  const counters = { create: 0, resolve: 0, enqueue: 0, flush: 0, open: 0, reserve: 0, titleReads: [] }
  const controls = { failAttach: false, flushMode: 'durable', beforeResolve: undefined, beforeFlush: undefined }
  const peers = [{ nodeId: peerNodeId, peerFingerprint, online: true }]
  function load(id) {
    const stored = sessions.get(id)
    if (!stored) return undefined
    const events = structuredClone(stored.events)
    const session = { header: stored.header, ownEvents: () => events.slice(stored.inheritedEventCount), events }
    const nextTurn = []
    for (const event of events) {
      if (event.type === 'agent/inbox/spliced') nextTurn.splice(event.data.start, event.data.removedCount ?? 0, ...event.data.inserted)
    }
    const agent = {
      session,
      status: 'idle',
      title: `Live ${id}`,
      splice(start, removedCount, inserted, outcome) {
        nextTurn.splice(start, removedCount, ...inserted)
        events.push({ seq: events.length, type: 'agent/inbox/spliced', data: { target: 'next-turn', start, removedCount, inserted, outcome } })
      },
      followup(message) {
        counters.enqueue++
        this.splice(nextTurn.length, 0, [message])
      },
      steer(message) {
        counters.enqueue++
        events.push({ seq: events.length, type: 'agent/inbox/spliced', data: {
          target: 'next-step', start: 0, removedCount: 0, inserted: [message],
        } })
        this.status = 'running'
      },
    }
    live.set(id, agent)
    return agent
  }
  function addSession(id, { cwd = '/workspace/a', origin, inherited = [], preset = 'standard', loaded = true } = {}) {
    const header = { id, cwd, origin, isSeeded: inherited.length > 0, agentPreset: preset }
    const events = inherited.map((event, seq) => ({ ...structuredClone(event), seq }))
    sessions.set(id, { header, events, inheritedEventCount: inherited.length })
    return loaded ? load(id) : undefined
  }
  function addWorkspace(id, path, sessionIds = []) {
    const workspace = {
      id, path, title: `Title ${id}`, sessionIds,
      async attachSession(sessionId) {
        if (controls.failAttach) throw new Error('workspace write failed')
        assert.equal(sessions.get(sessionId)?.header.cwd, path)
        if (!sessionIds.includes(sessionId)) sessionIds.push(sessionId)
      },
    }
    workspaces.set(id, workspace)
    return workspace
  }
  addWorkspace('workspace-a', '/workspace/a', ['session-target'])
  addWorkspace('workspace-private', '/workspace/private')
  addSession('session-target')
  const services = {
    profileContext: profileDir === undefined ? undefined : { dir: profileDir },
    zenRemote: { agentSessions: { supportsCreateWithModel: true, peers: () => peers } },
    workspaceRegistry: { archivedSessionIds, list: () => [...workspaces.values()], get: (id) => workspaces.get(id) },
    agentPresets: {
      defaultId: 'standard',
      list: async () => [{ id: 'standard' }, { id: 'restricted' }, { id: 'broken', broken: {} }],
    },
    sessionQuery: {
      listSessions: async () => [...sessions.values()].map(({ header }) => ({ header })),
      async readTitleSnapshots(ids) {
        counters.titleReads.push(...ids)
        return ids.map((sessionId) => ({ status: 'fulfilled', sessionId, value: { title: { title: `Stored ${sessionId}` } } }))
      },
    },
    sessionController: {
      async create({ sessionId, workspaceId, agentPreset }) {
        counters.create++
        // Match Core's dangerous fallback so a repeated create fails this test.
        if (sessions.has(sessionId)) return { sessionId: 'core-minted-extra-session' }
        const workspace = workspaces.get(workspaceId)
        addSession(sessionId, { cwd: workspace.path, preset: agentPreset })
        await workspace.attachSession(sessionId)
        return { sessionId, agentPreset }
      },
      async validateInitialModelSelection(selection) {
        if (controls.modelUnavailable) throw new Error('model unavailable')
        return selection
      },
      async createWithInitialModel({ sessionId, workspaceId, agentPreset, initialModelSelection }) {
        counters.create++
        assert.ok(!sessions.has(sessionId))
        const workspace = workspaces.get(workspaceId)
        addSession(sessionId, { cwd: workspace.path, preset: agentPreset })
        const event = { seq: 0, type: 'model/selection', data: initialModelSelection }
        sessions.get(sessionId).events.push(structuredClone(event))
        live.get(sessionId).session.events.push(event)
        await workspace.attachSession(sessionId)
        return { sessionId, agentPreset }
      },
      async resolveAgent(sessionId) {
        counters.resolve++
        await controls.beforeResolve?.()
        const agent = live.get(sessionId) ?? load(sessionId)
        return agent ? { agent } : { error: { code: 'session/not-found' } }
      },
    },
    sessions: {
      async flush(session) {
        counters.flush++
        await controls.beforeFlush?.()
        if (controls.flushMode === 'no-listener') return false
        if (controls.flushMode === 'write-failed') throw new Error('disk failure')
        if (controls.flushMode === 'durable') sessions.get(session.header.id).events = structuredClone(session.events)
        return true
      },
    },
    sessionPersistence: {
      async open(id, access) {
        counters.open++
        assert.equal(access, 'read')
        const stored = sessions.get(id)
        if (!stored) throw Object.assign(new Error('missing session'), { name: 'SessionPersistenceNotFoundError' })
        return {
          header: stored.header,
          inheritedEventCount: stored.inheritedEventCount,
          read: async (start = 0, length = Infinity) => ({ events: stored.events.slice(start, start + length) }),
          close: async () => {},
        }
      },
    },
  }
  function startHandler() {
    return createCrossHostHandlers({
      ctx: { agents: { get: (id) => live.get(id), turnBoundaryOf: () => ({ openTurnStartSeq: 0 }) }, get: (name) => services[name] },
      readLogicalSession: async (id) => {
        const stored = sessions.get(id)
        return stored && { session: stored.header, events: stored.events, inheritedEventCount: stored.inheritedEventCount }
      },
      ownEventsOf: async (session) => {
        const events = session.ownEvents?.() ?? session.events.slice(session.inheritedEventCount)
        await controls.afterRead?.(session)
        return events
      },
      assertTargetAvailable: () => {},
      titleOf: (agent) => agent.title,
      reservePairSend: () => {
        counters.reserve++
        return () => counters.reserve--
      },
    })
  }
  let handle = startHandler()
  return {
    addSession, addWorkspace, peers, archivedSessionIds, controls, counters, live, services, sessions, workspaces,
    restart() { live.clear(); handle = startHandler() },
    remote: (operation, payload, identity = {}) => handle({ peerNodeId, peerFingerprint, operation, payload, ...identity }),
    local: (operation, payload) => handle({ operation, payload }),
  }
}

function latestInsert(host, sessionId) {
  return host.sessions.get(sessionId).events.findLast((event) => event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)
    .data.inserted[0]
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function routed(mode, requestId = 'routed') {
  const { content, ...ids } = sendPayload
  return { ...ids, requestId, mode, ...(mode === 'steer' ? { steerContent: content } : { content }) }
}

test('remote mode is selected after the last read and replayed from the first durable insertion', async () => {
  for (const [mode, status, expected] of [
    ['auto', 'running', 'steer'], ['auto', 'idle', 'followup'], ['steer', 'idle', 'steer'],
    ['steer', 'running', 'steer'], ['followup', 'running', 'followup'], [undefined, 'running', 'followup'],
  ]) {
    const host = makeHost()
    const agent = host.live.get(sendPayload.targetSessionId)
    agent.status = status === 'running' ? 'idle' : 'running'
    host.controls.afterRead = () => { agent.status = status; host.controls.afterRead = undefined }
    const args = mode ? routed(mode) : sendPayload // an old sender has no mode
    const reply = await host.remote('send', args)
    assert.equal(reply.mode, expected)
    assert.equal(agent.session.events[0].data.target, expected === 'steer' ? 'next-step' : 'next-turn')
    agent.status = status === 'running' ? 'idle' : 'running'
    assert.equal((await host.remote('send', args)).mode, expected)
    const other = routed(mode === 'auto' ? expected : 'auto', args.requestId)
    assert.equal((await host.remote('send', other)).code, 'REQUEST_CONFLICT')
    const query = { ...sender, targetSessionId: args.targetSessionId, messageId: reply.messageId }
    host.restart()
    assert.equal((await host.remote('send', args)).mode, expected)
    const receipt = await host.remote('delivery', query)
    assert.equal(receipt.mode, expected)
    assert.equal(receipt.state, 'pending')
    assert.equal((await host.remote('delivery', { ...query, senderSessionId: 'other' })).mode, undefined)
    assert.equal(host.counters.enqueue, 1)
    assert.equal(host.counters.resolve, 0)
  }
})

test('steer rechecks peer identity and never falls back on cold targets', async () => {
  const host = makeHost()
  const request = routed('steer')
  const probe = { capabilitiesOnly: true }
  assert.deepEqual(await host.remote('list', probe), { ok: true, capabilities: { steer: true, createWithModel: false, createWithTitle: false, createWithAutoTitle: false } })
  assert.deepEqual(host.counters.titleReads, [])
  assert.equal((await host.remote('list', probe, { peerFingerprint: 'bad' })).code, 'FORBIDDEN')
  assert.equal((await host.remote('send', request, { peerFingerprint: 'bad' })).code, 'FORBIDDEN')
  for (const mode of ['inject', null, 'unknown', 'steer']) {
    assert.equal((await host.remote('send', { ...sendPayload, mode })).code, 'INVALID_REQUEST')
  }
  host.controls.afterRead = () => { host.peers[0].online = false }
  assert.equal((await host.remote('send', request)).code, 'FORBIDDEN')
  host.controls.afterRead = undefined
  host.peers[0].online = true
  host.restart()
  assert.equal(host.counters.resolve, 0)
  assert.equal(host.counters.enqueue, 0)
  const [first, retry] = await Promise.all([host.remote('send', request), host.remote('send', request)])
  assert.equal(first.mode, 'steer')
  assert.equal(retry.messageId, first.messageId)
  host.restart()
  assert.equal((await host.remote('send', request)).targetRuntimeStatus, 'offline')
  assert.equal(host.counters.resolve, 1)
  assert.equal(host.counters.enqueue, 1)
  assert.equal((await host.remote('send', routed('auto'))).code, 'REQUEST_CONFLICT')
  assert.equal((await host.remote('send', routed('auto', 'another'))).mode, 'followup')
})

test('cold steer stops on failed resume or a peer change during resume', async () => {
  const host = makeHost()
  host.restart()
  const controller = host.services.sessionController
  const resolve = controller.resolveAgent
  controller.resolveAgent = async () => ({ error: { code: 'session/writer-held' } })
  assert.equal((await host.remote('send', routed('steer'))).code, 'TARGET_UNAVAILABLE')
  controller.resolveAgent = resolve
  host.controls.beforeResolve = () => { host.peers[0].online = false }
  assert.equal((await host.remote('send', routed('steer'))).code, 'FORBIDDEN')
  assert.equal(host.counters.enqueue, 0)
})

test('a canceled turn rejects steering before Core can move it to next-turn', async () => {
  const host = makeHost()
  const target = host.live.get(sendPayload.targetSessionId)
  target.status = 'running'
  target.steerIfTurn = (_, seq) => { assert.equal(seq, 0); return false }
  assert.equal((await host.remote('send', routed('steer'))).code, 'TURN_UNAVAILABLE')
  assert.equal(host.counters.enqueue, 0)
  assert.equal(host.counters.reserve, 0)
  target.steerIfTurn = message => { target.steer(message); return true }
  assert.equal((await host.remote('send', routed('steer'))).mode, 'steer')
  assert.equal(host.counters.enqueue, 1)
})

test('concurrent steering retries and a failed flush never insert twice', async () => {
  const host = makeHost()
  const args = routed('steer')
  host.controls.flushMode = 'write-failed'
  assert.equal((await host.remote('send', args)).code, 'PERSISTENCE_FAILED')
  host.controls.flushMode = 'durable'
  const results = await Promise.all([host.remote('send', args), host.remote('send', args), host.remote('send', routed('followup'))])
  assert.equal(results[0].mode, 'steer')
  assert.equal(results[1].messageId, results[0].messageId)
  assert.equal(results[2].code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.enqueue, 1)
  assert.equal(host.counters.reserve, 1)
})

test('cross-Host send serializes retries and acknowledges after durable insert', async () => {
  const host = makeHost()
  const enteredFlush = deferred()
  const continueFlush = deferred()
  host.controls.beforeFlush = async () => { enteredFlush.resolve(); await continueFlush.promise }
  let answered = false
  const first = host.remote('send', sendPayload).then((result) => { answered = true; return result })
  await enteredFlush.promise
  const sameRequest = host.remote('send', { ...sendPayload, senderTitle: 'Renamed sender' })
  const conflict = host.remote('send', { ...sendPayload, content: 'Changed body' })
  assert.equal(answered, false)
  assert.equal(host.sessions.get('session-target').events.length, 0)
  continueFlush.resolve()
  const result = await first
  assert.equal(result.ok, true)
  assert.equal(result.state, 'accepted')
  assert.equal((await sameRequest).messageId, result.messageId)
  assert.equal((await conflict).code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.enqueue, 1)
  assert.equal(host.counters.reserve, 1)
  const message = latestInsert(host, 'session-target')
  assert.equal(message.source.kind, 'dsh-agent-message')
  assert.equal(message.source.form, 'relay')
  assert.equal(message.source.protocolVersion, 1)
  assert.equal(message.source.senderHostId, peerNodeId)
  assert.equal(message.source.senderSessionId, `zr~${peerNodeId}~${sender.senderSessionId}`)
  assert.equal(message.content[0].text, `<dsh-agent-message>{"senderSessionId":"zr~${peerNodeId}~${sender.senderSessionId}"}</dsh-agent-message>\n\n${sendPayload.content}`)
})

test('an in-memory insert or unrelated flush listener cannot produce a success ACK', async () => {
  const host = makeHost()
  for (const [mode, code] of [['no-listener', 'PERSISTENCE_UNAVAILABLE'], ['write-failed', 'PERSISTENCE_FAILED'], ['no-writer', 'PERSISTENCE_FAILED']]) {
    host.controls.flushMode = mode
    assert.equal((await host.remote('send', sendPayload)).code, code)
  }
  host.controls.flushMode = 'durable'
  assert.equal((await host.remote('send', sendPayload)).ok, true)
  assert.equal(host.counters.enqueue, 1)
})

test('lost ACK, target restart and claimed delivery recover without duplicating or resuming', async () => {
  const host = makeHost()
  const { messageId } = await host.remote('send', sendPayload)
  const payload = { senderSessionId: sender.senderSessionId, targetSessionId: sendPayload.targetSessionId, messageId }
  assert.equal((await host.remote('delivery', payload)).state, 'pending')
  const agent = host.live.get(sendPayload.targetSessionId)
  agent.splice(0, 1, [])
  await host.services.sessions.flush(agent.session)
  host.restart()
  assert.equal((await host.remote('send', sendPayload)).messageId, messageId)
  assert.equal((await host.remote('delivery', payload)).state, 'claimed')
  assert.equal((await host.remote('delivery', { ...payload, senderSessionId: 'other-session' })).state, 'unknown')
  assert.equal(host.counters.enqueue, 1)
  assert.equal(host.counters.resolve, 0)
  assert.equal((await host.remote('send', { ...sendPayload, requestId: 'new-request' })).mode, 'followup')
  assert.equal(host.counters.resolve, 1)
  assert.equal(host.counters.enqueue, 2)
})

test('forks require a first own insertion and replay inherited queue positions for receipts', async () => {
  const host = makeHost()
  const parent = await host.remote('send', sendPayload)
  const forkId = 'session-fork'
  host.addSession(forkId, { inherited: host.sessions.get(sendPayload.targetSessionId).events })
  const delivery = { senderSessionId: sender.senderSessionId, targetSessionId: forkId, messageId: parent.messageId }
  assert.equal((await host.remote('delivery', delivery)).state, 'unknown')
  const own = await host.remote('send', { ...sendPayload, targetSessionId: forkId })
  const fork = host.live.get(forkId)
  fork.splice(1, 1, [], 'canceled')
  await host.services.sessions.flush(fork.session)
  assert.equal((await host.remote('delivery', { ...delivery, messageId: own.messageId })).state, 'discarded')
})

test('only authenticated Zen peers can access the session RPC, including after a rekey during resume', async () => {
  const host = makeHost()
  assert.equal((await host.remote('send', sendPayload, { peerFingerprint: 'abababab' + 'cd'.repeat(28) })).code, 'FORBIDDEN')
  const unknown = { peerNodeId: 'cdcdcdcd', peerFingerprint: 'cd'.repeat(32) }
  for (const [operation, payload] of [['create', createPayload], ['send', sendPayload], ['delivery', { ...sendPayload, messageId: 'm' }], ['list', {}]]) {
    assert.equal((await host.remote(operation, payload, unknown)).code, 'FORBIDDEN')
  }
  assert.equal((await host.remote('create', { ...createPayload, workspaceId: 'missing' })).code, 'NOT_FOUND')
  assert.equal((await host.local('send', sendPayload)).code, 'FORBIDDEN')
  assert.equal((await host.remote('send', { ...sendPayload, senderSessionId: 'zr~spoof~session-x' })).code, 'INVALID_REQUEST')
  assert.equal(host.counters.open, 0)
  assert.equal(host.counters.resolve, 0)
  host.restart()
  host.controls.beforeResolve = () => { host.peers[0].peerFingerprint = peerNodeId + 'cd'.repeat(28) }
  assert.equal((await host.remote('send', sendPayload)).code, 'FORBIDDEN')
  assert.equal(host.counters.enqueue, 0)
})

test('new Zen peers can create, address and resume sessions in newly added workspaces without configuration', async () => {
  const host = makeHost()
  const identity = { peerNodeId: 'cdcdcdcd', peerFingerprint: 'cd'.repeat(32) }
  host.peers.push({ nodeId: identity.peerNodeId, peerFingerprint: identity.peerFingerprint, online: true })
  host.addWorkspace('new', '/new')
  const created = await host.remote('create', { ...createPayload, workspaceId: 'new', agentPreset: 'restricted' }, identity)
  assert.equal(created.ok, true)
  assert.equal(latestInsert(host, created.sessionId).source.senderHostFingerprint, identity.peerFingerprint)
  host.restart()
  const payload = { ...sendPayload, targetSessionId: created.sessionId, mode: 'followup' }
  const result = await host.remote('send', payload)
  assert.equal(result.state, 'accepted')
  const receipt = { ...sender, targetSessionId: created.sessionId, messageId: result.messageId }
  assert.equal((await host.remote('delivery', receipt)).state, 'pending')
  assert.equal((await host.remote('delivery', receipt, identity)).state, 'unknown')
  assert.equal(host.counters.resolve, 1)
  assert.equal(host.counters.enqueue, 2)
})

test('side conversations, archived sessions and subagents stay unavailable even by exact ID', async () => {
  const host = makeHost()
  host.archivedSessionIds.push('archived')
  host.addSession('archived', { loaded: false })
  host.addSession('child', { origin: 'subagent', loaded: false })
  host.addSession('side-live', { origin: 'side' })
  host.addSession('side-offline', { origin: 'side', loaded: false })
  for (const targetSessionId of ['child', 'archived', 'side-live', 'side-offline']) {
    assert.equal((await host.remote('send', { ...sendPayload, targetSessionId })).code, 'NOT_FOUND')
    assert.equal((await host.remote('delivery', { ...sender, targetSessionId, messageId: 'm' })).code, 'NOT_FOUND')
  }
  assert.equal(host.counters.resolve + host.counters.enqueue, 0)
})

test('a rewind replacement remains discoverable and can resume for delivery', async () => {
  const host = makeHost()
  const targetSessionId = 'rewind-replacement'
  host.addSession(targetSessionId, { origin: 'rewind', loaded: false })
  assert.ok((await host.remote('list', {})).sessions.some(row => row.id === targetSessionId))
  const result = await host.remote('send', { ...sendPayload, targetSessionId })
  assert.equal(result.ok, true)
  assert.equal(host.counters.resolve, 1)
  assert.equal(host.counters.enqueue, 1)
})

test('an asynchronous read of an empty session cannot admit the first task over concurrent work', async () => {
  const host = makeHost()
  let reads = 0
  host.controls.afterRead = session => {
    if (++reads !== 2) return
    session.events.push({ type: 'turn/start', seq: 0 })
    session.seq = session.events.length
  }
  assert.equal((await host.remote('create', createPayload)).code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.enqueue, 0)
  assert.equal(host.counters.reserve, 0)
  assert.equal((await host.remote('create', createPayload)).code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.create, 1)
})

test('create retries recover partial attach and survive restart using the same session and message', async () => {
  const host = makeHost()
  host.controls.failAttach = true
  assert.equal((await host.remote('create', createPayload)).code, 'CREATE_FAILED')
  host.restart()
  host.controls.failAttach = false
  const created = await host.remote('create', createPayload)
  assert.equal(created.ok, true)
  assert.ok(host.workspaces.get(createPayload.workspaceId).sessionIds.includes(created.sessionId))
  assert.equal(host.counters.create, 1)
  assert.equal(host.counters.resolve, 1)
  host.restart()
  assert.deepEqual(await host.remote('create', createPayload), created)
  assert.equal(host.counters.resolve, 1)
  assert.equal(host.counters.enqueue, 1)
  assert.equal((await host.remote('create', { ...createPayload, content: 'Different task' })).code, 'REQUEST_CONFLICT')
  assert.equal((await host.remote('delivery', { senderSessionId: sender.senderSessionId, targetSessionId: created.sessionId, messageId: created.messageId })).state, 'pending')
  const local = await host.local('create', createPayload)
  assert.equal(local.ok, true)
  assert.notEqual(local.sessionId, created.sessionId)
  assert.equal(latestInsert(host, local.sessionId).source.senderSessionId, sender.senderSessionId)
})

test('create uses the current default preset and refuses to adopt an unrelated existing session', async () => {
  const other = makeHost()
  other.services.agentPresets.defaultId = 'restricted'
  const created = await other.remote('create', createPayload)
  assert.equal(other.sessions.get(created.sessionId).header.agentPreset, 'restricted')
  const host = makeHost()
  const roster = host.services.agentPresets
  host.services.agentPresets = undefined
  assert.equal((await host.remote('create', { ...createPayload, agentPreset: 'standard' })).code, 'CREATE_FAILED')
  assert.equal(host.counters.create, 0)
  host.services.agentPresets = roster
  roster.defaultId = 'standard'
  host.controls.failAttach = true
  assert.equal((await host.remote('create', createPayload)).code, 'CREATE_FAILED')
  const sessionId = [...host.sessions.keys()].find((id) => id !== sendPayload.targetSessionId)
  host.sessions.get(sessionId).header.cwd = '/workspace/private'
  host.restart()
  host.controls.failAttach = false
  assert.equal((await host.remote('create', createPayload)).code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.create, 1)
  assert.equal(host.counters.resolve, 0)
  assert.equal(host.counters.enqueue, 0)
})

test('list returns every workspace, usable preset and ordinary unarchived session without resuming', async () => {
  const host = makeHost()
  const workspace = host.workspaces.get('workspace-a')
  for (const id of ['session-archived', 'session-child', 'session-offline']) workspace.sessionIds.push(id)
  host.addSession('session-archived')
  host.addSession('session-child', { origin: 'subagent' })
  host.addSession('session-side', { origin: 'side' })
  host.addSession('session-side-offline', { origin: 'side', loaded: false })
  host.addSession('session-offline', { loaded: false })
  host.addSession('session-private')
  host.addSession('session-exact', { cwd: '/workspace/private', loaded: false })
  host.workspaces.get('workspace-private').sessionIds.push('session-exact')
  host.archivedSessionIds.push('session-archived')
  const result = await host.remote('list', {})
  assert.deepEqual(result.workspaces.map(({ id }) => id), ['workspace-a', 'workspace-private'])
  assert.deepEqual(result.presets, ['standard', 'restricted'])
  assert.deepEqual(result.sessions, [
    { id: 'session-target', title: 'Live session-target', workspaceId: 'workspace-a', state: 'idle' },
    { id: 'session-offline', title: 'Stored session-offline', workspaceId: 'workspace-a', state: 'offline' },
    { id: 'session-private', title: 'Live session-private', state: 'idle' },
    { id: 'session-exact', title: 'Stored session-exact', workspaceId: 'workspace-private', state: 'offline' },
  ])
  assert.deepEqual(host.counters.titleReads, ['session-target', 'session-offline', 'session-private', 'session-exact'])
  assert.deepEqual((await host.local('list', {})).presets, ['standard', 'restricted'])
  assert.equal(host.counters.resolve, 0)
})

test('target discovery rechecks archive state and peer identity after reading titles', async () => {
  const host = makeHost()
  host.services.sessionQuery.readTitleSnapshots = async () => {
    host.archivedSessionIds.push(sendPayload.targetSessionId)
    return []
  }
  assert.deepEqual((await host.remote('list', {})).sessions, [])
  host.archivedSessionIds.length = 0
  host.services.sessionQuery.readTitleSnapshots = async () => {
    host.peers.length = 0
    return []
  }
  assert.equal((await host.remote('list', {})).code, 'FORBIDDEN')
})

const explicitModel = { provider: 'magpie', model: 'workbuddy/deepseek-v4.1-flash', reasoningEffort: 'high' }

async function modelHost(t) {
  const profile = await mkdtemp(join(tmpdir(), 'agent-message-model-create-'))
  t.after(() => rm(profile, { recursive: true, force: true }))
  return makeHost(profile)
}

function installTitles(host) {
  host.counters.titleWrites = 0
  host.services.sessionTitle = {
    supportsInitialTitleInput: () => true,
    validateInitialTitle(title) {
      if (!title.trim() || Buffer.byteLength(title.trim()) > 80) throw new Error('invalid title')
      return title.trim()
    },
    setInitialTitle(session, title) {
      let event = session.events.findLast(e => e.type === 'session/title')
      if (!event) {
        host.counters.titleWrites++
        event = { seq: session.events.length, type: 'session/title', data: { title, source: { kind: 'user', by: 'agent' }, messageSeqs: [] } }
        session.events.push(event)
      }
      return { ...event.data, eventSeq: event.seq, source: { kind: event.data.source.by ?? event.data.source.kind } }
    },
  }
}

const { content: initialContent, ...createIds } = createPayload
const titled = { ...createIds, title: '  检查队列  ', initialContent }

test('title capabilities, validation and ambiguous wire shapes fail before creation', async t => {
  const host = await modelHost(t)
  assert.equal((await host.remote('create', titled)).code, 'UNSUPPORTED')
  installTitles(host)
  const probe = { capabilitiesOnly: true }
  assert.deepEqual((await host.remote('list', probe)).capabilities,
    { steer: true, createWithModel: true, createWithTitle: true, createWithAutoTitle: true })
  host.services.sessionTitle.supportsInitialTitleInput = () => false
  assert.equal((await host.local('list', {})).capabilities.createWithAutoTitle, false)
  for (const request of [{ ...titled, content: initialContent }, { ...createPayload, title: 'x' }, { ...createIds, initialContent },
    ...[' ', '字'.repeat(27), null, false, 123].map(title => ({ ...titled, title }))]) {
    assert.equal((await host.remote('create', request)).code, 'INVALID_REQUEST')
  }
  assert.equal((await host.remote('send', { ...sendPayload, title: 'injected' })).code, 'INVALID_REQUEST')
  assert.equal(host.counters.create + host.counters.enqueue, 0)
  assert.equal((await host.remote('create', titled)).ok, true)
})

test('explicit titles survive concurrent retries, changed arguments and a manual rename across restart', async t => {
  for (const route of ['remote', 'local']) for (const operation of ['create', 'createWithModel']) {
    const host = await modelHost(t)
    installTitles(host)
    const model = operation === 'create' ? {} : { modelSelection: explicitModel }
    const request = { ...titled, ...model }
    const invoke = args => host[route](operation, args)
    const [created, replay] = await Promise.all([invoke(request), invoke(request)])
    assert.equal(created.ok, true)
    assert.deepEqual(replay, created)
    const stored = host.sessions.get(created.sessionId)
    assert.equal(stored.events.at(-2).data.title, '检查队列')
    const message = latestInsert(host, created.sessionId)
    assert.equal(message.source.senderTitle, sender.senderTitle)
    assert.equal(message.source.initialSessionTitleInput, undefined)
    assert.ok(message.content[0].text.endsWith('\n\n' + initialContent))
    stored.events.push({ seq: stored.events.length, type: 'session/title', data: { title: '手动', source: { kind: 'user' } } })
    host.restart()
    assert.deepEqual(await invoke({ ...request, senderTitle: 'renamed sender' }), created)
    assert.equal((await invoke({ ...request, title: 'changed' })).code, 'REQUEST_CONFLICT')
    assert.equal((await invoke({ ...createPayload, ...model })).code, 'REQUEST_CONFLICT')
    assert.equal(stored.events.at(-1).data.title, '手动')
    assert.equal(host.counters.titleWrites, 1)
    assert.equal(host.counters.enqueue, 1)
    assert.equal(host.counters.resolve, 0)
  }
})

test('automatic titles mark only the original create relay and preserve the legacy digest', async t => {
  for (const route of ['remote', 'local']) for (const operation of ['create', 'createWithModel']) {
    const host = await modelHost(t)
    installTitles(host)
    const model = operation === 'create' ? {} : { modelSelection: explicitModel }
    const payload = { ...createPayload, ...model }
    const created = await host[route](operation, payload)
    assert.equal(created.autoTitleAvailable, true)
    const { source, content } = latestInsert(host, created.sessionId)
    const senderSessionId = route === 'local' ? sender.senderSessionId : `zr~${peerNodeId}~${sender.senderSessionId}`
    const prefix = `<dsh-agent-message>${JSON.stringify({ senderSessionId })}</dsh-agent-message>\n\n`
    assert.deepEqual(source.initialSessionTitleInput, { prefix })
    assert.equal(source.kind, 'dsh-agent-message')
    assert.equal(content[0].text, prefix + initialContent)
    const oldFields = [operation, undefined, initialContent, ...(operation === 'create' ? [] : Object.values(explicitModel))]
    assert.equal(source.requestDigest, require('node:crypto').createHash('sha256').update(JSON.stringify(oldFields)).digest('hex'))
    assert.equal((await host[route](operation, { ...titled, ...model })).code, 'REQUEST_CONFLICT')
    assert.equal((await host.remote('send', { ...sendPayload, initialSessionTitleInput: { prefix } })).ok, true)
    assert.equal(latestInsert(host, sendPayload.targetSessionId).source.initialSessionTitleInput, undefined)
    assert.equal(host.counters.titleWrites, 0)
  }
})

test('title reservation survives failed attach and a title-only log before the first insertion', async t => {
  const host = await modelHost(t)
  installTitles(host)
  host.controls.failAttach = true
  assert.equal((await host.remote('create', titled)).code, 'CREATE_FAILED')
  host.restart()
  host.controls.failAttach = false
  assert.equal((await host.remote('create', { ...titled, title: 'other' })).code, 'REQUEST_CONFLICT')
  const resolve = host.services.sessionController.resolveAgent
  host.services.sessionController.resolveAgent = async id => {
    const result = await resolve(id)
    result.agent.followup = () => { throw new Error('interrupted') }
    return result
  }
  assert.equal((await host.remote('create', titled)).ok, false)
  const [agent] = host.live.values()
  await host.services.sessions.flush(agent.session)
  assert.equal(host.counters.reserve, 0)
  host.restart()
  host.services.sessionController.resolveAgent = resolve
  assert.equal((await host.remote('create', titled)).ok, true)
  assert.equal(host.counters.titleWrites, 1)
  assert.equal(host.counters.enqueue, 1)
})

test('a durable inbox entry alone does not confirm an explicit title on live or cold retry', async t => {
  const host = await modelHost(t)
  installTitles(host)
  const flush = host.services.sessions.flush
  host.services.sessions.flush = async session => {
    await flush(session)
    host.sessions.get(session.header.id).events[0].type = 'permission/preset'
    return true
  }
  assert.equal((await host.remote('create', titled)).code, 'PERSISTENCE_FAILED')
  host.restart()
  assert.equal((await host.remote('create', titled)).code, 'PERSISTENCE_FAILED')
  assert.equal(host.counters.enqueue, 1)
})

test('explicit model creation requires receiver support and Core validation only', async t => {
  const payload = { ...createPayload, modelSelection: explicitModel }
  assert.equal((await makeHost().remote('createWithModel', payload)).code, 'UNSUPPORTED')
  const host = await modelHost(t)
  assert.deepEqual(await host.remote('list', { capabilitiesOnly: true }), { ok: true, capabilities: { steer: true, createWithModel: true, createWithTitle: false, createWithAutoTitle: false } })
  assert.deepEqual(host.counters.titleReads, [])
  assert.equal((await host.remote('list', {})).capabilities.createWithModel, true)
  assert.equal((await host.remote('create', payload)).code, 'INVALID_REQUEST')
  host.controls.modelUnavailable = true
  assert.equal((await host.remote('createWithModel', payload)).code, 'MODEL_UNAVAILABLE')
  assert.equal(host.counters.create, 0)
  assert.equal(host.counters.enqueue, 0)
  host.controls.modelUnavailable = false
  for (const reasoningEffort of [undefined, 'low']) {
    const request = { ...payload, requestId: reasoningEffort ?? 'default', modelSelection: { ...explicitModel, reasoningEffort } }
    assert.equal((await host.remote('createWithModel', request)).ok, true)
  }
})

test('a peer disconnected during model validation cannot start a new session', async t => {
  const host = await modelHost(t)
  host.services.sessionController.validateInitialModelSelection = async () => { host.peers.length = 0 }
  const result = await host.remote('createWithModel', { ...createPayload, modelSelection: explicitModel })
  assert.equal(result.code, 'FORBIDDEN')
  assert.equal(host.counters.create + host.counters.enqueue, 0)
})

test('a partial explicit create retains its model claim and a durable ACK never reselects the model', async t => {
  const host = await modelHost(t)
  const payload = { ...createPayload, modelSelection: explicitModel }
  const different = { ...payload, modelSelection: { ...explicitModel, reasoningEffort: 'medium' } }
  host.controls.failAttach = true
  assert.equal((await host.remote('createWithModel', payload)).code, 'CREATE_FAILED')
  host.restart()
  host.controls.failAttach = false
  assert.equal((await host.remote('createWithModel', different)).code, 'REQUEST_CONFLICT')
  assert.equal((await host.remote('create', createPayload)).code, 'REQUEST_CONFLICT')
  const created = await host.remote('createWithModel', payload)
  assert.equal(created.ok, true)
  const stored = host.sessions.get(created.sessionId)
  assert.deepEqual(stored.events[0].data, explicitModel)
  assert.equal(stored.events[1].type, 'agent/inbox/spliced')
  stored.events.push({ seq: 2, type: 'model/selection', data: different.modelSelection })
  host.restart()
  host.controls.modelUnavailable = true
  host.services.agentPresets.defaultId = 'restricted'
  assert.deepEqual(await host.remote('createWithModel', payload), created)
  assert.equal((await host.remote('createWithModel', different)).code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.create, 1)
  assert.equal(host.counters.enqueue, 1)
  assert.deepEqual(stored.events.at(-1).data, different.modelSelection)
})

test('removing only the inherited message leaves the own delivery pending across restart', async () => {
  const host = makeHost()
  const parent = await host.remote('send', sendPayload)
  const targetSessionId = 'fork'
  const fork = host.addSession(targetSessionId, { inherited: host.sessions.get(sendPayload.targetSessionId).events })
  const own = await host.remote('send', { ...sendPayload, targetSessionId })
  fork.splice(0, 1, [], 'canceled')
  await host.services.sessions.flush(fork.session)
  host.restart()
  const receipt = messageId => host.remote('delivery', { ...sender, targetSessionId, messageId })
  assert.equal((await receipt(parent.messageId)).state, 'unknown')
  assert.equal((await receipt(own.messageId)).state, 'pending')
})

test('pre-aborted requests perform no work and cancellation during Core resume stops admission', async () => {
  const host = makeHost()
  host.restart()
  for (const [operation, payload] of [['list', {}], ['create', createPayload], ['send', sendPayload], ['delivery', { ...sendPayload, messageId: 'm' }]]) {
    assert.equal((await host.remote(operation, payload, { signal: AbortSignal.abort() })).code, 'CANCELED')
  }
  assert.equal(host.counters.create + host.counters.open + host.counters.resolve, 0)
  const controller = new AbortController()
  host.controls.beforeResolve = () => controller.abort()
  assert.equal((await host.remote('send', sendPayload, { signal: controller.signal })).code, 'CANCELED')
  assert.equal(host.counters.enqueue + host.counters.reserve, 0)
  assert.equal((await host.remote('send', sendPayload)).ok, true)
})

test('aborting a waiter releases it immediately without bypassing the writer or interrupting flush', async () => {
  const host = makeHost()
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  host.controls.beforeFlush = () => { entered.resolve(); return release.promise }
  const writer = new AbortController()
  const pending = host.remote('send', sendPayload, { signal: writer.signal })
  await entered.promise
  writer.abort()
  const waiter = new AbortController()
  const canceled = host.remote('send', { ...sendPayload, requestId: 'unused' }, { signal: waiter.signal })
  const retry = host.remote('send', sendPayload)
  waiter.abort()
  assert.equal((await canceled).code, 'CANCELED')
  assert.equal(host.counters.flush, 1)
  release.resolve()
  assert.equal((await pending).code, 'CANCELED')
  assert.equal((await retry).ok, true)
  assert.equal(host.counters.enqueue, 1)
  assert.equal(host.counters.reserve, 1)
  host.restart()
  assert.equal((await host.remote('send', sendPayload)).ok, true)
  assert.equal((await host.remote('send', { ...sendPayload, content: 'changed' })).code, 'REQUEST_CONFLICT')
})

test('aborting after Core creates a session preserves the model reservation and supports one retry', async t => {
  const host = await modelHost(t)
  const controller = new AbortController()
  const core = host.services.sessionController
  const create = core.createWithInitialModel
  core.createWithInitialModel = async args => {
    const result = await create(args)
    controller.abort()
    return result
  }
  const payload = { ...createPayload, modelSelection: explicitModel }
  assert.equal((await host.remote('createWithModel', payload, { signal: controller.signal })).code, 'CANCELED')
  assert.equal(host.counters.enqueue, 0)
  host.restart()
  assert.equal((await host.remote('createWithModel', { ...payload, content: 'changed' })).code, 'REQUEST_CONFLICT')
  assert.equal((await host.remote('createWithModel', payload)).ok, true)
  assert.equal(host.counters.create, 1)
  assert.equal(host.counters.enqueue, 1)
})

test('query and storage receive the request signal and an aborted read closes its handle', async () => {
  const host = makeHost()
  const controller = new AbortController()
  const { signal } = controller
  const query = host.services.sessionQuery
  const list = query.listSessions
  query.listSessions = async actual => { assert.equal(actual, signal); return list() }
  query.readTitleSnapshots = async (_, actual) => { assert.equal(actual, signal); return [] }
  assert.equal((await host.remote('list', {}, { signal })).ok, true)
  const persistence = host.services.sessionPersistence
  const open = persistence.open
  let closed = false
  persistence.open = async (id, access, options) => {
    assert.equal(options.signal, signal)
    const handle = await open(id, access)
    handle.close = async () => { closed = true }
    handle.read = async (_offset, _length, options) => {
      assert.equal(options.signal, signal)
      controller.abort()
      return { events: [] }
    }
    return handle
  }
  const payload = { ...sendPayload, messageId: 'm' }
  assert.equal((await host.remote('delivery', payload, { signal })).code, 'CANCELED')
  assert.equal(closed, true)
})

for (const profile of [false, true]) {
  test(`ordinary create binds the payload before cancellation (profile=${profile})`, async t => {
    const host = profile ? await modelHost(t) : makeHost()
    const controller = new AbortController()
    const core = host.services.sessionController
    const create = core.create
    core.create = async args => {
      const result = await create(args)
      controller.abort()
      return result
    }
    assert.equal((await host.remote('create', createPayload, { signal: controller.signal })).code, 'CANCELED')
    assert.equal(host.counters.enqueue, 0)
    if (profile) {
      host.services.sessionPersistence = { ...host.services.sessionPersistence }
      host.restart()
    } else {
      // Reload the target while keeping the same plugin instance.
      host.live.clear()
    }
    assert.equal((await host.remote('create', { ...createPayload, content: 'changed' })).code, 'REQUEST_CONFLICT')
    assert.equal(host.counters.enqueue, 0)
    const retry = await host.remote('create', createPayload)
    assert.equal(retry.ok, true)
    assert.deepEqual(await host.remote('create', createPayload), retry)
    assert.equal(host.counters.create, 1)
    assert.equal(host.counters.enqueue, 1)
  })
}

test('legacy ordinary creates can retry without a reservation, including after a partial attach', async t => {
  const legacy = makeHost()
  const created = await legacy.remote('create', createPayload)
  const host = await modelHost(t)
  host.addSession(created.sessionId, { loaded: false })
  assert.deepEqual(await host.remote('create', createPayload), created)
  host.restart()
  assert.deepEqual(await host.remote('create', createPayload), created)
  assert.equal((await host.remote('create', { ...createPayload, content: 'changed' })).code, 'REQUEST_CONFLICT')
  assert.equal(host.counters.create, 0)
  assert.equal(host.counters.enqueue, 1)
})

test('profileless reservations belong to one instance even when sharing persistence', async () => {
  const service = {}
  const ctx = { get: name => name === 'sessionPersistence' ? service : undefined }
  const first = createReservations(ctx)
  const second = createReservations(ctx)
  const claim = { digest: 'a'.repeat(64), workspacePath: '/workspace/a' }
  await first.claim('same', claim)
  assert.deepEqual(await first.read('same'), claim)
  assert.equal(await second.read('same'), undefined)
  first.forgetTransient('same')
  assert.equal(await first.read('same'), undefined)
})
