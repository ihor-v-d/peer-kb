import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import type { Socket } from 'node:net'
import path from 'node:path'
import { Failure, type Request } from './args.js'

export type Reply = {
  ready?: boolean
  ok?: boolean
  result?: unknown
  error?: { code: string; message: string }
}
export type Person = { name: string; devices: string[]; online: boolean; seenAt: number | null }
export type Peers = {
  network: string
  connected: string[]
  mirrors: number
  vaults: { vaultId: string; name: string; folder: string | null; files: number; mirrored: boolean; people: Person[] }[]
}
export const problem = (e: unknown) => {
  const err = e as Error & { code?: string }
  return { code: err.code || 'NATIVE_ERROR', message: err.message }
}
export function unwrap(reply: Reply) {
  if (!reply.ok)
    throw new Failure(reply.error?.code || 'NATIVE_ERROR', reply.error?.message || 'The peer stopped.')
  return reply.result
}
const lost = () =>
  new Failure('CONNECTION_LOST', 'The peer disconnected. Retry an import with the same request ID.')
const invalid = () =>
  new Failure('PROTOCOL_ERROR', 'Invalid local peer request. Reopen peer-kb after upgrading.')

// A length-prefixed JSON packet can be followed by exactly the declared number of original bytes.
export class Wire {
  private chunks: AsyncIterator<Buffer>
  private rest: Buffer = Buffer.alloc(0)
  constructor(readonly socket: Socket) {
    this.chunks = socket[Symbol.asyncIterator]()
  }
  async *bytes(size: number) {
    while (size > 0) {
      if (!this.rest.length) {
        const next = await this.chunks.next()
        if (next.done) throw lost()
        this.rest = next.value
      }
      const n = Math.min(size, this.rest.length)
      const chunk = this.rest.subarray(0, n)
      this.rest = this.rest.subarray(n)
      size -= n
      yield chunk
    }
  }
  private async take(size: number) {
    const parts: Buffer[] = []
    for await (const chunk of this.bytes(size)) parts.push(chunk)
    return Buffer.concat(parts, size)
  }
  async packet(max = 16 * 1024 * 1024) {
    const size = (await this.take(4)).readUInt32BE()
    if (!size || size > max) throw invalid()
    return JSON.parse((await this.take(size)).toString())
  }
  write(bytes: Buffer) {
    return new Promise<void>((resolve, reject) =>
      this.socket.write(bytes, (err) => (err ? reject(err) : resolve()))
    )
  }
  async send(value: unknown) {
    const bytes = Buffer.from(JSON.stringify(value))
    const header = Buffer.alloc(4)
    header.writeUInt32BE(bytes.length)
    await this.write(Buffer.concat([header, bytes]))
  }
}

type Item = { file: string; name: string; bytes: number; stamp: string }
type Plan = {
  kind: 'file' | 'folder'
  name: string
  review: string
  files: Item[]
  skipped: { name: string; reason: string }[]
}
export type Prepared = Omit<Plan, 'files'> & { files: { name: string; bytes: number; index: number }[] }
type Planner = { planImport(file: string, root: string, anyType?: boolean): Plan; stamp(stat: import('node:fs').Stats): string }
const plannerUrl = new URL('../native/import-plan.mjs', import.meta.url).href
const planner = (): Promise<Planner> => import(plannerUrl)
const maxFile = 100 * 1024 * 1024

function prepared(plan: Plan | Prepared): Prepared {
  if (
    !plan ||
    !['file', 'folder'].includes(plan.kind) ||
    typeof plan.name !== 'string' ||
    !/^[a-f0-9]{64}$/.test(plan.review) ||
    !Array.isArray(plan.files) ||
    !Array.isArray(plan.skipped)
  )
    throw invalid()
  const files = plan.files.map(({ name, bytes }, index) => {
    if (typeof name !== 'string' || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxFile)
      throw invalid()
    return { name, bytes, index }
  })
  const skipped = plan.skipped.map(({ name, reason }) => {
    if (typeof name !== 'string' || typeof reason !== 'string') throw invalid()
    return { name, reason }
  })
  return { kind: plan.kind, name: plan.name, review: plan.review, files, skipped }
}

async function sendInput(wire: Wire, item: Item) {
  if (!item) throw invalid()
  const { stamp } = await planner()
  const changed = () => new Failure('FILE_CHANGED', item.name + ' changed. Review it again.')
  if ((await fs.realpath(item.file)) !== item.file || stamp(await fs.lstat(item.file)) !== item.stamp)
    throw changed()
  const file = await fs.open(item.file, 'r')
  try {
    if (stamp(await file.stat()) !== item.stamp) throw changed()
    await wire.send({ bytes: item.bytes })
    let count = 0
    if (item.bytes)
      for await (const chunk of file.createReadStream({ autoClose: false, start: 0, end: item.bytes - 1 })) {
        await wire.write(chunk)
        count += chunk.length
      }
    if (
      count !== item.bytes ||
      stamp(await file.stat()) !== item.stamp ||
      stamp(await fs.lstat(item.file)) !== item.stamp
    )
      throw changed()
    await wire.send({ complete: true })
  } finally {
    await file.close()
  }
}

