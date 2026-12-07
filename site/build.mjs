import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import path from 'node:path/posix'
import { Marked, Renderer } from 'marked'

const site = new URL('./', import.meta.url)
const root = new URL('../', site)
const { values } = parseArgs({ options: { 'public-dir': { type: 'string' } } })
const publicDir = values['public-dir'] ? resolve(values['public-dir']) : null
const { version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) throw new Error('Invalid package version')

function escapeText(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function githubRepository() {
  const slug = /^[a-z\d][a-z\d-]*\/[\w.-]+$/i
  const supplied = (process.env.GITHUB_REPOSITORY || '').trim()
  if (slug.test(supplied)) return supplied
  let origin
  try {
    origin = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: fileURLToPath(root),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
  let candidate
  if (/^(?:git@)?github\.com:/i.test(origin)) {
    candidate = origin.slice(origin.indexOf(':') + 1)
  } else {
    try {
      const remote = new URL(origin)
      if (remote.hostname.toLowerCase() !== 'github.com') return null
      candidate = remote.pathname.slice(1)
    } catch {
      return null
    }
  }
  candidate = candidate.replace(/\/$/, '').replace(/\.git$/i, '')
  return slug.test(candidate) ? candidate : null
}

const repository = githubRepository()
const archive = `peer-kb-${version}.tgz`
const tag =
  process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME === version ? version : `v${version}`
const release = repository
  ? `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(archive)}`
  : null
const hostedInstall = `Install the pinned npm release.\nnpm install --global peer-kb@${version}${release ? `\nIf npm cannot supply that version, use the matching GitHub release archive.\nnpm install --global ${release}` : ''}`
const introduction = `Set up peer-kb for me on this computer. Use Node.js 22.12 or later and npm. Check peer-kb --version. If peer-kb is missing or older than ${version}, install or upgrade it from this source.`
const agentSetup =
  'In Codex, run peer-kb setup --agent codex --json. In Claude Code, run peer-kb setup --agent claude --json. Choose the command for the agent receiving this prompt.'
const firstVault =
  'Reuse my selected vault, including on later runs. If vaults exist without a selection, ask which one to use. If I have no vaults, ask whether I want to create one or join an existing vault. If I choose create, ask for its name, then run peer-kb create "<chosen name>" --json with that name as one literal argument. For an invitation, have me run peer-kb join in my own terminal and enter it at the private prompt. Never ask me to paste an invitation into this conversation.'
const prompt = [introduction, hostedInstall, agentSetup, firstVault].join('\n\n')

function frame(title, className, main, current = '') {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#161718"><title>${title} · peer-kb</title>
  <link rel="icon" href="mark.svg" type="image/svg+xml"><link rel="stylesheet" href="style.css">
</head>
<body class="${className}">
  <a class="skip" href="#main">Skip to content</a>
  <header class="topbar"><div class="wrap top-inner">
    <a class="brand" href="index.html" aria-label="peer-kb home"><img src="mark.svg" alt="" width="34" height="34"><span>peer-kb</span></a>
    <nav aria-label="Main"><a href="index.html">Overview</a><a href="guide.html"${current === 'setup' ? ' aria-current="page"' : ''}>Setup</a></nav>
  </div></header>
  ${main}
  <footer class="footer"><div class="wrap footer-inner"><a class="brand" href="index.html"><img src="mark.svg" alt="" width="24" height="24"><span>peer-kb</span></a><span>An independent open-source project.</span><nav aria-label="Footer"><a href="verification.html"${current === 'verification' ? ' aria-current="page"' : ''}>Verification</a><a href="../LICENSE">License</a></nav></div></footer>
</body>
</html>
`
}

const guide = frame(
  'Set up with your agent',
  'setup-body',
  `<main class="setup-main" id="main">
  <h1>Set up <em>peer-kb</em></h1>
  <p class="setup-lead">Paste this into Claude Code or Codex.</p>
  <div class="prompt-card"><p class="prompt-preview">Install peer-kb and its skill for this agent. Help me create or join my first vault.</p></div>
  <div class="setup-controls">
    <button class="primary setup-copy" type="button" id="copy-prompt" aria-label="Copy setup prompt" hidden><svg viewBox="0 0 24 24" aria-hidden="true" width="19" height="19"><path d="M8 8h12v13H8zM4 16H2V3h12v2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg><span>Copy setup prompt</span></button>
    <p id="copy-status" role="status" aria-live="polite" aria-atomic="true"></p>
  </div>
  <details class="prompt-details" id="prompt-details"><summary>View full prompt</summary>
    <label for="setup-prompt">Full setup prompt</label>
    <textarea id="setup-prompt" rows="8" readonly spellcheck="false" aria-describedby="install-source copy-status">${escapeText(prompt)}</textarea>
    <p id="install-source">Version ${escapeText(version)} from npm.</p>
  </details>
  <noscript><p class="setup-manual">Open “View full prompt” to select and copy the text.${publicDir ? '' : ` For a local preview, copy the address of the <a href="../${encodeURIComponent(archive)}">matching local archive</a> and give your agent that file or URL as its installation source.`}</p></noscript>
  <script type="application/json" id="setup-build">${JSON.stringify({ version, archive, hostedInstall, repository, localPreview: !publicDir }).replaceAll('<', '\\u003c')}</script>
  <script src="setup.js" defer></script>
</main>`,
  'setup',
)

function verificationPage(markdown) {
  const renderer = new Renderer()
  const sections = []
  const slugs = new Set()
  renderer.heading = function (token) {
    const inline = this.parser.parseInline(token.tokens)
    const label = inline.replace(/<[^>]*>/g, '').replaceAll('&amp;', '&')
    const base =
      label
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s+/g, '-') || 'section'
    let id = base
    for (let count = 1; slugs.has(id); count++) id = `${base}-${count}`
    slugs.add(id)
    if (token.depth === 2) sections.push(`<a href="#${id}">${escapeText(label)}</a>`)
    return `<h${token.depth} id="${id}">${inline}</h${token.depth}>\n`
  }
  const table = renderer.table
  renderer.table = function (token) {
    return `<div class="table-scroll">${table.call(this, token)}</div>\n`
  }
  const marked = new Marked({
    renderer,
    walkTokens(token) {
      if (token.type !== 'link' && token.type !== 'image') return
      const href = token.href
      if (!href || /^[#/?]|^[a-z][a-z\d+.-]*:/i.test(href)) return
      const [, pathname, suffix] = /^([^?#]*)(.*)$/.exec(href)
      const target = path.normalize(path.join('docs', pathname))
      token.href = (target === 'docs/guide.md' ? 'guide.html' : path.relative('site', target)) + suffix
    },
  })
  const content = marked.parse(markdown)
  return frame(
    'Verification',
    'docs-body',
    `<div class="wrap docs-wrap"><aside class="docs-side"><details open><summary>On this page</summary><nav aria-label="On this page">
    <p class="kicker">On this page</p>${sections.join('\n')}<a class="source-link" href="../docs/verification.md">View Markdown <span aria-hidden="true">↗</span></a>
    </nav></details></aside><main id="main" class="docs-content">${content}</main></div>
    <script>
      const menu = document.querySelector('.docs-side details');
      const desktop = matchMedia('(min-width:701px)');
      function sizeMenu() { menu.open = desktop.matches; }
      sizeMenu(); desktop.addEventListener('change', sizeMenu);
    </script>`,
    'verification',
  )
}

const verification = await readFile(new URL('docs/verification.md', root), 'utf8')

const sample = await readFile(new URL('examples/incident-guide.md', site), 'utf8')
const exampleFile = new URL('showcase.html', root)
const illustrated = await readFile(exampleFile, 'utf8')
const source = `<pre>${escapeText(sample.trimEnd())}</pre>\n        <a download="incident-guide.md" href="data:text/markdown;charset=utf-8,${encodeURIComponent(sample)}">Download incident-guide.md</a>`
const marker = /<!-- sample-source:start -->[\s\S]*?<!-- sample-source:end -->/
if (!marker.test(illustrated)) throw new Error('Missing showcase source slot')
const embedded = illustrated.replace(
  marker,
  () => `<!-- sample-source:start -->\n        ${source}\n        <!-- sample-source:end -->`,
)
if (!publicDir) {
  await writeFile(new URL('guide.html', site), guide)
  await writeFile(new URL('verification.html', site), verificationPage(verification))
  await rm(new URL('research.html', site), { force: true })
  if (embedded !== illustrated) await writeFile(exampleFile, embedded)
} else {
  // Checkout pages live one level below the shared assets. A published site's index is at its own root.
  const atSiteRoot = (html) =>
    html.replace(
      /\b(href|src)="\.\.\/(docs\/[^"?]+|showcase\.html|LICENSE)([?#][^"]*)?"/g,
      (_match, attribute, target, suffix = '') => `${attribute}="${target}${suffix}"`,
    )
  const generated = new Map([
    ['index.html', atSiteRoot(await readFile(new URL('index.html', site), 'utf8'))],
    ['guide.html', atSiteRoot(guide)],
    ['verification.html', atSiteRoot(verificationPage(verification))],
    ['showcase.html', embedded],
    [
      'docs/guide.md',
      (await readFile(new URL('docs/guide.md', root), 'utf8')).replaceAll(
        '(../site/guide.html)',
        '(../guide.html)',
      ),
    ],
  ])
  const sources = [
    'LICENSE',
    'docs/verification.md',
    'site/mark.svg',
    'site/style.css',
    'site/setup.js',
    'site/examples/incident-guide.md',
    'site/fonts/geist.woff2',
    'site/fonts/geist-mono.woff2',
    'site/fonts/geist-license.txt',
    'site/fonts/geist-mono-license.txt',
    'docs/images/peer-sync.svg',
    'docs/images/peer-sync.html',
    'docs/images/source-to-answer.svg',
    'docs/images/source-to-answer.html',
  ]
  const copies = sources.map((source) => [source.replace(/^site\//, ''), new URL(source, root)])
  const files = [...generated.keys(), ...copies.map(([target]) => target)]
  const allowed = new Set(files)
  for (const file of files) {
    let folder = path.dirname(file)
    while (folder !== '.') {
      allowed.add(folder)
      folder = path.dirname(folder)
    }
  }
  await mkdir(publicDir, { recursive: true })
  const existing = await readdir(publicDir, { recursive: true })
  const unexpected = existing.find((name) => !allowed.has(name.replaceAll('\\', '/')))
  if (unexpected) throw new Error(`Use a dedicated public output folder. It already contains ${unexpected}.`)
  for (const file of files) await mkdir(dirname(resolve(publicDir, file)), { recursive: true })
  for (const [file, contents] of generated) await writeFile(resolve(publicDir, file), contents)
  for (const [file, source] of copies) await copyFile(source, resolve(publicDir, file))
}
