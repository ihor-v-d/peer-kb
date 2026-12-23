import { type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createServer, createConnection, type Socket } from 'node:net'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { Failure, type Request } from './args.js'
import { addresses, Watchdog } from './watchdog.js'
import {
  callRemote,
  handleRemote,
  problem,
  unwrap,
  Wire,
  type Dispatch,
  type Transfer,
  type Reply
} from './exchange.js'

const require = createRequire(import.meta.url)
const runtimeRequire = createRequire(new URL('../native/package.json', import.meta.url))
const spawnBare = runtimeRequire('bare-runtime/spawn') as (options: object) => ChildProcessWithoutNullStreams
type OwnerLock = {
  lock(): Promise<void>
  unlock(): Promise<void>
}
const entry = fileURLToPath(new URL('../native/worker.mjs', import.meta.url))

export class Worker {
  private job: ChildProcessWithoutNullStreams
  private next?: { resolve: (p: Reply) => void; reject: (e: Error) => void }
  readonly closed: Promise<void>
  private failure?: Error
  private booted = false
  private transfer?: Transfer
  readonly ready: Promise<void>
  constructor(root: string) {
    // Bare reads and writes its Windows stdio handles asynchronously.
    this.job = spawnBare({ args: [entry, root], stdio: 'overlapped', windowsHide: true })
    this.ready = this.packet().then((r) => {
      if (!r.ready) unwrap(r)
      this.booted = true
    })
    this.job.stdin.on('error', () => {})
    let diagnostic = ''
    let cause = ''
    this.job.stderr.setEncoding('utf8').on('data', (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-1800)
      cause ||=
        String(chunk)
          .split('\n')
          .find((line) => /Uncaught|UNSUPPORTED_ENGINE|MODULE_NOT_FOUND/i.test(line))
          ?.slice(0, 480) || ''
      if (process.env.PEER_KB_DEBUG || process.env.PEEK_KB_DEBUG) process.stderr.write(chunk)
    })
    createInterface({ input: this.job.stdout }).on('line', (line) => {
      if (!line.startsWith('PEER-KB ')) return
      try {
        const packet = JSON.parse(line.slice(8))
        if ('input' in packet || packet.original) {
          void this.transferFrame(packet)
            .then(
              () => this.answer({ ok: true }),
              (e) => this.answer({ ok: false, error: problem(e) })
            )
            .catch((e) => this.stop(e))
          return
        }
        this.next?.resolve(packet)
      } catch (e) {
        this.next?.reject(e as Error)
      }
      this.next = undefined
    })
    this.closed = new Promise((resolve) => {
      this.job.on('error', (e) => {
        this.stop(e)
        resolve()
      })
      this.job.on('close', (code, signal) => {
        this.stop(
          new Failure(
            'WORKER_EXIT',
            'Native worker closed (' +
              (signal || code) +
              '). ' +
              (cause || diagnostic).replace(/(?:peer-kb|qvac):\/\/[^\s]+/gi, '[invite]').slice(-720)
          )
        )
        resolve()
      })
    })
  }
  private stop(e: Error) {
    this.failure = e
    this.next?.reject(e)
    this.next = undefined
  }
  private packet(): Promise<Reply> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.next) return Promise.reject(new Error('Concurrent native requests'))
    return new Promise((resolve, reject) => {
      this.next = { resolve, reject }
    })
  }
  private async transferFrame(packet: { input?: number; original?: { result?: unknown; data?: string } }) {
    const transfer = this.transfer
    if (packet.input !== undefined && transfer?.input)
      return transfer.input(packet.input, (bytes) => this.answer({ data: bytes.toString('base64') }))
    if (packet.original && 'result' in packet.original && transfer?.startExport)
      return transfer.startExport(packet.original.result)
    if (typeof packet.original?.data === 'string' && transfer?.writeExport)
      return transfer.writeExport(Buffer.from(packet.original.data, 'base64'))
    throw new Failure('PROTOCOL_ERROR', 'Unexpected native transfer request.')
  }
  private answer(reply: Reply | { data: string }) {
    return new Promise<void>((resolve, reject) =>
      this.job.stdin.write(JSON.stringify(reply) + '\n', (e) => (e ? reject(e) : resolve()))
    )
  }
  async request(req: Request, transfer?: Transfer) {
    await this.ready
    this.transfer = transfer
    const response = this.packet()
    this.job.stdin.write(JSON.stringify(req) + '\n')
    try {
      return unwrap(await response)
    } finally {
      this.transfer = undefined
    }
  }
  async close() {
    this.job.stdin.end('{"control":"close"}\n')
    const kill = setTimeout(() => this.job.kill('SIGKILL'), 30000)
    try {
      await this.closed
      if (this.booted && this.job.exitCode !== 0)
        throw this.failure || new Failure('WORKER_EXIT', 'Native storage did not close cleanly.')
    } finally {
      clearTimeout(kill)
    }
  }
}