type WriteChunk = (bytes: Buffer) => Promise<void>
async function receiveInput(wire: Wire, plan: Prepared, index: number, write: WriteChunk) {
  const item = plan.files[index]
  if (!item) throw invalid()
  wire.socket.setTimeout(60000)
  try {
    await wire.send({ input: index })
    if ((await wire.packet(256)).bytes !== item.bytes) throw invalid()
    for await (const chunk of wire.bytes(item.bytes)) await write(chunk)
    if (!(await wire.packet(256)).complete) throw invalid()
  } catch (error) {
    if (wire.socket.destroyed) throw lost()
    throw error
  } finally {
    wire.socket.setTimeout(0)
  }
}

async function receiveExport(wire: Wire, output: string, result: { bytes: number }) {
  if (!Number.isSafeInteger(result.bytes) || result.bytes < 0 || result.bytes > maxFile) throw invalid()
  const tmp = path.join(path.dirname(output), '.peer-kb-' + randomUUID())
  const file = await fs.open(tmp, 'wx', 0o600)
  try {
    try {
      for await (const chunk of wire.bytes(result.bytes)) await file.writeFile(chunk)
    } finally {
      await file.close()
    }
    if (!(await wire.packet(256)).complete) throw lost()
    await fs.link(tmp, output)
    return { ...result, output }
  } finally {
    await fs.unlink(tmp)
  }
}

const adminPrefix = '.peer-kb-approval-'
const consent = new Set(['allow-add', 'folder'])
export async function callRemote(wire: Wire, root: string, request: Request) {
  const { file, output, confirmed, settleIndex, ...req } = request
  const plan = req.command === 'add' ? (await planner()).planImport(file!, root, !!req.sync) : undefined
  const authorize = !!confirmed || consent.has(req.command)
  await wire.send({
    req,
    plan: plan && prepared(plan),
    exportOriginal: !!output,
    interactive: !!confirmed,
    waitForIndex: !!settleIndex
  })
  let permit: string | undefined
  try {
    for (;;) {
      const reply = await wire.packet()
      if ('authorize' in reply) {
        if (!authorize || permit || !/^[a-f\d-]{36}$/i.test(reply.authorize)) throw invalid()
        permit = path.join(root, adminPrefix + reply.authorize)
        await fs.mkdir(permit, { mode: 0o700 })
        await wire.send({ approved: true })
      } else if ('input' in reply) {
        if (!plan || !Number.isInteger(reply.input)) throw invalid()
        await sendInput(wire, plan.files[reply.input])
      } else {
        const result = unwrap(reply)
        return output ? await receiveExport(wire, output, result as { bytes: number }) : result
      }
    }
  } finally {
    if (permit)
      await fs.rmdir(permit).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
  }
}

export type Transfer = {
  input?: (index: number, write: WriteChunk) => Promise<void>
  startExport?: (result: unknown) => Promise<void>
  writeExport?: WriteChunk
}
export type Dispatch = (
  req: Request & { prepared?: Prepared; transferOriginal?: boolean },
  transfer?: Transfer
) => Promise<unknown>
const commands = new Set([
  'add',
  'read',
  'create',
  'init',
  'vaults',
  'projects',
  'use',
  'share',
  'invite',
  'join',
  'pair',
  'members',
  'grant',
  'approve',
  'allow-add',
  'folder',
  'folders',
  'remove',
  'embed',
  'files',
  'list',
  'search',
  'status',
  'peers',
  'model status',
  'model fetch'
])
const fields = new Set([
  'command',
  'name',
  'workspace',
  'project',
  'memberId',
  'query',
  'sourceId',
  'requestId',
  'invite',
  'preview',
  'review',
  'growToBytes',
  'off',
  'device',
  'waitMs',
  'limit',
  'folder',
  'sync',
  'saveAs',
  'fileId',
  'from'
])

export async function handleRemote(wire: Wire, root: string, packet: any, dispatch: Dispatch) {
  const { req, plan, exportOriginal, interactive, waitForIndex } = packet
  if (
    !req ||
    !commands.has(req.command) ||
    Object.keys(req).some((k) => !fields.has(k)) ||
    Object.values(req).some((v) => !['boolean', 'string', 'number'].includes(typeof v)) ||
    (exportOriginal && req.command !== 'read') ||
    !!plan !== (req.command === 'add') ||
    (interactive && (req.command !== 'add' || !req.review || !req.project))
  )
    throw invalid()
  if (interactive || consent.has(req.command)) {
    // Profile write access is the authority for local consent; possession of the IPC token alone is insufficient.
    const nonce = randomUUID()
    wire.socket.setTimeout(10000)
    await wire.send({ authorize: nonce })
    if (!(await wire.packet(256)).approved) throw invalid()
    wire.socket.setTimeout(0)
    try {
      await fs.rmdir(path.join(root, adminPrefix + nonce))
    } catch {
      throw new Failure('ADD_DISABLED', 'Confirm writes from a terminal with access to this profile.')
    }
  }
  if (exportOriginal) {
    try {
      await dispatch(
        { ...req, transferOriginal: true },
        {
          startExport: (result) => {
            wire.socket.setTimeout(60000)
            return wire.send({ ok: true, result })
          },
          writeExport: (bytes) => wire.write(bytes)
        }
      )
      await wire.send({ complete: true })
    } finally {
      wire.socket.setTimeout(0)
    }
    return
  }
  const selection = plan && prepared(plan)
  const result = await dispatch(
    { ...req, prepared: selection, confirmed: !!interactive, settleIndex: !!waitForIndex },
    selection ? { input: (index, write) => receiveInput(wire, selection, index, write) } : undefined
  )
  await wire.send({ ok: true, result })
}
