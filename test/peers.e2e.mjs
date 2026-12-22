import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { cli, runFile, run, owner } from './cli-helpers.mjs'

test('a vault grows only for new bytes after the reviewed increase is confirmed', { timeout: 150000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-capacity-'))
  const profile = path.join(dir, 'profile')
  const folder = path.join(dir, 'Notes')
  await fs.mkdir(folder)
  let stop
  t.after(async () => {
    if (stop) await stop()
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const vault = await run(profile, 'create', 'Field notes')
  await runFile(process.execPath, [
    fileURLToPath(new URL('../native/node_modules/bare-runtime/bin/bare', import.meta.url)),
    fileURLToPath(new URL('./set-cap-fixture.mjs', import.meta.url)), profile, vault.vaultId, '64'
  ])
  stop = await owner(profile)
  await run(profile, 'allow-add')
  await fs.writeFile(path.join(folder, 'existing.txt'), 'A'.repeat(40))
  const first = (await run(profile, 'add', folder)).documents[0]
  assert.equal((await run(profile, 'add', folder, '--preview')).capacity.proposedBytes, null)
  await fs.writeFile(path.join(folder, 'new.txt'), 'B'.repeat(55))
  const { review, capacity } = await run(profile, 'add', folder, '--preview')
  assert.deepEqual(capacity, { selectedBytes: 95, usedBytes: 40, capBytes: 64, proposedBytes: 2 ** 20 })
  const reviewed = ['add', folder, '--review', review]
  await assert.rejects(run(profile, ...reviewed), { code: 'VAULT_CAPACITY' })
  await assert.rejects(run(profile, ...reviewed, '--grow-to', '65'), { code: 'VAULT_CAPACITY' })
  await run(profile, 'allow-add', '--off')
  await assert.rejects(run(profile, ...reviewed, '--grow-to', String(2 ** 20)), { code: 'ADD_DISABLED' })
  await run(profile, 'allow-add')
  const extra = path.join(folder, 'later.md')
  await fs.writeFile(extra, 'Added after the preview.')
  await assert.rejects(run(profile, ...reviewed, '--grow-to', String(2 ** 20)), { code: 'SELECTION_CHANGED' })
  await fs.unlink(extra)
  const before = await run(profile, 'files')
  assert.equal(before.capBytes, 64)
  assert.deepEqual(before.documents.map((d) => d.sourceId), [first.sourceId])
  const saved = await run(profile, ...reviewed, '--grow-to', String(2 ** 20))
  assert.equal(saved.documents.length, 2)
  assert.deepEqual(saved.failed, [])
  assert.equal(saved.documents[0].sourceId, first.sourceId)
  await run(profile, ...reviewed, '--grow-to', String(4 * 2 ** 20))
  const after = await run(profile, 'files')
  assert.equal(after.capBytes, 2 ** 20)
  assert.equal(after.usedBytes, 95)

  const large = path.join(dir, 'Large')
  await fs.mkdir(large)
  for (let i = 0; i < 22; i++) {
    const file = path.join(large, i + '.txt')
    await fs.writeFile(file, 'a'.repeat(4096))
    await fs.truncate(file, 96 * 2 ** 20)
  }
  const oversized = await run(profile, 'add', large, '--preview')
  assert.equal(oversized.files.length, 22)
  assert.equal(oversized.capacity.proposedBytes, (22 * 96 + 1) * 2 ** 20)
  assert.equal((await run(profile, 'files')).capBytes, 2 ** 20)
})

test(
  'a mixed folder keeps relative paths and Core citations on cold reopen',
  { timeout: 180000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-folder-'))
    const folder = path.join(dir, 'Field kit')
    const profile = path.join(dir, 'peer')
    t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))
    const nested = path.join(folder, 'crew')
    await fs.mkdir(nested, { recursive: true })
    await fs.mkdir(path.join(folder, 'node_modules'))
    const allowed = path.join(nested, 'log.md')
    const passage = 'The access beacon flashes violet every seventy-three seconds.'
    await fs.writeFile(allowed, passage)
    await fs.writeFile(path.join(folder, 'log.md'), 'Paint the laboratory shelves dark green.')
    await fs.writeFile(path.join(folder, 'empty.txt'), '')
    await fs.writeFile(path.join(folder, 'archive.zip'), Buffer.from([80, 75, 3, 4, 0, 0]))
    await fs.writeFile(path.join(folder, '.private.md'), 'Private')
    const large = await fs.open(path.join(folder, 'large.txt'), 'w')
    try {
      await large.truncate(100 * 1024 * 1024 + 1)
    } finally {
      await large.close()
    }
    if (process.platform !== 'win32') await fs.symlink(allowed, path.join(folder, 'link'))

    const stop = await owner(profile)
    try {
      await run(profile, 'create', 'Field notes')
      const preview = await run(profile, 'add', folder, '--preview')
      assert.deepEqual(
        preview.files.map((f) => f.name),
        ['Field kit/crew/log.md', 'Field kit/empty.txt', 'Field kit/log.md']
      )
      assert.ok(preview.skipped.some((s) => s.name.endsWith('archive.zip') && /Unsupported/.test(s.reason)))
      assert.ok(preview.skipped.some((s) => s.name.endsWith('large.txt') && /100 MiB/.test(s.reason)))
      assert.ok(preview.skipped.some((s) => s.name.endsWith('.private.md')))
      assert.ok(preview.skipped.some((s) => s.name.endsWith('node_modules')))
      if (process.platform !== 'win32') assert.ok(preview.skipped.some((s) => s.reason === 'Symbolic link'))
      await assert.rejects(run(profile, 'add', folder), { code: 'ADD_DISABLED' })
      await run(profile, 'allow-add')
      await fs.writeFile(path.join(folder, 'just-added.txt'), 'A new file')
      await assert.rejects(run(profile, 'add', folder, '--review', preview.review), {
        code: 'SELECTION_CHANGED'
      })
      assert.equal((await run(profile, 'files')).documents.length, 0)
      await fs.unlink(path.join(folder, 'just-added.txt'))
    } finally {
      await stop()
    }

    const result = await run(profile, 'add', folder)
    assert.deepEqual(result.failed, [])
    assert.equal(result.documents.length, 3)
    const doc = result.documents.find((d) => d.name === 'Field kit/crew/log.md')
    assert.equal(doc.indexing, 'ready')
    assert.equal(result.documents.find((d) => d.name.endsWith('empty.txt')).indexing, 'failed')
    const hits = (
      await run(profile, 'search', 'How often does the violet access beacon flash?', '--wait', '15')
    ).hits
    assert.ok(
      hits.some(
        (h) => h.sourceId === doc.sourceId && h.name === doc.name && h.chunkId && h.excerpt === passage
      )
    )
    assert.equal((await run(profile, 'read', doc.sourceId)).text, passage)
    const again = await run(profile, 'add', folder)
    assert.deepEqual(
      again.documents.map((d) => d.sourceId),
      result.documents.map((d) => d.sourceId)
    )
    assert.equal((await run(profile, 'files')).documents.length, 3)
  }
)

