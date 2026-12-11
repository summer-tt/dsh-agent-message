import { createHash } from 'node:crypto'
import { freezeMessage } from '@deepseek-ai/dsh-llm/message'

const sourceKind = 'dsh-agent-message'
const relayOpen = '<dsh-agent-message>'
const relayClose = '</dsh-agent-message>'
const identityPattern = /^[a-zA-Z0-9_.:-]{1,255}$/
const nodeIdPattern = /^[a-f0-9]{8}$/
const digestPattern = /^[a-f0-9]{64}$/

class RequestFailure extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function reject(code, message) {
  throw new RequestFailure(code, message)
}

function digest(...fields) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

function validIdentity(value) {
  return typeof value === 'string' && identityPattern.test(value) && value !== '.' && value !== '..'
}

function validate(operation, payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    reject('INVALID_REQUEST', '请求内容必须是对象')
  }
  if (operation === 'list') return
  const { requestId, senderSessionId, senderTitle, workspaceId, targetSessionId, agentPreset, content, messageId } = payload
  const ids = operation === 'create' ? [senderSessionId, workspaceId, requestId]
    : operation === 'send' ? [senderSessionId, targetSessionId, requestId]
      : [senderSessionId, targetSessionId, messageId]
  if (!ids.every(validIdentity)) reject('INVALID_REQUEST', '请求中的 ID 无效')
  if (operation === 'delivery') return
  if (typeof senderTitle !== 'string' || senderTitle.length > 1024) {
    reject('INVALID_REQUEST', '发送方标题无效')
  }
  if (operation === 'create' && agentPreset !== undefined && !validIdentity(agentPreset)) {
    reject('INVALID_REQUEST', 'Agent preset ID 无效')
  }
  if (typeof content !== 'string' || content.trim() === '' || content.includes(relayOpen) || content.includes(relayClose)) {
    reject('INVALID_REQUEST', '消息正文必须包含文字，且不能包含保留的 dsh-agent-message 标签')
  }
}

function inboxEntry(events, messageId) {
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const message = event.data.inserted.find((item) => item.id === messageId)
    if (message !== undefined) return { event, message }
  }
  return undefined
}

function entryMatches(entry, source, requestDigest) {
  const stored = entry?.message.source
  return stored?.kind === sourceKind && stored.form === 'relay' && stored.protocolVersion === 1
    && stored.senderSessionId === source.senderSessionId && stored.senderHostId === source.senderHostId
    && stored.senderHostFingerprint === source.senderHostFingerprint && stored.targetSessionId === source.targetSessionId
    && typeof stored.requestDigest === 'string' && digestPattern.test(stored.requestDigest)
    && (requestDigest === undefined || stored.requestDigest === requestDigest)
}

function receiptState(events, entry, messageId) {
  const queues = { 'next-turn': [], 'next-step': [] }
  let state = 'unknown'
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced') continue
    const splice = event.data
    const removed = queues[splice.target].splice(splice.start, splice.removedCount ?? 0, ...splice.inserted)
    if (state !== 'unknown' && removed.some((message) => message.id === messageId)) {
      state = splice.outcome === 'canceled' ? 'discarded' : 'claimed'
    }
    if (event === entry.event || (state !== 'unknown' && splice.inserted.some((message) => message.id === messageId))) {
      state = 'pending'
    }
  }
  return state
}