// One owner keeps its lock and its clients while the native peer behind it is replaced.
class Peer {
  private worker!: Worker
  private fail!: (e: Error) => void
  readonly closed: Promise<never>
  constructor(private root: string) {
    this.closed = new Promise((_, reject) => (this.fail = reject))
    this.closed.catch(() => {})
    this.start()
  }
  private start() {
    const worker = new Worker(this.root)
    this.worker = worker
    void worker.closed.then(() => {
      if (this.worker === worker && !this.renewing)
        this.fail(new Failure('WORKER_EXIT', 'The native peer stopped. Restart serve to reconnect.'))
    })
  }
  private renewing = false
  get ready() {
    return this.worker.ready
  }
  request(req: Request, transfer?: Transfer) {
    return this.worker.request(req, transfer)
  }
  close() {
    return this.worker.close()
  }
  async renew() {
    this.renewing = true
    try {
      await this.worker.close().catch(() => {})
      for (let attempt = 1; ; attempt++) {
        this.start()
        try {
          return await this.ready
        } catch (e) {
          await this.worker.close().catch(() => {})
          if (attempt === 3) {
            this.fail(e as Error)
            throw e
          }
          await pause(2000)
        }
      }
    } finally {
      this.renewing = false
    }
  }
}
export const reconnects = new EventEmitter()
type Check = { connected: string[]; others: string[]; repaired: boolean }

type Endpoint = { address: string; token: string; protocol?: number }
const version = 4
const upgrade = () =>
  new Failure(
    'PEER_UPGRADE_REQUIRED',
    'Close the older peer-kb terminal or serve process for this profile, then reopen peer-kb.'
  )
async function endpoint(root: string) {
  let dest: Endpoint
  try {
    dest = JSON.parse(await fs.readFile(path.join(root, 'endpoint.json'), 'utf8'))
  } catch {
    return null
  }
  const socket = createConnection(dest.address)
  const connected = await new Promise<boolean>((resolve) => {
    socket.once('error', () => resolve(false))
    socket.once('connect', () => resolve(true))
  })
  if (!connected) {
    socket.destroy()
    return null
  }
  if (dest.protocol !== version) {
    socket.destroy()
    throw upgrade()
  }
  const wire = new Wire(socket)
  try {
    await wire.send({ token: dest.token })
    return wire
  } catch (e) {
    socket.destroy()
    throw e
  }
}

type Interaction = (dispatch: Dispatch, signal: AbortSignal) => Promise<void>
const owners = new Map<string, Dispatch>()
async function serve(
  root: string,
  worker: Peer,
  json: boolean,
  interact?: Interaction,
  signal?: AbortSignal
) {
  const token = randomBytes(32).toString('hex')
  const name = 'peer-kb-' + randomBytes(16).toString('hex')
  const address =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + name
      : path.join(os.tmpdir().length > 55 ? '/tmp' : os.tmpdir(), name + '.sock')
  const sockets = new Set<Socket>()
  const serving = new Set<Promise<void>>()
  let queued = Promise.resolve()
  const dispatch: Dispatch = (req, transfer) => {
    const result = queued.then(() => worker.request(req, transfer))
    queued = result.then(
      () => {},
      () => {}
    )
    return result
  }
  const dog = new Watchdog()
  let checking = false
  const guard = setInterval(async () => {
    if (checking) return
    checking = true
    try {
      const { connected, others, repaired } = (await dispatch({ command: 'check', limit: 5 })) as Check
      const silent = dog.check(Date.now(), addresses(), connected, others)
      const reason = repaired ? 'Older data could not reach everyone, so your files are sent again' : silent
      if (reason) {
        reconnects.emit('reconnect', reason)
        const renewed = queued.then(() => worker.renew())
        queued = renewed.catch(() => {})
        await renewed
      }
    } catch {
      // A worker that cannot come back ends this peer through its closed promise.
    } finally {
      checking = false
    }
  }, 10000)
  const processClient = async (socket: Socket) => {
    const wire = new Wire(socket)
    try {
      socket.setTimeout(10000, () => socket.destroy())
      if ((await wire.packet(256)).token !== token) return
      socket.setTimeout(0)
      const packet = await wire.packet()
      if (packet.lease === true) {
        await wire.send({ watching: true })
        await wire.packet(256).catch(() => {})
      } else {
        await handleRemote(wire, root, packet, dispatch)
      }
    } catch (e) {
      if (!socket.destroyed) await wire.send({ ok: false, error: problem(e) }).catch(() => {})
    } finally {
      socket.end()
    }
  }
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    const work = processClient(socket)
    serving.add(work)
    void work.finally(() => serving.delete(work))
  })
  const uiController = new AbortController()
  let ui: Promise<void> | undefined
  const info = path.join(root, 'endpoint.json')
  let stop!: () => void
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  signal?.addEventListener('abort', stop, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(address, resolve)
    })
    if (process.platform !== 'win32') await fs.chmod(address, 0o600)
    await fs.writeFile(info + '.tmp', JSON.stringify({ address, token, protocol: version }), { mode: 0o600 })
    await fs.rename(info + '.tmp', info)
    owners.set(root, dispatch)
    if (!interact && !signal)
      process.stdout.write(json ? '{"serving":true}\n' : 'Serving this profile. Press Ctrl-C to stop.\n')
    if (!signal?.aborted) {
      ui = interact?.(dispatch, uiController.signal)
      await Promise.race([
        ui ? Promise.race([ui, stopped]) : stopped,
        worker.closed
      ])
    }
  } finally {
    clearInterval(guard)
    uiController.abort()
    owners.delete(root)
    signal?.removeEventListener('abort', stop)
    process.off('SIGINT', stop).off('SIGTERM', stop)
    await fs.rm(info, { force: true })
    server.close()
    for (const socket of sockets) socket.destroy()
    await Promise.all(serving)
    await queued
    await ui?.catch(() => {})
    if (process.platform !== 'win32') await fs.rm(address, { force: true })
  }
}