async function waitFor(get, label) {
  const end = Date.now() + 120000
  do {
    const value = await get()
    if (value) return value
    await pause(500)
  } while (Date.now() < end)
  throw new Error('Timed out waiting for ' + label)
}
test(
  'two participant-owned peers share, search and export two folder imports over the stock network',
  { timeout: 300000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-peers-'))
    const ada = path.join(dir, 'ada'),
      ben = path.join(dir, 'ben')
    const stops = []
    t.after(async () => {
      await Promise.all(stops.map((stop) => stop()))
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })
    stops.push(await owner(ada))
    stops.push(await owner(ben))
    const other = await run(ada, 'create', 'Private notes')
    const { vaultId: projectId } = await run(ada, 'create', 'Handbook')
    assert.equal((await run(ada, 'create', 'Handbook')).vaultId, projectId)
    const { workspaceId } = (await run(ada, 'projects')).projects.find((p) => p.projectId === projectId)
    const { invite } = await run(ada, 'share', '--vault', projectId)
    const join = runFile(process.execPath, [cli, '--profile', ben, 'join', '--json', '--wait', '40'], {
      timeout: 55000
    })
    join.child.stdin.end(invite + '\n')
    assert.equal(JSON.parse((await join).stdout).vaultId, projectId)
    assert.equal((await run(ben, 'vaults')).selected, null)
    await assert.rejects(run(ben, 'files', '--vault', projectId), { code: 'PROJECT_UNAVAILABLE' })
    await stops[1]()
    stops[1] = await owner(ben)
    const code = await waitFor(
      async () => (await run(ben, 'vaults')).pending.find((p) => p.vaultId === projectId)?.memberCode,
      'pending member code after restart'
    )
    const self = { memberId: code.split(':')[2] }
    await waitFor(
      async () => (await run(ada, 'members', '--workspace', workspaceId)).members.some((m) => m.memberId === self.memberId),
      'guest membership'
    )
    await assert.rejects(run(ada, 'approve', code, '--vault', other.vaultId), { code: 'WRONG_VAULT' })
    await run(ada, 'approve', code, '--vault', projectId)
    await waitFor(async () => (await run(ben, 'vaults')).selected === projectId, 'approved vault to open')
    assert.deepEqual(
      (await run(ben, 'vaults')).vaults.map((v) => v.vaultId),
      [projectId]
    )
    await assert.rejects(run(ben, 'files', '--vault', other.vaultId), { code: 'PROJECT_UNAVAILABLE' })
    await run(ada, 'allow-add', '--vault', projectId)
    const fixtures = [
      {
        folder: 'Manuals',
        text: 'The amber station replenishes the battery every eleven days.\n',
        question: 'How often is the battery replenished?'
      },
      {
        folder: 'Shift notes',
        text: 'The spare radio for the night crew is stored in locker twenty-seven.\n',
        question: 'Where should the night crew look for the spare radio?'
      }
    ]
    const relative = 'station/handbook.md'
    const sources = []
    for (const { folder, text } of fixtures) {
      const root = path.join(dir, folder)
      const file = path.join(root, relative)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, text)
      const preview = await run(ada, 'add', root, '--vault', projectId, '--preview')
      assert.deepEqual(preview.files.map((entry) => entry.name), [folder + '/' + relative])
      const save = () => run(ada, 'add', root, '--vault', projectId, '--review', preview.review)
      const batch = await save()
      assert.deepEqual(batch.failed, [])
      assert.equal(batch.documents.length, 1)
      const doc = batch.documents[0]
      assert.equal((await save()).documents[0].sourceId, doc.sourceId)
      sources.push(doc.sourceId)
    }
    assert.equal(new Set(sources).size, 2)
    await waitFor(async () => {
      const { documents } = await run(ada, 'files', '--vault', projectId)
      return documents.length === 2 && documents.every((doc) => doc.indexing === 'ready')
    }, 'both folder imports to finish indexing')
    await waitFor(async () => {
      const { documents } = await run(ben, 'files')
      return sources.every((id) => documents.some((d) => d.sourceId === id))
    }, 'both folder imports on the second peer')
    const citations = []
    for (const [i, { folder, question, text }] of fixtures.entries()) {
      const id = sources[i]
      const hit = await waitFor(async () => {
        const { hits } = await run(ben, 'search', question, '--wait', '5', '--limit', '1')
        return hits[0]?.sourceId === id && hits[0]
      }, 'top semantic match from ' + folder)
      assert.equal(hit.name, folder + '/' + relative)
      assert.equal(hit.excerpt.trim(), text.trim())
      assert.ok(hit.chunkId)
      const local = await run(ada, 'search', question, '--vault', projectId, '--limit', '1')
      assert.equal(local.hits[0].sourceId, id)
      assert.equal(local.hits[0].chunkId, hit.chunkId)
      const output = path.join(dir, 'export-' + i + '.md')
      assert.equal((await run(ben, 'read', id, '--output', output)).original, 'verified')
      assert.deepEqual(await fs.readFile(output), await fs.readFile(path.join(dir, folder, relative)))
      citations.push(hit)
    }
    const [hit] = citations
    const { sourceId } = hit
    const file = path.join(dir, fixtures[0].folder, relative)
    await assert.rejects(run(ben, 'add', file), { code: 'ADD_DISABLED' })
    await run(ben, 'allow-add')
    const note = path.join(dir, 'onboarding.md')
    await fs.writeFile(
      note,
      'Battery interval: eleven days. Source ' + sourceId + ' chunk ' + hit.chunkId + '\n'
    )
    const added = await run(ben, 'add', note, '--request-id', 'derived')
    await waitFor(
      async () => (await run(ada, 'list', '--vault', projectId)).documents.some((d) => d.sourceId === added.sourceId),
      'derived document'
    )
    assert.match((await run(ada, 'read', added.sourceId, '--vault', projectId)).text, new RegExp(sourceId))
    await stops[0]()
    const native = createRequire(new URL('../native/package.json', import.meta.url))
    const revoke = native('bare-runtime/spawn')({
      args: [
        fileURLToPath(new URL('./revoke-fixture.mjs', import.meta.url)),
        ada,
        workspaceId,
        projectId,
        self.memberId
      ],
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let diagnostic = ''
    revoke.stderr.on('data', (data) => {
      diagnostic += data
    })
    const [exitCode] = await once(revoke, 'exit')
    assert.equal(exitCode, 0, diagnostic)
    await waitFor(
      async () => !(await run(ben, 'projects')).projects.some((p) => p.projectId === projectId),
      'revocation'
    )
    for (const args of [['search', 'battery'], ['list'], ['read', sourceId], ['add', file]]) {
      await assert.rejects(run(ben, ...args), { code: 'PROJECT_UNAVAILABLE' })
    }
  }
)

test(
  'standalone upload finishes its indexing claim before the owner shuts down',
  { timeout: 150000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-cold-'))
    t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }))
    const profile = path.join(dir, 'profile'),
      file = path.join(dir, 'instrument.md')
    await fs.writeFile(file, 'The calibration reference is silver quartz.')
    await run(profile, 'create', 'Instrument log')
    await run(profile, 'allow-add')
    const receipt = await run(profile, 'add', file, '--request-id', 'instrument')
    assert.equal(receipt.indexing, 'ready')
    const answer = await run(profile, 'search', 'Which material is the reference?', '--wait', '10')
    assert.equal(answer.hits[0].sourceId, receipt.sourceId)
    assert.match(answer.hits[0].excerpt, /silver quartz/)
  }
)
