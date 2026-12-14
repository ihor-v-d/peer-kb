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
const buildSteps = `check that package.json names peer-kb ${version}. Run npm ci --ignore-scripts, then npm pack, then npm install --global ./${archive}.`
const checkoutInstall = `From the peer-kb checkout I selected, ${buildSteps} If you need the checkout path, ask me for it.`
const deployedCommit = publicDir && repository && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(process.env.GITHUB_SHA ?? '')
  ? process.env.GITHUB_SHA
  : null
const sourceInstall = repository
  ? `Clone https://github.com/${repository}.git into a new directory. ${deployedCommit ? `Check out commit ${deployedCommit}. ` : ''}In that checkout, ${buildSteps}`
  : checkoutInstall
const hostedInstall = release
  ? `If the release archive is available, install it with npm.\nnpm install --global '${release}'\nIf the release is unavailable, build from source. ${sourceInstall}`
  : checkoutInstall
const quickMessage = 'Install peer-kb and its skill for this agent.\nRead start.md\nHelp me create or join a vault and verify my first citation.'
const introduction = 'Set up peer-kb on this computer using Git, Node.js 22.12 or later and npm. Reuse a matching install from the selected checkout or release, or install it using the instructions below. Verify the installation with peer-kb --version.'
const agentSetup =
  'In Codex, run peer-kb setup --agent codex --json. In Claude Code, run peer-kb setup --agent claude --json. Choose the command for the agent receiving this prompt.'
const firstVault =
  'Reuse my selected vault, including on later runs. If vaults exist without a selection, ask which one to use. If I have no vaults, ask whether I want to create one or join an existing vault. If I choose create, ask for its name, then run peer-kb create "<chosen name>" --json with that name as one literal argument. If I choose join, have me run peer-kb join in my own terminal and enter the invitation from a workspace administrator at the private prompt. Once I join the workspace, have me give my member code to any current member of the vault for approval. Never ask me to paste an invitation into this conversation.'
const firstCitation = 'If I want to try the sample, help me add only incident-guide.md to my chosen vault. The installed package includes it at site/examples/incident-guide.md under the peer-kb directory in npm root -g. Have me open peer-kb, choose /add, enter the path, review the file and press S to save. Leave unattended writes at their current setting.'
const verifyCitation = 'Run `peer-kb search "Which time zone does incident-guide.md use?" --vault VAULT_ID --wait 15 --json` with the selected vault ID. If it is still indexing, report that and retry once. Open a hit with `peer-kb read SOURCE_ID --vault VAULT_ID --json`, using the actual IDs. Quote the original and give the filename, source ID and chunk ID from this vault. If the passage or original is unavailable, report what you could verify.'
const prompt = [introduction, hostedInstall, agentSetup, firstVault, firstCitation, verifyCitation].join('\n\n')
const startGuide = [
  '# peer-kb quick start',
  'Guide the user through the steps below. One computer is enough for the first citation.',
  '## Install the CLI', introduction, hostedInstall,
  '## Install the skill for this agent', agentSetup,
  '## Create or join a vault', firstVault,
  '## Verify one citation', firstCitation, '[Download the sample file](examples/incident-guide.md).', verifyCitation,
  '## Try the same question on a second peer',
  'A workspace administrator opens /share in the peer-kb terminal and sends the invitation privately. The guest uses /join and returns their member code. A current vault member approves that code in /share. Keep a peer with the data online. On the guest’s device, open the same vault, ask the same question and use the returned citation to check the original.'
].join('\n\n') + '\n'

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
  <h1>Install <em>peer-kb</em></h1>
  <p class="setup-lead">Paste this message into Claude Code or Codex. Your agent installs the CLI and its skill, then helps you check your first citation.</p>
  <label class="prompt-card" for="setup-prompt"><span>Message for your agent</span>
    <textarea id="setup-prompt" rows="4" readonly spellcheck="false" aria-describedby="copy-status">${escapeText(prompt)}</textarea>
  </label>
  <div class="setup-controls">
    <button class="primary setup-copy" type="button" id="copy-prompt" aria-label="Copy setup prompt" hidden><svg viewBox="0 0 24 24" aria-hidden="true" width="19" height="19"><path d="M8 8h12v13H8zM4 16H2V3h12v2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg><span>Copy setup prompt</span></button>
    <p id="copy-status" role="status" aria-live="polite" aria-atomic="true"></p>
  </div>
  <p class="setup-next"><a class="text-link" href="start.md">Read the agent instructions</a> · <a class="text-link" href="how-it-works.html#first-citation">Try the sample with a teammate</a></p>
  <details class="prompt-details"><summary>Install in a terminal</summary>
    <p>Use Git, Node.js 22.12 or later, and npm.${repository ? '' : ' Start in your selected peer-kb checkout.'}</p>
    <pre><code>${repository ? `git clone --depth 1 https://github.com/${escapeText(repository)}.git\ncd ${escapeText(repository.split('/')[1])}\n` : ''}npm ci --ignore-scripts
