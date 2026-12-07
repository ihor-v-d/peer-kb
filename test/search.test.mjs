import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runFile } from './cli-helpers.mjs'

async function run(scenario) {
  const bare = fileURLToPath(new URL('../native/node_modules/bare-runtime/bin/bare', import.meta.url))
  const fixture = fileURLToPath(new URL('./search-fixture.mjs', import.meta.url))
  const { stdout } = await runFile(process.execPath, [bare, fixture, scenario], { timeout: 10000 })
  return JSON.parse(stdout)
}

test('zero-wait search returns eligible hits and reports uncertain coverage during a vector refill', async () => {
  const { hits, pending } = await run('partial')
  assert.deepEqual(hits.map((hit) => hit.sourceId), ['first'])
  assert.deepEqual(pending, ['first', 'second', 'unloaded'])
})

test('search includes newly refilled matches before declaring coverage complete', async () => {
  const { hits, pending } = await run('complete')
  assert.deepEqual(hits.map((hit) => hit.sourceId), ['second', 'first'])
  assert.deepEqual(pending, [])
})

test('a refill that outlasts the wait returns the matches available by the deadline', async () => {
  const { hits, pending } = await run('timeout')
  assert.deepEqual(hits.map((hit) => hit.sourceId), ['second', 'first'])
  assert.deepEqual(pending, ['first', 'second', 'third'])
})

test('a vault revoked during search cannot return cached hits', async () => {
  await assert.rejects(run('revoked'), /Vault membership was revoked/)
})
