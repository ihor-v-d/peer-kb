import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { graph, links, pieces, similar } from '../dist/graph.js'
import { parse } from '../dist/args.js'

test('files connect by written links and by meaning, and unchanged files are not read again', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-graph-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const folder = path.join(dir, 'files')
  const texts = {
    'README.md': 'Start with `ferry/plan one.md`.',
    'ferry/plan one.md': 'ferry ferry harbour',
    'ferry/crew.md': 'ferry harbour harbour',
    'bread/rye.md': 'bread bread oven',
    'bread/wheat.md': 'bread oven oven',
    'x</script><img src=x onerror=alert(1)>.md': 'oven'
  }
  const windows = process.platform === 'win32'
  const documents = Object.entries(texts).map(([name, text], i) => ({
    sourceId: 'id' + i, name, bytes: text.length, mime: 'text/markdown', indexing: 'ready'
  }))
  for (const [name, text] of Object.entries(texts)) {
    if (windows && /[<>]/.test(name)) continue
    if (name.includes('/script')) continue
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await fs.writeFile(path.join(folder, name), text)
  }
  let embedded = 0
  const words = ['ferry', 'harbour', 'bread', 'oven', 'start']
  const send = async (req) => {
    if (req.command === 'files') return { vaultId: 'v', name: 'Notes', documents }
    if (req.command === 'vaults') return { vaults: [{ vaultId: 'v', folder }] }
    assert.equal(req.command, 'embed')
    embedded++
    return { vector: words.map((w) => req.query.toLowerCase().split(w).length - 1 + 0.1) }
  }
  const output = path.join(dir, 'map.html')
  const made = await graph(dir, { command: 'graph', output, limit: 5 }, send, () => {})
  assert.equal(made.files, 6)
  const page = await fs.readFile(output, 'utf8')
  assert.equal(page.match(/<\/script>/g).length, 1, 'a file name cannot close the script')
  const data = JSON.parse(page.match(/^const data = (.*)$/m)[1])
  const at = (name) => data.nodes.find((n) => n.name === name).id
  const edge = (a, b) => data.edges.find((e) => [e.a, e.b].sort().join() === [at(a), at(b)].sort().join())
  assert.equal(edge('README.md', 'ferry/plan one.md').link, true)
  assert.equal(edge('ferry/plan one.md', 'ferry/crew.md').link, false)
  assert.ok(edge('bread/rye.md', 'bread/wheat.md').score > 0.5)
  assert.equal(edge('ferry/crew.md', 'bread/rye.md'), undefined)
  assert.match(data.nodes[at('ferry/plan one.md')].url, /^file:.*plan%20one\.md$/)
  const first = embedded
  documents[1] = { ...documents[1], sourceId: 'changed' }
  await graph(dir, { command: 'graph', output, limit: 5 }, send, () => {})
  assert.ok(embedded > first && embedded - first <= 2)
  await assert.rejects(
    graph(dir, { command: 'graph', limit: 5 }, async () => ({ documents: [] }), () => {}),
    { code: 'EMPTY_VAULT' }
  )
})

test('links resolve inside the folder and bare names must be unique', () => {
  const names = new Map([['a/one.md', 0], ['a/b/two.md', 1], ['*/two.md', 1], ['three.md', 2], ['*/three.md', 2]])
  const text = '[x](../one.md) [[three]] `two.md` [web](https://example.com/one.md) [up](../../../one.md) [here](#one)'
  assert.deepEqual([...links('a/b/note.md', text, names)].sort(), [0, 1, 2])
  assert.deepEqual([...links('a/note.md', '[bad](%E0%A4%A) [t](b/two.md#part)', names)], [1])
})

test('long files are sampled and small sets still connect', () => {
  const long = '# Title\n' + 'word '.repeat(20000)
  assert.equal(pieces('a/b.md', long).length, 5)
  assert.ok(pieces('a/b.md', long).every((p) => p.length < 1500))
  assert.match(pieces('page.html', '<style>.x{}</style><p>Hello</p>')[1], /^Hello$/)
  assert.deepEqual(similar([null, [1, 0]]), [])
  assert.equal(similar([[1, 0], [1, 0.1]]).length, 1)
  assert.equal(parse(['graph', '--output', 'x.html']).req.output, path.resolve('x.html'))
})
