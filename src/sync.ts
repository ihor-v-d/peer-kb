import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs, watch, type Stats } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Failure, inside, type Request } from './args.js'
import type { Peers, Person } from './exchange.js'

type Send = (req: Request) => Promise<unknown>
type Report = (event: SyncEvent) => void
export type SyncEvent = {
  vault: string
  event:
    | 'waiting' | 'linked' | 'online' | 'offline' | 'downloading' | 'sent' | 'received' | 'removed' | 'conflict'
    | 'problem' | 'ready' | 'update'
  name?: string
  detail?: string
}
type Doc = { sourceId: string; name: string; bytes: number; createdAt: number; resend?: boolean }
type Local = { name: string; file: string; bytes: number; modified: number; blocked?: string }
type Known = { name: string; id: string; digest: string; bytes: number; modified: number }
export type Timing = { settle: number; conflict: number; retry: number; wait: number }

const maxFile = 100 * 1024 * 1024
const keepTrash = 30 * 24 * 3600 * 1000
// Everything peer-kb keeps inside the shared folder: replaced files and downloads in progress.
const privateDir = '.peer-kb'
const defaults: Timing = { settle: 1500, conflict: 60000, retry: 15000, wait: 8000 }

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')
const uuid = (hex: string) =>
  [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-')
const keyOf = (name: string) => name.normalize('NFC').toLowerCase()

// A replacement's ID proves which version it replaces, so peers can tell an edit from two rival files
// even when the old version has not been removed yet.
export function successor(parent: string) {
  const nonce = randomBytes(8).toString('hex')
  return uuid(nonce + sha256(parent + nonce).slice(0, 16))
}
export function succeeds(id: string, parent: string) {
  const hex = id.replaceAll('-', '')
  return hex.length === 32 && hex.slice(16) === sha256(parent + hex.slice(0, 16)).slice(0, 16)
}

// Names come from other peers, so nothing here may leave the folder or be unusable on Windows.
export function nameProblem(name: string) {
  if (!name || Buffer.byteLength(name) > 700) return 'The name is too long'
  for (const part of name.split('/')) {
    if (!part || part === '.' || part === '..') return 'The path is not valid'
    if (part.startsWith('.') || part === 'node_modules') return 'Hidden and dependency folders stay local'
    if (/[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(part) || /[. ]$/.test(part))
      return 'Windows cannot store this name. Rename it to share it'
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) return 'Windows reserves this name'
    if (Buffer.byteLength(part) > 240) return 'The name is too long'
  }
  return null
}
const temporary = (name: string) => /^~\$|\.(tmp|part|partial|crdownload|download)$/i.test(name)

function conflictName(name: string, id: string) {
  const { dir, name: stem, ext } = path.posix.parse(name)
  return path.posix.join(dir, stem + ' (conflict ' + sha256(id).slice(0, 6) + ')' + ext)
}

async function digestOf(file: string) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) digest.update(chunk)
  return digest.digest('hex')
}
// Whole milliseconds would hide two quick saves of the same length.
const same = (a: { bytes: number; modified: number }, b: { bytes: number; modified: number }) =>
  a.bytes === b.bytes && a.modified === b.modified
const stat = (file: string) =>
  fs.lstat(file).catch((e): Stats | null => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null
    throw e
  })

export async function chooseFolder(input: string) {
  const parent = await fs.realpath(path.dirname(path.resolve(input))).catch(() => {
    throw new Failure('FOLDER_MISSING', 'Create ' + path.dirname(input) + ' first.')
  })
  const file = path.join(parent, path.basename(path.resolve(input)))
  // Windows answers EPERM, not EEXIST, when asked to create an existing drive root.
  if (!(await stat(file))) await fs.mkdir(file)
  const folder = await fs.realpath(file)
  if (!(await fs.stat(folder)).isDirectory()) throw new Failure('INVALID_FOLDER', 'Choose a folder.')
  if (inside(folder, await fs.realpath(os.homedir())))
    throw new Failure('INVALID_FOLDER', 'Choose a folder of its own. This one contains your home directory.')
  return folder
}

