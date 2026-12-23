import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, openSync, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Failure } from './args.js'
import { syncing } from './sync.js'

const run = promisify(execFile)
const script = fileURLToPath(new URL('../bin/peer-kb.js', import.meta.url))
const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export const supported = process.platform === 'darwin' || process.platform === 'win32'
const isDefault = (root: string) => root === path.join(os.homedir(), '.peer-kb')
// Each profile starts on its own, so a second profile does not replace the first.
export const entryName = (root: string) =>
  'peer-kb' + (isDefault(root) ? '' : '-' + createHash('sha256').update(root).digest('hex').slice(0, 8))
export const stopFile = (root: string) => path.join(root, 'sync', 'stop')

const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
export function launchAgent(root: string, node: string, file: string, bootstrap?: string) {
  const strings = (values: string[]) => values.map((v) => '    <string>' + escape(v) + '</string>\n').join('')
  const log = escape(path.join(root, 'sync.log'))
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label(root)}</string>
  <key>ProgramArguments</key>
  <array>
${strings([node, file, 'sync', '--background', '--profile', root])}  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${escape(path.dirname(node))}:/usr/bin:/bin:/usr/sbin:/sbin</string>
${bootstrap ? '    <key>PEER_KB_BOOTSTRAP</key><string>' + escape(bootstrap) + '</string>\n' : ''}  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>ExitTimeOut</key><integer>40</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`
}
const label = (root: string) => 'io.github.ihor-v-d.' + entryName(root)
const plist = (root: string) => path.join(os.homedir(), 'Library', 'LaunchAgents', label(root) + '.plist')

// Windows opens a console for this entry at sign-in. It starts the hidden process and closes at once.
export const runEntry = (root: string, node: string, file: string) =>
  `"${node}" "${file}" background --login` + (isDefault(root) ? '' : ` --profile "${root}"`)

export async function enabled(root: string) {
  if (process.platform === 'darwin') return existsSync(plist(root))
  if (process.platform !== 'win32') return false
  return run('reg', ['query', runKey, '/v', entryName(root)], { windowsHide: true }).then(() => true, () => false)
}

async function until(done: () => Promise<boolean>, seconds: number) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(700)) if (await done()) return true
  return false
}
async function launchctl(...args: string[]) {
  return run('launchctl', args)
}

export function startHidden(root: string) {
  const log = openSync(path.join(root, 'sync.log'), 'a')
  // The home directory is a safe place to stay. Windows would keep any other directory from being deleted.
  spawn(process.execPath, [script, 'sync', '--background', '--profile', root], {
    cwd: os.homedir(), detached: true, windowsHide: true, stdio: ['ignore', log, log]
  }).unref()
  closeSync(log)
}

export async function enable(root: string) {
  if (!supported)
    throw new Failure('BACKGROUND_UNAVAILABLE', 'Start peer-kb sync --auto-update from your service manager on this system.')
  await fs.mkdir(path.join(root, 'sync'), { recursive: true, mode: 0o700 })
  await fs.rm(stopFile(root), { force: true })
  const failed = (e: unknown) =>
    new Failure('BACKGROUND_FAILED', 'The automatic start could not be set up. ' + String((e as { stderr?: string }).stderr || (e as Error).message).trim())
  const other = await syncing(root)
  if (process.platform === 'darwin') {
    const file = plist(root)
    const domain = 'gui/' + process.getuid!()
    await fs.mkdir(path.dirname(file), { recursive: true })
    const contents = launchAgent(root, process.execPath, script, process.env.PEER_KB_BOOTSTRAP)
    const loaded = await launchctl('print', domain + '/' + label(root)).then(() => true, () => false)
    if (loaded && (await fs.readFile(file, 'utf8').catch(() => '')) === contents) return
    if (loaded) await launchctl('bootout', domain + '/' + label(root)).catch(() => {})
    await fs.writeFile(file, contents)
    let problem: unknown
    // The previous job can need a moment to leave after bootout.
    const started = await until(
      () => launchctl('bootstrap', domain, file).then(() => true, (e) => ((problem = e), false)),
      loaded ? 45 : 4
    )
    if (!started) throw failed(problem)
  } else {
    await run('reg', ['add', runKey, '/v', entryName(root), '/t', 'REG_SZ', '/d', runEntry(root, process.execPath, script), '/f'], {
      windowsHide: true
    }).catch((e) => {
      throw failed(e)
    })
    if (!other) startHidden(root)
  }
  if (!other && !(await until(() => syncing(root), 60)))
    throw new Failure('BACKGROUND_FAILED', 'Sync did not start. See ' + path.join(root, 'sync.log'))
}

export async function disable(root: string) {
  if (!(await enabled(root))) return false
  if (process.platform === 'darwin') {
    await launchctl('bootout', 'gui/' + process.getuid!() + '/' + label(root)).catch(() => {})
    await fs.rm(plist(root), { force: true })
  } else {
    await run('reg', ['delete', runKey, '/v', entryName(root), '/f'], { windowsHide: true })
    await fs.writeFile(stopFile(root), '')
  }
  await until(async () => !(await syncing(root)), 50)
  await fs.rm(stopFile(root), { force: true })
  return true
}

// A window opened as administrator starts programs that normal ones, such as an agent, may not talk to.
export async function elevated() {
  if (process.platform !== 'win32') return false
  return run('whoami', ['/groups'], { windowsHide: true }).then(({ stdout }) => stdout.includes('S-1-16-12288'), () => false)
}
