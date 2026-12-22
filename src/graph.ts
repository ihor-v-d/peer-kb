import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Failure, type Request } from './args.js'

type Send = (req: Request) => Promise<unknown>
type Doc = { sourceId: string; name: string; bytes: number; mime: string; indexing: string }
export type Node = { id: number; name: string; bytes: number; url: string | null }
export type Edge = { a: number; b: number; score: number; link: boolean }

const pieceLength = 1400
const neighbours = 3

// A few pieces describe a file well enough to place it: its headings, then samples spread over the text.
export function pieces(name: string, text: string) {
  const title = name.replace(/\.[^./]+$/, '').replace(/[/_-]+/g, ' ')
  const plain = /\.x?html?$/i.test(name)
    ? text.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
    : text
  const body = plain.replace(/\]\([^)]*\)/g, ']').replace(/[ \t]+/g, ' ').trim()
  const headings = body.match(/^#{1,3} .+$/gm)?.map((line) => line.replace(/^#+ /, '')).join('. ') ?? ''
  const count = Math.min(4, Math.ceil(body.length / pieceLength))
  const step = count > 1 ? (body.length - pieceLength) / (count - 1) : 0
  const samples = Array.from({ length: count }, (_, i) => body.slice(Math.round(i * step), Math.round(i * step) + pieceLength))
  return [title + '. ' + headings.slice(0, pieceLength), ...samples]
}

