import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'

import { newer } from '../dist/update.js'
import { parse } from '../dist/args.js'
import { run, syncer, windows } from './cli-helpers.mjs'

test('versions compare by number', () => {
  assert.ok(newer('0.10.0', '0.9.9'))
  assert.ok(newer('1.0.0', '0.99.99'))
  assert.ok(!newer('0.3.0', '0.3.0'))
  assert.ok(!newer('0.2.9', '0.3.0'))
  assert.equal(parse(['sync', '--auto-update']).req.autoUpdate, true)
  assert.throws(() => parse(['serve', '--auto-update']), { code: 'USAGE' })
})

test('a supervised sync closes with its supervisor', { timeout: 150000 }, async (t) => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-supervise-')))
  const profile = path.join(dir, 'profile')
  const endpoint = path.join(profile, 'endpoint.json')
  let sync
  t.after(async () => {
    await sync?.stop()
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 })
  })
  await run(profile, 'create', 'Supervised')
  for (const signal of windows ? ['SIGKILL'] : ['SIGINT', 'SIGTERM', 'SIGKILL']) {
    sync = await syncer(profile, path.join(dir, 'files'), '--auto-update')
    await sync.until((e) => e.event === 'ready')
    await fs.access(endpoint)
    await sync.stop(signal)
    // The peer removes its endpoint only when it shuts down cleanly.
    for (let i = 0; i < 80 && (await fs.access(endpoint).then(() => true, () => false)); i++) await pause(250)
    await assert.rejects(fs.access(endpoint), { code: 'ENOENT' }, signal)
  }
})
