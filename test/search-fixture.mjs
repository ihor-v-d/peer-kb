import { search } from '../native/documents.mjs'

const scenario = Bare.argv[2]
const sourceIds = scenario === 'timeout' ? ['first', 'second', 'third'] : ['first', 'second']
const waitMs = scenario === 'complete' ? 1000 : scenario === 'timeout' ? 300 : 0
const entry = (id, loaded = true) => ({
  knowledge: { id, fileName: id + '.txt', blobId: id },
  loaded,
  status: loaded ? 'ready' : 'indexing'
})
const hit = (id, score) => ({
  scope: 'kb:p',
  artifactId: 'p/' + id,
  chunkId: id + ':0',
  text: id,
  score,
  metadata: { attachmentId: id, artifactId: id, blobId: id }
})

let searched = false
let statusReads = 0
let secondReady = false
const harness = {
  async knowledgeStatus() {
    if (++statusReads === 2 && waitMs) secondReady = true
    return {
      pending: sourceIds.length - (secondReady ? 2 : 1),
      artifacts: sourceIds.map((id) => ({ artifactId: 'p/' + id, scope: 'kb:p', chunks: 1 }))
    }
  },
  async knowledgeSearch() {
    searched = true
    return [
      ...(secondReady ? [hit('second', 0.9)] : []),
      hit('first', 0.8),
      hit('unloaded', 0.7),
      hit('removed', 0.6)
    ]
  }
}
async function context() {
  if (scenario === 'revoked' && searched) throw Error('Vault membership was revoked')
  const entries = sourceIds.map((id) => entry(id))
  if (!waitMs) entries.push(entry('unloaded', false))
  if (!searched) entries.push(entry('removed'))
  return { projectId: 'p', entries }
}

const result = await search({ harness }, context, { query: 'question', limit: 5, waitMs })
console.log(JSON.stringify(result))
