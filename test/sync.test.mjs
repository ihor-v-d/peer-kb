import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { FolderSync, chooseFolder, nameProblem, runSync, succeeds, successor } from '../dist/sync.js'
import { parse } from '../dist/args.js'

const failure = (code) => Object.assign(new Error(code), { code })

// One in-memory vault stands in for Core. Each peer can go offline and see an older listing.
class Vault {
  docs = new Map()
  clock = 1000
  peer() {
    const vault = this
    const state = { offline: false, view: new Map(), unavailable: new Set(), commands: [] }
    const listing = () => (state.offline ? state.view : vault.docs)
    const outbox = []
    const apply = (op) => (state.offline ? (op(state.view), outbox.push(op)) : op(vault.docs))
    return Object.assign(state, {
      disconnect() {
        state.view = new Map(vault.docs)
        state.offline = true
      },
      reconnect() {
        state.offline = false
        for (const op of outbox.splice(0)) op(vault.docs)
      },
      async send(req) {
        state.commands.push(req.command)
        if (req.command === 'files') return { documents: [...listing().values()].map(({ data, ...doc }) => doc) }
        if (req.command === 'add') {
          assert.equal(req.sync, true)
          const data = await fs.readFile(req.file)
          const doc = { sourceId: req.fileId, name: req.saveAs, bytes: data.length, createdAt: ++vault.clock, data }
          await state.afterRead?.()
          apply((docs) => docs.set(doc.sourceId, doc))
          return doc
        }
        if (req.command === 'remove') return apply((docs) => docs.delete(req.sourceId))
        if (req.command === 'read') {
          const doc = listing().get(req.sourceId)
          if (!doc || state.unavailable.has(req.sourceId)) throw failure('ORIGINAL_UNAVAILABLE')
          await fs.writeFile(req.output, doc.data, { flag: 'wx' })
          return doc
        }
        throw new Error('Unexpected ' + req.command)
      }
    })
  }
}

async function setup(t, count = 2) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-sync-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))
  const vault = new Vault()
  const peers = []
  for (let i = 0; i < count; i++) {
    const root = path.join(dir, 'profile' + i)
    const folder = path.join(dir, 'folder' + i)
    await fs.mkdir(root)
    await fs.mkdir(folder)
    const link = vault.peer()
    const events = []
    const open = (options = {}) =>
      new FolderSync(root, { vaultId: 'v', name: 'Notes', folder }, link.send, (e) => events.push(e), {
        timing: { settle: 0, conflict: 0, retry: 0, wait: 10 },
        ...options
      })
    const peer = {
      root, folder, link, events, open,
      sync: open(),
      at: (name) => path.join(folder, ...name.split('/')),
      async write(name, text) {
        await fs.mkdir(path.dirname(peer.at(name)), { recursive: true })
        await fs.writeFile(peer.at(name), text)
      },
      read: (name) => fs.readFile(peer.at(name), 'utf8'),
      remove: (name) => fs.rm(peer.at(name)),
      async list(dir = folder, prefix = '') {
        const out = []
        for (const e of await fs.readdir(dir, { withFileTypes: true }))
          if (e.name === '.peer-kb') continue
          else if (e.isDirectory()) out.push(...(await peer.list(path.join(dir, e.name), prefix + e.name + '/')))
          else out.push(prefix + e.name)
        return out.sort()
      },
      async trash() {
        const out = []
        const walk = async (dir) => {
          for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
            if (e.isDirectory()) await walk(path.join(dir, e.name))
            else out.push(await fs.readFile(path.join(dir, e.name), 'utf8'))
        }
        await walk(path.join(folder, '.peer-kb', 'trash'))
        return out.sort()
      }
    }
    peers.push(peer)
  }
  const settle = async (rounds = 4) => {
    for (let i = 0; i < rounds; i++) for (const p of peers) await p.sync.pass()
  }
  return { dir, vault, peers, settle }
}
const names = (vault) => [...vault.docs.values()].map((d) => d.name).sort()

