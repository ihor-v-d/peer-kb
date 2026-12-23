import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { run, syncer } from './cli-helpers.mjs'

test('real Core keeps one folder in step and shares nothing else', { timeout: 240000 }, async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-folder-')))
  const profile = path.join(dir, 'profile')
  const folder = path.join(dir, 'shared')
  let sync
  t.after(async () => {
    await sync?.stop()
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  })
  const outside = path.join(dir, 'outside.md')
  await fs.writeFile(outside, 'Saved before the folder was chosen.')
  const { vaultId } = await run(profile, 'create', 'Shared')
  await run(profile, 'allow-add')
  await run(profile, 'add', outside)

  sync = await syncer(profile, folder)
  await sync.until((e) => e.event === 'received' && e.name === 'outside.md')
  assert.equal(await fs.readFile(path.join(folder, 'outside.md'), 'utf8'), 'Saved before the folder was chosen.')
  assert.equal((await run(profile, 'vaults')).vaults[0].folder, folder)

  await fs.mkdir(path.join(folder, 'пьесы'))
  const file = path.join(folder, 'пьесы', 'scene 1.md')
  await fs.writeFile(file, 'The lantern code is violet seven.')
  await fs.writeFile(path.join(folder, 'cover.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]))
  await sync.until((e) => e.event === 'sent' && e.name === 'пьесы/scene 1.md')
  await sync.until((e) => e.event === 'sent' && e.name === 'cover.png')
  await fs.writeFile(file, 'The lantern code is amber nine.')
  await sync.until((e) => e.event === 'sent' && e.name === 'пьесы/scene 1.md', 2)
  const { documents } = await run(profile, 'files')
  assert.deepEqual(documents.map((d) => d.name).sort(), ['cover.png', 'outside.md', 'пьесы/scene 1.md'])
  const { hits } = await run(profile, 'search', 'What is the lantern code?', '--wait', '40')
  assert.match(hits[0].excerpt, /amber nine/)
  assert.ok(!hits.some((h) => /violet seven/.test(h.excerpt)))

  const map = await run(profile, 'graph')
  assert.equal(map.files, 3)
  assert.match(await fs.readFile(map.output, 'utf8'), /пьесы\/scene 1\.md/)

  await fs.rm(file)
  await sync.until((e) => e.event === 'removed' && e.name === 'пьесы/scene 1.md')
  assert.equal((await run(profile, 'files')).documents.length, 2)

  // The earlier allow-add does not let an agent share a file from anywhere else.
  await assert.rejects(run(profile, 'add', outside), { code: 'FOLDER_VAULT' })
  await sync.stop()
  const second = await run(profile, 'create', 'Second person')
  await fs.mkdir(path.join(folder, 'inner'))
  for (const overlap of [folder, path.join(folder, 'inner'), dir])
    await assert.rejects(syncer(profile, overlap, '--vault', second.vaultId), /FOLDER_OVERLAP|PROFILE_SOURCE/)
  assert.equal((await run(profile, 'files', '--vault', second.vaultId)).documents.length, 0)
  await run(profile, 'sync', '--off', '--vault', vaultId)
  assert.ok((await run(profile, 'vaults')).vaults.every((v) => v.folder === null))
  assert.equal(await fs.readFile(path.join(folder, 'outside.md'), 'utf8'), 'Saved before the folder was chosen.')
})
