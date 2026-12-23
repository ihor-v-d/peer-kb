import { spawn } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Failure } from './args.js'

const releases = 'https://github.com/ihor-v-d/peer-kb/releases'
const home = fileURLToPath(new URL('..', import.meta.url))
const hour = 3600 * 1000
type Report = (detail: string, problem?: boolean) => void

export const installedVersion = async (): Promise<string> =>
  JSON.parse(await fs.readFile(path.join(home, 'package.json'), 'utf8')).version

export function newer(candidate: string, current: string) {
  const a = candidate.split('.').map(Number)
  const b = current.split('.').map(Number)
  const at = [0, 1, 2].find((i) => a[i] !== b[i])
  return at !== undefined && a[at] > b[at]
}

const archive = (version: string) => `${releases}/download/v${version}/peer-kb-${version}.tgz`
async function head(url: string) {
  const reply = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(20000) })
  return { status: reply.status, location: reply.headers.get('location') ?? '' }
}
// The package is attached only after the release's tests pass, so a release without one is not ready.
export async function latestVersion() {
  const version = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec((await head(releases + '/latest')).location)?.[1]
  return version && (await head(archive(version))).status < 400 ? version : null
}

function npm(...args: string[]) {
  const bin = path.dirname(process.execPath)
  const cli = [
    path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ].find((file) => existsSync(file))
  const job = cli
    ? spawn(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    : spawn('npm', args, { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', windowsHide: true })
  return new Promise<string>((resolve, reject) => {
    let out = ''
    let log = ''
    job.stdout.on('data', (data) => (out += data))
    job.stderr.on('data', (data) => (log = (log + data).slice(-600)))
    job.on('error', reject)
    job.on('close', (code) =>
      code ? reject(new Failure('UPDATE_FAILED', 'npm could not install the update. ' + log.trim())) : resolve(out.trim())
    )
  })
}

export async function update(report: Report) {
  const from = await installedVersion()
  const to = await latestVersion()
  if (!to || !newer(to, from)) return { version: from, updated: false }
  const root = await fs.realpath(await npm('root', '--global')).catch(() => '')
  if (path.relative(root, await fs.realpath(home)) !== 'peer-kb')
    throw new Failure('UPDATE_UNAVAILABLE', 'Only a global npm installation can update itself.')
  report('Updating from ' + from + ' to ' + to)
  await npm('install', '--global', '--no-audit', '--no-fund', archive(to))
  const version = await installedVersion()
  if (version !== to) throw new Failure('UPDATE_FAILED', 'npm left version ' + version + ' in place.')
  report('Updated to ' + version)
  return { version, updated: true }
}

// Windows locks the native files of a running peer, so this process holds none of them. It stops the
// peer, lets npm replace the package, and starts the new version.
export async function autoUpdate(
  args: string[],
  report: Report,
  { atStart = true, every = 6 * hour, retry = hour, stopFile = '' } = {}
) {
  let job: ReturnType<typeof spawn> | undefined
  let stopping = false
  let wake = () => {}
  const quit = () => {
    stopping = true
    if (job?.connected) job.send('stop')
    wake()
  }
  process.on('SIGINT', quit).on('SIGTERM', quit)
  // Windows has no signal that lets a hidden process close cleanly.
  const asked = stopFile ? setInterval(() => existsSync(stopFile) && !stopping && quit(), 1000) : undefined
  const attempt = async () => {
    try {
      await update(report)
      return true
    } catch (e) {
      report((e as Error).message, true)
      return false
    }
  }
  const available = async () => {
    const latest = await latestVersion().catch(() => null)
    return !!latest && newer(latest, await installedVersion())
  }
  try {
    let healthy = atStart ? await attempt() : true
    while (!stopping) {
      const current = spawn(process.execPath, [path.join(home, 'bin', 'peer-kb.js'), ...args], {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        // Without a console of its own to share, a hidden parent would make Windows open one.
        windowsHide: !!stopFile
      })
      job = current
      let code: number | null = null
      const ended = new Promise<void>((resolve) => {
        current.once('error', () => resolve())
        current.once('exit', (value) => {
          code = value ?? 1
          resolve()
          wake()
        })
      })
      let ready = false
      while (!ready && code === null && !stopping) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, healthy ? every : retry)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        healthy = true
        ready = code === null && !stopping && (await available())
      }
      if (ready && current.connected) current.send('stop')
      const force = setTimeout(() => current.kill('SIGKILL'), 45000)
      await ended
      clearTimeout(force)
      if (!ready) {
        if (!stopFile || stopping) return code ?? 0
        report('Sync stopped. It starts again in a minute', true)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 60000)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        continue
      }
      healthy = await attempt()
    }
    return 0
  } finally {
    clearInterval(asked)
    process.off('SIGINT', quit).off('SIGTERM', quit)
  }
}