export class FolderSync {
  private known = new Map<string, Known>()
  private state: string
  private dirty = 0
  private missing = new Map<string, number>()
  private rivals = new Map<string, number>()
  private retries = new Map<string, { at: number; delay: number }>()
  private reported = new Map<string, string>()
  private problems = new Set<string>()
  private loaded = false
  private active = 0
  private settling = false
  private waiting = false
  private wanted = 0
  private misses = 0

  constructor(
    root: string,
    readonly vault: { vaultId: string; name: string; folder: string },
    private send: Send,
    private report: Report,
    private options: { grow?: boolean; allowDeletes?: boolean; timing?: Partial<Timing> } = {}
  ) {
    this.state = path.join(root, 'sync', vault.vaultId + '.json')
  }
  private get timing() {
    return { ...defaults, ...this.options.timing }
  }
  private emit(event: SyncEvent['event'], name?: string, detail?: string) {
    if (event !== 'problem') this.active++
    this.report({ vault: this.vault.name, event, name, detail })
  }
  private problem(name: string, detail: string) {
    this.problems.add(name)
    if (this.reported.get(name) === detail) return
    this.reported.set(name, detail)
    this.emit('problem', name, detail)
  }
  private ask<T>(command: string, extra: Partial<Request> = {}) {
    return this.send({ command, project: this.vault.vaultId, limit: 5, ...extra }) as Promise<T>
  }
  private place(name: string) {
    return path.join(this.vault.folder, ...name.split('/'))
  }

