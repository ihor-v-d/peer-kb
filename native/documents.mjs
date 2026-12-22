import fs from 'bare-fs'
import path from 'bare-path'
import crypto from 'bare-crypto'
import b4a from 'b4a'
import { MAX_KNOWLEDGE_BYTES as MAX_BYTES } from '@qvac/core/rag/limits'
import { Fail, pause } from './errors.mjs'
import { hash, mimeFor, planImport, searchable, stamp } from './import-plan.mjs'
import { asDocument, passages } from './eligibility.mjs'

const INLINE_BYTES = 64 * 1024

export async function search(host, context, args) {
  const until = Date.now() + (args.waitMs ?? 2500)
  // Core rebuilds its loaded set asynchronously, even when the persisted vectors exist.
  let snapshot = await context()
  const { projectId } = snapshot
  while (snapshot.entries.some((e) => !e.loaded && e.status !== 'failed') && Date.now() < until) {
    await pause(Math.min(150, until - Date.now()))
    snapshot = await context()
  }
  const queried = new Set(snapshot.entries.filter((e) => e.loaded).map((e) => e.knowledge.id))
  const scope = 'kb:' + projectId
  let hits = [],
    rebuilding = false
  if (queried.size) {
    const refillPending = async () => {
      // Harness reports pending chunks globally, without identifying which artifacts need vectors.
      const { pending, artifacts } = await host.harness.knowledgeStatus()
      return pending > 0 && artifacts.some((a) => a.scope === scope && a.chunks > 0)
    }
    rebuilding = await refillPending()
    for (;;) {
      while (rebuilding && Date.now() < until) {
        await pause(Math.min(150, until - Date.now()))
        rebuilding = await refillPending()
      }
      const matches = await host.harness.knowledgeSearch({
        text: args.query,
        scopes: [scope],
        k: Math.min(args.limit * 4, 100)
      })
      // A search can itself restart the vector index when the embedding dimensions change.
      rebuilding ||= await refillPending()
      if (matches.length || !rebuilding) hits = matches
      if (!rebuilding || Date.now() >= until) break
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

async function* localInput(item) {
  const { file } = item
  const changed = () => new Fail('FILE_CHANGED', item.name + ' changed. Review it again.')
  if (fs.realpathSync(file) !== file || stamp(fs.lstatSync(file)) !== item.stamp) throw changed()
  const fd = fs.openSync(file, 'r')
  let source
  try {
    if (stamp(fs.fstatSync(fd)) !== item.stamp) throw changed()
    source = fs.createReadStream(file, { fd, highWaterMark: 128 * 1024 })
    yield* source
    if (stamp(fs.lstatSync(file)) !== item.stamp) throw changed()
  } finally {
    if (source) source.destroy()
    else fs.closeSync(fd)
  }
}

async function collectInput(item, stream, keep) {
  if (!Number.isSafeInteger(item.bytes) || item.bytes < 0 || item.bytes > MAX_BYTES)
    throw new Fail('INVALID_FILE', 'Supply a regular file up to 100 MiB.')
  // Hold one document in the worker so the upload and receipt use the very same bytes.
  const data = keep ? b4a.allocUnsafe(item.bytes) : null
  const digest = crypto.createHash('sha256')
  let size = 0
  for await (const bytes of stream) {
    if (size + bytes.length > item.bytes) throw new Fail('FILE_CHANGED', 'The file grew during import.')
    data?.set(bytes, size)
    digest.update(bytes)
    size += bytes.length
  }
  if (size !== item.bytes) throw new Fail('FILE_CHANGED', 'The file changed during import.')
  return { data, digest: digest.digest('hex') }
}

async function upload(engine, projectId, name, fileId, data) {
  const size = data.byteLength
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
      // Core stores a PDF it cannot parse as an unsearchable original, which suits images and archives.
      mimeType: searchable(name, data) ? mimeFor(name) : 'application/pdf',
      totalBytes: size
    })
    const blockSize = 128 * 1024
    for (let offset = 0; offset < size; offset += blockSize) {
      if (!stream.write({ data: data.subarray(offset, offset + blockSize) })) await Promise.race([drained(stream), receipt])
    }
    stream.end()
    await receipt
  } finally {
    stream.destroy()
  }
}

