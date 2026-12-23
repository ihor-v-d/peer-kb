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
  if (isCoreError(error, 'BLOB_UNAVAILABLE'))
    return { code: 'ORIGINAL_UNAVAILABLE', message: 'Nobody online has the content of this file right now.' }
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
async function* requests() {
  let buffer = b4a.alloc(0)
  for await (const chunk of process.stdin) {
    buffer = b4a.concat([buffer, chunk])
    let cut
    while ((cut = buffer.indexOf(10)) >= 0) {
      const line = b4a.toString(buffer.subarray(0, cut))
      buffer = buffer.subarray(cut + 1)
      if (line) yield JSON.parse(line)
    }
  }
}
try {
  host = await openHost(root)
  const input = requests()
  async function nextTransferFrame() {
    const { value } = await input.next()
    if (!value || value.ok === false)
      throw Object.assign(new Error(value?.error?.message || 'Transfer interrupted.'), {
        code: value?.error?.code || 'CONNECTION_LOST'
      })
    return value
  }
  host.inputChunks = async function* (index) {
    send({ input: index })
    for (;;) {
      const frame = await nextTransferFrame()
      if (frame.ok) return
      yield b4a.from(frame.data, 'base64')
    }
  }
  host.sendOriginal = async (result, data) => {
    send({ original: { result } })
    await nextTransferFrame()
    const blockSize = 128 * 1024
    for (let at = 0; at < data.length; at += blockSize) {
      send({ original: { data: b4a.toString(data.subarray(at, at + blockSize), 'base64') } })
      await nextTransferFrame()
    }
  }
  const run = session(host, root, existed)
  send({ ready: true })
  for await (const message of input) {
    if (message.control === 'close') break
    try {
      send({ ok: true, result: await run(message) })
    } catch (error) {
      send({ ok: false, error: problem(error) })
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
