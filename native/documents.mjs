import fs from 'bare-fs'
import path from 'bare-path'
import crypto from 'bare-crypto'
import b4a from 'b4a'
import { Fail, pause } from './errors.mjs'

const MAX_BYTES = 100 * 1024 * 1024
const INLINE_BYTES = 64 * 1024
const mimeTypes = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.html': 'text/html',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}

import { asDocument, passages } from './eligibility.mjs'

export async function search(host, context, args) {
  const { projectId } = await context()
  // Core rebuilds its loaded set asynchronously, even when the persisted vectors exist.
  let snapshot = await context()
  const until = Date.now() + (args.waitMs ?? 2500)
  while (snapshot.entries.some((e) => !e.loaded && e.status !== 'failed') && Date.now() < until) {
    await pause(150)
    snapshot = await context()
  }
  const queried = new Set(snapshot.entries.filter((e) => e.loaded).map((e) => e.knowledge.id))
  const scope = 'kb:' + projectId
  let hits = [],
    rebuilding = false
  if (queried.size) {
    for (;;) {
      hits = await host.harness.knowledgeSearch({
        text: args.query,
        scopes: [scope],
        k: Math.min(args.limit * 4, 100)
      })
      if (hits.length) {
        rebuilding = false
        break
      }
      // Core can accept a replicated artifact before the local vector index has refilled it.
      const status = await host.harness.knowledgeStatus()
      rebuilding = status.pending > 0 && status.artifacts.some((a) => a.scope === scope && a.chunks > 0)
      if (!rebuilding || Date.now() >= until) break
      await pause(150)
    }
  }
  const { entries } = await context()
  const pending = entries
    .filter((e) => e.status !== 'failed' && (!e.loaded || !queried.has(e.knowledge.id) || rebuilding))
    .map((e) => e.knowledge.id)
  const failed = entries
    .filter((e) => e.status === 'failed')
    .map((e) => ({ sourceId: e.knowledge.id, reason: e.error || e.reason }))
  return { projectId, hits: passages(projectId, entries, hits, args.limit), pending, failed }
}

function writeAll(fd, bytes) {
  let offset = 0
  while (offset < bytes.length) {
    const n = fs.writeSync(fd, bytes, offset, bytes.length - offset)
    if (!n) throw new Fail('INCOMPLETE_WRITE', 'The output file stopped accepting bytes.')
    offset += n
  }
}

async function stageInput(file, target) {
  const stat = fs.statSync(file)
  if (!stat.isFile() || stat.size > MAX_BYTES)
    throw new Fail('INVALID_FILE', 'Supply a regular file up to 100 MiB.')
  const digest = crypto.createHash('sha256')
  const fd = fs.openSync(target, 'wx', 0o600)
  let size = 0
  try {
    for await (const bytes of fs.createReadStream(file)) {
      size += bytes.length
      if (size > MAX_BYTES) throw new Fail('INVALID_FILE', 'The source exceeds 100 MiB.')
      writeAll(fd, bytes)
      digest.update(bytes)
    }
    const after = fs.statSync(file)
    if (size !== stat.size || size !== after.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Fail('FILE_CHANGED', 'The file changed during import. Retry with a stable copy.')
    }
    return { size, digest: digest.digest('hex') }
  } finally {
    fs.closeSync(fd)
  }
}

async function upload(engine, projectId, name, fileId, staged, size) {
  const stream = engine.uploadKnowledge()
  const receipt = (async () => {
    let last
    for await (const frame of stream) if (frame.knowledge) last = frame.knowledge
    if (!last || last.id !== fileId || last.byteLength !== size)
      throw new Fail('UPLOAD_INCOMPLETE', 'Core did not confirm the entire document.')
    return last
  })()
  receipt.catch(() => {})
  try {
    stream.write({
      meshId: projectId,
      fileId,
      fileName: name,
      mimeType: mimeTypes[path.extname(name).toLowerCase()] || 'application/octet-stream',
      totalBytes: size
    })
    for await (const bytes of fs.createReadStream(staged, { highWaterMark: 128 * 1024 })) {
      if (!stream.write({ data: bytes })) await Promise.race([drained(stream), receipt])
    }
    stream.end()
    await receipt
  } finally {
    stream.destroy()
  }
}

async function settleUpload(engine, projectId, sourceId) {
  // Closing a one-shot worker during its own claim records an interrupted index.
  const watch = engine.knowledgeBaseWatch({ meshId: projectId })
  const settled = async () => {
    for await (const { entries } of watch) {
      const entry = entries?.find((row) => row.knowledge.id === sourceId)
      if (!entry || entry.status === 'ready' || entry.status === 'failed') return
    }
  }
  let timer
  try {
    await Promise.race([
      settled(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 300000)
      })
    ])
  } finally {
    clearTimeout(timer)
    watch.destroy()
  }
}