async function settleUploads(engine, projectId, ids) {
  // Closing a one-shot worker during its own claim records an interrupted index.
  const watch = engine.knowledgeBaseWatch({ meshId: projectId })
  try {
    for await (const { entries } of watch) {
      if (
        entries &&
        !entries.some((row) => ids.has(row.knowledge.id) && row.status !== 'ready' && row.status !== 'failed')
      )
        return
    }
  } finally {
    watch.destroy()
  }
}

function importTicket(folder, name, requestId, digest) {
  return folder
    ? 'folder:' + hash(requestId ? ['request', requestId, name] : ['content', name, digest])
    : requestId
}

const requestKey = (projectId, ticket) =>
  crypto.createHash('sha256').update(projectId + '\0' + ticket).digest('hex')

function proposedCap(usedBytes, capBytes, newBytes) {
  const mib = 1024 ** 2
  return newBytes > Math.max(0, capBytes - usedBytes) ? Math.ceil((usedBytes + newBytes) / mib) * mib : null
}

async function importCapacity(plan, args, state, vault, live, input) {
  const { projectId, entries, usedBytes, capBytes } = vault
  const selectedBytes = plan.files.reduce((sum, item) => sum + item.bytes, 0)
  let newBytes = selectedBytes
  const folder = plan.kind === 'folder'
  if (proposedCap(usedBytes, capBytes, selectedBytes) && state.requests && (folder || args.requestId)) {
    const names = new Set(entries.map((entry) => entry.knowledge.fileName))
    for (const item of plan.files) {
      if (!args.requestId && !names.has(item.name)) continue
      // Only a live receipt for this input can save space. Other peers may have files with the same name.
      const digest = args.requestId ? undefined : (await input(item)).digest
      const ticket = importTicket(folder, item.name, args.requestId, digest)
      const old = state.requests[requestKey(projectId, ticket)]
      if (!old) continue
      const alreadySaved = live.has(old.fileId)
      const conflict =
        !alreadySaved && args.requestId &&
        (old.name !== item.name || old.digest !== (await input(item)).digest)
      if (alreadySaved || conflict) newBytes -= item.bytes
    }
  }
  return {
    selectedBytes,
    usedBytes,
    capBytes,
    newBytes,
    proposedBytes: proposedCap(usedBytes, capBytes, newBytes)
  }
}

export async function add(host, context, args, state, save) {
  const vault = await context()
  const { projectId, entries } = vault
  const folderPath = state.folders?.[projectId]
  if (args.sync ? !folderPath : folderPath)
    throw args.sync
      ? new Fail('NO_FOLDER', 'This vault has no synced folder.')
      : new Fail('FOLDER_VAULT', 'This vault only shares its synced folder. Save the file in ' + folderPath)
  if (!args.preview && !args.confirmed && !args.sync && !state.allowed?.includes(projectId))
    throw new Fail('ADD_DISABLED', 'Enable agent imports in this vault with allow-add.')
  const plan = args.prepared || planImport(args.file, host.root, !!args.sync)
  if (args.sync) for (const item of plan.files) item.name = args.saveAs
  const input = (item, keep) => collectInput(item, args.prepared ? host.inputChunks(item.index) : localInput(item), keep)
  const review = hash([projectId, plan.review])
  if (args.review && args.review !== review)
    throw new Fail('SELECTION_CHANGED', 'The selected files changed. Review them again before saving.')
  const existing = new Set(entries.map((row) => row.knowledge.id))
  const { newBytes, ...capacity } = await importCapacity(plan, args, state, vault, existing, input)
  if (args.preview)
    return {
      kind: plan.kind,
      name: plan.name,
      review,
      capacity,
      files: plan.files.map(({ name, bytes }) => ({ name, bytes })),
      skipped: plan.skipped
    }
  const folder = plan.kind === 'folder'
  if (!folder && !plan.files.length) {
    const { name, reason } = plan.skipped[0]
    throw new Fail(
      reason === 'Unsupported by QVAC Core' ? 'KNOWLEDGE_TYPE_UNSUPPORTED' : 'INVALID_FILE',
      name + ' · ' + reason
    )
  }
  if (capacity.proposedBytes) {
    const latest = await host.engine.listKnowledgeBase({ meshId: projectId })
    const needed = proposedCap(latest.usedBytes, latest.capBytes, newBytes)
    if (needed !== null) {
      if (!(args.review || args.sync) || !Number.isSafeInteger(args.growToBytes) || args.growToBytes < needed)
        throw new Fail('VAULT_CAPACITY', 'This selection exceeds the vault limit. Preview it and confirm the increase before saving.')
      await host.engine.setKnowledgeCap({ meshId: projectId, bytes: needed })
      if ((await host.engine.listKnowledgeBase({ meshId: projectId })).capBytes < needed)
        throw new Fail('VAULT_CAPACITY', 'The vault limit did not increase. Check your access and preview again.')
    }
  }
  const receipts = [],
    failed = []
  for (const item of plan.files) {
    try {
      receipts.push(await addFile(host, projectId, item, folder, args, existing, state, save, input))
    } catch (e) {
      if (!folder || e.code === 'CONNECTION_LOST') throw e
      failed.push({ name: item.name, reason: e.message })
    }
  }
  if (args.settleIndex && receipts.length)
    await settleUploads(host.engine, projectId, new Set(receipts.map((r) => r.sourceId)))
  const latest = new Map((await context()).entries.map((row) => [row.knowledge.id, row]))
  const documents = []
  for (const r of receipts) {
    const entry = latest.get(r.sourceId)
    if (entry)
      documents.push({
        projectId,
        requestId: r.ticket,
        accepted: true,
        replicated: 'unverified',
        ...asDocument(entry)
      })
    else if (folder) failed.push({ name: r.name, reason: 'The document is no longer listed.' })
    else throw new Fail('SOURCE_UNAVAILABLE', 'The document is no longer listed.')
  }
  return folder
    ? { kind: 'folder', name: plan.name, projectId, documents, skipped: plan.skipped, failed }
    : documents[0]
}

