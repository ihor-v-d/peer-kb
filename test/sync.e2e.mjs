import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'

import { cli, run, runFile, syncer } from './cli-helpers.mjs'

async function waitFor(get, label) {
  const end = Date.now() + 90000
  while (Date.now() < end) {
    const value = await get()
    if (value) return value
    await pause(500)
  }
  throw new Error('Timed out waiting for ' + label)
}
const text = (file) => fs.readFile(file, 'utf8').catch(() => null)

test('two peers keep one folder in step over the stock network', { timeout: 300000 }, async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-two-')))
  const [ada, ben] = ['ada', 'ben'].map((name) => ({
    profile: path.join(dir, name),
    folder: path.join(dir, name + ' files')
  }))
  t.after(async () => {
    await Promise.all([ada.sync?.stop(), ben.sync?.stop()])
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  })
  const personal = await run(ada.profile, 'create', 'Personal')
  const { vaultId } = await run(ada.profile, 'create', 'Shared')
  const separate = path.join(dir, 'personal files')
  await fs.mkdir(ada.folder)
  await fs.mkdir(path.join(ada.folder, 'stories'))
  await fs.writeFile(path.join(ada.folder, 'stories', 'one.md'), 'The night ferry leaves from pier fourteen.')
  await fs.writeFile(path.join(ada.folder, 'cover.jpg'), Buffer.alloc(300000, 7))
  ada.sync = await syncer(ada.profile, ada.folder, '--vault', vaultId)
  // A second sync only registers its folder. The running one picks it up.
  await fs.mkdir(separate)
  await fs.writeFile(path.join(separate, 'diary.md'), 'Never shared with Ben.')
  const second = await syncer(ada.profile, separate, '--vault', personal.vaultId)
  await second.until((e) => e.vault === 'peer-kb' && e.event === 'ready')
  await assert.rejects(syncer(ada.profile), /ALREADY_SYNCING/)
  await ada.sync.until((e) => e.vault === 'Personal' && e.event === 'sent')

  const { invite } = await run(ada.profile, 'share', '--vault', vaultId)
  const join = runFile(process.execPath, [cli, '--profile', ben.profile, 'join', '--json', '--wait', '40'], {
    timeout: 60000
  })
  join.child.stdin.end(invite + '\n')
  await join
  ben.sync = await syncer(ben.profile, ben.folder)
  assert.equal(ben.sync.events[0].event, 'waiting')
  const code = ben.sync.events[0].detail.match(/peer-kb:\S+/)[0]
  await waitFor(() => run(ada.profile, 'approve', code, '--vault', vaultId).catch((e) => {
    if (e.code !== 'MEMBER_NOT_FOUND') throw e
  }), 'approval')
  await ben.sync.until((e) => e.vault === 'Shared' && e.event === 'linked')
  await ben.sync.until((e) => e.event === 'ready')
  assert.deepEqual(ben.sync.events.filter((e) => e.event === 'problem'), [])

  const at = (peer, ...parts) => path.join(peer.folder, ...parts)
  await waitFor(async () => (await text(at(ben, 'stories', 'one.md'))) && (await text(at(ben, 'cover.jpg'))), 'first files')
  assert.deepEqual(await fs.readFile(at(ben, 'cover.jpg')), await fs.readFile(at(ada, 'cover.jpg')))
  await fs.mkdir(at(ben, 'memory'))
  await fs.writeFile(at(ben, 'memory', 'решения.md'), 'Мы решили выпускать главы по пятницам.')
  await fs.writeFile(at(ben, 'stories', 'one.md'), 'The night ferry leaves from pier twenty-two.')
  await waitFor(async () => /twenty-two/.test(await text(at(ada, 'stories', 'one.md'))), 'the edit from Ben')
  await waitFor(() => text(at(ada, 'memory', 'решения.md')), 'the note from Ben')

  const hit = await waitFor(async () => {
    const { hits } = await run(ada.profile, 'search', 'Когда выходят новые главы?', '--vault', vaultId, '--wait', '10')
    return hits.find((h) => h.name === 'memory/решения.md')
  }, 'a search hit from the other peer')
  assert.match(hit.excerpt, /по пятницам/)
  const ferry = await waitFor(async () => {
    const { hits } = await run(ben.profile, 'search', 'Which pier does the night ferry use?', '--wait', '10')
    return hits[0]?.name === 'stories/one.md' && hits
  }, 'the current passage')
  assert.ok(!ferry.some((h) => /fourteen/.test(h.excerpt)))

  await fs.rm(at(ada, 'cover.jpg'))
  await waitFor(async () => (await text(at(ben, 'cover.jpg'))) === null, 'the deletion')
  assert.deepEqual((await run(ben.profile, 'vaults')).vaults.map((v) => v.vaultId), [vaultId])
  assert.equal((await fs.readdir(ben.folder)).includes('diary.md'), false)
  await assert.rejects(run(ben.profile, 'files', '--vault', personal.vaultId), { code: 'PROJECT_UNAVAILABLE' })
})
