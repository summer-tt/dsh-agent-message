import { createHash } from 'node:crypto'
import { freezeMessage } from '@deepseek-ai/dsh-llm/message'
import { inboxReceipts } from './receipts.js'
import { createReservations } from './create-reservations.js'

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

function modelSelection(value) {
  const text = item => typeof item === 'string' && item.length > 0 && item.length <= 1024 && !/[\p{Cc}\p{Bidi_Control}]/u.test(item)
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['provider', 'model', 'reasoningEffort'].includes(key))
    || !text(value.provider) || !text(value.model)
    || (value.reasoningEffort !== undefined && !text(value.reasoningEffort))) {
    reject('INVALID_REQUEST', '初始模型必须包含有效的 provider、model 和可选的 reasoningEffort')
  }
  const { provider, model, reasoningEffort } = value
  return { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
}

function sameModel(left, right) {
  return left?.provider === right.provider && left?.model === right.model && left?.reasoningEffort === right.reasoningEffort
}

function validate(operation, payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    reject('INVALID_REQUEST', '请求内容必须是对象')
  }
  if (operation === 'list') return
  const { requestId, senderSessionId, senderTitle, workspaceId, targetSessionId, agentPreset, messageId } = payload
  const create = operation === 'create' || operation === 'createWithModel'
  const ids = create ? [senderSessionId, workspaceId, requestId]
    : operation === 'send' ? [senderSessionId, targetSessionId, requestId]
      : [senderSessionId, targetSessionId, messageId]
  if (!ids.every(validIdentity)) reject('INVALID_REQUEST', '请求中的 ID 无效')
  if (operation === 'send' && payload.mode !== undefined && !['auto', 'followup', 'steer'].includes(payload.mode)) {
    reject('INVALID_REQUEST', '跨 Host 投递不支持该模式')
  }
  const steer = operation === 'send' && payload.mode === 'steer'
  if (Object.hasOwn(payload, steer ? 'content' : 'steerContent') || (operation !== 'send' && Object.hasOwn(payload, 'mode'))) {
    reject('INVALID_REQUEST', '投递模式与请求字段不匹配')
  }
  const titled = Object.hasOwn(payload, 'title')
  if (titled !== Object.hasOwn(payload, 'initialContent')
    || (titled && (!create || typeof payload.title !== 'string' || Object.hasOwn(payload, 'content')))) {
    reject('INVALID_REQUEST', '指定初始标题时必须且只能使用 initialContent 传递首条任务')
  }
  const content = titled ? payload.initialContent : steer ? payload.steerContent : payload.content
  if (operation === 'delivery') return
  if (typeof senderTitle !== 'string' || senderTitle.length > 1024) {
    reject('INVALID_REQUEST', '发送方标题无效')
  }
  if (create && agentPreset !== undefined && !validIdentity(agentPreset)) {
    reject('INVALID_REQUEST', 'Agent preset ID 无效')
  }
  if (operation === 'createWithModel') modelSelection(payload.modelSelection)
  else if (Object.hasOwn(payload, 'modelSelection')) reject('INVALID_REQUEST', '显式模型需要 createWithModel 操作')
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

// Core may move waking input to next-turn after cancellation. The first
// insertion, rather than a later status or a retry, determines the receipt.
function entryMode(entry) {
  if (entry.event.data.target === 'next-step') return 'steer'
  if (entry.event.data.target === 'next-turn') return 'followup'
  reject('PERSISTENCE_FAILED', '无法确认消息的入箱队列')
}

function entryMatches(entry, source, requestDigest) {
  const stored = entry?.message.source
  return stored?.kind === sourceKind && stored.form === 'relay' && stored.protocolVersion === 1
    && stored.senderSessionId === source.senderSessionId && stored.senderHostId === source.senderHostId
    && stored.senderHostFingerprint === source.senderHostFingerprint && stored.targetSessionId === source.targetSessionId
    && typeof stored.requestDigest === 'string' && digestPattern.test(stored.requestDigest)
    && (requestDigest === undefined || stored.requestDigest === requestDigest)
}

