import { randomUUID } from 'node:crypto'
import { link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

// Profileless hosts have no plugin data directory. Keep only unfinished
// ordinary creates for the lifetime of the backing persistence service.
const transient = new WeakMap()

/** One durable claim per deterministic session ID. Records contain no message text. */
export function createReservations(ctx) {
  function directory() {
    const profile = ctx.get('profileContext')?.dir
    return typeof profile === 'string' && isAbsolute(profile) ? join(profile, 'agent-message-create-reservations') : undefined
  }

  function location(dir, id) {
    if (!/^session-dsh-agent-message-[a-f0-9]{64}$/.test(id)) throw new Error('Invalid reservation identity')
    return join(dir, `${id}.json`)
  }

  async function read(id, signal) {
    const dir = directory()
    if (dir === undefined) return transient.get(ctx.get('sessionPersistence'))?.get(id)
    let value
    try { value = JSON.parse(await readFile(location(dir, id), { encoding: 'utf8', signal })) } catch (error) {
      if (error?.code === 'ENOENT') return undefined
      throw error
    }
    if (value?.version !== 1 || !/^[a-f0-9]{64}$/.test(value.digest) || typeof value.workspacePath !== 'string'
      || (value.preset !== undefined && typeof value.preset !== 'string')) throw new Error('Invalid create reservation')
    return value
  }

  async function syncDirectory(dir) {
    const fd = await open(dir, 'r')
    try { await fd.sync() } finally { await fd.close() }
  }

  return {
    available: () => directory() !== undefined,
    read,
    forgetTransient(id) {
      transient.get(ctx.get('sessionPersistence'))?.delete(id)
    },
    async claim(id, value, signal) {
      const dir = directory()
      signal?.throwIfAborted()
      if (dir === undefined) {
        const storage = ctx.get('sessionPersistence')
        let pending = transient.get(storage)
        if (!pending) transient.set(storage, pending = new Map())
        if (!pending.has(id)) pending.set(id, value)
        return pending.get(id)
      }
      const created = await mkdir(dir, { recursive: true, mode: 0o700 })
      if (created !== undefined) await syncDirectory(join(dir, '..'))
      const temp = join(dir, `.${randomUUID()}.tmp`)
      const fd = await open(temp, 'wx', 0o600)
      try {
        try { await fd.writeFile(JSON.stringify({ version: 1, ...value })); await fd.sync() } finally { await fd.close() }
        signal?.throwIfAborted()
        try { await link(temp, location(dir, id)) } catch (error) {
          if (error?.code !== 'EEXIST') throw error
        }
        await syncDirectory(dir)
        return await read(id)
      } finally { await unlink(temp) }
    },
  }
}
