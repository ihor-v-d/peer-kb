import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

export const runFile = promisify(execFile)
export const cli = fileURLToPath(new URL('../bin/peer-kb.js', import.meta.url))
export const windows = process.platform === 'win32'
export const run = (profile, ...args) => runIn(undefined, profile, ...args)
export async function runIn(cwd, profile, ...args) {
  try {
    const { stdout } = await runFile(process.execPath, [cli, '--profile', profile, ...args, '--json'], {
      cwd,
      timeout: 180000 // The first search or import on a new machine downloads the embedding model.
    })
    return JSON.parse(stdout)
  } catch (e) {
    if (e.stderr?.trim().startsWith('{')) Object.assign(e, JSON.parse(e.stderr).error)
    throw e
  }
}
export async function owner(profile) {
  const job = spawn(process.execPath, [cli, '--profile', profile, 'serve', '--json'], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  job.stderr.on('data', (data) => {
    log += data
  })
  const ended = new Promise((resolve) => job.on('exit', resolve))
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Foreground peer did not start: ' + log)), 40000)
        timer.unref()
        job.stdout.once('data', (data) => {
          clearTimeout(timer)
          try {
            assert.equal(JSON.parse(data).serving, true)
            resolve()
          } catch (e) {
            reject(e)
          }
        })
      }),
      ended.then(() => {
        throw Error('Peer exited before readiness: ' + log)
      })
    ])
  } catch (e) {
    job.kill()
    throw e
  }
  return async () => {
    job.kill(windows ? 'SIGKILL' : 'SIGTERM')
    await ended
  }
}
export async function syncer(profile, folder, ...args) {
  const job = spawn(process.execPath, [cli, '--profile', profile, 'sync', ...(folder ? [folder, '--foreground'] : []), ...args, '--json'], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const events = []
  let log = ''
  let rest = ''
  let check = () => {}
  job.stderr.on('data', (data) => (log += data))
  job.stdout.setEncoding('utf8').on('data', (data) => {
    const lines = (rest + data).split('\n')
    rest = lines.pop()
    events.push(...lines.map((line) => JSON.parse(line)))
    check()
  })
  let exited = false
  const ended = new Promise((resolve) => job.on('close', () => resolve((exited = true))))
  void ended.then(() => check())
  const until = async (match, times = 1, timeout = 90000) => {
    let timer
    try {
      await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Sync event missing. Seen: ' + JSON.stringify(events) + log)), timeout)
        check = () => {
          if (events.filter(match).length >= times) resolve()
          else if (exited) reject(new Error('Sync stopped: ' + log))
        }
        check()
      })
    } finally {
      clearTimeout(timer)
      check = () => {}
    }
  }
  const sync = {
    events,
    until,
    async stop(signal = windows ? 'SIGKILL' : 'SIGINT') {
      if (!exited) job.kill(signal)
      await ended
    }
  }
  try {
    await until((e) => e.event)
  } catch (e) {
    await sync.stop()
    throw e
  }
  return sync
}