export async function add(host, context, args, state, save) {
  const { projectId } = await context()
  if (!args.confirmed && !state.allowed?.includes(projectId))
    throw new Fail('ADD_DISABLED', 'Enable agent imports in this vault with allow-add.')
  const name = path.basename(args.file)
  const ticket = args.requestId || crypto.randomUUID()
  const key = crypto
    .createHash('sha256')
    .update(projectId + '\0' + ticket)
    .digest('hex')
  try {
    // Both the receipt digest and Core's upload must refer to the same immutable bytes.
    const { digest, size } = await stageInput(args.file, host.staged)
    const old = state.requests?.[key]
    if (old && (old.digest !== digest || old.name !== name))
      throw new Fail('REQUEST_CONFLICT', 'This request ID belongs to another input.')
    const fileId = old?.fileId || crypto.randomUUID()
    state.requests ??= {}
    state.requests[key] = { digest, name, fileId }
    save()
    const { entries } = await context()
    if (!entries.some((e) => e.knowledge.id === fileId))
      await upload(host.engine, projectId, name, fileId, host.staged, size)
    if (args.settleIndex) await settleUpload(host.engine, projectId, fileId)
    const latest = (await context()).entries.find((e) => e.knowledge.id === fileId)
    if (!latest) throw new Fail('SOURCE_UNAVAILABLE', 'The document is no longer listed.')
    return { projectId, requestId: ticket, accepted: true, replicated: 'unverified', ...asDocument(latest) }
  } finally {
    if (fs.existsSync(host.staged)) fs.unlinkSync(host.staged)
  }
}

function drained(stream) {
  return new Promise((resolve, reject) => {
    const done = () => {
      clean()
      resolve()
    }
    const fail = (err) => {
      clean()
      reject(err)
    }
    const clean = () => {
      stream.off('drain', done)
      stream.off('error', fail)
    }
    stream.once('drain', done)
    stream.once('error', fail)
  })
}

export async function read(host, context, args) {
  const { projectId, entries } = await context()
  const entry = entries.find((e) => e.knowledge.id === args.sourceId)
  if (!entry) throw new Fail('SOURCE_NOT_FOUND', 'No live project document has that ID.')
  const k = entry.knowledge
  if (!args.output && (k.byteLength > INLINE_BYTES || !/^(text\/|application\/json)/i.test(k.mimeType))) {
    throw new Fail('OUTPUT_REQUIRED', 'Use --output with a new filename to save this original.')
  }
  const tmp = args.output && path.join(path.dirname(args.output), '.peer-kb-' + crypto.randomUUID())
  let fd = tmp ? fs.openSync(tmp, 'wx', 0o600) : null
  let stream
  let timer
  const parts = []
  let count = 0
  try {
    stream = host.engine.downloadKnowledge({ meshId: projectId, blobId: k.blobId })
    const iterator = stream[Symbol.asyncIterator]()
    while (true) {
      const idle = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Fail('ORIGINAL_UNAVAILABLE', 'No original data arrived before the timeout.')),
          args.waitMs ?? 30000
        )
      })
      const next = await Promise.race([iterator.next(), idle])
      clearTimeout(timer)
      if (next.done) break
      const frame = next.value
      if (count + frame.data.length > k.byteLength)
        throw new Fail('INCOMPLETE_ORIGINAL', 'The download exceeded its document length.')
      if (fd !== null) writeAll(fd, frame.data)
      else parts.push(frame.data)
      count += frame.data.length
    }
    if (count !== k.byteLength)
      throw new Fail('INCOMPLETE_ORIGINAL', 'The original is only partially available.')
    const still = (await context()).entries.find(
      (e) => e.knowledge.id === k.id && e.knowledge.blobId === k.blobId
    )
    if (!still) throw new Fail('SOURCE_NOT_FOUND', 'The source disappeared during the read.')
    if (fd !== null) {
      fs.closeSync(fd)
      fd = null
      fs.linkSync(tmp, args.output)
    }
    return {
      projectId,
      sourceId: k.id,
      name: k.fileName,
      bytes: count,
      original: 'verified',
      ...(args.output ? { output: args.output } : { text: b4a.toString(b4a.concat(parts), 'utf8') })
    }
  } finally {
    clearTimeout(timer)
    stream?.destroy()
    if (fd !== null) fs.closeSync(fd)
    if (tmp) fs.unlinkSync(tmp)
  }
}