// A user rename can win between creation and insertion, or during a partial retry.
// Verify the original log prefix, never the mutable current title on a later retry.
function verifyInitialTitle(events, entry, title) {
  if (!entry || title === undefined) return
  const data = events.findLast(event => event.seq < entry.event.seq && event.type === 'session/title')?.data
  if (!data?.title || (data.source?.kind !== 'user' && data.source?.kind !== 'agent')
    || ((data.source.kind === 'agent' || data.source.by === 'agent') && data.title !== title)) {
    reject('PERSISTENCE_FAILED', '目标会话尚未确认持久化初始标题')
  }
}

export async function resolveAgent(controller, sessionId) {
  const result = await controller?.resolveAgent?.(sessionId)
  if (result?.error?.code === 'session/not-found') reject('NOT_FOUND', '目标会话不存在或不可用')
  if (!result?.agent) reject('TARGET_UNAVAILABLE', '当前无法加载目标会话')
  return result.agent
}

export function createCrossHostHandlers({ ctx, readLogicalSession, ownEventsOf, assertTargetAvailable, titleOf, reservePairSend }) {
  const queues = new Map()
  const reservations = createReservations(ctx)
  const hasTitleCreate = () => {
    const service = ctx.get('sessionTitle')
    return reservations.available() && typeof service?.validateInitialTitle === 'function'
      && typeof service.setInitialTitle === 'function'
  }
  const hasAutoTitle = () => ctx.get('sessionTitle')?.supportsInitialTitleInput?.() === true
  const hasModelCreate = () => {
    const controller = ctx.get('sessionController')
    return reservations.available() && typeof controller?.createWithInitialModel === 'function'
      && typeof controller?.validateInitialModelSelection === 'function'
  }

  // Cancel waiting requests without unlinking an active writer or retaining a
  // chain of abandoned promises behind a slow flush.
  async function inOrder(sessionId, signal, operation) {
    signal?.throwIfAborted()
    const queue = queues.get(sessionId)
    if (queue) {
      const waiter = Promise.withResolvers()
      queue.add(waiter)
      const abort = () => {
        if (queue.delete(waiter)) waiter.reject(signal.reason)
      }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        await waiter.promise
      } finally {
        signal?.removeEventListener('abort', abort)
      }
    } else {
      queues.set(sessionId, new Set())
    }
    try {
      signal?.throwIfAborted()
      return await operation()
    } finally {
      const pending = queues.get(sessionId)
      const next = pending.values().next().value
      if (next) {
        pending.delete(next)
        next.resolve()
      } else queues.delete(sessionId)
    }
  }

  // Zen supplies both fields from its signed transport. Recheck the full identity
  // after asynchronous work in case the peer disconnected or changed keys.
  function requirePeer({ peerNodeId, peerFingerprint }) {
    const peers = ctx.get('zenRemote')?.agentSessions?.peers?.() ?? []
    if (typeof peerNodeId !== 'string' || !nodeIdPattern.test(peerNodeId) || typeof peerFingerprint !== 'string'
      || !digestPattern.test(peerFingerprint) || !peerFingerprint.startsWith(peerNodeId)
      || !peers.some(peer => peer.online === true && peer.nodeId === peerNodeId && peer.peerFingerprint === peerFingerprint)) {
      reject('FORBIDDEN', '无法确认 Zen peer 的在线身份')
    }
  }

  function workspaceRegistry() {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined) reject('TARGET_UNAVAILABLE', '当前 Host 缺少工作区服务')
    return registry
  }

  function isOrdinary(header) {
    return header.origin === undefined || header.origin === 'rewind'
  }

  function requireOrdinary(id, header) {
    if (!header || header.id !== id || !isOrdinary(header) || workspaceRegistry().archivedSessionIds.includes(id)) {
      reject('NOT_FOUND', '目标会话不存在或不可用')
    }
  }

  function requireSend(request, sessionId) {
    request.signal?.throwIfAborted()
    requirePeer(request)
    if (workspaceRegistry().archivedSessionIds.includes(sessionId)) reject('NOT_FOUND', '目标会话不存在或不可用')
  }

  function requireCreate(request, workspaceId) {
    request.signal?.throwIfAborted()
    if (request.peerNodeId !== undefined) requirePeer(request)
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

  async function readStored(id, read, signal, storage = persistence()) {
    let handle
    try {
      signal?.throwIfAborted()
      handle = await storage.open(id, 'read', { signal })
    } catch (error) {
      if (error?.name === 'SessionPersistenceNotFoundError') return undefined
      throw error
    }
    try {
      signal?.throwIfAborted()
      if (!Number.isSafeInteger(handle.inheritedEventCount) || handle.inheritedEventCount < 0) {
        reject('PERSISTENCE_FAILED', '无法确认目标会话的继承边界')
      }
      return await read(handle)
    } finally {
      await handle.close()
    }
  }

  async function flushEntry(session, entry, source, requestDigest, title) {
    try {
      const storage = persistence()
      if (!await ctx.get('sessions')?.flush(session)) {
        reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
      }
      // An unrelated flush listener can participate without this Session having a writer.
      const stored = await readStored(source.targetSessionId, async (handle) => {
        if (entry.event.seq < handle.inheritedEventCount) return undefined
        const start = title === undefined ? entry.event.seq : handle.inheritedEventCount
        const { events } = await handle.read(start, entry.event.seq - start + 1)
        const persisted = inboxEntry(events, entry.message.id)
        verifyInitialTitle(events, persisted, title)
        return persisted
      }, undefined, storage)
      if (!entryMatches(stored, source, requestDigest) || entryMode(stored) !== entryMode(entry)) {
        reject('PERSISTENCE_FAILED', '目标会话尚未确认持久化该消息')
      }
    } catch (error) {
      if (error instanceof RequestFailure) throw error
      reject('PERSISTENCE_FAILED', '目标会话尚未确认持久化该消息')
    }
  }

  function checkedEntry(events, id, source, requestDigest) {
    const entry = inboxEntry(events, id)
    if (entry && !entryMatches(entry, source, requestDigest)) {
      reject('REQUEST_CONFLICT', '该请求 ID 已用于另一条消息')
    }
    return entry
  }

  async function readStoredEntry(id, source, requestDigest, signal, title) {
    return readStored(source.targetSessionId, async (handle) => {
      requireOrdinary(source.targetSessionId, handle.header)
      const { events } = await handle.read(handle.inheritedEventCount, undefined, { signal })
      signal?.throwIfAborted()
      const entry = checkedEntry(events, id, source, requestDigest)
      verifyInitialTitle(events, entry, title)
      return entry
    }, signal)
  }

  async function enqueue(agent, messageId, source, requestDigest, payload, check, requested = 'followup', creation) {
    const targetSessionId = source.targetSessionId
    requireOrdinary(targetSessionId, agent.session.header)
    const events = await ownEventsOf(agent.session, '目标会话')
    // rc.2 reads asynchronously. Recheck peer identity and target availability
    // after the read, with no further await before the synchronous insertion.
    check(events)
    if (ctx.agents.get(targetSessionId) !== agent) reject('TARGET_UNAVAILABLE', '目标会话已卸载')
    let entry = checkedEntry(events, messageId, source, requestDigest)
    if (!entry) {
      const mode = requested === 'auto' ? (agent.status === 'running' ? 'steer' : 'followup') : requested
      assertTargetAvailable(targetSessionId, agent, mode)
      if (mode === 'steer' && typeof agent.steer !== 'function') reject('UNSUPPORTED', '目标 Agent 不支持 steer，请升级目标 Host')
      persistence()
      if (typeof ctx.get('sessions')?.flush !== 'function') reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
      const prefix = relayOpen + JSON.stringify({ senderSessionId: source.senderSessionId }) + relayClose + '\n\n'
      const message = freezeMessage({
        id: messageId,
        role: 'user',
        content: [{ type: 'text', text: prefix + payload.content }],
        source: { ...source, senderTitle: payload.senderTitle || payload.senderSessionId, requestDigest,
          ...(creation && creation.title === undefined ? { initialSessionTitleInput: { prefix } } : {}) },
      })
      let rollback
      try {
        rollback = reservePairSend(source.senderSessionId, targetSessionId)
      } catch {
        reject('RATE_LIMITED', '会话之间的发送频率超过限制')
      }
      try {
        if (creation?.title !== undefined) {
          if (!hasTitleCreate()) reject('UNSUPPORTED', '目标 Host 不支持指定初始标题')
          ctx.get('sessionTitle').setInitialTitle(agent.session, creation.title)
        }
        if (mode === 'followup') agent.followup(message)
        else if (agent.status === 'running' && typeof agent.steerIfTurn === 'function' && typeof ctx.agents.turnBoundaryOf === 'function') {
          const { openTurnStartSeq } = ctx.agents.turnBoundaryOf(agent.session)
          if (openTurnStartSeq === undefined || !agent.steerIfTurn(message, openTurnStartSeq)) {
            reject('TURN_UNAVAILABLE', '目标当前轮次已结束或正在取消，请在状态稳定后用原参数重试')
          }
        } else agent.steer(message)
      } finally {
        entry = checkedEntry(await ownEventsOf(agent.session, '目标会话'), messageId, source, requestDigest)
        if (!entry) rollback()
      }
      if (!entry) reject('TARGET_UNAVAILABLE', '目标收件箱未接纳该消息')
    }
    // Once accepted, finish the flush and read-back under the same lock even
    // if Zen has disconnected. A retry can then verify the original request.
    await flushEntry(agent.session, entry, source, requestDigest, creation?.title)
    return entry
  }

  async function send(request, payload) {
    // Old senders omitted mode and always requested an independent turn.
    const { targetSessionId, requestId, senderSessionId, mode = 'followup' } = payload
    const content = mode === 'steer' ? payload.steerContent : payload.content
    requireSend(request, targetSessionId)
    const source = messageSource(request, payload, targetSessionId)
    const messageId = `dsh-agent-message-${digest('send', request.peerFingerprint, senderSessionId, requestId, targetSessionId)}`
    const requestDigest = mode === 'followup' ? digest('send', content) : digest('send', mode, content)
    return inOrder(targetSessionId, request.signal, async () => {
      const check = () => requireSend(request, targetSessionId)
      check()
      let agent = ctx.agents.get(targetSessionId)
      if (agent === undefined) {
        // A durable read-only retry needs no Agent.
        const entry = await readStoredEntry(messageId, source, requestDigest, request.signal)
        check()
        agent = ctx.agents.get(targetSessionId)
        if (entry !== undefined && agent === undefined) {
          return { ok: true, messageId, mode: entryMode(entry), state: 'accepted', targetRuntimeStatus: 'offline' }
        }
        if (agent === undefined) {
          if (mode === 'steer') reject('TARGET_OFFLINE', '目标会话离线，无法 steer。请省略 mode 或使用 followup')
          agent = await resolveAgent(ctx.get('sessionController'), targetSessionId)
        }
      }
      check()
      const entry = await enqueue(agent, messageId, source, requestDigest, { ...payload, content }, check, mode)
      check()
      const targetTitle = titleOf(agent)
      return { ok: true, messageId, mode: entryMode(entry), state: 'accepted', targetRuntimeStatus: agent.status, ...(targetTitle ? { targetTitle } : {}) }
    })
  }

  async function create(request, payload) {
    const { senderSessionId, requestId, workspaceId, agentPreset } = payload
    const content = payload.title === undefined ? payload.content : payload.initialContent
    let title
    if (payload.title !== undefined) {
      if (!hasTitleCreate()) reject('UNSUPPORTED', '目标 Host 不支持指定初始标题')
      try { title = ctx.get('sessionTitle').validateInitialTitle(payload.title) } catch {
        reject('INVALID_REQUEST', '初始标题必须包含可见文字且不超过目标 Host 的长度限制')
      }
    }
    const roster = ctx.get('agentPresets')
    const selection = request.operation === 'createWithModel' ? modelSelection(payload.modelSelection) : undefined
    if (selection !== undefined && !hasModelCreate()) reject('UNSUPPORTED', '目标 Host 不支持指定初始模型')
    let preset = agentPreset ?? roster?.defaultId
    if (agentPreset !== undefined && roster === undefined) reject('CREATE_FAILED', '目标 Host 缺少 Agent preset 服务')
    const sessionId = `session-dsh-agent-message-${digest('create', request.peerFingerprint, senderSessionId, requestId, workspaceId)}`
    const source = messageSource(request, payload, sessionId)
    // Preserve both legacy digests byte for byte when the caller omits title.
    const requestDigest = digest(request.operation, agentPreset, content,
      ...(selection === undefined ? [] : [selection.provider, selection.model, selection.reasoningEffort]),
      ...(title === undefined ? [] : [payload.title]))
    const messageId = `dsh-agent-message-${digest('create-message', sessionId)}`
    const response = entry => ({ ok: true, sessionId, messageId,
      ...(title === undefined ? { autoTitleAvailable: !!entry.message.source.initialSessionTitleInput && hasAutoTitle() } : {}) })
    return inOrder(sessionId, request.signal, async () => {
      const reservation = await reservations.read(sessionId, request.signal)
      if (reservation !== undefined) {
        if (reservation.digest !== requestDigest) {
          reject('REQUEST_CONFLICT', '该请求 ID 已用于另一项创建请求')
        }
        preset = reservation.preset
      }
      const originalPath = requireCreate(request, workspaceId).path
      if (reservation !== undefined && reservation.workspacePath !== originalPath) {
        reject('REQUEST_CONFLICT', '目标工作区已发生变化')
      }
      function check(session, events, mustBeAttached = false) {
        const workspace = requireCreate(request, workspaceId)
        const header = session.header ?? session.session
        requireOrdinary(sessionId, header)
        if (header.cwd !== workspace.path || workspace.path !== originalPath || header.isSeeded === true) {
          reject('REQUEST_CONFLICT', '已存在的会话与创建请求不匹配')
        }
        const entry = checkedEntry(events, messageId, source, requestDigest)
        // A newly created Session is unseeded. If another writer added work
        // while we were reading the blank log, retry against the new cut.
        if (!entry && session.seq !== undefined && session.seq !== events.length) {
          reject('REQUEST_CONFLICT', '读取期间目标会话已更新，请用同一请求 ID 重试')
        }
        if (!entry) {
          const changed = events.some(event => event.type === 'turn/start'
            || (event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)
            || (event.type === 'agent-preset/selected' && event.data.agentPreset !== preset))
          if (changed || (preset !== undefined && header.agentPreset !== preset)) {
            reject('REQUEST_CONFLICT', '已存在的会话已接收其他工作，或其 Agent preset 与请求不匹配')
          }
        }
        if (selection !== undefined && !entry) {
          const recorded = events.filter(event => event.type === 'model/selection')
          if (recorded.length !== 1 || !sameModel(recorded[0].data, selection)) {
            reject('REQUEST_CONFLICT', '已存在的会话未保留这项创建请求的初始模型')
          }
        }
        if ((entry || mustBeAttached) && !workspace.sessionIds.includes(sessionId)) {
          reject('NOT_FOUND', '目标会话已离开原工作区')
        }
        return { workspace, entry }
      }
      persistence()
      if (typeof ctx.get('sessions')?.flush !== 'function') reject('PERSISTENCE_UNAVAILABLE', '当前 Host 无法确认投递已持久化')
      const existing = ctx.agents.get(sessionId)?.session ?? await readLogicalSession(sessionId, request.signal)
      if ((selection !== undefined || title !== undefined) && existing !== undefined && reservation === undefined) {
        reject('REQUEST_CONFLICT', '已存在的会话没有对应的创建请求记录')
      }
      if (existing !== undefined) {
        const events = await ownEventsOf(existing, '目标会话')
        const { entry } = check(existing, events)
        if (entry && ctx.agents.get(sessionId) === undefined) {
          const durable = await readStoredEntry(messageId, source, requestDigest, request.signal, title)
          check(existing, events)
          if (durable && ctx.agents.get(sessionId) === undefined) return response(durable)
        }
      } else {
        if (requireCreate(request, workspaceId).path !== originalPath) reject('REQUEST_CONFLICT', '目标工作区已发生变化')
        try {
          const controller = ctx.get('sessionController')
          const args = { sessionId, workspaceId, agentPreset: preset }
          if (selection === undefined && typeof controller?.create !== 'function') {
            reject('CREATE_FAILED', '当前 Host 缺少会话创建服务')
          }
          if (selection !== undefined) {
            try { await controller.validateInitialModelSelection(selection) } catch (error) {
              reject('MODEL_UNAVAILABLE', error instanceof Error ? error.message : '请求的模型或推理档位不可用')
            }
            if (requireCreate(request, workspaceId).path !== originalPath) {
              reject('REQUEST_CONFLICT', '目标工作区已发生变化')
            }
          }
          if (selection !== undefined && !reservations.available()) reject('UNSUPPORTED', '指定初始模型需要持久化创建记录')
          // Bind the payload before Core can leave an empty session on abort.
          // Existing ordinary sessions without a claim retain legacy retries.
          const claimed = reservation ?? await reservations.claim(sessionId, {
            digest: requestDigest, preset, workspacePath: originalPath,
          }, request.signal)
          if (claimed.digest !== requestDigest || claimed.preset !== preset || claimed.workspacePath !== originalPath) {
            reject('REQUEST_CONFLICT', '该请求 ID 已用于另一项创建请求')
          }
          if (requireCreate(request, workspaceId).path !== originalPath) {
            reject('REQUEST_CONFLICT', '目标工作区已发生变化')
          }
          const result = selection === undefined ? await controller?.create(args)
            : await controller.createWithInitialModel({ ...args, initialModelSelection: selection })
          if (result?.sessionId !== sessionId) reject('CREATE_FAILED', 'Core 未返回指定的目标会话')
        } catch (error) {
          if (error instanceof RequestFailure) throw error
          reject('CREATE_FAILED', 'Core 创建或关联目标会话失败，可用同一请求 ID 重试')
        }
      }
      requireCreate(request, workspaceId)
      const agent = ctx.agents.get(sessionId) ?? await resolveAgent(ctx.get('sessionController'), sessionId)
      const { workspace } = check(agent.session, await ownEventsOf(agent.session, '目标会话'))
      if (!workspace.sessionIds.includes(sessionId)) {
        try {
          await workspace.attachSession(sessionId)
        } catch {
          reject('CREATE_FAILED', '目标会话关联工作区失败，可用同一请求 ID 重试')
        }
      }
      const entry = await enqueue(agent, messageId, source, requestDigest, { senderTitle: payload.senderTitle, content },
        events => check(agent.session, events, true), 'followup', { title })
      reservations.forgetTransient(sessionId)
      check(agent.session, await ownEventsOf(agent.session, '目标会话'), true)
      return response(entry)
    })
  }

  async function delivery(request, payload) {
    const { targetSessionId, messageId } = payload
    requireSend(request, targetSessionId)
    const source = messageSource(request, payload, targetSessionId)
    const receipt = await readStored(targetSessionId, async (handle) => {
      requireOrdinary(targetSessionId, handle.header)
      const { events } = await handle.read(0, undefined, { signal: request.signal })
      request.signal?.throwIfAborted()
      const entry = inboxEntry(events.slice(handle.inheritedEventCount), messageId)
      if (!entryMatches(entry, source)) return undefined
      const state = inboxReceipts(events, handle.inheritedEventCount, message =>
        message.id === messageId && entryMatches({ message }, source, entry.message.source.requestDigest),
      ).get(messageId)
      return state && { state, mode: entryMode(entry) }
    }, request.signal)
    requireSend(request, targetSessionId)
    return { ok: true, messageId, ...(receipt ?? { state: 'unknown' }), targetRuntimeStatus: ctx.agents.get(targetSessionId)?.status ?? 'offline' }
  }

  async function list(request) {
    const local = request.peerNodeId === undefined
    const capabilities = {
      steer: true,
      createWithModel: hasModelCreate() && (local || ctx.get('zenRemote')?.agentSessions?.supportsCreateWithModel === true),
      createWithTitle: hasTitleCreate(),
      createWithAutoTitle: hasAutoTitle(),
    }
    if (request.payload.capabilitiesOnly === true) return { ok: true, capabilities }
    const registry = workspaceRegistry()
    const presets = (await ctx.get('agentPresets')?.list() ?? []).filter((preset) => preset.broken === undefined)
    request.signal?.throwIfAborted()
    if (local) {
      return { ok: true, capabilities, workspaces: registry.list().map(({ id, title }) => ({ id, title })), presets: presets.map(({ id }) => id), sessions: [] }
    }
    const query = ctx.get('sessionQuery')
    const records = await query.listSessions(request.signal)
    request.signal?.throwIfAborted()
    requirePeer(request)
    const archived = new Set(registry.archivedSessionIds)
    const ordinary = records.map(({ header }) => header).filter(header => isOrdinary(header) && !archived.has(header.id))
    const snapshots = ordinary.length > 0 ? await query.readTitleSnapshots?.(ordinary.map(({ id }) => id), request.signal) ?? [] : []
    request.signal?.throwIfAborted()
    requirePeer(request)
    const titles = new Map(snapshots.filter((row) => row.status === 'fulfilled').map((row) => [row.sessionId, row.value?.title?.title]))
    const workspaces = registry.list()
    const workspaceBySession = new Map()
    for (const workspace of workspaces) {
      for (const id of workspace.sessionIds) {
        if (!workspaceBySession.has(id)) workspaceBySession.set(id, workspace.id)
      }
    }
    const nowArchived = new Set(registry.archivedSessionIds)
    const sessions = ordinary.filter(header => !nowArchived.has(header.id)).map(({ id }) => {
      const workspaceId = workspaceBySession.get(id)
      const agent = ctx.agents.get(id)
      const title = (agent && titleOf(agent)) || titles.get(id)
      return {
        id,
        title: typeof title === 'string' && title ? title : id,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        state: agent?.status ?? 'offline',
      }
    })
    return {
      ok: true,
      capabilities,
      workspaces: workspaces.map(({ id, title }) => ({ id, title })),
      presets: presets.map(({ id }) => id),
      sessions,
    }
  }

  const handlers = { create, createWithModel: create, send, delivery, list }
  return async function handle(request) {
    try {
      request.signal?.throwIfAborted()
      const { operation, payload, peerNodeId } = request
      if (peerNodeId !== undefined) requirePeer(request)
      if (!Object.hasOwn(handlers, operation) || (peerNodeId === undefined && operation !== 'create' && operation !== 'createWithModel' && operation !== 'list')) {
        reject('FORBIDDEN', '该调用方无权执行此操作')
      }
      validate(operation, payload)
      return await handlers[operation](request, payload)
    } catch (error) {
      if (request?.signal?.aborted) return { ok: false, code: 'CANCELED', message: '请求已取消，已提交的操作仍然有效' }
      if (error instanceof RequestFailure) return { ok: false, code: error.code, message: error.message }
      return { ok: false, code: 'TARGET_UNAVAILABLE', message: '当前无法完成会话通信请求' }
    }
  }
}
