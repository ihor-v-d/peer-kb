import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { cli, runFile, run, owner } from './cli-helpers.mjs'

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
  'two participant-owned peers share, search and export a document over the stock network',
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
    const { invite } = await run(ada, 'share')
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
      async () => (await run(ada, 'members')).members.some((m) => m.memberId === self.memberId),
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
    await run(ada, 'allow-add')
    const file = path.join(dir, 'handbook.md')
    const text = 'The amber station replenishes the battery every eleven days.'
    await fs.writeFile(file, text)
    const { sourceId } = await run(ada, 'add', file)
    const hit = await waitFor(async () => {
      const { hits } = await run(ben, 'search', 'How often is the battery replenished?', '--wait', '5')
      return hits.find((item) => item.sourceId === sourceId)
    }, 'semantic match on the second peer')
    assert.ok(hit.chunkId)
    assert.equal(hit.excerpt.trim(), text)
    const output = path.join(dir, 'export.md')
    assert.equal((await run(ben, 'read', sourceId, '--output', output)).original, 'verified')
    assert.deepEqual(await fs.readFile(output), await fs.readFile(file))
    await assert.rejects(run(ben, 'add', file), { code: 'ADD_DISABLED' })
    await run(ben, 'allow-add')
    const note = path.join(dir, 'onboarding.md')
    await fs.writeFile(
      note,
      'Battery interval: eleven days. Source ' + sourceId + ' chunk ' + hit.chunkId + '\n'
    )
    const added = await run(ben, 'add', note, '--request-id', 'derived')
    await waitFor(
      async () => (await run(ada, 'list')).documents.some((d) => d.sourceId === added.sourceId),
      'derived document'
    )
    assert.match((await run(ada, 'read', added.sourceId)).text, new RegExp(sourceId))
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
    const exit = new Promise((resolve, reject) => {
      revoke.once('error', reject)
      revoke.once('exit', resolve)
    })
    assert.equal(await exit, 0, diagnostic)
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