// Links someone wrote: Markdown links, [[wiki links]] and `paths/in/backticks.md`.
export function links(name: string, text: string, names: Map<string, number>) {
  const found = new Set<number>()
  const dir = path.posix.dirname(name)
  const raw = [
    ...Array.from(text.matchAll(/\]\((?![a-z]+:|#)<?([^)>#]+)/gi), (m) => m[1]),
    ...Array.from(text.matchAll(/\[\[([^\]|#]+)/g), (m) => m[1]),
    ...Array.from(text.matchAll(/`([^`\n]{1,200}\.[a-z]{2,5})`/gi), (m) => m[1])
  ]
  for (const item of raw) {
    let target = item.trim()
    try {
      target = decodeURIComponent(target)
    } catch {}
    const base = path.posix.basename(target).toLowerCase()
    const at =
      names.get(path.posix.normalize(path.posix.join(dir, target)).toLowerCase()) ??
      names.get(path.posix.normalize(target).toLowerCase()) ??
      (target.includes('/') ? undefined : (names.get('*/' + base) ?? names.get('*/' + base + '.md')))
    if (at !== undefined) found.add(at)
  }
  return found
}

const dot = (a: number[], b: number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0)
function unit(vector: number[]) {
  const length = Math.sqrt(dot(vector, vector)) || 1
  return vector.map((value) => value / length)
}
const mean = (vectors: number[][]) => vectors[0].map((_, i) => vectors.reduce((sum, v) => sum + v[i], 0) / vectors.length)

// Every text resembles every other a little. Removing the average leaves what is particular to a file.
export function similar(vectors: (number[] | null)[]) {
  const known = vectors.filter((v): v is number[] => !!v)
  const edges = new Map<string, Edge>()
  if (known.length < 2) return []
  const centre = mean(known)
  const own = vectors.map((v) => v && unit(known.length > 3 ? v.map((value, i) => value - centre[i]) : v))
  own.forEach((vector, a) => {
    if (!vector) return
    own
      .flatMap((other, b) => (other && b !== a ? [{ b, score: dot(vector, other) }] : []))
      .sort((x, y) => y.score - x.score)
      .slice(0, neighbours)
      .filter(({ score }, rank) => score > (rank ? 0.25 : 0.1))
      .forEach(({ b, score }) => {
        const [low, high] = a < b ? [a, b] : [b, a]
        edges.set(low + ':' + high, { a: low, b: high, score: Math.round(score * 100) / 100, link: false })
      })
  })
  return [...edges.values()]
}

async function vectorFor(send: Send, project: string, texts: string[]) {
  const vectors: number[][] = []
  for (const query of texts)
    vectors.push(((await send({ command: 'embed', project, query, limit: 5 })) as { vector: number[] }).vector)
  return unit(mean(vectors.map(unit))).map((value) => Math.round(value * 1e4) / 1e4)
}

export async function graph(root: string, req: Request, send: Send, progress: (line: string) => void) {
  const vault = (await send({ command: 'files', project: req.project, from: req.from, limit: 5 })) as {
    vaultId: string
    name: string
    documents: Doc[]
  }
  if (!vault.documents.length) throw new Failure('EMPTY_VAULT', 'Add files to this vault first.')
  const { vaults } = (await send({ command: 'vaults', limit: 5 })) as { vaults: { vaultId: string; folder: string | null }[] }
  const folder = vaults.find((v) => v.vaultId === vault.vaultId)?.folder
  const project = vault.vaultId
  const cacheFile = path.join(root, 'graph', project + '.json')
  // A source ID always names the same bytes, so its vector never goes stale.
  const cache: Record<string, number[]> = JSON.parse(await fs.readFile(cacheFile, 'utf8').catch(() => '{}'))
  const documents = [...vault.documents].sort((a, b) => (a.name < b.name ? -1 : 1))
  const names = new Map<string, number>()
  documents.forEach((d, i) => {
    names.set(d.name.toLowerCase(), i)
    const short = '*/' + path.posix.basename(d.name).toLowerCase()
    // Several files can be called SKILL.md. A bare name only counts when it is unique.
    names.set(short, names.has(short) ? -1 : i)
  })
  for (const [key, value] of names) if (value < 0) names.delete(key)
  const kept: Record<string, number[]> = {}
  const vectors: (number[] | null)[] = []
  const edges = new Map<string, Edge>()
  let fresh = 0
  for (const [i, doc] of documents.entries()) {
    const file = folder ? path.join(folder, ...doc.name.split('/')) : null
    const readable = /^(text\/|application\/json)/.test(doc.mime) || doc.mime === 'application/octet-stream'
    let text = ''
    if (readable && doc.indexing !== 'failed') {
      if (file) text = await fs.readFile(file, 'utf8').catch(() => '')
      else
        text = await send({ command: 'read', project, sourceId: doc.sourceId, waitMs: 3000, limit: 5 }).then(
          (r) => (r as { text: string }).text,
          () => ''
        )
    }
    if (!cache[doc.sourceId]) {
      if (!fresh++) progress('Reading files for the map. The first time takes longer.')
      cache[doc.sourceId] = await vectorFor(send, project, pieces(doc.name, text))
    }
    vectors.push((kept[doc.sourceId] = cache[doc.sourceId]))
    for (const b of links(doc.name, text, names))
      if (b !== i) {
        const [low, high] = i < b ? [i, b] : [b, i]
        edges.set(low + ':' + high, { a: low, b: high, score: 1, link: true })
      }
  }
  for (const edge of similar(vectors)) {
    const key = edge.a + ':' + edge.b
    if (!edges.has(key)) edges.set(key, edge)
  }
  await fs.mkdir(path.dirname(cacheFile), { recursive: true, mode: 0o700 })
  await fs.writeFile(cacheFile, JSON.stringify(kept), { mode: 0o600 })
  const nodes: Node[] = documents.map((d, id) => ({
    id,
    name: d.name,
    bytes: d.bytes,
    url: folder ? pathToFileURL(path.join(folder, ...d.name.split('/'))).href : null
  }))
  const output = req.output ?? path.join(root, 'graph', project + '.html')
  const template = await fs.readFile(new URL('../views/graph.html', import.meta.url), 'utf8')
  const data = JSON.stringify({ vault: vault.name, made: new Date().toISOString(), nodes, edges: [...edges.values()] })
  await fs.writeFile(output, template.replace('/*DATA*/null', () => data.replaceAll('<', '\\u003c')), { mode: 0o600 })
  return { output, files: nodes.length, links: edges.size }
}

export function openFile(file: string) {
  const [command, ...args] =
    process.platform === 'darwin' ? ['open', file] : process.platform === 'win32' ? ['explorer.exe', file] : ['xdg-open', file]
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
}