async function addFile(host, projectId, item, folder, { requestId, sync, fileId: chosenId }, existing, state, save, input) {
  const { name } = item
  const { digest, data } = await input(item, true)
  if (sync) {
    if (!existing.has(chosenId)) await upload(host.engine, projectId, name, chosenId, data)
    return { name, ticket: chosenId, sourceId: chosenId }
  }
  const ticket = importTicket(folder, name, requestId, digest) || crypto.randomUUID()
  const key = requestKey(projectId, ticket)
  const old = state.requests?.[key]
  if (old && (old.digest !== digest || old.name !== name))
    throw new Fail('REQUEST_CONFLICT', 'This request ID belongs to another input.')
  const fileId = old?.fileId || crypto.randomUUID()
  if (!old) {
    state.requests ??= {}
    state.requests[key] = { digest, name, fileId }
    save()
  }
  if (!existing.has(fileId)) {
    await upload(host.engine, projectId, name, fileId, data)
    existing.add(fileId)
  }
  return { name, ticket, sourceId: fileId }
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
  if (
    !args.output && !args.transferOriginal &&
    (k.byteLength > INLINE_BYTES || !/^(text\/|application\/json)/i.test(k.mimeType))
  ) {
    throw new Fail('OUTPUT_REQUIRED', 'Use --output with a new filename to save this original.')
  }
  if (args.transferOriginal &&
      (!Number.isSafeInteger(k.byteLength) || k.byteLength < 0 || k.byteLength > MAX_BYTES))
    throw new Fail('INVALID_FILE', 'The original exceeds the supported size.')
  const tmp = args.output && path.join(path.dirname(args.output), '.peer-kb-' + crypto.randomUUID())
  let fd = tmp ? fs.openSync(tmp, 'wx', 0o600) : null
  let stream
  let timer
  const data = fd === null ? b4a.allocUnsafe(k.byteLength) : null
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
      else data.set(frame.data, count)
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
    const result = { projectId, sourceId: k.id, name: k.fileName, bytes: count, original: 'verified' }
    if (args.transferOriginal) {
      await host.sendOriginal(result, data)
      return result
    }
    return { ...result, ...(args.output ? { output: args.output } : { text: b4a.toString(data, 'utf8') }) }
  } finally {
    clearTimeout(timer)
    stream?.destroy()
    if (fd !== null) fs.closeSync(fd)
    if (tmp) fs.unlinkSync(tmp)
  }
}
