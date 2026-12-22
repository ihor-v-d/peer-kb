import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { latestVersion } from '../dist/update.js'

const windows = process.platform === 'win32'
const repo = fileURLToPath(new URL('..', import.meta.url))

// An installed copy that claims to be older replaces itself with the published release while it syncs.
test('a running sync updates itself from the latest release', { timeout: 900000 }, async (t) => {
  // Unpacking the native engine takes minutes on Windows. The marks show a stall apart from a slow disk.
  const began = Date.now()
  const mark = (step) => console.error(Math.round((Date.now() - began) / 1000) + 's · ' + step)
  // A package can take a few minutes to become visible after its release.
  let latest = await latestVersion()
  for (let i = 0; !latest && i < 30; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10000))
    latest = await latestVersion()
  }
  assert.ok(latest, 'a published release with its package')
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-update-')))
  const [stage, prefix, profile, folder] = ['stage', 'prefix', 'profile', 'files'].map((n) => path.join(dir, n))
  const env = { ...process.env, npm_config_prefix: prefix }
  const npm = (...args) => execFileSync('npm', args, { env, shell: windows, cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const manifest = JSON.parse(await fs.readFile(path.join(repo, 'package.json'), 'utf8'))
  await fs.mkdir(prefix)
  await fs.mkdir(folder)
  await fs.mkdir(path.join(stage, 'native'), { recursive: true })
  for (const name of ['bin', 'dist', 'skills']) await fs.cp(path.join(repo, name), path.join(stage, name), { recursive: true })
  for (const name of await fs.readdir(path.join(repo, 'native')))
    if (name !== 'node_modules') await fs.cp(path.join(repo, 'native', name), path.join(stage, 'native', name))
  await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify({ ...manifest, version: '0.0.1' }))
  npm('pack', './stage', '--ignore-scripts', '--silent')
  npm('install', '--global', '--no-audit', '--no-fund', './peer-kb-0.0.1.tgz')
  const home = path.join(prefix, windows ? '' : 'lib', 'node_modules', 'peer-kb')
  const version = async () => JSON.parse(await fs.readFile(path.join(home, 'package.json'), 'utf8')).version
  assert.equal(await version(), '0.0.1')
  mark('older copy installed')
  const cli = path.join(home, 'bin', 'peer-kb.js')
  execFileSync(process.execPath, [cli, '--profile', profile, 'create', 'Update', '--json'], { env })

  // The first check comes late enough for the peer to be serving, with its native files in use.
  const driver = `import(${JSON.stringify(pathToFileURL(path.join(home, 'dist', 'update.js')).href)}).then(({ autoUpdate }) =>
    autoUpdate(${JSON.stringify(['--profile', profile, 'sync', folder, '--json'])},
      (detail, problem) => console.log(JSON.stringify({ update: detail, problem })), { atStart: false, every: ${windows ? 40000 : 12000} }))`
  const job = spawn(process.execPath, ['-e', driver], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: !windows })
  const ended = new Promise((resolve) => job.once('close', resolve))
  t.after(async () => {
    if (windows) execFileSync('taskkill', ['/PID', String(job.pid), '/T', '/F'], { stdio: 'ignore' })
    else process.kill(-job.pid, 'SIGKILL')
    await ended
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
  })
  const events = []
  let log = ''
  let rest = ''
  job.stderr.on('data', (data) => (log += data))
  job.stdout.setEncoding('utf8').on('data', (data) => {
    const lines = (rest + data).split('\n')
    rest = lines.pop()
    for (const line of lines) {
      events.push(JSON.parse(line))
      mark(line)
    }
  })
  const until = async (match, label, from = 0) => {
    for (let i = 0; i < 2700; i++) {
      const at = events.findIndex((e, index) => index >= from && match(e))
      if (at >= 0) return at + 1
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    throw new Error('Missing ' + label + '. Seen: ' + JSON.stringify(events) + log.slice(-1500))
  }
  const before = await until((e) => e.event === 'ready', 'the first sync')
  const updated = await until((e) => e.update === 'Updated to ' + latest, 'the update', before)
  assert.equal(await version(), latest)
  const again = await until((e) => e.event === 'ready', 'the restarted sync', updated)
  await fs.writeFile(path.join(folder, 'after.md'), 'Written after the update.')
  await until((e) => e.event === 'sent' && e.name === 'after.md', 'a file sent by the new version', again)
  assert.deepEqual(events.filter((e) => e.problem || e.event === 'problem'), [])
})
