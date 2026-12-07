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
  const slug = /^[a-z\d][a-z\d-]*\/(?!\.{1,2}$)[\w.-]+$/i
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
const release = repository
  ? `https://github.com/${repository}/releases/download/v${version}/${archive}`
  : null
const buildSteps = `check that package.json names peer-kb ${version}. Run npm ci, then npm pack, then npm install --global ./${archive}.`
const checkoutInstall = `From the peer-kb checkout I selected, ${buildSteps} If you need the checkout path, ask me for it.`
const deployedCommit = publicDir && repository && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(process.env.GITHUB_SHA ?? '')
  ? process.env.GITHUB_SHA
  : null
const sourceInstall = deployedCommit
  ? `Clone https://github.com/${repository}.git into a new directory. In that checkout, switch to commit ${deployedCommit} and ${buildSteps}`
  : checkoutInstall
const hostedInstall = release
  ? `If the release archive is available, install it with npm.\nnpm install --global '${release}'\nIf the release is unavailable, build from source. ${sourceInstall}`
  : checkoutInstall
const introduction = `Set up peer-kb for me on this computer. Use Node.js 22.12 or later and npm. You may reuse a current copy installed from my selected checkout or its release. Otherwise install from the source below before running peer-kb. Check peer-kb --version after installation.`
const agentSetup =
  'In Codex, run peer-kb setup --agent codex --json. In Claude Code, run peer-kb setup --agent claude --json. Choose the command for the agent receiving this prompt.'
const firstVault =
  'Reuse my selected vault, including on later runs. If vaults exist without a selection, ask which one to use. If I have no vaults, ask whether I want to create one or join an existing vault. If I choose create, ask for its name, then run peer-kb create "<chosen name>" --json with that name as one literal argument. If I choose join, have me run peer-kb join in my own terminal and enter the invitation from a workspace administrator at the private prompt. Once I join the workspace, have me give my member code to any current member of the vault for approval. Never ask me to paste an invitation into this conversation.'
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
    <nav aria-label="Main"><a class="home-link" href="index.html">Overview</a><a href="how-it-works.html"${current === 'how' ? ' aria-current="page"' : ''}>How it works</a><a href="guide.html"${current === 'setup' ? ' aria-current="page"' : ''}>Setup</a></nav>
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
    <p id="install-source">${repository ? escapeText(repository) : 'Build from your selected checkout'} · v${escapeText(version)}</p>
  </details>
  <p class="setup-next"><a class="text-link" href="how-it-works.html#agent">Already set up? See which skill to use.</a></p>
  <noscript><p class="setup-manual">Open “View full prompt” to select and copy the text.${publicDir ? '' : ` For a local preview, copy the address of the <a href="../${encodeURIComponent(archive)}">matching local archive</a> and give your agent that file or URL as its installation source.`}</p></noscript>
  <script type="application/json" id="setup-build">${JSON.stringify({ version, archive, hostedInstall, checkoutInstall, localPreview: !publicDir }).replaceAll('<', '\\u003c')}</script>
  <script src="setup.js" defer></script>