test('new, edited and deleted files travel both ways and leave one version in the vault', async (t) => {
  const { vault, peers: [ada, ben], settle } = await setup(t)
  await ada.write('stories/one.md', 'first')
  await ada.write('empty.md', '')
  await ada.write('pics/cover.png', Buffer.from([137, 80, 78, 71, 0, 1, 2]))
  await ben.write('research/Заметки.md', 'from ben')
  await settle()
  const all = ['empty.md', 'pics/cover.png', 'research/Заметки.md', 'stories/one.md'].sort()
  assert.deepEqual(await ada.list(), all)
  assert.deepEqual(await ben.list(), all)
  assert.deepEqual(await fs.readFile(ben.at('pics/cover.png')), await fs.readFile(ada.at('pics/cover.png')))

  await ben.write('stories/one.md', 'second, edited by ben')
  await settle()
  assert.equal(await ada.read('stories/one.md'), 'second, edited by ben')
  assert.deepEqual(names(vault), all)
  assert.deepEqual(await ada.trash(), ['first'])

  await ada.remove('stories/one.md')
  await settle()
  assert.deepEqual(await ben.list(), all.filter((n) => n !== 'stories/one.md'))
  assert.deepEqual(await ben.trash(), ['second, edited by ben'])
  await assert.rejects(fs.stat(ben.at('stories')), { code: 'ENOENT' })

  ada.link.commands.length = 0
  await settle()
  assert.deepEqual([...new Set(ada.link.commands)], ['files'])
})

test('two unseen edits both survive, and each side ends up with the same files', async (t) => {
  const { vault, peers: [ada, ben], settle } = await setup(t)
  await ada.write('plan.md', 'base')
  await settle()
  ben.link.disconnect()
  await ada.write('plan.md', 'ada changed it')
  await ben.write('plan.md', 'ben changed it differently')
  await ada.sync.pass()
  await ben.sync.pass()
  ben.link.reconnect()
  await settle(6)
  const files = await ada.list()
  assert.equal(files.length, 2)
  assert.deepEqual(await ben.list(), files)
  assert.deepEqual(names(vault), files)
  assert.match(files.join(), /plan \(conflict [0-9a-f]{6}\)\.md/)
  const texts = await Promise.all(files.map(ada.read))
  assert.deepEqual(texts.sort(), ['ada changed it', 'ben changed it differently'])
  assert.deepEqual((await Promise.all(files.map(ben.read))).sort(), texts)
})

test('an edit beats a deletion made elsewhere', async (t) => {
  const { peers: [ada, ben], settle } = await setup(t)
  await ada.write('keep.md', 'base')
  await settle()
  ben.link.disconnect()
  await ada.remove('keep.md')
  await ben.write('keep.md', 'still working on this')
  await ada.sync.pass()
  await ben.sync.pass()
  ben.link.reconnect()
  await settle()
  assert.equal(await ada.read('keep.md'), 'still working on this')
  assert.deepEqual(await ben.list(), ['keep.md'])
})

test('identical files that already exist on both sides are matched without copies', async (t) => {
  const { vault, peers: [ada, ben], settle } = await setup(t)
  for (const peer of [ada, ben]) await peer.write('guide.md', 'the same text')
  ben.link.disconnect()
  await ada.sync.pass()
  await ben.sync.pass()
  ben.link.reconnect()
  await settle(6)
  assert.deepEqual(await ada.list(), ['guide.md'])
  assert.deepEqual(await ben.list(), ['guide.md'])
  assert.deepEqual(names(vault), ['guide.md'])
})

test('lost records, an interrupted upload and a restart cause no copies or deletions', async (t) => {
  const { vault, peers: [ada, ben], settle } = await setup(t)
  await ada.write('a.md', 'alpha')
  await ada.write('b.md', 'beta')
  await settle()
  await fs.rm(path.join(ada.root, 'sync'), { recursive: true })
  ada.sync = ada.open()
  await settle()
  assert.deepEqual(names(vault), ['a.md', 'b.md'])

  // The new version arrives, then the process stops before it can record that or drop the old one.
  await ada.write('a.md', 'alpha two')
  const [old] = [...vault.docs.values()].filter((d) => d.name === 'a.md')
  await ada.link.send({ command: 'add', sync: true, file: ada.at('a.md'), saveAs: 'a.md', fileId: successor(old.sourceId) })
  ada.sync = ada.open()
  await settle()
  assert.deepEqual(names(vault), ['a.md', 'b.md'])
  assert.equal(await ben.read('a.md'), 'alpha two')
  assert.deepEqual(await ben.list(), ['a.md', 'b.md'])
})

