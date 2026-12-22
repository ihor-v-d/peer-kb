import assert from 'node:assert/strict'
import { promises as fs, watch } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { cli, owner, run, runFile } from './cli-helpers.mjs'

// A client with a read-only profile can use an existing agent-write grant through a foreground peer.
test(
  'served imports and exports use the invoking CLI filesystem permissions',
  { timeout: 90000 },
  async (t) => {
    const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'peer-kb-exchange-'))
    const root = path.join(dir, 'profile'),
      docs = path.join(dir, 'documents'),
      exports = path.join(dir, 'exports')
    await Promise.all([fs.mkdir(docs), fs.mkdir(exports)])
    const stop = await owner(root)
    let watcher
    t.after(async () => {
      watcher?.close()
      await stop()
      // Windows can hold the database lock for a moment after the peer is terminated.
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
    })
    await run(root, 'create', 'Permissions')
    const file = path.join(docs, 'notes.md')
    await fs.writeFile(file, 'Only the invoking process opens this document.\n'.repeat(2400))
    const repo = path.dirname(path.dirname(cli))
    const flags = [
      // Node 24 dropped the experimental spelling.
      process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission',
      // Node 25 added network access to the same permission model.
      ...(Number(process.versions.node.split('.')[0]) >= 25 ? ['--allow-net'] : []),
      ...[repo, root, docs, exports].map((p) => '--allow-fs-read=' + p),
      '--allow-fs-write=' + exports
    ]
    async function restricted(...args) {
      try {
        return JSON.parse(
          (
            await runFile(process.execPath, [...flags, cli, '--profile', root, ...args, '--json'], {
              timeout: 30000
            })
          ).stdout
        )
      } catch (e) {
        const output = e.stderr?.split('\n').find((line) => line.startsWith('{"error"'))
        if (output) Object.assign(e, JSON.parse(output).error)
        throw e
      }
    }
    const profileChanges = new Set()
    watcher = watch(root, (event, name) => {
      if (name) profileChanges.add(name)
    })
    await assert.rejects(restricted('allow-add'), { code: 'ERR_ACCESS_DENIED' })
    await assert.rejects(restricted('add', file), { code: 'ADD_DISABLED' })
    await run(root, 'allow-add')
    const outside = path.join(dir, 'unselected.md')
    await fs.writeFile(outside, 'A separate local document.')
    await assert.rejects(restricted('add', outside), { code: 'ERR_ACCESS_DENIED' })
    const preview = await restricted('add', docs, '--preview')
    const saved = await restricted('add', docs, '--review', preview.review)
    const id = saved.documents[0].sourceId
    const destination = path.join(exports, 'export.md')
    assert.equal((await restricted('read', id, '--output', destination)).output, destination)
    assert.deepEqual(await fs.readFile(destination), await fs.readFile(file))
    await assert.rejects(restricted('read', id, '--output', path.join(docs, 'export.md')), {
      code: 'ERR_ACCESS_DENIED'
    })
    await assert.rejects(fs.stat(path.join(docs, 'export.md')), { code: 'ENOENT' })
    flags.push('--allow-fs-write=' + root)
    const second = path.join(docs, 'second.md')
    await fs.writeFile(second, 'Another reviewed document.')
    const after = await restricted('add', docs, '--preview')
    const again = await restricted('add', docs, '--review', after.review)
    assert.equal(again.documents.length, 2)
    assert.equal(again.documents.find((d) => d.name.endsWith('notes.md')).sourceId, id)
    const copy = path.join(exports, 'another.md')
    await restricted('read', id, '--output', copy)
    assert.deepEqual(await fs.readFile(copy), await fs.readFile(file))
    await assert.rejects(restricted('read', id, '--output', destination), { code: 'EEXIST' })
    assert.ok(
      [...profileChanges].every(
        (name) => name !== 'staged-import.tmp' && !name.startsWith('.peer-kb-export-')
      )
    )
    assert.equal((await run(root, 'files')).documents.length, 2)
  }
)