</main>`,
  'setup',
)

function skillEntry(name, when, examples) {
  const prompts = typeof examples === 'string' ? [{ message: examples }] : examples
  const rows = prompts.map(({ label, message }, i) => {
    const id = 'example-' + name + (i ? '-' + (i + 1) : '')
    const copyLabel = label ? 'Copy ' + name + ' example, ' + label.toLowerCase() : 'Copy ' + name + ' example'
    return `<div class="skill-prompt">
      ${label ? `<strong class="skill-purpose">${escapeText(label)}</strong>` : ''}
      <div class="skill-example"><code id="${id}" tabindex="-1" data-skill-message>$${escapeText(name)} ${escapeText(message)}</code>
      <button type="button" class="skill-copy" data-copy-example="${id}" aria-label="${escapeText(copyLabel)}" hidden>Copy</button></div>
      <span class="skill-feedback" role="status"></span>
    </div>`
  })
  return `<div class="skill-entry">
    <dt><code>${escapeText(name)}</code></dt>
    <dd><p>${escapeText(when)}</p>${rows.join('\n')}</dd></div>`
}

const howItWorks = frame(
  'How it works',
  'docs-body',
  `<main id="main" class="wrap how-main">
  <header class="how-intro" id="sync">
    <h1>How it works</h1>
    <p>Ask your agent about files in a shared vault, or open peer-kb to browse and add files yourself.</p>
    <nav class="how-jump" aria-label="On this page"><a href="#agent">Agent skills</a><a href="#terminal">Terminal commands</a></nav>
    <details class="how-sync"><summary>How peers sync files</summary><p>Approved peers exchange files when they can reach each other. Downloaded originals open offline. Local search works offline once both the passages and the embedding model are on your device.</p>
      <a class="paper-link" href="../docs/images/peer-sync.html">See the sync diagram <span aria-hidden="true">↗</span></a>
    </details>
  </header>
  <div class="docs-content how-content">
    <section aria-labelledby="agent" class="skill-reference">
      <h2 id="agent">Agent skills</h2>
      <p>Paste a message into your agent’s chat and press <kbd>Enter</kbd>. Start the skill name with <code>$</code> in Codex or <code>/</code> in Claude Code.</p>
      <fieldset class="skill-picker" hidden><legend>Show examples for</legend>
        <label><input type="radio" name="skill-client" value="codex" checked> Codex</label>
        <label><input type="radio" name="skill-client" value="claude"> Claude Code</label>
      </fieldset>
      <h3>Included with peer-kb</h3>
      <dl id="peer-kb-examples" class="skill-list">${skillEntry('peer-kb', 'Use it with your shared vault. Substitute your own filenames and folder paths.', [
        { label: 'Browse files', message: 'List the files in my vault.' },
        { label: 'Find and cite a passage', message: 'What should the next shift check? Quote incident-guide.md and cite the passage.' },
        { label: 'Verify a citation', message: 'Open the source from your last citation and quote the surrounding paragraph.' },
        { label: 'Search imported messages', message: 'Find the launch date we agreed on in the conversation I imported from MsgVault. Cite the message.' },
        { label: 'Preview a folder', message: 'Preview ./notes and show which files would be added or skipped.' },
        { label: 'Save a file', message: 'Add ./handoff.md to this vault and give me its source ID.' }
      ])}</dl>
      <details class="skill-sample"><summary>Try a question with a sample file</summary>
        <ol><li>Download <a href="examples/incident-guide.md" download="incident-guide.md">incident-guide.md</a>. In the <strong>peer-kb terminal</strong>, type <code>/add</code>, drop in the file, press <kbd>Enter</kbd> and then <kbd>S</kbd> to save.</li>
        <li>In the same agent chat, ask “Which time zone does incident-guide.md use? Quote the passage and cite the file.”</li></ol>
        <p>Expect “Record every incident timestamp in UTC.” with a source and chunk ID.</p>
      </details>
      <h3 id="msgvault">Optional MsgVault skills</h3>
      <p>These work with your local message archive. If you have MsgVault, run <code>msgvault skills install</code> in your shell to add them to your agent. <a href="https://github.com/kenn-io/msgvault/blob/v0.26.0/docs/guides/agent-skills.md">MsgVault skill guide</a></p>
      <dl class="skill-list">
        ${skillEntry('msgvault-search', 'Use it when you need the original email or chat thread from your archive.', 'Find the conversation about the replacement charger.')}
        ${skillEntry('msgvault-attachments', 'Use it when the item you need is a file attached to a message.', 'Find the PDF invoice attached to my last order.')}
        ${skillEntry('msgvault-analytics', 'Use it when you need counts or trends across messages.', 'How many emails arrived each week last month?')}
        ${skillEntry('msgvault-feedback', 'Use it when feedback in a message needs a decision or follow-up. It can record and track that work in Kata.', 'Draft a Kata follow-up for the feedback in the thread we just found.')}
      </dl>
    </section>
    <section aria-labelledby="terminal">
      <h2 id="terminal"><span class="product-name">peer-kb</span> terminal commands</h2>
      <p>Run <code>peer-kb</code> in your shell. Type <kbd>/</kbd> inside the vault browser to choose a command.</p>
      <dl class="how-commands">
        <div><dt><code>/create</code></dt><dd>Start a new vault and give it a name.</dd></div>
        <div><dt><code>/join</code></dt><dd>Enter your private invitation. After you join the workspace, give your member code to a current member of the vault.</dd></div>
        <div><dt><code>/files</code></dt><dd>Browse the files in your selected vault.</dd></div>
        <div><dt><code>/add</code></dt><dd>Choose a file or folder, including its subfolders. Press <kbd>S</kbd> to review and save. A vault starts at 1 GiB. If it needs more room, press <kbd>R</kbd> to confirm the new limit. Each file can be up to 100 MiB.</dd></div>
        <div><dt><code>/search</code></dt><dd>Find passages in the selected vault.</dd></div>
        <div><dt><code>/share</code></dt><dd>A workspace administrator can issue a private workspace invitation. Any current vault member can approve an existing workspace member’s code to give them access to this vault.</dd></div>
        <div><dt><code>/switch</code></dt><dd>Open a different vault you’ve created or joined.</dd></div>
        <div id="import-msgvault"><dt><code>/import msgvault</code></dt><dd>Share a thread from your local <strong>MsgVault</strong> archive. Choose the thread and dates, review the messages, then press <kbd>S</kbd>. Peers can ask the peer-kb skill about that saved copy.</dd></div>
        <div><dt><code>/quit</code></dt><dd>Close the terminal browser.</dd></div>
      </dl>
      <p>QVAC Core indexes text locally from Markdown, Office files and text-based PDFs. The terminal shows each file’s search status. Scans may need OCR before they’re searchable. Folder imports skip unsupported files such as ZIPs.</p>
    </section>
  </div>
  <script src="skills.js" defer></script>
</main>`,
  'how',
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
  await writeFile(new URL('how-it-works.html', site), howItWorks)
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
    ['how-it-works.html', atSiteRoot(howItWorks)],
    ['verification.html', atSiteRoot(verificationPage(verification))],
    ['showcase.html', embedded],
    [
      'docs/guide.md',
      (await readFile(new URL('docs/guide.md', root), 'utf8')).replaceAll('(../site/', '(../'),
    ],
  ])
  const sources = [
    'LICENSE',
    'docs/verification.md',
    'site/mark.svg',
    'site/style.css',
    'site/setup.js',
    'site/skills.js',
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
