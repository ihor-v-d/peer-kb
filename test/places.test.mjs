import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { places } from '../dist/args.js'

test('a command looks at its directory and the Git projects around it, never at home', async (t) => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-places-')))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const project = path.join(home, 'work', 'site')
  const deep = path.join(project, 'src', 'pages')
  await fs.mkdir(deep, { recursive: true })
  await fs.mkdir(path.join(project, '.git'))
  await fs.mkdir(path.join(home, '.git'))
  assert.deepEqual(places(deep, home), [deep, project])
  assert.deepEqual(places(project, home), [project])
  assert.deepEqual(places(path.join(home, 'work'), home), [path.join(home, 'work')])
  assert.deepEqual(places(home, home), [])
  assert.deepEqual(places(path.dirname(home), home), [])
  const link = path.join(home, 'shortcut')
  await fs.symlink(project, link, 'junction')
  assert.deepEqual(places(link, home), [project])
})
