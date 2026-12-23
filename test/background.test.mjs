import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'

import { parse } from '../dist/args.js'
import { entryName, launchAgent, runEntry } from '../dist/background.js'

const standard = path.join(os.homedir(), '.peer-kb')

test('each profile has its own start entry', () => {
  assert.equal(entryName(standard), 'peer-kb')
  assert.match(entryName('/work/profile'), /^peer-kb-[a-f0-9]{8}$/)
  assert.notEqual(entryName('/work/profile'), entryName('/work/other'))
})

test('the Windows entry quotes its paths and fits the registry limit', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe'
  const file = 'C:\\Users\\A Rather Long Name\\AppData\\Roaming\\npm\\node_modules\\peer-kb\\bin\\peer-kb.js'
  const entry = runEntry(standard, node, file)
  assert.equal(entry, `"${node}" "${file}" background --login`)
  assert.ok(entry.length < 260)
  assert.ok(runEntry('/work/profile', node, file).endsWith(' --profile "/work/profile"'))
})

test('the Mac entry escapes paths and keeps npm reachable for updates', () => {
  const text = launchAgent('/Users/a & b/<kb>', '/opt/node/bin/node', '/opt/peer-kb.js', '127.0.0.1:49737')
  assert.match(text, /<string>\/Users\/a &amp; b\/&lt;kb&gt;<\/string>/)
  assert.match(text, /<string>\/opt\/node\/bin:\/usr\/bin/)
  assert.match(text, /<key>PEER_KB_BOOTSTRAP<\/key><string>127\.0\.0\.1:49737</)
  assert.doesNotMatch(launchAgent('/p', '/n/node', '/f'), /BOOTSTRAP/)
})

test('a chosen folder goes to the background unless this run was asked to stay', () => {
  const asked = (...args) => !!parse(['sync', ...args]).req.foreground
  assert.equal(asked('notes'), false)
  for (const flag of ['--foreground', '--grow', '--allow-deletes', '--auto-update']) assert.equal(asked('notes', flag), true)
})