  private async load() {
    if (this.loaded) return
    try {
      const saved = JSON.parse(await fs.readFile(this.state, 'utf8'))
      // Records for another folder would make every missing file look deleted.
      if (saved.folder === this.vault.folder) this.known = new Map(Object.entries(saved.files))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await fs.mkdir(path.join(this.vault.folder, privateDir), { recursive: true })
    await fs.rm(path.join(this.vault.folder, privateDir, 'incoming'), { recursive: true, force: true })
    await this.pruneTrash()
    this.loaded = true
  }
  private async pruneTrash() {
    const trash = path.join(this.vault.folder, privateDir, 'trash')
    for (const day of await fs.readdir(trash).catch(() => []))
      if (Date.now() - Date.parse(day) > keepTrash)
        await fs.rm(path.join(trash, day), { recursive: true, force: true })
  }
  private async save(force = false) {
    if (!this.dirty || (!force && this.dirty < 25)) return
    await fs.mkdir(path.dirname(this.state), { recursive: true, mode: 0o700 })
    const body = { folder: this.vault.folder, files: Object.fromEntries(this.known) }
    await fs.writeFile(this.state + '.tmp', JSON.stringify(body), { mode: 0o600 })
    await fs.rename(this.state + '.tmp', this.state)
    this.dirty = 0
  }
  private async remember(key: string, value: Known | null) {
    if (value) this.known.set(key, value)
    else this.known.delete(key)
    this.dirty++
    await this.save()
  }

  private async scan() {
    const found = new Map<string, Local>()
    const walk = async (dir: string, prefix: string) => {
      for (const part of (await fs.readdir(dir)).sort()) {
        if (part.startsWith('.') || part === 'node_modules' || temporary(part)) continue
        const file = path.join(dir, part)
        const st = await stat(file)
        if (!st) continue
        const name = (prefix ? prefix + '/' + part : part).normalize('NFC')
        if (st.isDirectory()) {
          await walk(file, name)
          continue
        }
        const key = keyOf(name)
        const blocked = st.isSymbolicLink()
          ? 'Links are not shared. Copy the file into the folder'
          : !st.isFile()
            ? 'Not a regular file'
            : found.has(key)
              ? 'Another file has the same name in different letter case'
              : st.size > maxFile
                ? 'Over 100 MiB'
                : nameProblem(name)
        if (blocked) this.problem(name, blocked)
        if (!found.has(key))
          found.set(key, {
            name, file, bytes: st.size, modified: st.mtimeMs, blocked: blocked || undefined
          })
      }
    }
    // An unreadable or missing folder must stop the pass, or its files would look deleted.
    const root = await stat(this.vault.folder)
    if (!root?.isDirectory())
      throw new Failure('FOLDER_MISSING', this.vault.folder + ' is missing. Sync is paused.')
    await walk(this.vault.folder, '')
    return found
  }

  private async parents(name: string) {
    let dir = this.vault.folder
    for (const part of name.split('/').slice(0, -1)) {
      dir = path.join(dir, part)
      const st = await stat(dir)
      if (!st) await fs.mkdir(dir)
      else if (!st.isDirectory()) throw new Failure('UNSAFE_PATH', dir + ' is not a folder.')
    }
  }
  private async trash(local: Local) {
    const st = await stat(local.file)
    if (!st?.isFile() || !same(local, { bytes: st.size, modified: st.mtimeMs }))
      throw new Failure('FILE_CHANGED', local.name + ' changed during sync.')
    const day = new Date().toISOString().slice(0, 10)
    const to = path.join(this.vault.folder, privateDir, 'trash', day, ...local.name.split('/'))
    const { dir, name, ext } = path.parse(to)
    await fs.mkdir(dir, { recursive: true })
    await fs.rename(local.file, path.join(dir, name + ' ' + randomBytes(3).toString('hex') + ext))
  }
  private async pruneFolders(name: string) {
    const parts = name.split('/').slice(0, -1)
    while (parts.length) {
      if (!(await fs.rmdir(this.place(parts.join('/'))).then(() => true, () => false))) return
      parts.pop()
    }
  }
  private async fetch(doc: Doc) {
    const retry = this.retries.get(doc.sourceId)
    // Two silent files in a row mean that nobody who has them is reachable. The next pass tries others.
    if ((retry && retry.at > Date.now()) || this.misses > 1) {
      this.waiting = true
      this.wanted++
      return null
    }
    const dir = path.join(this.vault.folder, privateDir, 'incoming')
    await fs.mkdir(dir, { recursive: true })
    const output = path.join(dir, randomUUID())
    try {
      await this.ask('read', { sourceId: doc.sourceId, output, waitMs: this.timing.wait })
      this.retries.delete(doc.sourceId)
      this.misses = 0
      return output
    } catch (e) {
      const { code } = e as Failure
      if (code !== 'ORIGINAL_UNAVAILABLE' && code !== 'INCOMPLETE_ORIGINAL' && code !== 'SOURCE_NOT_FOUND') throw e
      const delay = Math.min(retry ? retry.delay * 2 : this.timing.retry, 60000)
      this.retries.set(doc.sourceId, { at: Date.now() + delay, delay })
      this.waiting = true
      this.wanted++
      this.misses++
      return null
    }
  }

  private async upload(key: string, local: Local, parent?: string) {
    const age = Date.now() - local.modified
    if (age >= 0 && age < this.timing.settle) {
      this.settling = true
      return
    }
    const digest = await digestOf(local.file)
    const id = parent ? successor(parent) : randomUUID()
    await this.add(local.file, local.name, id)
    const after = await stat(local.file)
    const unchanged = after && same(local, { bytes: after.size, modified: after.mtimeMs })
    // An edit during the upload leaves the sent bytes unknown. The empty digest sends the file again.
    await this.remember(key, {
      name: local.name, id, digest: unchanged ? digest : '', bytes: local.bytes, modified: local.modified
    })
    if (!unchanged) this.settling = true
    if (parent) await this.ask('remove', { sourceId: parent })
    this.emit('sent', local.name)
  }
  private add(file: string, saveAs: string, fileId: string) {
    const growToBytes = this.options.grow ? Number.MAX_SAFE_INTEGER : undefined
    return this.ask('add', { file, saveAs, fileId, sync: true, growToBytes })
  }
  private async receive(key: string, doc: Doc, local?: Local) {
    const tmp = await this.fetch(doc)
    if (!tmp) return
    try {
      const digest = await digestOf(tmp)
      const name = local?.name ?? doc.name.normalize('NFC')
      const target = local?.file ?? this.place(name)
      await this.parents(name)
      if (local) await this.trash(local)
      else if (await stat(target)) {
        this.settling = true
        return
      }
      await fs.rename(tmp, target)
      const st = await fs.lstat(target)
      await this.remember(key, {
        name, id: doc.sourceId, digest, bytes: st.size, modified: st.mtimeMs
      })
      this.emit('received', name)
    } finally {
      await fs.rm(tmp, { force: true })
    }
  }

  // Keep both versions when two people changed a file without seeing each other's edit.
  private async settleRivals(key: string, docs: Doc[], local?: Local) {
    const [winner, ...losers] = docs
    const known = this.known.get(key)
    for (const loser of losers) {
      const mine = known?.id === loser.sourceId
      const since = this.rivals.get(loser.sourceId) ?? Date.now()
      this.rivals.set(loser.sourceId, since)
      // The author of the older version files the copy. Others step in only if that peer stays away.
      if (!mine && Date.now() - since < this.timing.conflict) {
        this.waiting = true
        continue
      }
      const copy = await this.fetch(loser)
      if (!copy) return
      const other = winner.bytes === loser.bytes ? await this.fetch(winner) : null
      try {
        if (winner.bytes === loser.bytes && !other) return
        if (!other || (await digestOf(copy)) !== (await digestOf(other))) {
          const name = conflictName(local?.name ?? loser.name.normalize('NFC'), loser.sourceId)
          await this.add(copy, name, uuid(sha256('conflict:' + loser.sourceId)))
          this.emit('conflict', name, 'Two edits to ' + loser.name + ' were kept as separate files')
        }
        await this.ask('remove', { sourceId: loser.sourceId })
        this.rivals.delete(loser.sourceId)
      } finally {
        await fs.rm(copy, { force: true })
        if (other) await fs.rm(other, { force: true })
      }
    }
  }

  private async step(key: string, docs: Doc[], local: Local | undefined, holdDeletes: boolean) {
    const known = this.known.get(key)
    if (docs.length > 1) await this.settleRivals(key, docs, local)
    const doc = docs[0] as Doc | undefined
    if (local?.blocked) return
    let edited = !!local && !known
    if (local && known && !same(local, known)) {
      edited = (await digestOf(local.file)) !== known.digest
      if (!edited) await this.remember(key, { ...known, bytes: local.bytes, modified: local.modified })
    }
    if (doc) this.missing.delete(key)
    if (!doc) {
      if (!local) {
        if (known) await this.remember(key, null)
      } else if (edited) await this.upload(key, local)
      else {
        // One listing can precede a change that is still being applied, so look twice before removing a file.
        const seen = (this.missing.get(key) ?? 0) + 1
        this.missing.set(key, seen)
        if (seen < 2) {
          this.settling = true
          return
        }
        await this.trash(local)
        this.missing.delete(key)
        await this.remember(key, null)
        await this.pruneFolders(local.name)
        this.emit('removed', local.name, 'Kept in ' + privateDir + '/trash for 30 days')
      }
      return
    }
    if (!local) {
      if (known?.id !== doc.sourceId) await this.receive(key, doc)
      else if (!holdDeletes) {
        await this.ask('remove', { sourceId: doc.sourceId })
        await this.remember(key, null)
        this.emit('removed', known.name, 'Removed for everyone in this vault')
      }
      return
    }
    if (!edited) {
      if (known!.id !== doc.sourceId) await this.receive(key, doc, local)
      else if (doc.resend) await this.upload(key, local, known!.id)
      return
    }
    if (known?.id === doc.sourceId) return this.upload(key, local, known.id)
    // Both sides have content this peer never matched up. Equal bytes need no second copy.
    if (local.bytes === doc.bytes) {
      const tmp = await this.fetch(doc)
      if (!tmp) return
      try {
        const digest = await digestOf(tmp)
        if (digest === (await digestOf(local.file))) {
          const { name, bytes, modified } = local
          return await this.remember(key, { name, id: doc.sourceId, digest, bytes, modified })
        }
      } finally {
        await fs.rm(tmp, { force: true })
      }
    }
    await this.upload(key, local)
    this.settling = true
  }

  async pass() {
    this.active = 0
    this.settling = false
    this.waiting = false
    this.wanted = 0
    this.misses = 0
    this.problems.clear()
    await this.load()
    const { documents } = await this.ask<{ documents: Doc[] }>('files')
    const local = await this.scan()
    const groups = new Map<string, Doc[]>()
    for (const doc of documents) {
      const reason = nameProblem(doc.name.normalize('NFC'))
      if (reason) this.problem(doc.name, reason)
      else groups.set(keyOf(doc.name), [...(groups.get(keyOf(doc.name)) ?? []), doc])
    }
    const deleted = [...this.known].filter(([key, k]) => !local.has(key) && groups.get(key)?.[0].sourceId === k.id)
    const holdDeletes =
      !this.options.allowDeletes &&
      ((!local.size && deleted.length > 2) || (deleted.length >= 10 && deleted.length * 2 > this.known.size))
    if (holdDeletes)
      this.problem(
        this.vault.folder,
        deleted.length + ' files are gone from this folder. Nothing was removed from the vault. ' +
          'To remove them for everyone, run peer-kb sync --allow-deletes'
      )
    let failures = 0
    for (const key of new Set([...groups.keys(), ...local.keys(), ...this.known.keys()])) {
      const all = (groups.get(key) ?? []).sort(
        (a, b) => b.createdAt - a.createdAt || (a.sourceId < b.sourceId ? 1 : -1)
      )
      const old = all.filter((d) => all.some((other) => succeeds(other.sourceId, d.sourceId)))
      const name = local.get(key)?.name ?? all[0]?.name ?? key
      try {
        for (const doc of old) await this.ask('remove', { sourceId: doc.sourceId })
        await this.step(key, all.filter((d) => !old.includes(d)), local.get(key), holdDeletes)
      } catch (e) {
        const { code, message } = e as Failure
        if (['CONNECTION_LOST', 'PROJECT_UNAVAILABLE', 'WORKER_EXIT', 'NO_FOLDER'].includes(code)) throw e
        if (code === 'FILE_CHANGED' || code === 'ENOENT') this.settling = true
        else {
          if (code === 'VAULT_CAPACITY' || code === 'KNOWLEDGE_CAP_REACHED')
            this.problem(name, 'The vault is full. Run peer-kb sync --grow to raise its limit')
          else this.problem(name, message)
          if (++failures > 20) break
        }
      }
    }
    for (const name of this.reported.keys()) if (!this.problems.has(name)) this.reported.delete(name)
    await this.save(true)
    return {
      active: this.active, settling: this.settling, waiting: this.waiting, wanted: this.wanted, files: this.known.size
    }
  }
}

const clock = (ms: number) => {
  const day = new Date(ms).toLocaleDateString()
  const time = new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return day === new Date().toLocaleDateString() ? time : day + ' ' + time
}
export const lastOnline = (person: Person) => (person.seenAt ? 'last online ' + clock(person.seenAt) : 'not seen yet')

// Say who is there when it changes, so a quiet window does not look like a broken one.
export class Presence {
  private told = new Map<string, boolean>()
  constructor(private report: Report, private started = Date.now()) {}
  update({ vaults }: Peers, now = Date.now()) {
    for (const { vaultId, name, folder, people } of vaults) {
      if (!folder) continue
      for (const person of people) {
        const key = vaultId + person.devices.join()
        if (!person.devices.length || this.told.get(key) === person.online) continue
        // Connecting takes a moment at the start and after the network changes.
        if (!person.online && now - Math.max(this.started, person.seenAt ?? 0) < 20000) continue
        this.told.set(key, person.online)
        if (person.online) this.report({ vault: name, event: 'online', name: person.name })
        else
          this.report({
            vault: name, event: 'offline', name: person.name,
            detail: lastOnline(person) + '. They get your changes when they are back'
          })
      }
    }
  }
}

export async function syncing(root: string) {
  const LockFile = createRequire(import.meta.url)('fs-native-lock') as new (file: string) => {
    lock(): Promise<void>
    unlock(): Promise<void>
  }
  if (!(await stat(path.join(root, 'sync')))) return false
  const lock = new LockFile(path.join(root, 'sync', 'sync.lock'))
  try {
    await lock.lock()
  } catch (e) {
    if (!(e as Error).message.startsWith('ELOCKED')) throw e
    return true
  }
  await lock.unlock()
  return false
}

export async function forget(root: string, vaultId: string) {
  await fs.rm(path.join(root, 'sync', vaultId + '.json'), { force: true })
  if ((await saved(expected(root)))?.vaultId === vaultId) await fs.rm(expected(root), { force: true })
}

type Pending = { vaultId: string; memberCode: string | null }
const orders = (root: string) => path.join(root, 'sync', 'orders')
const expected = (root: string) => path.join(root, 'sync', 'expected')
async function save(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await fs.writeFile(file + '.tmp', JSON.stringify(value), { mode: 0o600 })
  await fs.rename(file + '.tmp', file)
}
const saved = async (file: string) => fs.readFile(file, 'utf8').then(JSON.parse, () => null)

// A guest has to stay online to receive the approval. With a root, the background sync does that waiting.
export async function link(req: Request, send: Send, signal: AbortSignal, report: Report, root?: string) {
  let project = req.project
  let shown: string | null = null
  let unnamed = 0
  while (!signal.aborted) {
    const { vaults, pending } = (await send({ command: 'vaults', limit: 5 })) as {
      vaults: { vaultId: string; name: string; folder: string | null }[]
      pending: Pending[]
    }
    project ??= vaults.find((v) => v.folder === req.folder)?.vaultId
    if (!project && pending.length > 1)
      throw new Failure('CHOOSE_VAULT', 'Several vaults await approval. Choose one with --vault <id>.')
    // A vault the user just joined comes before one that was already open.
    project ??= pending[0]?.vaultId
    if (!project && vaults.length) {
      // Sharing a folder with the wrong people cannot be taken back, so never guess between vaults.
      const free = vaults.filter((v) => !v.folder)
      if (free.length !== 1 && vaults.length > 1)
        throw new Failure(
          'CHOOSE_VAULT',
          'Choose who gets this folder with --vault <id>: ' + vaults.map((v) => v.name + ' ' + v.vaultId).join(', ')
        )
      project = (free[0] ?? vaults[0]).vaultId
    }
    const wait = pending.find((p) => p.vaultId === project)
    // Access can arrive a moment before the vault's name does.
    const nameless = vaults.some((v) => v.vaultId === project && !v.name)
    if (!wait && (!nameless || ++unnamed > 5)) {
      const linked = (await send({ command: 'folder', project, folder: req.folder, limit: 5 })) as { name: string }
      report({ vault: linked.name || path.basename(req.folder!), event: 'linked', detail: req.folder + ' is shared with everyone in this vault' })
      return
    }
    if (wait?.memberCode && wait.memberCode !== shown) {
      shown = wait.memberCode
      report({
        vault: wait.vaultId.slice(0, 10), event: 'waiting',
        detail: 'Send this member code to the person who invited you' + (root ? ': ' : ' and keep this window open: ') + shown
      })
      if (root) {
        await save(expected(root), { vaultId: wait.vaultId, folder: req.folder })
        return
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

export async function runSync(root: string, req: Request, send: Send, signal: AbortSignal, report: Report) {
  type Folder = { vaultId: string; folder: string; name: string | null }
  if (req.folder) await link(req, send, signal, report)
  if (signal.aborted) return
  const LockFile = createRequire(import.meta.url)('fs-native-lock') as new (file: string) => {
    lock(): Promise<void>
    unlock(): Promise<void>
  }
  await fs.mkdir(path.join(root, 'sync'), { recursive: true, mode: 0o700 })
  const lock = new LockFile(path.join(root, 'sync', 'sync.lock'))
  try {
    // A status check holds this lock for an instant.
    await lock.lock().catch(() => new Promise((resolve) => setTimeout(resolve, 600)).then(() => lock.lock()))
  } catch (e) {
    if (!(e as Error).message.startsWith('ELOCKED')) throw e
    if (req.grow || req.allowDeletes) {
      await save(orders(root), { grow: req.grow, allowDeletes: req.allowDeletes })
      report({ vault: 'peer-kb', event: 'ready', detail: 'The running sync does this now' })
      return
    }
    if (!req.folder) throw new Failure('ALREADY_SYNCING', 'Sync already runs for this profile. See it with peer-kb status.')
    report({ vault: 'peer-kb', event: 'ready', detail: 'The sync that is already running now includes this folder' })
    return
  }
  type Running = { sync: FolderSync; watcher?: { close(): void }; settled: boolean; wanted: number; toldAt: number }
  const running = new Map<string, Running>()
  const presence = new Presence(report)
  const always = !!req.allowDeletes
  let wake = () => {}
  let changed = false
  const nudge = () => {
    changed = true
    wake()
  }
  signal.addEventListener('abort', nudge, { once: true })
  let last = ''
  const trouble = (vault: string, detail: string) => {
    if (last !== vault + detail) report({ vault, event: 'problem', detail })
    last = vault + detail
  }
  try {
    while (!signal.aborted) {
      changed = false
      let delay = 5000
      try {
        // Knowing who is there must never stop the files.
        await send({ command: 'peers', limit: 5 }).then(
          (peers) => presence.update(peers as Peers),
          (e: Failure) => {
            if (e.code === 'CONNECTION_LOST' || e.code === 'WORKER_EXIT') throw e
          }
        )
        const order = await saved(orders(root))
        if (order) await fs.rm(orders(root), { force: true })
        if (order?.grow) req.grow = true
        req.allowDeletes = always || !!order?.allowDeletes
        const guest = await saved(expected(root))
        if (guest) {
          const { vaults } = (await send({ command: 'vaults', limit: 5 })) as { vaults: { vaultId: string; name: string }[] }
          if (vaults.some((v) => v.vaultId === guest.vaultId && v.name)) {
            await fs.rm(expected(root), { force: true })
            await link({ ...req, project: guest.vaultId, folder: guest.folder }, send, signal, report)
          }
        }
        const { folders } = (await send({ command: 'folders', limit: 5 })) as { folders: Folder[] }
        if (!folders.length && guest) delay = 2000
        else if (!folders.length)
          throw new Failure('NO_FOLDER', 'Choose a folder first: peer-kb sync <folder> --vault <id>')
        for (const [id, entry] of running)
          if (!folders.some((f) => f.vaultId === id && f.folder === entry.sync.vault.folder)) {
            entry.watcher?.close()
            running.delete(id)
          }
        for (const { vaultId, folder, name: title } of folders) {
          if (signal.aborted) break
          const name = title || path.basename(folder)
          if (title === null) {
            trouble(vaultId.slice(0, 10), 'This vault is not available to you right now. Its folder is untouched.')
            continue
          }
          let entry = running.get(vaultId)
          try {
            if (!entry) {
              entry = { sync: new FolderSync(root, { vaultId, name, folder }, send, report, req), settled: false, wanted: 0, toldAt: 0 }
              running.set(vaultId, entry)
            }
            if (!entry.watcher) {
              const watcher = watch(folder, { recursive: true }, (_, file) => {
                if (!file || !String(file).startsWith(privateDir)) nudge()
              })
              const current = entry
              // Polling still finds changes when the platform's watcher stops.
              watcher.on('error', () => {
                watcher.close()
                current.watcher = undefined
              })
              entry.watcher = watcher
            }
            entry.sync.vault.name = name
            const { active, settling, waiting, wanted, files } = await entry.sync.pass()
            if (wanted && wanted !== entry.wanted && Date.now() - entry.toldAt > 20000) {
              entry.toldAt = Date.now()
              report({
                vault: name, event: 'downloading',
                detail: wanted + (wanted === 1 ? ' file is' : ' files are') + ' not here yet. Trying again until they arrive'
              })
            }
            entry.wanted = wanted
            if (settling) delay = Math.min(delay, 1600)
            const settled = !active && !settling && !waiting
            if (settled && !entry.settled)
              report({ vault: name, event: 'ready', detail: files + (files === 1 ? ' file' : ' files') + ' in step' })
            entry.settled = settled
            last = ''
          } catch (e) {
            const { code, message } = e as Failure
            if (code === 'CONNECTION_LOST' || code === 'WORKER_EXIT') throw e
            trouble(name, message)
          }
        }
      } catch (e) {
        const { code, message } = e as Failure
        if (signal.aborted) break
        if (code !== 'CONNECTION_LOST') throw e
        trouble('peer-kb', message)
      }
      if (!changed && !signal.aborted)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      // Editors save in bursts. A short pause folds one save into one pass.
      if (changed && !signal.aborted) await new Promise((resolve) => setTimeout(resolve, 300))
    }
  } finally {
    for (const { watcher } of running.values()) watcher?.close()
    await lock.unlock()
  }
}