test('a file edited while it uploads is sent again', async (t) => {
  const { peers: [ada, ben], settle } = await setup(t)
  await ada.write('draft.md', 'v1')
  ada.link.afterRead = async () => {
    ada.link.afterRead = undefined
    await new Promise((resolve) => setTimeout(resolve, 20))
    await ada.write('draft.md', 'v2')
  }
  await settle()
  assert.equal(await ben.read('draft.md'), 'v2')
  assert.equal(await ada.read('draft.md'), 'v2')
  assert.deepEqual(await ben.list(), ['draft.md'])
})

test('a missing or emptied folder never empties the vault', async (t) => {
  const { vault, peers: [ada, ben], settle } = await setup(t)
  for (const n of ['a', 'b', 'c', 'd']) await ada.write(n + '.md', n)
  await settle()
  await fs.rename(ada.folder, ada.folder + '-moved')
  await assert.rejects(ada.sync.pass(), { code: 'FOLDER_MISSING' })
  await fs.mkdir(ada.folder)
  await settle()
  assert.equal(vault.docs.size, 4)
  assert.equal((await ben.list()).length, 4)
  assert.ok(ada.events.some((e) => e.event === 'problem' && /allow-deletes/.test(e.detail)))
  ada.sync = ada.open({ allowDeletes: true })
  await settle()
  assert.equal(vault.docs.size, 0)
  assert.equal((await ben.trash()).length, 4)
})

test('names from another peer cannot leave the folder or follow a link', async (t) => {
  const { dir, vault, peers: [ada], settle } = await setup(t, 1)
  const outside = path.join(dir, 'outside')
  await fs.mkdir(outside)
  const plant = (name) =>
    vault.docs.set(name, { sourceId: name, name, bytes: 4, createdAt: 1, data: Buffer.from('evil') })
  const hostile = [
    '../outside/a.md', '/etc/a.md', 'x/../../outside/a.md', 'C:\\a.md', '..\\outside\\a.md', 'a/.git/config',
    '.claude/settings.json', 'con.md', 'a//b.md', 'trail. /a.md', 'a:stream.md', 'node_modules/x.js'
  ]
  hostile.forEach(plant)
  plant('ok/fine.md')
  if (process.platform !== 'win32') {
    await fs.symlink(outside, ada.at('linked'))
    plant('linked/a.md')
  }
  await settle()
  assert.deepEqual(await fs.readdir(outside), [])
  assert.deepEqual((await ada.list()).filter((n) => n !== 'linked'), ['ok/fine.md'])
  for (const name of hostile) assert.ok(nameProblem(name), name)
  assert.equal(nameProblem('Сценарий 1/глава (v2).md'), null)
})

test('links, hidden files and temporary files stay on this computer', async (t) => {
  const { dir, vault, peers: [ada], settle } = await setup(t, 1)
  await fs.writeFile(path.join(dir, 'secret.md'), 'private')
  await fs.mkdir(path.join(dir, 'private'))
  await fs.writeFile(path.join(dir, 'private', 'p.md'), 'private')
  for (const name of ['.env', '.git/config', 'node_modules/x/i.js', '~$report.docx', 'video.mp4.part', 'fine.md'])
    await ada.write(name, 'x')
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(dir, 'secret.md'), ada.at('link.md'))
    await fs.symlink(path.join(dir, 'private'), ada.at('linkdir'))
  }
  await settle()
  assert.deepEqual(names(vault), ['fine.md'])
})

test('an original that is out of reach is retried without touching the local copy', async (t) => {
  const { vault, peers: [ada, ben], settle } = await setup(t)
  await ada.write('a.md', 'one')
  await settle()
  await ada.write('a.md', 'two!')
  await ada.sync.pass()
  const [doc] = vault.docs.values()
  ben.link.unavailable.add(doc.sourceId)
  assert.equal((await ben.sync.pass()).waiting, true)
  assert.equal(await ben.read('a.md'), 'one')
  ben.link.unavailable.clear()
  await settle()
  assert.equal(await ben.read('a.md'), 'two!')
})

