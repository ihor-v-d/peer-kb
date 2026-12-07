import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const builder = fileURLToPath(new URL('../site/build.mjs', import.meta.url))
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))

test('public setup installs from the selected repository or checkout', async (t) => {
  const target = await mkdtemp(path.join(os.tmpdir(), 'peer-kb-guide-'))
  t.after(() => rm(target, { recursive: true, force: true }))
  const commit = '0123456789abcdef0123456789abcdef01234567'
  for (const repository of ['example-owner/peer-kb', '', 'example-owner/..']) {
    execFileSync(process.execPath, [builder, '--public-dir', target], {
      env: {
        ...process.env, GITHUB_REPOSITORY: repository, GITHUB_SHA: commit,
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: ''
      }
    })
    const page = await readFile(path.join(target, 'guide.html'), 'utf8')
    const build = JSON.parse(page.match(/id="setup-build">([^<]+)<\/script>/)[1])
    assert.ok(build.hostedInstall.includes('npm ci, then npm pack'))
    assert.ok(build.hostedInstall.includes('npm install --global ./peer-kb-' + version + '.tgz'))
    assert.doesNotMatch(page, /npm install --global peer-kb@/)
    if (repository === 'example-owner/peer-kb') {
      assert.ok(build.hostedInstall.includes(`https://github.com/${repository}/releases/download/v${version}/peer-kb-${version}.tgz`))
      assert.ok(build.hostedInstall.includes(`https://github.com/${repository}.git`))
      assert.ok(build.hostedInstall.includes(commit))
    } else {
      assert.doesNotMatch(build.hostedInstall, /https?:\/\//)
      assert.ok(!build.hostedInstall.includes(commit))
    }
  }
})
