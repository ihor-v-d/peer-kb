import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'

import { cli, run, runFile } from './cli-helpers.mjs'

const supported = ['darwin', 'win32'].includes(process.platform)
async function waitFor(get, label, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(700)) {
    const value = await get()
    if (value) return value
  }
  throw new Error('Timed out waiting for ' + label)
}
// The command returns by itself. The sync goes on without it.
async function start(peer, ...args) {
  const { stdout } = await runFile(process.execPath, [cli, '--profile', peer.profile, 'sync', peer.folder, ...args, '--json'], {
    timeout: 90000
  })
  return stdout.trim().split('\n').map((line) => JSON.parse(line))
}

test('a shared folder keeps syncing without a window, from the first command on', { skip: !supported, timeout: 240000 }, async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-background-')))
  const [ada, ben] = ['ada', 'ben'].map((name) => ({
    profile: path.join(dir, name),
    folder: path.join(dir, name + ' files')
  }))
  t.after(async () => {
    await Promise.allSettled([ada, ben].map(({ profile }) => run(profile, 'background', '--off')))
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
  })
  await run(ada.profile, 'create', 'Notes')
  const told = await start(ada)
  const background = (events) => events.some((e) => /runs in the background and starts with this computer/.test(e.detail))
  assert.ok(background(told))
  const status = await run(ada.profile, 'status')
  assert.deepEqual([status.syncing, status.background], [true, true])
  await fs.writeFile(path.join(ada.folder, 'one.md'), 'Written after the command had ended.')
  await waitFor(async () => (await run(ada.profile, 'files')).documents.length === 1, 'the first file')
  // Asking again changes nothing.
  assert.ok(background(await start(ada)))
  await assert.rejects(run(ada.profile, 'sync'), { code: 'ALREADY_SYNCING' })

  const { invite } = await run(ada.profile, 'share')
  const join = runFile(process.execPath, [cli, '--profile', ben.profile, 'join', '--json', '--wait', '40'], { timeout: 60000 })
  join.child.stdin.end(invite + '\n')
  await join
  // Ben gets his code and his terminal back before anyone has approved him.
  const [waiting] = await start(ben)
  assert.equal(waiting.event, 'waiting')
  const code = waiting.detail.match(/peer-kb:\S+/)[0]
  assert.equal((await run(ben.profile, 'status')).pending[0].memberCode, code)
  await waitFor(
    () => run(ada.profile, 'approve', code).then(() => true, (e) => e.code !== 'MEMBER_NOT_FOUND' && Promise.reject(e)),
    'approval'
  )
  const received = path.join(ben.folder, 'one.md')
  await waitFor(() => fs.readFile(received, 'utf8').catch(() => ''), 'the file on the other side')

  assert.equal((await run(ben.profile, 'background', '--off')).stopped, true)
  assert.equal((await run(ben.profile, 'status')).syncing, false)
  await run(ben.profile, 'background')
  assert.equal((await run(ben.profile, 'status')).syncing, true)
  // Without a folder there is nothing left to start.
  await run(ben.profile, 'sync', '--off')
  const after = await run(ben.profile, 'status')
  assert.deepEqual([after.syncing, after.background], [false, false])
  assert.equal(await fs.readFile(received, 'utf8'), 'Written after the command had ended.')
})
