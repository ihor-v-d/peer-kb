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
  const sha1 = '0123456789abcdef0123456789abcdef01234567'
  const sha256 = '0123456789abcdef'.repeat(4)
  const readme = (await readFile(new URL('../README.md', import.meta.url), 'utf8'))
    .replaceAll('\r\n', '\n')
  const cases = [
    ['example-owner/peer-kb', sha1], ['example-owner/peer-kb', sha256],
    ['', sha256], ['example-owner/..', sha1],
  ]
  for (const [repository, commit] of cases) {
    execFileSync(process.execPath, [builder, '--public-dir', target], {
      env: {
        ...process.env, GITHUB_REPOSITORY: repository, GITHUB_SHA: commit,
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url', GIT_CONFIG_VALUE_0: ''
      }
    })
    const page = await readFile(path.join(target, 'guide.html'), 'utf8')
    const guide = await readFile(path.join(target, 'start.md'), 'utf8')
    const build = JSON.parse(page.match(/id="setup-build">([^<]+)<\/script>/)[1])
    assert.ok(build.hostedInstall.includes('npm ci --ignore-scripts, then npm pack'))
    assert.ok(build.hostedInstall.includes('npm install --global ./peer-kb-' + version + '.tgz'))
    assert.doesNotMatch(page, /npm install --global peer-kb@/)
    assert.ok(guide.includes(build.hostedInstall))
    assert.match(guide, /peer-kb setup --agent codex --json/)
    assert.match(guide, /peer-kb setup --agent claude --json/)
    assert.match(guide, /peer-kb read/)
    assert.match(await readFile(path.join(target, 'examples', 'incident-guide.md'), 'utf8'), /Record every incident timestamp in UTC\./)
    const publicMessage = build.quickMessage.replace('start.md', 'https://ihor-v-d.github.io/peer-kb/start.md')
    assert.ok(readme.includes('```text\n' + publicMessage + '\n```'))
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