async function watchOwner(wire: Wire, signal: AbortSignal) {
  const end = () => wire.socket.destroy()
  signal.addEventListener('abort', end, { once: true })
  try {
    if (signal.aborted) return
    await wire.send({ lease: true })
    if (!(await wire.packet(256)).watching) throw upgrade()
    // A read keeps EOF observable even while the attached terminal is idle.
    await wire.packet(256)
  } catch (e) {
    if ((e as Error & { code?: string }).code === 'PEER_UPGRADE_REQUIRED') throw e
  } finally {
    signal.removeEventListener('abort', end)
    wire.socket.destroy()
  }
}
async function attached(root: string, wire: Wire, interact: Interaction) {
  const controller = new AbortController()
  const signal = controller.signal
  const maintain = (async () => {
    await watchOwner(wire, signal)
    if (!signal.aborted) await execute(root, { command: 'serve', limit: 5 }, true, undefined, signal)
  })()
  const ui = interact((req) => execute(root, req, true), signal)
  try {
    await Promise.race([ui, maintain])
  } finally {
    controller.abort()
    await Promise.allSettled([ui, maintain])
  }
}

export async function execute(
  root: string,
  req: Request,
  json: boolean,
  interact?: Interaction,
  signal?: AbortSignal
): Promise<unknown> {
  const local = owners.get(root)
  if (local && req.command !== 'serve' && !interact) return local(req)
  const st = await fs.stat(root).catch(async (error) => {
    if (error.code !== 'ENOENT') throw error
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    return fs.stat(root)
  })
  if (process.platform !== 'win32') {
    if (st.mode & 0o077 || st.uid !== process.getuid?.())
      throw new Failure('PROFILE_PERMISSIONS', 'Use a private profile directory owned by you (chmod 700).')
  }
  let lock: OwnerLock
  const until = Date.now() + 45000
  for (;;) {
    if (signal?.aborted) return
    const wire = await endpoint(root)
    if (wire) {
      try {
        if (interact) return await attached(root, wire, interact)
        if (signal) {
          await watchOwner(wire, signal)
          continue
        }
        if (req.command === 'serve') throw new Failure('ALREADY_SERVING', 'This profile is already serving.')
        return await callRemote(wire, root, req)
      } finally {
        wire.socket.destroy()
      }
    }
    // A client attached to an existing peer can run with native addons disabled.
    const LockFile = require('fs-native-lock') as new (path: string) => OwnerLock
    lock = new LockFile(path.join(root, 'owner.lock'))
    try {
      await lock.lock()
      break
    } catch (e) {
      if (!(e as Error).message.startsWith('ELOCKED')) throw e
      if (!signal && Date.now() > until)
        throw new Failure('PROFILE_BUSY', 'Another command still owns this profile. Retry when it finishes.')
      await pause(120)
    }
  }
  if (signal?.aborted) {
    await lock.unlock()
    return
  }
  let worker: Peer | undefined
  try {
    worker = new Peer(root)
    await worker.ready
    if (req.command === 'serve' || interact) return await serve(root, worker, json, interact, signal)
    return await worker.request(req.command === 'add' && !req.preview ? { ...req, settleIndex: true } : req)
  } finally {
    try {
      await worker?.close()
    } finally {
      await lock.unlock()
    }
  }
}
