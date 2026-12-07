import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

export const runFile = promisify(execFile)
export const cli = fileURLToPath(new URL('../bin/peer-kb.js', import.meta.url))
export const windows = process.platform === 'win32'
export async function run(profile, ...args) {
  try {
    const { stdout } = await runFile(process.execPath, [cli, '--profile', profile, ...args, '--json'], {
      timeout: 60000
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
