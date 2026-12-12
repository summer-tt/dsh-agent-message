/** Replay both queues in their original coordinates. Only an owned insertion
 * can establish a receipt, even if a removed parent message has the same ID. */
export function inboxReceipts(events, inherited, owns) {
  if (!Array.isArray(events) || !Number.isSafeInteger(inherited) || inherited < 0 || inherited > events.length) {
    throw new Error('无法确定目标会话的继承边界')
  }
  const queues = new Map([['next-turn', []], ['next-step', []]])
  const states = new Map()
  for (const [index, event] of events.entries()) {
    if (event.type !== 'agent/inbox/spliced') continue
    const { target, start, removedCount, inserted, outcome } = event.data
    const queue = queues.get(target)
    if (!queue) continue
    const ids = inserted.map(message => index >= inherited && owns(message) ? message.id : undefined)
    const removed = queue.splice(start, removedCount ?? 0, ...ids)
    for (const id of removed) {
      if (id !== undefined) states.set(id, outcome === 'canceled' ? 'discarded' : 'claimed')
    }
  }
  for (const queue of queues.values()) {
    for (const id of queue) if (id !== undefined) states.set(id, 'pending')
  }
  return states
}