export function createCrossHostHandlers({ ctx, grants, readLogicalSession, ownEventsOf, assertTargetAvailable, titleOf, reservePairSend }) {
  const queues = new Map()

  async function inOrder(sessionId, operation) {
    const result = (queues.get(sessionId) ?? Promise.resolve()).then(operation)
    const settled = result.then(() => {}, () => {})
    queues.set(sessionId, settled)
    try {
      return await result
    } finally {
      if (queues.get(sessionId) === settled) queues.delete(sessionId)
    }
  }

  function authenticatedGrant({ peerNodeId, peerFingerprint }) {
    if (typeof peerNodeId !== 'string' || !nodeIdPattern.test(peerNodeId) || typeof peerFingerprint !== 'string'
      || !digestPattern.test(peerFingerprint) || !peerFingerprint.startsWith(peerNodeId)) {
      reject('FORBIDDEN', '该 Host 未获授权')
    }
    const table = grants()
    const grant = table && Object.hasOwn(table, peerNodeId) ? table[peerNodeId] : undefined
    if (grant?.fingerprint !== peerFingerprint) reject('FORBIDDEN', '该 Host 未获授权')
    return grant
  }

  function workspaceRegistry() {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) reject('TARGET_UNAVAILABLE', '当前 Host 缺少工作区服务')
    return registry
  }

  function requireOrdinary(id, header) {
    if (!header || header.id !== id || header.origin === 'subagent' || workspaceRegistry().archivedSessionIds.includes(id)) {
      reject('NOT_FOUND', '目标会话不存在或不可用')
    }
  }

  function maySend(grant, sessionId, workspaces) {
    return (grant.sendSessionIds ?? []).includes(sessionId)
      || workspaces.some((workspace) => (grant.sendWorkspaceIds ?? []).includes(workspace.id) && workspace.sessionIds.includes(sessionId))
  }

  function requireSend(request, sessionId) {
    const grant = authenticatedGrant(request)
    if (!maySend(grant, sessionId, workspaceRegistry().list())) reject('FORBIDDEN', '该 Host 无权访问目标会话')
    if (workspaceRegistry().archivedSessionIds.includes(sessionId)) reject('NOT_FOUND', '目标会话不存在或不可用')
    return grant
  }

  function requireCreate(request, { workspaceId, preset }) {
    if (request.peerNodeId !== undefined) {
      const grant = authenticatedGrant(request)
      if (!(grant.createWorkspaceIds ?? []).includes(workspaceId) || !(grant.createPresets ?? []).includes(preset)) {
        reject('FORBIDDEN', '该 Host 无权在目标工作区使用此 Agent preset 创建会话')
      }
    }
    const workspace = workspaceRegistry().get(workspaceId)
    if (workspace === undefined) reject('NOT_FOUND', '目标工作区不存在')
    return workspace
  }

  function messageSource({ peerNodeId, peerFingerprint }, payload, targetSessionId) {
    const senderSessionId = peerNodeId === undefined ? payload.senderSessionId : `zr~${peerNodeId}~${payload.senderSessionId}`
    return {
      kind: sourceKind,
      form: 'relay',
      protocolVersion: 1,
      senderSessionId,
      targetSessionId,
      ...(peerNodeId === undefined ? {} : { senderHostId: peerNodeId, senderHostFingerprint: peerFingerprint }),
    }
  }

  function persistence() {
    const service = ctx.get('sessionPersistence')
    if (typeof service?.open !== 'function') reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
    return service
  }

  async function readStored(id, read) {
    let handle
    try {
      handle = await persistence().open(id, 'read')
    } catch (error) {
      if (error?.name === 'SessionPersistenceNotFoundError') return undefined
      throw error
    }
    try {
      if (!Number.isSafeInteger(handle.inheritedEventCount) || handle.inheritedEventCount < 0) {
        reject('PERSISTENCE_FAILED', '无法确认目标会话的继承边界')
      }
      return await read(handle)
    } finally {
      await handle.close()
    }
  }

  async function flushEntry(session, entry, source, requestDigest) {
    try {
      if (!await ctx.get('sessions')?.flush(session)) {
        reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
      }
      // An unrelated flush listener can participate without this Session having a writer.
      const stored = await readStored(source.targetSessionId, async (handle) => {
        if (entry.event.seq < handle.inheritedEventCount) return undefined
        const { events } = await handle.read(entry.event.seq, 1)
        return inboxEntry(events, entry.message.id)
      })
      if (!entryMatches(stored, source, requestDigest)) reject('PERSISTENCE_FAILED', '目标会话尚未确认持久化该消息')
    } catch (error) {
      if (error instanceof RequestFailure) throw error
      reject('PERSISTENCE_FAILED', '目标会话尚未确认持久化该消息')
    }
  }

  async function resolveAgent(sessionId) {
    const controller = ctx.get('sessionController')
    const result = await controller?.resolveAgent(sessionId)
    if (result?.error?.code === 'session/not-found') reject('NOT_FOUND', '目标会话不存在或不可用')
    if (!result?.agent) reject('TARGET_UNAVAILABLE', '当前无法加载目标会话')
    return result.agent
  }

  function checkedEntry(events, id, source, requestDigest) {
    const entry = inboxEntry(events, id)
    if (entry && !entryMatches(entry, source, requestDigest)) {
      reject('REQUEST_CONFLICT', '该请求 ID 已用于另一条消息')
    }
    return entry
  }

  async function readStoredEntry(id, source, requestDigest) {
    return readStored(source.targetSessionId, async (handle) => {
      requireOrdinary(source.targetSessionId, handle.header)
      const { events } = await handle.read(handle.inheritedEventCount)
      return checkedEntry(events, id, source, requestDigest)
    })
  }

  async function enqueue(agent, messageId, source, requestDigest, payload, check) {
    const targetSessionId = source.targetSessionId
    requireOrdinary(targetSessionId, agent.session.header)
    check()
    if (ctx.agents.get(targetSessionId) !== agent) reject('TARGET_UNAVAILABLE', '目标会话已卸载')
    assertTargetAvailable(targetSessionId, agent, 'followup')
    const findEntry = () => checkedEntry(ownEventsOf(agent.session, '目标会话'), messageId, source, requestDigest)
    let entry = findEntry()
    if (!entry) {
      persistence()
      if (typeof ctx.get('sessions')?.flush !== 'function') reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
      const message = freezeMessage({
        id: messageId,
        role: 'user',
        content: [{ type: 'text', text: relayOpen + JSON.stringify({ senderSessionId: source.senderSessionId }) + relayClose + '\n\n' + payload.content }],
        source: { ...source, senderTitle: payload.senderTitle || payload.senderSessionId, requestDigest },
      })
      let rollback
      try {
        rollback = reservePairSend(source.senderSessionId, targetSessionId)
      } catch {
        reject('RATE_LIMITED', '会话之间的发送频率超过限制')
      }
      try {
        agent.followup(message)
      } finally {
        entry = findEntry()
        if (!entry) rollback()
      }
      if (!entry) reject('TARGET_UNAVAILABLE', '目标收件箱未接纳该消息')
    }
    await flushEntry(agent.session, entry, source, requestDigest)
  }

  async function send(request, payload) {
    const { targetSessionId, requestId, senderSessionId, content } = payload
    requireSend(request, targetSessionId)
    const source = messageSource(request, payload, targetSessionId)
    const messageId = `dsh-agent-message-${digest('send', request.peerFingerprint, senderSessionId, requestId, targetSessionId)}`
    const requestDigest = digest('send', content)
    return inOrder(targetSessionId, async () => {
      requireSend(request, targetSessionId)
      let agent = ctx.agents.get(targetSessionId)
      let requiredResume = false
      const check = () => {
        const grant = requireSend(request, targetSessionId)
        if (requiredResume && grant.allowResume !== true) reject('RESUME_DISABLED', '该 Host 无权恢复离线会话')
      }
      if (agent === undefined) {
        // A durable read-only retry needs no Agent or permission to resume one.
        const entry = await readStoredEntry(messageId, source, requestDigest)
        check()
        agent = ctx.agents.get(targetSessionId)
        if (entry !== undefined && agent === undefined) {
          return { ok: true, messageId, state: 'accepted', targetRuntimeStatus: 'offline' }
        }
        if (agent === undefined) {
          requiredResume = true
          check()
          agent = await resolveAgent(targetSessionId)
        }
      }
      await enqueue(agent, messageId, source, requestDigest, payload, check)
      check()
      const targetTitle = titleOf(agent)
      return { ok: true, messageId, state: 'accepted', targetRuntimeStatus: agent.status, ...(targetTitle ? { targetTitle } : {}) }
    })
  }

  async function create(request, payload) {
    const { senderSessionId, requestId, workspaceId, agentPreset, content } = payload
    const roster = ctx.get('agentPresets')
    const preset = agentPreset ?? roster?.defaultId
    const placement = { workspaceId, preset }
    requireCreate(request, placement)
    if (agentPreset !== undefined && roster === undefined) reject('CREATE_FAILED', '目标 Host 缺少 Agent preset 服务')
    const sessionId = `session-dsh-agent-message-${digest('create', request.peerFingerprint, senderSessionId, requestId, workspaceId)}`
    const source = messageSource(request, payload, sessionId)
    const requestDigest = digest('create', agentPreset, content)
    const messageId = `dsh-agent-message-${digest('create-message', sessionId)}`
    const response = { ok: true, sessionId, messageId }
    return inOrder(sessionId, async () => {
      const originalPath = requireCreate(request, placement).path
      function check(session, mustBeAttached = false) {
        const workspace = requireCreate(request, placement)
        const header = session.header ?? session.session
        requireOrdinary(sessionId, header)
        if (header.cwd !== workspace.path || workspace.path !== originalPath || header.isSeeded === true) {
          reject('REQUEST_CONFLICT', '已存在的会话与创建请求不匹配')
        }
        const events = ownEventsOf(session, '目标会话')
        const entry = checkedEntry(events, messageId, source, requestDigest)
        if (entry) requireCreate(request, { workspaceId, preset: header.agentPreset })
        else if ((preset !== undefined && header.agentPreset !== preset) || events.some((event) => event.type === 'turn/start'
          || (event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)
          || (event.type === 'agent-preset/selected' && event.data.agentPreset !== preset))) {
          reject('REQUEST_CONFLICT', '已存在的会话已接收其他工作，或其 Agent preset 与请求不匹配')
        }
        if ((entry || mustBeAttached) && !workspace.sessionIds.includes(sessionId)) {
          reject('NOT_FOUND', '目标会话已离开原工作区')
        }
        return { workspace, entry }
      }
      persistence()
      if (typeof ctx.get('sessions')?.flush !== 'function') reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
      const existing = ctx.agents.get(sessionId)?.session ?? await readLogicalSession(sessionId)
      if (existing !== undefined) {
        const { entry } = check(existing)
        if (entry && ctx.agents.get(sessionId) === undefined) {
          const durable = await readStoredEntry(messageId, source, requestDigest)
          check(existing)
          if (durable && ctx.agents.get(sessionId) === undefined) return response
        }
      } else {
        if (requireCreate(request, placement).path !== originalPath) reject('REQUEST_CONFLICT', '目标工作区已发生变化')
        try {
          const result = await ctx.get('sessionController')?.create({ sessionId, workspaceId, agentPreset: preset })
          if (result?.sessionId !== sessionId) reject('CREATE_FAILED', 'Core 未返回指定的目标会话')
        } catch (error) {
          if (error instanceof RequestFailure) throw error
          reject('CREATE_FAILED', 'Core 创建或关联目标会话失败，可用同一请求 ID 重试')
        }
      }
      requireCreate(request, placement)
      const agent = ctx.agents.get(sessionId) ?? await resolveAgent(sessionId)
      const { workspace } = check(agent.session)
      if (!workspace.sessionIds.includes(sessionId)) {
        try {
          await workspace.attachSession(sessionId)
        } catch {
          reject('CREATE_FAILED', '目标会话关联工作区失败，可用同一请求 ID 重试')
        }
      }
      await enqueue(agent, messageId, source, requestDigest, payload, () => check(agent.session, true))
      check(agent.session, true)
      return response
    })
  }

  async function delivery(request, payload) {
    const { targetSessionId, messageId } = payload
    requireSend(request, targetSessionId)
    const source = messageSource(request, payload, targetSessionId)
    const state = await readStored(targetSessionId, async (handle) => {
      requireOrdinary(targetSessionId, handle.header)
      const { events } = await handle.read()
      const entry = inboxEntry(events.slice(handle.inheritedEventCount), messageId)
      // Inherited pending messages occupy real queue positions, but cannot establish ownership.
      return entryMatches(entry, source) ? receiptState(events, entry, messageId) : 'unknown'
    })
    requireSend(request, targetSessionId)
    return { ok: true, messageId, state: state ?? 'unknown', targetRuntimeStatus: ctx.agents.get(targetSessionId)?.status ?? 'offline' }
  }

  async function list(request) {
    const local = request.peerNodeId === undefined
    if (!local) authenticatedGrant(request)
    const registry = workspaceRegistry()
    const presets = (await ctx.get('agentPresets')?.list() ?? []).filter((preset) => preset.broken === undefined)
    if (local) {
      return { ok: true, workspaces: registry.list().map(({ id, title }) => ({ id, title })), presets: presets.map(({ id }) => id), sessions: [] }
    }
    const query = ctx.get('sessionQuery')
    const records = await query.listSessions()
    const allowedHeaders = (grant, workspaces) => records.map(({ header }) => header).filter((header) =>
      header.origin !== 'subagent' && !registry.archivedSessionIds.includes(header.id) && maySend(grant, header.id, workspaces),
    )
    const allowed = allowedHeaders(authenticatedGrant(request), registry.list())
    const snapshots = allowed.length > 0 ? await query.readTitleSnapshots?.(allowed.map(({ id }) => id)) ?? [] : []
    const titles = new Map(snapshots.filter((row) => row.status === 'fulfilled').map((row) => [row.sessionId, row.value?.title?.title]))
    const grant = authenticatedGrant(request)
    const workspaces = registry.list()
    const visibleWorkspaces = workspaces.filter((workspace) => grant.createWorkspaceIds?.includes(workspace.id) || grant.sendWorkspaceIds?.includes(workspace.id))
    const sessions = allowedHeaders(grant, workspaces).map(({ id }) => {
      const workspace = visibleWorkspaces.find((item) => item.sessionIds.includes(id))
      const agent = ctx.agents.get(id)
      const title = (agent && titleOf(agent)) || titles.get(id)
      return {
        id,
        title: typeof title === 'string' && title ? title : id,
        ...(workspace ? { workspaceId: workspace.id } : {}),
        state: agent?.status ?? 'offline',
      }
    })
    return {
      ok: true,
      workspaces: visibleWorkspaces.map(({ id, title }) => ({ id, title })),
      presets: presets.map(({ id }) => id).filter((id) => grant.createPresets?.includes(id)),
      sessions,
    }
  }

  const handlers = { create, send, delivery, list }
  return async function handle(request) {
    try {
      const { operation, payload, peerNodeId } = request
      if (peerNodeId !== undefined) authenticatedGrant(request)
      if (!Object.hasOwn(handlers, operation) || (peerNodeId === undefined && operation !== 'create' && operation !== 'list')) {
        reject('FORBIDDEN', '该调用方无权执行此操作')
      }
      validate(operation, payload)
      return await handlers[operation](request, payload)
    } catch (error) {
      if (error instanceof RequestFailure) return { ok: false, code: error.code, message: error.message }
      return { ok: false, code: 'TARGET_UNAVAILABLE', message: '当前无法完成会话通信请求' }
    }
  }
}
