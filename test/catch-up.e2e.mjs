import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'

import { cli, run, runFile, syncer } from './cli-helpers.mjs'

test('a peer that was away catches up after the files it knew were replaced', { timeout: 180000 }, async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-away-')))
  const [ada, ben] = ['ada', 'ben'].map((name) => ({
    profile: path.join(dir, name),
    folder: path.join(dir, name + ' files')
  }))
  t.after(async () => {
    await Promise.all([ada.sync?.stop(), ben.sync?.stop()])
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  })
  await run(ada.profile, 'create', 'Notes')
  await fs.mkdir(ada.folder)
  // Larger than what the engine stores inline, so its data lives in the file log.
  const body = (word) => (word + ' ').repeat(12000)
  await fs.writeFile(path.join(ada.folder, 'plan.md'), body('first'))
  ada.sync = await syncer(ada.profile, ada.folder)
  await ada.sync.until((e) => e.event === 'sent')
  const { invite } = await run(ada.profile, 'share')
  const join = runFile(process.execPath, [cli, '--profile', ben.profile, 'join', '--json', '--wait', '40'], { timeout: 60000 })
  join.child.stdin.end(invite + '\n')
  await join
  ben.sync = await syncer(ben.profile, ben.folder)
  const code = ben.sync.events[0].detail.match(/peer-kb:\S+/)[0]
  for (let i = 0; i < 60; i++) {
    const done = await run(ada.profile, 'approve', code).then(() => true, (e) => e.code !== 'MEMBER_NOT_FOUND' && Promise.reject(e))
    if (done) break
    await pause(500)
  }
  await ben.sync.until((e) => e.event === 'ready')
  await ben.sync.stop()

  for (const word of ['second', 'third', 'fourth', 'fifth', 'last']) {
    const sent = ada.sync.events.filter((e) => e.event === 'sent').length
    await fs.writeFile(path.join(ada.folder, 'plan.md'), body(word))
    await ada.sync.until((e) => e.event === 'sent', sent + 1)
  }
  await fs.writeFile(path.join(ada.folder, 'new.md'), body('new'))
  await ada.sync.until((e) => e.event === 'sent' && e.name === 'new.md')

  ben.sync = await syncer(ben.profile)
  await ben.sync.until((e) => e.event === 'received' && e.name === 'new.md', 1, 60000)
  await ben.sync.until((e) => e.event === 'ready', 1, 30000)
  assert.equal(await fs.readFile(path.join(ben.folder, 'plan.md'), 'utf8'), body('last'))
  assert.equal(await fs.readFile(path.join(ben.folder, 'new.md'), 'utf8'), body('new'))
})