npm pack
npm install --global ./${escapeText(archive)}
peer-kb --version</code></pre>
    <p>Install the skill for your agent.</p>
    <dl class="setup-agents"><dt>Claude Code</dt><dd><code>peer-kb setup --agent claude</code></dd>
    <dt>Codex</dt><dd><code>peer-kb setup --agent codex</code></dd></dl>
    <p>Run <code>peer-kb</code> to create or join a vault.</p>
  </details>
  <p id="install-source">${repository ? escapeText(repository) : 'Selected checkout'} · v${escapeText(version)}</p>
  <noscript><p class="setup-manual">Select and copy the message above.${publicDir ? '' : ` If you already built the <a href="../${encodeURIComponent(archive)}">local archive</a>, give your agent its path.`}</p></noscript>
  <script type="application/json" id="setup-build">${JSON.stringify({ version, archive, hostedInstall, checkoutInstall, quickMessage, localPreview: !publicDir }).replaceAll('<', '\\u003c')}</script>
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
    <p>Share one document, ask a question on another device, and follow the citation back to the original.</p>
    <nav class="how-jump" aria-label="On this page"><a href="#first-citation">First citation</a><a href="#network">Peer network</a><a href="#agent">Agent skills</a><a href="#terminal">Terminal commands</a></nav>
    <a class="text-link" href="guide.html">Install peer-kb and its skill</a>
  </header>
  <div class="docs-content how-content">
    <section aria-labelledby="first-citation">
      <h2 id="first-citation">Get your first citation</h2>
      <ol class="first-steps">
        <li><strong>Add one file.</strong> Download <a href="examples/incident-guide.md" download="incident-guide.md">incident-guide.md</a>. In the peer-kb terminal, open <code>/add</code>, enter the path, review it and press <kbd>S</kbd>.</li>
        <li><strong>Ask your agent.</strong> In Claude Code, start with <code>/peer-kb</code>. In Codex, start with <code>$peer-kb</code>. Ask “Which time zone does incident-guide.md use? Quote the passage and cite the file.”</li>
        <li><strong>Check the original.</strong> Ask your agent to open the cited source. The Timeline section says “Record every incident timestamp in UTC.” If the file still shows “indexing”, wait for “searchable” and ask again.</li>
      </ol>
      <details class="share-steps"><summary>Try it with a teammate</summary>
        <ol class="first-steps">
          <li><strong>Host.</strong> A workspace admin opens <code>/share</code> and sends the invitation privately. Keep a peer with the sample online.</li>
          <li><strong>Guest.</strong> Open <code>/join</code>, paste the invitation into your terminal and send your member code back.</li>
          <li><strong>Vault member.</strong> Approve the guest’s code in <code>/share</code>. The guest can now open the vault, ask the same question and verify the cited file on their device.</li>
        </ol>
      </details>
    </section>
    <section aria-labelledby="network">
      <h2 id="network">Inside the Holepunch network</h2>
      <a class="diagram-link network-map" href="../docs/images/peer-sync.html"><img src="../docs/images/peer-sync.svg" width="960" height="600" alt="Both peers look up a shared topic through HyperDHT. A separate direct Noise-encrypted connection carries their vault data." /></a>
      <p>Hyperswarm discovers peers through HyperDHT. When a direct connection succeeds, Corestore replicates signed Hypercore logs over the encrypted link. A filename can arrive before its search index or original bytes. <a href="../docs/images/file-sync.html">See what reaches each peer.</a></p>
    </section>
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
  await writeFile(new URL('start.md', site), startGuide)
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
    ['start.md', startGuide],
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
    'docs/images/file-sync.svg',
    'docs/images/file-sync.html',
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
