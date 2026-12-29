import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { inboxReceipts } from './receipts.js'
import { createCrossHostHandlers } from './cross-host.js'
import { createUserMessage, freezeMessage } from '@deepseek-ai/dsh-llm/message'
import z from '@deepseek-ai/schemastery'
import {
  currentTurnStart,
  imagePresentationRef,
  imageSelectionTurnStart,
  listRelayImages,
  parseImageSelections,
  resolveRelayImages,
} from './relay-images.js'

export const name = 'dsh-agent-message'
export const inject = ['agents', 'tools', 'sessionQuery']

/** Host 配置由 Harness Settings 持有，`.volatile()` 字段可在运行中更新。 */
export const Config = z.object({
  showTechnicalDetails: z.boolean().default(true).volatile(),
})

export function apply(ctx, config) {
  const agents = ctx.agents
  /** messageId -> { from, to, at, mode }；发送成功即记账，供批量查询及补充本进程发送信息。 */
  const sent = new Map()
  /** 记账表 FIFO 上限：超过则淘汰最老记录，内存恒定。 */
  const SENT_MAX = 1000
  const PAIR_MESSAGE_LIMIT = 10
  const PAIR_WINDOW_MS = 60_000
  const receiptMeaning = 'claimed 仅表示目标 turn 已从 Inbox 认领消息；传输回执不表示对方已读、回复或完成。'
  const resumes = new Map()
  const operations = new Set()
  let resumeOwner
  const lifetime = new AbortController()
  /** 无向 Session 对 -> 最近成功或正在进行的投递预留；只保护当前 Harness 进程。 */
  const pairSends = new Map()
  let lastPairPruneAt = 0

  const stop = ctx.effect(() => async () => {
    lifetime.abort(new Error('会话通信插件已卸载'))
    await Promise.allSettled(operations)
  }, 'dsh-agent-message: stop session operations')

  function localResumeOwner() {
    if (!resumeOwner) {
      // Core binds Agent teardown to the calling fiber. Cordis unloads sibling
      // effects concurrently, so nest the exact child disposer behind the drain.
      ctx.effect(function* () {
        // The parent already pins agents. A second injection could unload this
        // child independently when the provider is being removed.
        resumeOwner = ctx.plugin({ name: 'agent-message-resumes', apply() {} })
        yield resumeOwner.dispose
        yield stop
      }, 'dsh-agent-message: local resume owner')
    }
    return resumeOwner.ctx.get('agents')
  }

  function showTechnicalDetails() {
    const setting = config?.showTechnicalDetails
    return (setting?.get?.() ?? setting) !== false
  }

  function rememberSent(messageId, from, to, mode) {
    sent.set(messageId, { from, to, at: Date.now(), mode })
    if (sent.size > SENT_MAX) sent.delete(sent.keys().next().value)
  }

  function reservePairSend(from, to) {
    const now = Date.now()
    if (now < lastPairPruneAt || now - lastPairPruneAt >= PAIR_WINDOW_MS) {
      for (const [key, entries] of pairSends) {
        const active = entries.filter((entry) => now - entry.at < PAIR_WINDOW_MS)
        if (active.length === 0) pairSends.delete(key)
        else pairSends.set(key, active)
      }
      lastPairPruneAt = now
    }
    const key = JSON.stringify([String(from), String(to)].sort())
    const recent = (pairSends.get(key) ?? []).filter((entry) => now - entry.at < PAIR_WINDOW_MS)
    if (recent.length >= PAIR_MESSAGE_LIMIT) {
      pairSends.set(key, recent)
      const retryAfterSeconds = Math.max(1, Math.ceil((PAIR_WINDOW_MS - (now - recent[0].at)) / 1000))
      throw new Error('同一对会话 60 秒内最多投递 10 条消息；请勿立即重试，约 ' + retryAfterSeconds + ' 秒后窗口重置')
    }
    const reservation = { at: now }
    recent.push(reservation)
    pairSends.set(key, recent)
    return () => {
      const current = pairSends.get(key)
      if (current === undefined) return
      const index = current.indexOf(reservation)
      if (index !== -1) current.splice(index, 1)
      if (current.length === 0) pairSends.delete(key)
    }
  }

  /**
   * 等待共享恢复，但调用方取消后立即停止等待。
   *
   * Session Controller 的恢复没有调用方 signal：取消只结束本次工具调用，
   * 不撤回 Controller 已经开始的恢复，也不在取消后投递任何消息。
   */
  async function untilAborted(operation, signal) {
    const aborted = Promise.withResolvers()
    const onAbort = () => { aborted.reject(signal.reason) }
    // A controller can synchronously abort and return a rejected promise.
    // Observe the operation even then, without delivering after cancellation.
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await Promise.race([aborted.promise, operation])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** 把 Session Controller 的稳定错误映射为插件对模型可读的拒绝。 */
  function targetResolutionError(id, error) {
    switch (error?.code) {
      case 'session/not-found':
        return new Error('会话不存在：' + id, { cause: error })
      case 'session/agent-busy':
        return new Error('目标是子代理，不能通过会话通信插件直接发送', { cause: error })
      case 'session/writer-held':
        return new Error('目标会话正被其他写者持有，暂时无法投递：' + id, { cause: error })
      default:
        return error instanceof Error ? error : new Error(String(error))
    }
  }

  function titleOf(agent) {
    const service = ctx.get('sessionTitle')
    if (service !== undefined) {
      try {
        const snapshot = service.get(agent.session)
        if (snapshot && typeof snapshot.title === 'string') return snapshot.title
      } catch (_) {}
    }
    return ''
  }

  async function targetTitleOf(id, target, signal) {
    const liveTitle = target === undefined ? '' : titleOf(target)
    if (liveTitle.trim()) return liveTitle
    try {
      const query = ctx.get('sessionQuery')
      const timeout = AbortSignal.timeout(500)
      const title = await query?.readTitle?.(id, signal ? AbortSignal.any([signal, timeout]) : timeout)
      return typeof title?.title === 'string' && title.title.trim() ? title.title : undefined
    } catch {
      return undefined
    }
  }

  function archivedIds() {
    const workspace = ctx.get('workspaceRegistry')
    return new Set((workspace?.archivedSessionIds ?? []).map((id) => String(id)))
  }

  function assertTargetNotArchived(id) {
    if (archivedIds().has(String(id))) throw new Error('对方会话已归档，无法发送（请先取消归档）')
  }

  function isSubagentSession(header) {
    return header?.origin === 'subagent'
  }

  function assertPeerCaller(agent) {
    if (agent !== undefined && isSubagentSession(agent.session.header)) {
      throw new Error('子代理不能使用独立会话通信工具')
    }
  }

  function sessionQuery() {
    const query = ctx.get('sessionQuery')
    if (query === undefined) throw new Error('本部署缺少 sessionQuery，无法查询逻辑会话')
    return query
  }

  // Pin live reads to the observation cursor. Its data view can grow while held.
  async function readEventRange(data, end, inherited, label, ownOnly = false) {
    if (!Number.isSafeInteger(end) || !Number.isSafeInteger(inherited) || inherited < 0 || inherited > end) {
      throw new Error('无法确定' + label + '的继承边界')
    }
    const start = ownOnly ? inherited : 0
    const events = await data.readEvents(start, end)
    if (!Array.isArray(events) || events.length !== end - start) throw new Error('无法获取' + label + '的完整日志')
    return events
  }

  async function readLogicalSession(id, signal) {
    const query = sessionQuery()
    try {
      if (typeof query.observeSession === 'function') {
        const observation = await query.observeSession(id, { projectionMode: 'none', signal })
        try {
          const events = typeof observation.data?.readEvents === 'function'
            ? await readEventRange(observation.data, observation.cursor + 1, observation.inheritedEventCount, '会话')
            : observation.events?.slice()
          signal?.throwIfAborted()
          return {
            session: observation.header,
            inheritedEventCount: observation.inheritedEventCount,
            events,
          }
        } finally {
          observation[Symbol.dispose]?.()
        }
      }
      return await query.readSession(id)
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return undefined
      throw error
    }
  }

  async function imageSourceEvents(me, signal) {
    let inspected
    try {
      inspected = await readLogicalSession(me.id, signal)
    } catch {
      signal?.throwIfAborted()
      throw new Error('无法读取当前会话的已提交用户消息')
    }
    signal?.throwIfAborted()
    // Unlike the legacy receipt fallback, image admission requires an explicit inheritance boundary.
    if (inspected?.session?.id !== me.id || !Array.isArray(inspected.events) ||
      !Number.isSafeInteger(inspected.inheritedEventCount) || inspected.inheritedEventCount < 0 ||
      inspected.inheritedEventCount > inspected.events.length) {
      throw new Error('当前 Harness 无法验证用户消息的会话归属')
    }
    return inspected.events.slice(inspected.inheritedEventCount)
  }

  /** Core owns the shared Agent. Only legacy hosts need plugin-owned handles. */
  async function resumeTarget(id, signal) {
    lifetime.signal.throwIfAborted()
    assertTargetNotArchived(id)
    const existing = agents.get(id)
    if (existing !== undefined) return existing
    const controller = ctx.get('sessionController')
    if (controller !== undefined) {
      if (typeof controller.resolveAgent !== 'function') throw new Error('当前 sessionController 缺少 resolveAgent，无法加载离线会话')
      const found = await untilAborted(controller.resolveAgent(id), signal)
      signal.throwIfAborted()
      if (found === null || typeof found !== 'object') throw new Error('Session Controller 返回了无效的恢复结果：' + id)
      if ('error' in found) throw targetResolutionError(id, found.error)
      if (typeof found.agent?.followup !== 'function') throw new Error('Session Controller 没有返回可投递的 Agent：' + id)
      if (String(found.agent.id) !== id) throw new Error('恢复结果与目标会话不一致：' + id)
      return found.agent
    }
    // Base-only Hosts can provide agents and sessionQuery without the Web controller.
    const inspected = await readLogicalSession(id, signal)
    signal.throwIfAborted()
    if (inspected === undefined) throw new Error('会话不存在：' + id)
    if (isSubagentSession(inspected.session)) throw new Error('目标是子代理，不能通过会话通信插件直接发送')
    assertTargetNotArchived(id)
    const live = agents.get(id)
    if (live !== undefined) return live
    const key = String(id)
    let pending = resumes.get(key)
    if (pending === undefined) {
      const selected = inspected.events?.findLast(event => event?.type === 'agent-preset/selected')
      const presetId = selected ? selected.data?.agentPreset : inspected.session.agentPreset
      const presets = ctx.get('agentPresets')
      if ((selected || presetId !== undefined) && (typeof presetId !== 'string' || !presetId.trim() || !presets)) {
        throw new Error('无法按目标会话记录的 preset 恢复')
      }
      const selection = ctx.get('agentDefaultModel')?.currentSelection()
      pending = localResumeOwner().resume({
        resumeSessionId: id,
        agentOptions: { provider: selection?.provider ?? '', model: selection?.model ?? '' },
        ...(presets && { setup: async (agentCtx) => { await presets.mount(agentCtx, presetId) } }),
      }).finally(() => resumes.delete(key))
      resumes.set(key, pending)
    }

    let target
    try {
      target = (await untilAborted(pending, signal)).agent
    } catch (error) {
      signal.throwIfAborted()
      target = agents.get(id)
      if (target === undefined) throw error
    }
    return target
  }

  function assertTargetAvailable(id, target, mode) {
    assertTargetNotArchived(id)
    if (isSubagentSession(target.session.header)) {
      throw new Error('目标是子代理，不能通过会话通信插件直接发送')
    }
    if (mode === 'inject' && target.status !== 'running') {
      throw new Error(mode + ' 仅用于 running 会话；目标当前状态：' + target.status)
    }
  }

  async function validateTargetImages(target, refs, signal) {
    const llm = ctx.get('llm')
    if (typeof llm?.assertImageBatch !== 'function') {
      throw new Error('当前 Host 缺少原生图片批次预检，请升级 Harness 后重试；纯文字仍可发送')
    }
    const selection = target.model?.current?.()
    if (!selection?.provider || !selection.model) {
      throw new Error('目标会话没有可确认的模型，请先为目标选择模型')
    }
    const { provider, model } = selection
    try {
      await llm.assertImageBatch(provider, model, refs, signal)
    } catch (error) {
      signal?.throwIfAborted()
      if (error?.code === 'IMAGE_BATCH_UNSUPPORTED') throw new Error('目标模型不支持图片输入')
      if (error?.code === 'IMAGE_BATCH_LIMIT_EXCEEDED') {
        throw new Error('图片批次超出目标模型的请求限制：' + error.message)
      }
      throw new Error('无法确认目标模型能接收这批图片')
    }
    return { provider, model }
  }

  function inheritedCount(source, events, label) {
    const header = source.header ?? source.session
    let count = source.inheritedEventCount
    if (count === undefined && typeof source.ownEvents === 'function' && Array.isArray(events)) {
      count = events.length - source.ownEvents().length
    }
    if (count === undefined && header && typeof header === 'object' && header.isSeeded !== true) {
      count = header.seedLength === undefined ? 0 : header.seedLength
    }
    if (!Array.isArray(events) || !Number.isSafeInteger(count) || count < 0 || count > events.length) {
      throw new Error('无法确定' + label + '的继承边界（宿主会话接口不受支持或格式异常）')
    }
    return count
  }

  async function ownEventsOf(source, label) {
    if (typeof source.readEvents === 'function') {
      return readEventRange(source, source.seq, source.inheritedEventCount, label, true)
    }
    if (typeof source.ownEvents === 'function') return source.ownEvents()
    const events = source.events
    const start = inheritedCount(source, events, label)
    return events.slice(start)
  }

  async function deliverySnapshotOf(to, from, signal) {
    const source = agents.get(to)?.session ?? await readLogicalSession(to, signal)
    if (source === undefined) return new Map()
    // A child can splice a parent queue by index. Replay the entire prefix to
    // preserve coordinates, but only grant receipts for owned insertions.
    let events = typeof source.readEvents === 'function'
      ? await readEventRange(source, source.seq, source.inheritedEventCount, '目标会话')
      : source.snapshotEvents?.() ?? source.events
    signal?.throwIfAborted()
    if (events === undefined && (source.inheritedEventCount === 0 ||
      (source.inheritedEventCount === undefined && source.header?.isSeeded === false))) {
      events = source.ownEvents?.()
    }
    const inherited = inheritedCount(source, events, '目标会话')
    return inboxReceipts(events, inherited, message => {
      const relay = message?.source
      if (relay?.form !== 'relay' || relay.senderSessionId !== from || relay.senderHostId !== undefined ||
        relay.senderHostFingerprint !== undefined) return false
      if (relay.kind === name) return relay.targetSessionId === to
      // Early local relays identified the target only by their own Inbox log.
      return relay.kind === 'plugin' && relay.plugin === name && relay.targetSessionId === undefined
    })
  }

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'list_peer_agents',
    description:
      '需要选择独立会话且缺少目标 ID 时调用。' +
      '用标题和创建目录定位目标，从 self: false 的记录中取完整 id。' +
      'offline 表示本进程尚未加载该会话。',
    parameters: {},
    output: {
      schema: { type: 'json' },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(_args, exec) {
      const me = exec.agent
      assertPeerCaller(me)
      const archived = archivedIds()
      const query = sessionQuery()
      const live = new Map()
      for (const agent of agents.list()) live.set(String(agent.id), agent)

      const rows = []
      const records = await query.listSessions()
      for (const record of records) {
        const header = record.header
        const id = String(header.id)
        if (archived.has(id)) continue
        if (isSubagentSession(header)) continue
        const agent = live.get(id)
        const status = agent !== undefined ? agent.status : 'offline'
        rows.push({ id, title: '', cwd: header.cwd ?? '', status, kind: 'peer', self: me !== undefined && String(me.id) === id })
      }

      const snapshots = await query.readTitleSnapshots(rows.map((r) => r.id))
      const titleMap = new Map()
      for (const t of snapshots) {
        if (t.status === 'fulfilled' && t.value !== undefined && t.value.title !== undefined && typeof t.value.title.title === 'string') {
          titleMap.set(String(t.sessionId), t.value.title.title)
        }
      }
      for (const row of rows) row.title = titleMap.get(row.id) ?? ''

      const rank = (row) => (row.status === 'running' ? 0 : row.status === 'idle' ? 1 : 2)
      rows.sort((a, b) => {
        const ra = rank(a)
        const rb = rank(b)
        if (ra !== rb) return ra - rb
        const ta = a.title || '~'
        const tb = b.title || '~'
        return ta < tb ? -1 : ta > tb ? 1 : 0
      })
      for (const row of rows) if (row.title === '') row.title = '(无标题 · ' + String(row.id).replace(/^session-/, '').slice(0, 8) + ')'
      return rows
    },
  }))

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'list_agent_message_images',
    description:
      '查找当前会话自有的已提交用户图片，供 send_agent_message 精确选图。' +
      '默认列出本轮图片及编号，scope: history 可查更早消息。没有发送动作。',
    parameters: {
      scope: { type: 'string', enum: ['current-turn', 'history'], description: '默认 current-turn（正在执行的轮次）。' },
      beforeSeq: { type: 'integer', description: '下一页使用上一页返回的 nextBeforeSeq。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const me = exec.agent
      if (me === undefined) throw new Error('no calling agent')
      assertPeerCaller(me)
      const scope = args.scope ?? 'current-turn'
      if (scope !== 'current-turn' && scope !== 'history') throw new Error('无效的图片列表范围')
      if (args.beforeSeq !== undefined && (!Number.isSafeInteger(args.beforeSeq) || args.beforeSeq < 0)) {
        throw new Error('beforeSeq 必须是上一页返回的非负事件序号')
      }
      const turnStart = scope === 'current-turn' ? currentTurnStart(agents, me.session) : null
      const events = await imageSourceEvents(me, exec.signal)
      return listRelayImages(events, { scope, turnStart, beforeSeq: args.beforeSeq })
    },
  }))

  const dispatch = createCrossHostHandlers({
    ctx, readLogicalSession, ownEventsOf, assertTargetAvailable, titleOf, reservePairSend,
  })
  // The local tools and the optional Zen registration have separate lifetimes.
  // Unregistering stops new RPCs, but an accepted write still needs its services
  // until the flush and durable read-back have both settled.
  function scopedHandler(scope, remote) {
    const active = new Set()
    const controller = new AbortController()
    const scopeSignal = AbortSignal.any([lifetime.signal, controller.signal])
    scope.effect(() => async () => {
      controller.abort()
      await Promise.allSettled(active)
    }, 'dsh-agent-message: drain session operations')
    return async request => {
      // An incomplete Zen envelope must never enter the local create/list path.
      if (remote && request.peerNodeId === undefined) return { ok: false, code: 'FORBIDDEN', message: '缺少 Zen peer 身份' }
      const signal = request.signal ? AbortSignal.any([request.signal, scopeSignal]) : scopeSignal
      if (signal.aborted) return { ok: false, code: 'CANCELED', message: '请求已取消' }
      const result = Promise.resolve().then(() => dispatch({ ...request, signal }))
      operations.add(result)
      active.add(result)
      try {
        return await result
      } finally {
        active.delete(result)
        operations.delete(result)
      }
    }
  }
  const handleLocal = scopedHandler(ctx, false)
  ctx.inject?.(['zenRemote'], (scope) => {
    const service = scope.get('zenRemote')?.agentSessions
    if (service !== undefined) {
      const handlePeer = scopedHandler(scope, true)
      scope.effect(() => service.register(handlePeer), 'dsh-agent-message: authenticated peer session RPC')
    }
  })

  function caller(exec) {
    const me = exec?.agent
    if (me === undefined) throw new Error('no calling agent')
    assertPeerCaller(me)
    return me
  }

  function peerService() {
    const service = ctx.get('zenRemote')?.agentSessions
    if (service === undefined) throw new Error('当前 Host 没有启用 Zen Remote 会话投递服务')
    return service
  }

  function localNodeId() {
    const identity = ctx.get('zenRemote')?.agentSessions?.identity?.()
    return typeof identity?.nodeId === 'string' ? identity.nodeId : undefined
  }

  function normalizePeerNodeId(peerNodeId) {
    return peerNodeId !== undefined && peerNodeId === localNodeId() ? undefined : peerNodeId
  }

  function normalizeTargetAddress(to) {
    if (!to.startsWith('zr~')) return to
    const { peerNodeId, targetSessionId } = remoteAddress(to)
    return peerNodeId === localNodeId() ? targetSessionId : to
  }

  function codedError(message, code, cause) {
    const error = new Error(message, { cause })
    error.code = code
    return error
  }

  async function sessionOperation(peerNodeId, operation, payload, signal) {
    signal?.throwIfAborted()
    let result
    let targetHostFingerprint
    peerNodeId = normalizePeerNodeId(peerNodeId)
    try {
      if (peerNodeId === undefined) {
        result = await handleLocal({ operation, payload, signal })
      } else {
        const service = peerService()
        if (operation === 'send') {
          // Read the authenticated mux identity before invoke synchronously selects its stream.
          const fingerprint = service.peers?.().find(peer => peer.nodeId === peerNodeId && peer.online)?.peerFingerprint
          if (typeof fingerprint === 'string' && /^[a-f0-9]{64}$/u.test(fingerprint) && fingerprint.startsWith(peerNodeId)) {
            targetHostFingerprint = fingerprint
          }
        }
        result = await service.invoke(peerNodeId, operation, payload, signal)
      }
    } catch (error) {
      if (operation === 'list' && payload.capabilitiesOnly === true) {
        const code = error?.code ?? 'unavailable'
        throw codedError(`未能确认对端能力（${code}），未发送消息。请检查 Zen 连接和对端插件`, code, error)
      }
      if (error?.code === 'peer-offline') {
        const retry = payload.requestId === undefined ? '' : `。如需重试，沿用 requestId: ${payload.requestId}`
        throw codedError(`对端离线，未发送请求（peer-offline）${retry}`, 'peer-offline', error)
      }
      if (payload.requestId === undefined) throw error
      const cause = error?.code ?? 'outcome-unknown'
      throw codedError(`操作结果待确认（${cause}）。重试时请保留 requestId: ${payload.requestId}`, cause, error)
    }
    if (result?.ok !== true) {
      const retry = payload.requestId === undefined ? '' : `。如需重试，沿用 requestId: ${payload.requestId}`
      if (operation === 'send' && payload.mode === 'steer' && result?.code === 'TARGET_OFFLINE') {
        throw codedError(`TARGET_OFFLINE：对端不支持离线 steer，请升级目标 Host 的 Agent Message 插件或等待会话加载${retry}`, result.code)
      }
      throw new Error(`${result?.code ?? 'invalid-reply'}：${result?.message ?? '对端没有返回有效回执'}${retry}`)
    }
    if (peerNodeId !== undefined && operation === 'send') {
      const { ok, messageId, state, targetRuntimeStatus, targetTitle } = result
      // Older peers only support followup and do not report a mode. A steer
      // ACK must identify the actual queue, even if Core was canceling a turn.
      const mode = result.mode === undefined && payload.mode !== 'steer' ? 'followup' : result.mode
      if (typeof messageId !== 'string' || !messageId || state !== 'accepted' || !['steer', 'followup'].includes(mode)
        || (payload.mode === 'followup' && mode !== 'followup')) {
        throw new Error(`对端回执无效，结果待确认。重试时请保留 requestId: ${payload.requestId}`)
      }
      return { ok, messageId, mode, state, targetRuntimeStatus, ...(typeof targetTitle === 'string' ? { targetTitle } : {}),
        ...(targetHostFingerprint === undefined ? {} : { targetHostFingerprint }) }
    }
    return result
  }

  function remoteAddress(to) {
    const match = /^zr~([a-f0-9]{8})~([^\s~]{1,256})$/u.exec(to)
    if (match === null) throw new Error('远端会话必须使用完整的 Zen peer 会话地址')
    return { peerNodeId: match[1], targetSessionId: match[2] }
  }

  const jsonOutput = { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] }
  const optionalPeer = { type: 'string', description: 'Zen peer 节点 ID。省略时使用当前 DSH Host。' }
  const requestKey = { type: 'string', description: '稳定请求 ID。首次省略时生成；结果待确认时重试必须沿用原 ID 和原参数。' }
  const validNodeId = (id) => id === undefined || /^[a-f0-9]{8}$/.test(id)

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'list_session_hosts',
    description: '列出当前 DSH Host 和经过 Zen 认证的对端。用 list_session_targets 查询工作区和会话。',
    parameters: {},
    output: jsonOutput,
    execute(_args, exec) {
      caller(exec)
      const service = ctx.get('zenRemote')?.agentSessions
      return { local: service?.identity() ?? {}, peers: (service?.peers() ?? []).map(({ nodeId, displayName, online }) => ({ nodeId, displayName, online })) }
    },
  }))

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'list_session_targets',
    description: '列出目标 Host 的工作区、可用 preset、远端普通未归档会话及能力（steer、createWithModel、createWithTitle、createWithAutoTitle）。当前 Host 的已有会话请用 list_peer_agents。',
    parameters: { peerNodeId: optionalPeer },
    output: jsonOutput,
    async execute({ peerNodeId }, exec) {
      caller(exec)
      if (!validNodeId(peerNodeId)) throw new Error('无效的 Zen peer 节点 ID')
      const targetPeerNodeId = normalizePeerNodeId(peerNodeId)
      const result = await sessionOperation(targetPeerNodeId, 'list', {}, exec.signal)
      return targetPeerNodeId === undefined ? result : { ...result, sessions: result.sessions.map((row) => ({ ...row, address: `zr~${targetPeerNodeId}~${row.id}` })) }
    },
  }))

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'create_session',
    description: '在当前或指定 Zen peer Host 的工作区创建独立会话，并投递首条文本任务。只用于获得授权的协作。返回会话地址和入箱回执，请保留 requestId。',
    parameters: {
      peerNodeId: optionalPeer,
      workspaceId: { type: 'string', required: true, description: '目标 Host 的原生工作区 ID。' },
      agentPreset: { type: 'string', description: '目标 Host 的 Agent preset。省略时使用目标 Host 的默认 preset。' },
      title: { type: 'string', description: '新会话的固定标题。指定时跳过标题 LLM，省略时由支持自动命名的目标 Host 根据首条任务生成标题。可与 modelSelection 同用。' },
      modelSelection: { type: 'object', description: '由目标 Host 校验可用性的初始模型。', additionalProperties: false, properties: {
        provider: { type: 'string', required: true, description: '目标 Host 的 provider ID。' },
        model: { type: 'string', required: true, description: '目标 provider 的原生模型 ID。' },
        reasoningEffort: { type: 'string', description: '目标模型的推理档位。省略时使用 adapter 默认档位。' },
      } },
      content: { type: 'string', required: true, description: '首条任务和必要上下文。如需回信，请明确指示对方。' },
      requestId: requestKey,
    },
    output: jsonOutput,
    async execute({ peerNodeId, workspaceId, agentPreset, modelSelection, title, content, requestId = randomUUID() }, exec) {
      const me = caller(exec)
      if (!validNodeId(peerNodeId)) throw new Error('无效的 Zen peer 节点 ID')
      const targetPeerNodeId = normalizePeerNodeId(peerNodeId)
      if ((modelSelection !== undefined || title !== undefined) && targetPeerNodeId !== undefined) {
        if (modelSelection !== undefined && peerService().supportsCreateWithModel !== true) throw new Error('UNSUPPORTED：当前 Host 的 Zen Remote 不支持指定初始模型')
        let target = await sessionOperation(targetPeerNodeId, 'list', { capabilitiesOnly: true }, exec.signal)
        if (title !== undefined && target.capabilities?.createWithTitle !== true) throw new Error('UNSUPPORTED：目标 Host 不支持指定初始标题')
        // Older receivers only advertised steer in the lightweight response.
        if (modelSelection !== undefined && target.capabilities?.createWithModel === undefined) {
          target = await sessionOperation(targetPeerNodeId, 'list', {}, exec.signal)
        }
        if (modelSelection !== undefined && target.capabilities?.createWithModel !== true) throw new Error('UNSUPPORTED：目标 Host 不支持指定初始模型')
      }
      const result = await sessionOperation(targetPeerNodeId, modelSelection === undefined ? 'create' : 'createWithModel', {
        requestId, workspaceId, ...(agentPreset === undefined ? {} : { agentPreset }),
        // Old receivers require content. A downgrade after discovery must fail before creation.
        ...(title === undefined ? { content } : { title, initialContent: content }),
        ...(modelSelection === undefined ? {} : { modelSelection }),
        senderSessionId: String(me.id), senderTitle: titleOf(me) || String(me.id),
      }, exec.signal)
      return { ...result, ...(title === undefined ? { autoTitleAvailable: result.autoTitleAvailable === true } : {}),
        address: targetPeerNodeId === undefined ? result.sessionId : `zr~${targetPeerNodeId}~${result.sessionId}`, requestId }
    },
  }))

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'send_agent_message',
    description:
      '向独立会话投递消息。使用原生 Session ID 向本 Host 投递，使用完整的 zr~ peer 会话地址向远端投递文本。用户明确要求发送，或已授权的协作需要时调用。' +
      '只选择用户授权发给该目标的图片，按用户要求的顺序填写 images。可先调用 list_agent_message_images 查找可用图片。' +
      '可直接使用会话引用中的 Session ID。分析引用会话时使用已提供的快照。缺少必要的历史信息时，提示用户附带上下文重新引用，不得仅为获取历史而发送消息。' +
      '收到 relay 并被明确要求回传业务结果时，在已有授权范围内用 senderSessionId 回复。' +
      '成功返回 messageId，表示目标收件箱已接纳。',
    parameters: {
      to: {
        type: 'string',
        required: true,
        description:
          '目标会话的完整 Session ID。可使用用户给出的 ID、原生会话引用中的 ID，或 list_peer_agents 返回的 id。' +
          '回复 relay 时填写 senderSessionId。',
      },
      content: { type: 'string', description: '发给目标会话的业务正文和必要上下文。已授权的协作可自行撰写。只发图片时可省略。' },
      requestId: { ...requestKey, description: requestKey.description + ' 当前仅远端投递使用。' },
      images: {
        type: 'array',
        description: '按投递顺序选择至多 20 张用户授权的图片。用本轮索引或 list_agent_message_images 返回的精确消息与图片序号。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            messageId: { type: 'string', required: true, description: '来源用户消息的完整 ID，或 current-turn（本轮所有用户图片）。' },
            imageIndex: { type: 'integer', required: true, description: '从 1 开始的图片序号；current-turn 使用 currentTurnIndex。' },
          },
        },
      },
      mode: {
        type: 'string',
        enum: ['followup', 'inject', 'steer'],
        description:
          '省略时由接收端选择，running 会话用 steer，其余用 followup。缺少 steer 能力的旧版远端仅支持 followup。' +
          'Host 在线时，本地和跨 Host 的 steer 会按需加载 offline 普通会话，唤醒 idle 会话或在最近可处理的步骤边界介入。旧版对端可能拒绝离线 steer。' +
          'followup 排入独立的一轮，可自动恢复本地和远端的离线会话。' +
          'inject 仅用于本 Host 的 running 会话，补充下一步的上下文。',
      },
    },
    output: {
      schema: { type: 'json' },
      render(_args, value) {
        const mode = value.targetHostId ? `\nmode: ${value.mode}` : ''
        return [{ type: 'text', text: '目标收件箱已接纳。\nmessageId: ' + value.messageId + mode }]
      },
      presentationMeta(_args, value) {
        return { ...value, tool: 'send_agent_message', showTechnicalDetails: showTechnicalDetails() }
      },
    },
    presentResult(_args, result) {
      const meta = result.meta
      if (result.isError || meta === null || typeof meta !== 'object' || Array.isArray(meta)) return
      const messageId = typeof meta.messageId === 'string' ? meta.messageId : ''
      const detailed = showTechnicalDetails()
      const summary = detailed && typeof meta.text === 'string' ? meta.text : '目标会话已接受投递。'
      const text = summary
        + (messageId ? '\nmessageId: ' + messageId : '')
      const details = detailed
        ? '\n' + JSON.stringify({ to: meta.to, mode: meta.mode, state: meta.state, targetRuntimeStatus: meta.targetRuntimeStatus })
        : ''
      return {
        card: 'generic',
        title: '消息已投递',
        content: [{ type: 'text', text: text + details }],
      }
    },
    async execute(args, exec) {
      const me = exec.agent
      if (me === undefined) throw new Error('no calling agent')
      assertPeerCaller(me)
      const to = normalizeTargetAddress(args.to)
      if (to === '' || String(to) === String(me.id)) throw new Error('不能给自己发消息')
      const body = args.content ?? ''
      const choices = parseImageSelections(args.images)
      if (choices.length > 0 && to.startsWith('zr~')) {
        throw new Error('图片只能投递到同一 DSH Host 的独立会话，请使用该 Host 上的原生 Session ID')
      }
      if (body.trim() === '' && choices.length === 0) {
        throw new Error('消息正文不能为空或全为空白，除非同时发送图片')
      }
      if (body.includes('<dsh-agent-message>') || body.includes('</dsh-agent-message>')) {
        throw new Error('消息正文不能包含保留协议标签 dsh-agent-message')
      }

      exec.signal?.throwIfAborted()
      if (to.startsWith('zr~')) {
        if (args.mode !== undefined && !['followup', 'steer'].includes(args.mode)) throw new Error('跨 Host 仅支持 steer 和 followup，inject 仅用于本 Host')
        const { peerNodeId, targetSessionId } = remoteAddress(to)
        const requestId = args.requestId ?? randomUUID()
        const mode = args.mode ?? 'auto'
        if (mode === 'steer') {
          const probe = await sessionOperation(peerNodeId, 'list', { capabilitiesOnly: true }, exec.signal)
          if (probe.capabilities?.steer !== true) throw new Error('UNSUPPORTED：对端不支持 steer，请升级目标 Host 的 Agent Message 插件')
        }
        const receipt = await sessionOperation(peerNodeId, 'send', {
          requestId, targetSessionId, mode,
          // No top-level content: an old handler installed between the probe
          // and send must reject steering instead of enqueueing a followup.
          ...(mode === 'steer' ? { steerContent: body } : { content: body }),
          senderSessionId: String(me.id), senderTitle: titleOf(me) || String(me.id),
        }, exec.signal)
        rememberSent(receipt.messageId, String(me.id), to, receipt.mode)
        return { ...receipt, to, requestId, targetHostId: peerNodeId }
      }
      if (args.requestId !== undefined) throw new Error('requestId 仅用于跨 Host 投递，请移除此参数后发送本地消息')
      const turnStart = imageSelectionTurnStart(agents, me.session, choices)
      assertTargetNotArchived(to)
      const targetTitle = await targetTitleOf(to, agents.get(to), exec.signal)
      exec.signal?.throwIfAborted()
      assertTargetNotArchived(to)
      const target = agents.get(to)
      const mode = args.mode ?? (target?.status === 'running' ? 'steer' : 'followup')
      if (target !== undefined) assertTargetAvailable(to, target, mode)

      if (target === undefined && mode !== 'followup' && mode !== 'steer') {
        throw new Error('目标离线（进程里未加载）：无法使用 ' + mode)
      }

      exec.signal?.throwIfAborted()
      const refs = choices.length === 0 ? [] : await resolveRelayImages(
        ctx.get('attachments'), await imageSourceEvents(me, exec.signal), turnStart, choices, exec.signal,
      )
      exec.signal?.throwIfAborted()
      const myTitle = titleOf(me) || String(me.id)
      const source = {
        kind: name,
        form: 'relay',
        protocolVersion: 1,
        senderSessionId: String(me.id),
        targetSessionId: String(to),
        senderTitle: myTitle,
      }
      const relayHeader = JSON.stringify({ senderSessionId: source.senderSessionId })
      const message = freezeMessage(createUserMessage({
        content: [
          { type: 'text', text: '<dsh-agent-message>' + relayHeader + '</dsh-agent-message>\n\n' + body },
          ...refs.map((attachment) => ({ type: 'image', attachment })),
        ],
        source,
      }))

      const rollbackPairSend = reservePairSend(me.id, to)
      let deliveryTarget
      try {
        const signal = exec.signal ? AbortSignal.any([exec.signal, lifetime.signal]) : lifetime.signal
        signal.throwIfAborted()
        deliveryTarget = target ?? await resumeTarget(to, signal)
        signal.throwIfAborted()
        assertTargetAvailable(to, deliveryTarget, mode)
        const checked = refs.length === 0 ? undefined : await validateTargetImages(deliveryTarget, refs, signal)
        signal.throwIfAborted()
        if (agents.get(to) !== deliveryTarget) throw new Error('目标会话已卸载，请重新确认目标后再发送')
        if (checked !== undefined) {
          const current = deliveryTarget.model.current()
          if (current?.provider !== checked.provider || current.model !== checked.model) {
            throw new Error('目标模型在图片预检期间发生变化，请重试')
          }
        }
        assertTargetAvailable(to, deliveryTarget, mode)
        if (mode === 'followup') deliveryTarget.followup(message)
        else if (mode === 'inject') deliveryTarget.inject(message)
        else deliveryTarget.steer(message)
      } catch (error) {
        rollbackPairSend()
        throw error
      }

      rememberSent(message.id, source.senderSessionId, source.targetSessionId, mode)
      return {
        ...(targetTitle === undefined ? {} : { targetTitle }),
        ...(refs.length === 0 ? {} : { imageRefs: refs.map(imagePresentationRef) }),
        ok: true,
        to: String(to),
        mode,
        messageId: message.id,
        state: 'accepted',
        targetRuntimeStatus: deliveryTarget.status,
        text: '会话 ' + String(to) + ' 已接受投递（' + mode + '）。这不表示对方已读、回复或完成。',
      }
    },
  }))

  ctx.tools.register(defineTool({
    host: 'independent',
    name: 'check_delivery',
    description:
      '按需查询本会话发给目标的消息。指定 messageId 查单条，可跨重启。省略时查本进程保留的发送记录。' +
      'pending 等待认领，claimed 已被目标轮次认领，discarded 已丢弃，unknown 无可核验回执。' +
      'targetRuntimeStatus 仅表示目标运行状态。',
    parameters: {
      to: { type: 'string', required: true, description: '原始发送时使用的目标 Session ID。' },
      messageId: { type: 'string', description: '可选：只查这一条消息（来自 send_agent_message 的返回值）。' },
    },
    output: {
      schema: { type: 'json' },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
      },
    },
    async execute(args, exec) {
      const me = exec?.agent
      if (me === undefined) throw new Error('no calling agent')
      assertPeerCaller(me)

      const from = String(me.id)
      const to = normalizeTargetAddress(args.to)
      const { messageId } = args
      if (to.startsWith('zr~')) {
        if (messageId === undefined) throw new Error('跨 Host 回执查询需要提供 messageId')
        const { peerNodeId, targetSessionId } = remoteAddress(to)
        const receipt = await sessionOperation(peerNodeId, 'delivery', { senderSessionId: from, targetSessionId, messageId }, exec.signal)
        return { to, receiptMeaning, entries: [receipt] }
      }
      const targetRuntimeStatus = agents.get(to)?.status ?? 'offline'
      const ownsEntry = (entry) => entry.from === from && entry.to === to
      const tracked = messageId === undefined ? undefined : sent.get(messageId)
      if (tracked !== undefined && !ownsEntry(tracked)) {
        return { to, receiptMeaning, entries: [{ messageId, state: 'unknown', targetRuntimeStatus }] }
      }

      const wanted = messageId === undefined
        ? [...sent.entries()].filter(([, entry]) => ownsEntry(entry))
        : [[messageId, tracked]]
      if (wanted.length === 0) return { to, receiptMeaning, entries: [] }

      const snapshot = await deliverySnapshotOf(to, from, exec.signal)
      const entries = wanted.map(([id, entry]) => ({
        messageId: id,
        ...(entry !== undefined ? { sentAt: entry.at, mode: entry.mode } : {}),
        state: snapshot.get(id) ?? 'unknown',
        targetRuntimeStatus,
      }))
      return { to, receiptMeaning, entries }
    },
  }))
}
