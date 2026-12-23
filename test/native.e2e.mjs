import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { runFile, cli, windows, run, owner } from './cli-helpers.mjs'

test(
  'real Core accepts an eligible upload and preserves read/export/idempotency boundaries',
  { timeout: 140000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-test-'))
    const profile = path.join(dir, 'profile')
    let stop = await owner(profile)
    t.after(async () => {
      await stop?.()
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })
    const init = await run(profile, 'init', '--workspace', 'Contract workspace', '--project', 'No chats')
    assert.ok(init.projectId)
    assert.equal((await run(profile, 'projects')).projects[0].projectId, init.projectId)
    assert.deepEqual((await run(profile, 'search', 'a query')).hits, [])
    const dir2 = path.join(dir, 'other')
    await fs.mkdir(dir2)
    const file = path.join(dir, 'sample.txt'),
      other = path.join(dir2, 'sample.txt')
    await fs.writeFile(file, Buffer.from('Expense form. '.repeat(5100)))
    await fs.writeFile(other, Buffer.from('Other expense form.'))
    await assert.rejects(run(profile, 'add', file), { code: 'ADD_DISABLED' })
    await assert.rejects(run(profile, 'list', '--project', '0'.repeat(64)), { code: 'PROJECT_UNAVAILABLE' })
    await run(profile, 'allow-add')
    const [a, b] = await Promise.all([
      run(profile, 'add', file, '--request-id', 'same'),
      run(profile, 'add', file, '--request-id', 'same')
    ])
    assert.equal(a.sourceId, b.sourceId)
    await assert.rejects(run(profile, 'add', other, '--request-id', 'same'), { code: 'REQUEST_CONFLICT' })
    const c = await run(profile, 'add', other)
    assert.notEqual(a.sourceId, c.sourceId)
    assert.equal((await run(profile, 'list')).documents.length, 2)
    await assert.rejects(run(profile, 'read', a.sourceId), { code: 'OUTPUT_REQUIRED' })
    await assert.rejects(run(profile, 'read', 'does-not-exist'), { code: 'SOURCE_NOT_FOUND' })
    const output = path.join(dir, 'original.bin')
    const saved = await run(profile, 'read', a.sourceId, '--output', output)
    assert.equal(saved.original, 'verified')
    assert.deepEqual(await fs.readFile(file), await fs.readFile(output))
    await assert.rejects(run(profile, 'read', c.sourceId, '--output', output), { code: 'EEXIST' })
    assert.deepEqual(await fs.readFile(file), await fs.readFile(output))
    assert.equal((await fs.readdir(dir)).filter((n) => n.startsWith('.peer-kb-')).length, 0)
    await run(profile, 'allow-add', '--off')
    await assert.rejects(run(profile, 'add', other), { code: 'ADD_DISABLED' })
    await stop()
    stop = undefined
    // Windows can take a moment to reap the worker after the parent is terminated.
    if (windows) await pause(500)
    const cold = await run(profile, 'list')
    assert.equal(cold.documents.length, 2)
    assert.equal(cold.projectId, init.projectId)
  }
)
test('agent skill installation preserves user edits and supports both clients', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-skill-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const env = {
    ...process.env,
    CODEX_HOME: path.join(dir, 'codex'),
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
    HOME: dir,
    USERPROFILE: dir
  }
  for (const name of ['codex', 'claude', 'cherry']) {
    const args = [cli, 'skill', 'install', name, '--json']
    const result = await runFile(process.execPath, args, { env })
    const dest = JSON.parse(result.stdout).path
    assert.match(await fs.readFile(dest, 'utf8'), /name: peer-kb/)
    await runFile(process.execPath, args, { env })
    await fs.writeFile(dest, 'user edit')
    await assert.rejects(
      runFile(process.execPath, args, { env }),
      (e) => JSON.parse(e.stderr).error.code === 'SKILL_EXISTS'
    )
    assert.equal(await fs.readFile(dest, 'utf8'), 'user edit')
  }
})
test('partial, stalled and withdrawn originals close streams and leave no file behind', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-partial-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const { createRequire } = await import('node:module')
  const require = createRequire(new URL('../native/package.json', import.meta.url))
  const job = require('bare-runtime/spawn')({
    args: [fileURLToPath(new URL('./read-fixture.mjs', import.meta.url)), path.join(dir, 'result')],
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  job.stderr.on('data', (d) => {
    log += d
  })
  const [exitCode] = await once(job, 'exit')
  assert.equal(exitCode, 0, log)
  assert.deepEqual(await fs.readdir(dir), [])
})
