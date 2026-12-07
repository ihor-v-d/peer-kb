import { type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { randomBytes } from 'node:crypto'
import { createServer, createConnection, type Socket } from 'node:net'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { Failure, type Request } from './args.js'

const require = createRequire(import.meta.url)
const runtimeRequire = createRequire(new URL('../native/package.json', import.meta.url))
const spawnBare = runtimeRequire('bare-runtime/spawn') as (options: object) => ChildProcessWithoutNullStreams
const LockFile = require('fs-native-lock') as new (path: string) => {
  lock(): Promise<void>
  unlock(): Promise<void>
}
const entry = fileURLToPath(new URL('../native/worker.mjs', import.meta.url))
const importCommand = 'add with capacity'
type Reply = { ready?: boolean; ok?: boolean; result?: unknown; error?: { code: string; message: string } }
export function unwrap(reply: Reply) {
  if (!reply.ok)
    throw new Failure(
      reply.error?.code || 'NATIVE_ERROR',
      reply.error?.message || 'The native worker stopped.'
    )
  return reply.result
}
export class Worker {
  private job: ChildProcessWithoutNullStreams
  private next?: { resolve: (p: Reply) => void; reject: (e: Error) => void }
  readonly closed: Promise<void>
  private failure?: Error
  private booted = false
  readonly ready: Promise<void>
  constructor(root: string) {
    this.job = spawnBare({ args: [entry, root], stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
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
      const pending = this.next
      this.next = undefined
      try {
        pending?.resolve(JSON.parse(line.slice(8)))
      } catch {
        pending?.reject(new Failure('PROTOCOL_ERROR', 'Invalid native reply.'))
      }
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
  async request(req: Request) {
    await this.ready
    const response = this.packet()
    this.job.stdin.write(JSON.stringify(req) + '\n')
    return unwrap(await response)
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

type Endpoint = { address: string; token: string }
function line(socket: Socket, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      buf += chunk
      if (Buffer.byteLength(buf) > max) {
        reject(new Failure('PROTOCOL_ERROR', 'Message exceeded size limit.'))
        socket.destroy()
      } else if (buf.includes('\n')) resolve(buf.slice(0, buf.indexOf('\n')))
    })
    socket.once('error', reject)
    socket.once('close', () =>
      reject(
        new Failure(
          'CONNECTION_LOST',
          'The peer closed the connection. For an import, retry with the same request ID.'
        )
      )
    )
  })
}
async function endpoint(root: string): Promise<Socket | null> {
  let dest: Endpoint
  try {
    dest = JSON.parse(await fs.readFile(path.join(root, 'endpoint.json'), 'utf8'))
  } catch {
    return null
  }
  const socket = createConnection(dest.address)
  return new Promise((resolve) => {
    socket.once('error', () => resolve(null))
    socket.once('connect', () => {
      socket.write(dest.token + '\n')
      resolve(socket)
    })
  })
}
type Interaction = () => Promise<void>

async function serve(root: string, worker: Worker, json: boolean, interact?: Interaction) {
  const token = randomBytes(32).toString('hex')
  const name = 'peer-kb-' + randomBytes(16).toString('hex')
  const address =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + name
      : path.join(os.tmpdir().length > 55 ? '/tmp' : os.tmpdir(), name + '.sock')
  const sockets = new Set<Socket>()
  let queued = Promise.resolve()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let input = ''
    socket.setEncoding('utf8')
    const timer = setTimeout(() => socket.destroy(), 10000)
    socket.once('close', () => clearTimeout(timer))
    const receive = (chunk: string) => {
      input += chunk
      if (Buffer.byteLength(input) > 160000) {
        socket.destroy()
        return
      }
      const [provided, request] = input.split('\n')
      if (input.includes('\n') && provided !== token) {
        socket.destroy()
        return
      }
      if (!input.endsWith('\n') || !request) return
      clearTimeout(timer)
      socket.removeListener('data', receive)
      queued = queued.then(async () => {
        try {
          const result = await worker.request(JSON.parse(request))
          socket.end(JSON.stringify({ ok: true, result }) + '\n')
        } catch (e) {
          const err = e as Failure
          socket.end(
            JSON.stringify({ ok: false, error: { code: err.code || 'NATIVE_ERROR', message: err.message } }) +
              '\n'
          )
        }
      })
    }
    socket.on('data', receive)
  })
  const info = path.join(root, 'endpoint.json')
  let stop!: () => void
  const stopped = new Promise<void>((resolve) => {
    stop = resolve
  })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(address, resolve)
    })
    if (process.platform !== 'win32') await fs.chmod(address, 0o600)
    await fs.writeFile(info + '.tmp', JSON.stringify({ address, token }), { mode: 0o600 })
    await fs.rename(info + '.tmp', info)
    if (!interact)
      process.stdout.write(json ? '{"serving":true}\n' : 'Serving this profile. Press Ctrl-C to stop.\n')
    await Promise.race([
      interact ? interact() : stopped,
      worker.closed.then(() => {
        throw new Failure('WORKER_EXIT', 'The native peer stopped. Restart serve to reconnect.')
      })
    ])
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    await fs.rm(info, { force: true })
    server.close()
    await queued
    for (const socket of sockets) socket.destroy()
    if (process.platform !== 'win32') await fs.rm(address, { force: true })
  }
}
export async function execute(root: string, req: Request, json: boolean, interact?: Interaction) {
  // Older workers can ignore preview or capacity fields and start an unreviewed, partial upload.
  if (req.command === 'add') req = { ...req, command: importCommand }
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    const st = await fs.stat(root)
    if (st.mode & 0o077 || st.uid !== process.getuid?.())
      throw new Failure('PROFILE_PERMISSIONS', 'Use a private profile directory owned by you (chmod 700).')
  }
  const lock = new LockFile(path.join(root, 'owner.lock'))
  const until = Date.now() + 45000
  while (true) {
    const socket = await endpoint(root)
    if (socket) {
      try {
        if (interact) {
          socket.destroy()
          return await interact()
        }
        if (req.command === 'serve') throw new Failure('ALREADY_SERVING', 'This profile is already serving.')
        const response = line(socket, 16 * 1024 * 1024)
        socket.write(JSON.stringify(req) + '\n')
        const reply: Reply = JSON.parse(await response)
        if (req.command === importCommand && reply.error?.code === 'UNKNOWN_COMMAND')
          throw new Failure(
            'PEER_UPGRADE_REQUIRED',
            'An older peer-kb is running for this profile. Close its terminal or serve process and reopen peer-kb.'
          )
        return unwrap(reply)
      } finally {
        socket.destroy()
      }
    }
    try {
      await lock.lock()
      break
    } catch (e) {
      if (!(e as Error).message.startsWith('ELOCKED')) throw e
      if (Date.now() > until)
        throw new Failure('PROFILE_BUSY', 'Another command still owns this profile. Retry when it finishes.')
      await pause(120)
    }
  }
  let worker: Worker | undefined
  try {
    worker = new Worker(root)
    await worker.ready
    if (req.command === 'serve' || interact) return await serve(root, worker, json, interact)
    return await worker.request(
      req.command === importCommand && !req.preview ? { ...req, settleIndex: true } : req
    )
  } finally {
    try {
      await worker?.close()
    } finally {
      await lock.unlock()
    }
  }
}
