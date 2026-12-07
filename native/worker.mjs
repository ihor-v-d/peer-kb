import fs from 'bare-fs'
import path from 'bare-path'
import process from 'bare-process'
import b4a from 'b4a'
import { openHost } from './host.mjs'
import { session } from './session.mjs'
import { isCoreError } from '@qvac/core/errors'

const root = Bare.argv[2]
const existed = fs.existsSync(path.join(root, 'core'))
let host
function send(packet) {
  process.stdout.write('PEER-KB ' + JSON.stringify(packet) + '\n')
}
function problem(error) {
  const message = String(error.message || error).replace(/(?:peer-kb|qvac):\/\/[^\s]+/gi, '[invite]')
  const named = [
    'KNOWLEDGE_TYPE_UNSUPPORTED',
    'FILE_ID_EXISTS',
    'KNOWLEDGE_NOT_FOUND',
    'PROJECT_NOT_FOUND'
  ].find((name) => isCoreError(error, name))
  const code =
    named || (error.code && String(error.code)) || message.match(/\b[A-Z][A-Z_]{3,}\b/)?.[0] || 'CORE_ERROR'
  return { code, message: message.slice(0, 900) }
}
try {
  host = await openHost(root)
  const run = session(host, root, existed)
  send({ ready: true })
  let buffer = b4a.alloc(0)
  frames: for await (const chunk of process.stdin) {
    buffer = b4a.concat([buffer, chunk])
    let cut
    while ((cut = buffer.indexOf(10)) >= 0) {
      const line = b4a.toString(buffer.subarray(0, cut))
      buffer = buffer.subarray(cut + 1)
      if (!line) continue
      try {
        const message = JSON.parse(line)
        if (message.control === 'close') break frames
        const result = await run(message)
        send({ ok: true, result })
      } catch (error) {
        send({ ok: false, error: problem(error) })
      }
    }
  }
} catch (error) {
  send({ ok: false, error: problem(error) })
  process.exitCode = 1
} finally {
  if (host) {
    await host.close()
    // Native model backends may retain idle handles after the stores have flushed.
    Bare.exit(process.exitCode || 0)
  }
}
