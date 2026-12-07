import { read } from '../native/documents.mjs'

const k = { id: 's', blobId: 'original', fileName: 'a.txt', mimeType: 'text/plain', byteLength: 3 }
const context = { projectId: 'p', entries: [{ knowledge: k }] }
async function check(kind, expected) {
  let calls = 0
  let closed = false
  const stream = {
    destroy() {
      closed = true
    },
    async *[Symbol.asyncIterator]() {
      if (kind === 'stalled') await new Promise(() => {})
      yield { data: new Uint8Array(kind === 'partial' ? [65] : [65, 66, 67]) }
    }
  }
  const host = { engine: { downloadKnowledge: () => stream } }
  const current = async () => (++calls > 1 && kind === 'withdrawn' ? { ...context, entries: [] } : context)
  try {
    await read(host, current, { sourceId: 's', waitMs: 100, output: Bare.argv[2] })
    throw Error('Read unexpectedly succeeded')
  } catch (e) {
    if (e.code !== expected) throw e
  }
  if (!closed) throw Error('Download stream stayed open')
}
await check('partial', 'INCOMPLETE_ORIGINAL')
await check('stalled', 'ORIGINAL_UNAVAILABLE')
await check('withdrawn', 'SOURCE_NOT_FOUND')
