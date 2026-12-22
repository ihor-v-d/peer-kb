export function asDocument(entry, cache = []) {
  const k = entry.knowledge
  const hint = cache.find((f) => f.blobId === k.blobId && !f.chatId && !f.cleared)
  return {
    sourceId: k.id,
    name: k.fileName,
    mime: k.mimeType,
    bytes: k.byteLength,
    createdAt: k.createdAt,
    indexing: entry.status,
    localIndex: entry.loaded ? 'loaded' : 'pending',
    original: hint ? 'cache-recorded' : 'unverified',
    reason: entry.error || entry.reason || null
  }
}

export function liveEntries(entries) {
  return (entries || []).filter((e) => !e.knowledge.chatId && !e.knowledge.deletedAt)
}

export function passages(projectId, entries, hits, limit) {
  const live = new Map(
    liveEntries(entries)
      .filter((e) => e.loaded)
      .map((e) => [e.knowledge.id, e.knowledge])
  )
  return hits
    .flatMap((hit) => {
      const m = hit.metadata || {}
      const k = live.get(m.attachmentId)
      if (
        !k ||
        m.chatId ||
        typeof m.artifactId !== 'string' ||
        hit.scope !== 'kb:' + projectId ||
        hit.artifactId !== projectId + '/' + m.artifactId ||
        (m.blobId && m.blobId !== k.blobId)
      )
        return []
      return [
        {
          projectId,
          sourceId: k.id,
          name: k.fileName,
          chunkId: hit.chunkId,
          chunkIndex: Number.isInteger(m.chunkIndex) ? m.chunkIndex : null,
          page: Number.isInteger(m.page) && m.page > 0 ? m.page : null,
          score: hit.score,
          excerpt: hit.text
        }
      ]
    })
    .slice(0, limit)
}
