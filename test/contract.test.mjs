import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from '../dist/args.js'
import { asDocument, passages, liveEntries } from '../native/eligibility.mjs'

const source = {
  knowledge: {
    id: 's1',
    fileName: 'handbook.md',
    blobId: 'original',
    mimeType: 'text/markdown',
    byteLength: 10
  },
  loaded: true,
  status: 'ready'
}
const hit = {
  scope: 'kb:p',
  artifactId: 'p/a',
  chunkId: 'a:2',
  text: 'Source passage',
  score: 0.72,
  metadata: { attachmentId: 's1', artifactId: 'a', blobId: 'original', chunkIndex: 2, page: 4 }
}

test('retrieval requires live project scope, source, artifact and blob association', () => {
  const change = (patch, metadata = {}) => ({ ...hit, ...patch, metadata: { ...hit.metadata, ...metadata } })
  const results = passages(
    'p',
    [source],
    [
      change({ scope: 'kb:other' }),
      change({ scope: 'chat:p:c' }),
      change({ artifactId: 'other/a' }),
      change({}, { blobId: 'old' }),
      change({}, { attachmentId: 'absent' }),
      change({}, { chatId: 'c' }),
      change({}, { artifactId: null }),
      hit
    ],
    10
  )
  assert.deepEqual(results, [
    {
      projectId: 'p',
      sourceId: 's1',
      name: 'handbook.md',
      chunkId: 'a:2',
      chunkIndex: 2,
      page: 4,
      score: 0.72,
      excerpt: 'Source passage'
    }
  ])
  for (const meta of [{ chatId: 'c' }, { deletedAt: 100 }])
    assert.deepEqual(
      passages('p', [{ ...source, knowledge: { ...source.knowledge, ...meta } }], [hit], 5),
      []
    )
  assert.deepEqual(passages('p', [{ ...source, loaded: false }], [hit], 5), [])
  assert.equal(passages('p', [source], [change({}, { page: undefined })], 1)[0].page, null)
  assert.deepEqual(liveEntries(null), [])
})
test('artifact load and original availability are independent', () => {
  assert.equal(asDocument(source).original, 'unverified')
  assert.equal(asDocument(source, [{ blobId: 'original', cleared: true }]).original, 'unverified')
  assert.equal(asDocument({ ...source, loaded: false }, [{ blobId: 'original' }]).original, 'cache-recorded')
})
test('parse only accepts the options for that operation and resolves client paths', () => {
  assert.throws(() => parse(['search', 'a', '--limit', '900']), /whole number/)
  assert.throws(() => parse(['add', 'a', '--off']), /unavailable/)
  assert.throws(() => parse(['project', 'grant', 'not-an-id']), /member ID/)
  assert.throws(() => parse(['pair', 'qvac://device/private']), /arguments/)
  assert.throws(() => parse(['init', '--workspace', 'test']), /needs/)
  assert.throws(() => parse(['unknown']), /Unknown/)
  assert.equal(parse(['search', 'a', '--wait', '0', '--json']).req.waitMs, 0)
  assert.equal(parse(['search', 'a', '--limit', '4']).req.limit, 4)
  assert.match(parse(['add', 'manual.md', '--request-id', 'a-1']).req.file, /manual.md$/)
  assert.throws(() => parse(['add', 'manual.md', '--grow-to', '1000']), /token/)
  assert.throws(() => parse(['add', 'manual.md', '--review', 'a'.repeat(64), '--grow-to=-1']), /whole number/)
  const confirmed = parse(['add', 'manual.md', '--review', 'a'.repeat(64), '--grow-to', '1048576'])
  assert.equal(confirmed.req.growToBytes, 1048576)
})

test('profile rename reopens a legacy identity and asks for a choice when both roots exist', async () => {
  const { promises: fs } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'peer-kb-homes-'))
  const env = { ...process.env, HOME: dir, USERPROFILE: dir }
  delete env.PEER_KB_HOME
  delete env.PEEK_KB_HOME
  const resolve = (overrides = {}) =>
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {profileRoot} from './dist/args.js';try{console.log(profileRoot())}catch(e){console.log(e.code)}"
      ],
      { env: { ...env, ...overrides }, encoding: 'utf8' }
    ).trim()
  try {
    assert.equal(resolve(), path.join(dir, '.peer-kb'))
    await fs.mkdir(path.join(dir, '.peek-kb'))
    assert.equal(resolve(), path.join(dir, '.peek-kb'))
    await fs.mkdir(path.join(dir, '.peer-kb'))
    assert.equal(resolve(), 'PROFILE_AMBIGUOUS')
    assert.equal(resolve({ PEER_KB_HOME: dir }), dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