test('random edits, deletions and disconnections converge without losing text', { timeout: 60000 }, async (t) => {
  for (let seed = 1; seed <= 12; seed++) {
    let n = seed * 7919
    const random = (max) => (n = (n * 48271) % 2147483647) % max
    const { vault, peers, settle } = await setup(t, 3)
    const files = ['a.md', 'b/c.md', 'b/d.md', 'E.md']
    const kept = new Set()
    let count = 0
    for (let step = 0; step < 40; step++) {
      const peer = peers[random(3)]
      const name = files[random(files.length)]
      const action = random(10)
      if (action < 4) {
        kept.delete(await peer.read(name).catch(() => ''))
        // Windows file times move in coarse steps, so rapid writes there need different lengths.
        const text = 'text ' + ++count + '.'.repeat(process.platform === 'win32' ? count * 3 : random(3))
        await peer.write(name, text)
        kept.add(text)
      } else if (action === 4) {
        kept.delete(await peer.read(name).catch(() => ''))
        await fs.rm(peer.at(name), { force: true })
      } else if (action === 5) peer.link.offline || peer.link.disconnect()
      else if (action === 6) peer.link.offline && peer.link.reconnect()
      else if (action === 7) peer.sync = peer.open()
      else await peer.sync.pass()
    }
    for (const peer of peers) peer.link.offline && peer.link.reconnect()
    for (const peer of peers) peer.sync = peer.open({ allowDeletes: true })
    await settle(12)
    const expected = await peers[0].list()
    assert.deepEqual(names(vault), expected, 'seed ' + seed)
    const found = new Set()
    for (const peer of peers) {
      assert.deepEqual(await peer.list(), expected, 'seed ' + seed)
      for (const name of expected) {
        assert.equal(await peer.read(name), await peers[0].read(name), 'seed ' + seed + ' ' + name)
        found.add(await peer.read(name))
      }
      for (const text of await peer.trash()) found.add(text)
    }
    for (const text of kept) assert.ok(found.has(text), 'seed ' + seed + ' lost ' + text)
  }
})

test('a guest sees the member code, then the vault name, and no false alarm in between', async (t) => {
  const { peers: [ben] } = await setup(t, 1)
  const row = { vaultId: 'a'.repeat(64), name: '' }
  const listings = [
    { vaults: [], selected: null, pending: [{ vaultId: row.vaultId, memberCode: 'peer-kb:code' }] },
    { vaults: [row], selected: row.vaultId, pending: [] },
    { vaults: [{ ...row, name: 'Shared' }], selected: row.vaultId, pending: [] }
  ]
  let name = ''
  const send = async (req) => {
    if (req.command === 'vaults') return listings.length > 1 ? listings.shift() : ((name = 'Shared'), listings[0])
    if (req.command === 'folder') return { name }
    // The name can still be missing on the first pass after a restart.
    if (req.command === 'folders') return { folders: [{ vaultId: row.vaultId, folder: ben.folder, name }] }
    return ben.link.send(req)
  }
  const stop = new AbortController()
  const events = []
  await runSync(ben.root, { folder: ben.folder }, send, stop.signal, (e) => {
    events.push(e)
    if (e.event === 'ready') stop.abort()
  })
  assert.deepEqual(events.map((e) => e.event), ['waiting', 'linked', 'ready'])
  assert.match(events[0].detail, /peer-kb:code/)
  assert.deepEqual(events.slice(1).map((e) => e.vault), ['Shared', 'Shared'])
  events.length = 0
  name = ''
  const again = new AbortController()
  await runSync(ben.root, {}, send, again.signal, (e) => {
    events.push(e)
    again.abort()
  })
  assert.deepEqual(events.map((e) => [e.vault, e.event]), [[path.basename(ben.folder), 'ready']])
})

test('successor IDs identify the version they replace', () => {
  const parent = '4a84a767-8aae-4e23-9241-5f6dbc115e0a'
  const next = successor(parent)
  assert.match(next, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  assert.ok(succeeds(next, parent))
  assert.ok(!succeeds(parent, next))
  assert.ok(!succeeds(next, successor(parent)))
})

test('sync arguments and folder choice', async (t) => {
  const { dir } = await setup(t, 0)
  assert.equal(parse(['sync', './notes']).req.folder, path.resolve('./notes'))
  assert.equal(parse(['sync']).req.folder, undefined)
  assert.throws(() => parse(['sync', 'a', 'b']), { code: 'USAGE' })
  assert.throws(() => parse(['sync', 'a', '--off']), { code: 'USAGE' })
  assert.throws(() => parse(['search', 'x', '--grow']), { code: 'USAGE' })
  assert.equal(await chooseFolder(path.join(dir, 'new')), path.join(dir, 'new'))
  await assert.rejects(chooseFolder(path.join(dir, 'no', 'parent')), { code: 'FOLDER_MISSING' })
  await assert.rejects(chooseFolder(os.homedir()), { code: 'INVALID_FOLDER' })
  await assert.rejects(chooseFolder(path.parse(os.homedir()).root), { code: 'INVALID_FOLDER' })
})
