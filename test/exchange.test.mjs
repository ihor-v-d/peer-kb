import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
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
    t.after(async () => {
      await stop()
      await fs.rm(dir, { recursive: true, force: true })
    })
    await run(root, 'create', 'Permissions')
    const file = path.join(docs, 'notes.md')
    await fs.writeFile(file, 'Only the invoking process opens this document.\n'.repeat(2400))
    const repo = path.dirname(path.dirname(cli))
    const flags = [
      '--experimental-permission',
      '--allow-addons',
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
    assert.equal((await run(root, 'files')).documents.length, 1)
  }
)
