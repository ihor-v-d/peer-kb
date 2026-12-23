import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { places } from '../dist/args.js'
import { run, runIn, syncer } from './cli-helpers.mjs'

const temporary = async (t, name, stop) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), name)))
  t.after(async () => {
    // Windows refuses to delete a folder that a running sync still watches.
    await stop?.()
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  })
  return dir
}

test('a command looks at its directory and the Git projects around it, never at home', async (t) => {
  const home = await temporary(t, 'peer-kb-places-')
  const project = path.join(home, 'work', 'site')
  const deep = path.join(project, 'src', 'pages')
  await fs.mkdir(deep, { recursive: true })
  await fs.mkdir(path.join(project, '.git'))
  await fs.mkdir(path.join(home, '.git'))
  assert.deepEqual(places(deep, home), [deep, project])
  assert.deepEqual(places(project, home), [project])
  assert.deepEqual(places(path.join(home, 'work'), home), [path.join(home, 'work')])
  assert.deepEqual(places(home, home), [])
  assert.deepEqual(places(path.dirname(home), home), [])
  const link = path.join(home, 'shortcut')
  await fs.symlink(project, link, 'junction')
  assert.deepEqual(places(link, home), [project])
})

test('the directory decides the vault, and nothing falls back to the last one used', { timeout: 300000 }, async (t) => {
  const syncs = []
  const dir = await temporary(t, 'peer-kb-scope-', () => Promise.all(syncs.map((sync) => sync.stop())))
  const start = async (...args) => {
    const sync = await syncer(...args)
    syncs.push(sync)
    return sync
  }
  const profile = path.join(dir, 'profile')
  const make = async (name) => {
    const project = path.join(dir, name)
    const folder = path.join(project, 'shared')
    await fs.mkdir(path.join(project, '.git'), { recursive: true })
    await fs.mkdir(path.join(project, 'src'))
    await fs.mkdir(path.join(folder, 'memory'), { recursive: true })
    await fs.writeFile(path.join(folder, 'memory', name + '.md'), name + ' only.')
    return { name, project, folder }
  }
  const ada = await make('ada')
  const ben = await make('ben')
  // Three at a time keeps small test machines responsive.
  const refused = async (cwd, code, extra, commands) => {
    for (let i = 0; i < commands.length; i += 3)
      await Promise.all(commands.slice(i, i + 3).map((args) =>
        assert.rejects(runIn(cwd, profile, ...args, ...extra), { code }, args[0])
      ))
  }
  const elsewhere = path.join(dir, 'elsewhere')
  await fs.mkdir(elsewhere)

  ada.id = (await run(profile, 'create', 'Ada')).vaultId
  // One vault leaves nothing to mix up.
  assert.equal((await runIn(elsewhere, profile, 'files')).vaultId, ada.id)
  ben.id = (await run(profile, 'create', 'Ben')).vaultId
  await assert.rejects(syncer(profile, ada.folder), /CHOOSE_VAULT/)

  const sync = await start(profile, ada.folder, '--vault', ada.id)
  await sync.until((e) => e.event === 'sent')
  // Ada already has a folder, so only Ben can get this one.
  await start(profile, ben.folder)
  await sync.until((e) => e.event === 'sent' && e.name === 'memory/ben.md')
  // Resuming a folder keeps its vault.
  await start(profile, ada.folder)

  for (const [mine, other] of [[ada, ben], [ben, ada]]) {
    // Whatever was opened last must not matter.
    await run(profile, 'use', other.id)
    const spots = [mine.folder, path.join(mine.folder, 'memory'), mine.project, path.join(mine.project, 'src')]
    for (const { vaultId, documents } of await Promise.all(spots.map((cwd) => runIn(cwd, profile, 'files')))) {
      assert.equal(vaultId, mine.id)
      assert.deepEqual(documents.map((d) => d.name), ['memory/' + mine.name + '.md'])
    }
    assert.equal((await runIn(mine.project, profile, 'vaults')).here, mine.id)
    assert.equal((await runIn(mine.project, profile, 'share')).vaultId, mine.id)
    assert.equal((await runIn(mine.project, profile, 'files', '--vault', mine.id)).vaultId, mine.id)
    const source = (await runIn(other.project, profile, 'files')).documents[0].sourceId
    await assert.rejects(runIn(mine.project, profile, 'read', source), { code: 'SOURCE_NOT_FOUND' })
    await refused(mine.project, 'WRONG_VAULT', ['--vault', other.id], [
      ['files'], ['search', 'only'], ['read', source], ['graph'], ['share'], ['status'], ['allow-add'], ['sync', '--off'],
      ['add', path.join(mine.folder, 'memory', mine.name + '.md')]
    ])
    const code = 'peer-kb:' + other.id + ':' + '0'.repeat(64)
    await assert.rejects(runIn(mine.project, profile, 'approve', code), { code: 'WRONG_VAULT' })
  }

  for (const cwd of [elsewhere, dir]) {
    await refused(cwd, 'CHOOSE_VAULT', [], [['files'], ['search', 'only'], ['graph'], ['share'], ['allow-add'], ['sync', '--off']])
    assert.equal((await runIn(cwd, profile, 'vaults')).here, null)
    assert.equal((await runIn(cwd, profile, 'status')).projectId, undefined)
    assert.equal((await runIn(cwd, profile, 'files', '--vault', ben.id)).vaultId, ben.id)
  }
  assert.deepEqual((await run(profile, 'vaults')).vaults.map((v) => v.folder).sort(), [ada.folder, ben.folder])
  // Turning one folder off works while the other keeps syncing.
  assert.equal((await runIn(ben.project, profile, 'sync', '--off')).vaultId, ben.id)
  assert.deepEqual((await run(profile, 'vaults')).vaults.map((v) => v.folder).filter(Boolean), [ada.folder])
})
