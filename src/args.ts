import path from 'node:path'
import os from 'node:os'
import { existsSync, realpathSync } from 'node:fs'
import { parseArgs } from 'node:util'

export class Failure extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message)
  }
}
export type Request = {
  command: string
  name?: string
  workspace?: string
  project?: string
  memberId?: string
  query?: string
  file?: string
  sourceId?: string
  output?: string
  requestId?: string
  invite?: string
  target?: string
  settleIndex?: boolean
  confirmed?: boolean
  preview?: boolean
  review?: string
  growToBytes?: number
  off?: boolean
  device?: boolean
  waitMs?: number
  limit: number
  folder?: string
  sync?: boolean
  saveAs?: string
  fileId?: string
  grow?: boolean
  allowDeletes?: boolean
  autoUpdate?: boolean
  from?: string
  foreground?: boolean
  background?: boolean
  login?: boolean
}
export const help = `peer-kb · A shared vault for your terminal and agents

  peer-kb                         Open the terminal vault browser
  setup --agent codex|claude|cherry  Install the skill and check your vaults
  create <name> | join             Create a vault or paste a private invite on stdin
  vaults | use <vault-id>          List vaults or choose the one the terminal opens
  files | search <query>           Browse files or find passages with citations
  graph [--output path]            Open a map of your files, connected by meaning
  read <source-id> [--output path] Read text or export an original to a new file
  add <file-or-folder> [--preview] Import documents or preview the file list
  sync [folder] [--off]            Keep a folder in step with a vault, from now on
  background [--off]               Start sync with this computer, or stop doing so
  allow-add [--off]                Allow or disable agent imports in this vault
  share | approve <member-code>    Invite a peer or approve their access
  status | serve                  See who is online, or keep this peer online
  update                          Install the latest release
  pair                            Pair your own Workbench device with a fresh profile
  model status | model fetch      Inspect or download the local search model

  --vault <id>   --profile <directory>   --json   --wait <seconds>
  In a shared folder or its project, commands use that folder's vault and refuse others.
  Elsewhere, --vault is required once you have several vaults.
  --limit <1..25> for search. Use --request-id <id> to retry an add.
  add --preview returns a token for saving that selection with --review <token>.
  If it needs more capacity, confirm with --review <token> --grow-to <proposed bytes>.
  In the peer-kb terminal, type / for commands. /import msgvault reads a local MsgVault archive.
`

export function profileRoot(explicit?: string) {
  const chosen = explicit || process.env.PEER_KB_HOME || process.env.PEEK_KB_HOME
  if (chosen) return path.resolve(chosen)
  const current = path.join(os.homedir(), '.peer-kb')
  const previous = path.join(os.homedir(), '.peek-kb')
  if (!existsSync(previous)) return current
  if (!existsSync(current) || realpathSync(previous) === realpathSync(current)) return previous
  throw new Failure(
    'PROFILE_AMBIGUOUS',
    'Two local profiles exist. Select one with --profile or PEER_KB_HOME.'
  )
}
export const inside = (parent: string, child: string) => {
  const relative = path.relative(parent, child)
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
}
// Where a command runs: its directory, then the Git projects around it. The home directory is nobody's project.
export function places(cwd = process.cwd(), home = os.homedir()) {
  // An agent's sandbox can hide these directories. The path itself still identifies a shared folder.
  const real = (dir: string) => {
    try {
      return realpathSync.native(dir)
    } catch {
      return path.resolve(dir)
    }
  }
  const project = (dir: string) => {
    try {
      return existsSync(path.join(dir, '.git'))
    } catch {
      return false
    }
  }
  const start = real(cwd)
  const limit = real(home)
  const found: string[] = []
  for (let dir = start; !inside(dir, limit); dir = path.dirname(dir)) {
    if (dir === start || project(dir)) found.push(dir)
    if (dir === path.dirname(dir)) break
  }
  return found
}
export function parse(argv: string[]) {
  const { values: v, positionals: p } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      profile: { type: 'string' },
      vault: { type: 'string' },
      agent: { type: 'string' },
      project: { type: 'string' },
      workspace: { type: 'string' },
      json: { type: 'boolean' },
      output: { type: 'string' },
      'request-id': { type: 'string' },
      preview: { type: 'boolean' },
      review: { type: 'string' },
      'grow-to': { type: 'string' },
      wait: { type: 'string' },
      limit: { type: 'string' },
      off: { type: 'boolean' },
      device: { type: 'boolean' },
      grow: { type: 'boolean' },
      'allow-deletes': { type: 'boolean' },
      'auto-update': { type: 'boolean' },
      foreground: { type: 'boolean' },
      background: { type: 'boolean' },
      login: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' }
    }
  })
  let command = p.shift() || (!v.json && process.stdin.isTTY && process.stdout.isTTY ? 'tui' : 'help')
  if (['project', 'skill', 'model'].includes(command)) command += ' ' + (p.shift() || '')
  if (v.help) command = 'help'
  if (v.version) command = 'version'
  if (command === 'project grant') command = 'grant'
  const allowed: Record<string, string[]> = {
    tui: [],
    setup: ['agent'],
    create: [],
    vaults: [],
    share: ['vault'],
    approve: ['vault'],
    files: ['vault'],
    init: ['workspace', 'project'],
    invite: ['workspace', 'device'],
    join: ['wait'],
    pair: ['wait'],
    members: ['workspace'],
    grant: ['workspace', 'project', 'vault'],
    projects: ['workspace'],
    use: [],
    list: ['workspace', 'project', 'vault'],
    search: ['workspace', 'project', 'vault', 'wait', 'limit'],
    read: ['workspace', 'project', 'vault', 'output', 'wait'],
    add: ['workspace', 'project', 'vault', 'request-id', 'preview', 'review', 'grow-to'],
    'allow-add': ['workspace', 'project', 'vault', 'off'],
    status: ['project', 'workspace', 'vault'],
    serve: [],
    sync: ['vault', 'off', 'grow', 'allow-deletes', 'auto-update', 'foreground', 'background'],
    background: ['off', 'login'],
    update: [],
    graph: ['vault', 'output'],
    'model fetch': [],
    'model status': [],
    'skill install': [],
    help: [],
    version: []
  }
  if (!Object.hasOwn(allowed, command)) throw new Failure('USAGE', 'Unknown command. Run peer-kb --help.')
  for (const key of Object.keys(v))
    if (!['help', 'version', 'profile', 'json'].includes(key) && !allowed[command].includes(key)) {
      throw new Failure('USAGE', '--' + key + ' is unavailable for ' + command + '.')
    }
  const one = ['create', 'approve', 'grant', 'use', 'add', 'read', 'search', 'skill install'].includes(
    command
  )
  if (command === 'sync' ? p.length > 1 || (v.off && p.length) : p.length !== Number(one) || (one && !p[0]?.trim()))
    throw new Failure('USAGE', 'Check the arguments for ' + command + ' in --help.')
  const number = (value: string | undefined, min: number, max: number) => {
    const n = Number(value)
    if (!value || !Number.isInteger(n) || n < min || n > max)
      throw new Failure('USAGE', 'Provide a whole number between ' + min + ' and ' + max + '.')
    return n
  }
  const req: Request = {
    command,
    workspace: v.workspace,
    project: v.vault || v.project,
    limit: number(v.limit ?? '5', 1, 25)
  }
  if (v.vault && v.project && v.vault !== v.project) throw new Failure('USAGE', 'Choose one vault ID.')
  if (command === 'create') {
    if (p[0].length > 100 || /[\u0000-\u001f\u007f]/u.test(p[0]))
      throw new Failure('USAGE', 'Use a vault name of up to 100 printable characters.')
    req.name = p[0].trim()
  }
  if (command === 'approve') {
    const code = /^peer-kb:([a-f0-9]{64}):([a-f0-9]{64})$/i.exec(p[0])
    if (!code) throw new Failure('USAGE', 'Paste the complete member code from the guest.')
    if (req.project && req.project !== code[1].toLowerCase())
      throw new Failure('WRONG_VAULT', 'This member code belongs to a different vault.')
    req.project = req.sourceId = code[1].toLowerCase()
    req.memberId = code[2].toLowerCase()
  }
  if (v.wait !== undefined) req.waitMs = number(v.wait, 0, 600) * 1000
  if (command === 'init' && (!v.workspace?.trim() || !v.project?.trim()))
    throw new Failure('USAGE', 'init needs --workspace and --project names.')
  if (command === 'use') req.project = p[0]
  if (command === 'grant') {
    if (!/^[\da-f]{64}$/i.test(p[0])) throw new Failure('USAGE', 'Use a member ID from members.')
    req.memberId = p[0].toLowerCase()
  }
  if (command === 'search') {
    if (p[0].length > 10000) throw new Failure('USAGE', 'Limit queries to 10,000 characters.')
    req.query = p[0]
  }
  if (command === 'graph' && v.output) req.output = path.resolve(v.output)
  if (command === 'read') {
    req.sourceId = p[0]
    if (v.output) req.output = path.resolve(v.output)
  }
  if (command === 'add') {
    req.file = path.resolve(p[0])
    if (v.preview) req.preview = true
    if (v.review !== undefined) {
      if (!/^[a-f0-9]{64}$/.test(v.review) || v.preview)
        throw new Failure('USAGE', 'Pass the review value from add --preview when saving.')
      req.review = v.review
    }
    if (v['grow-to'] !== undefined) {
      if (!req.review) throw new Failure('USAGE', 'A capacity increase requires the token from add --preview.')
      req.growToBytes = number(v['grow-to'], 1, Number.MAX_SAFE_INTEGER)
    }
    if (v['request-id'] !== undefined && !/^[\w.:-]{1,128}$/.test(v['request-id']))
      throw new Failure('USAGE', 'Use 1 to 128 letters, digits or . _ : - for the request ID.')
    req.requestId = v['request-id']
  }
  if (command === 'sync') {
    if (p[0]) req.folder = path.resolve(p[0])
    req.off = !!v.off
    req.grow = !!v.grow
    req.allowDeletes = !!v['allow-deletes']
    req.background = !!v.background
    req.autoUpdate = (!!v['auto-update'] || req.background) && !v.off
    // These ask for one particular run, so they stay in this window.
    req.foreground = !!(v.foreground || req.grow || req.allowDeletes || req.autoUpdate)
  }
  if (command === 'background') {
    req.off = !!v.off
    req.login = !!v.login
  }
  if (command === 'invite') req.device = !!v.device
  if (command === 'allow-add') req.off = !!v.off
  if (command === 'skill install' || command === 'setup') {
    const target = command === 'setup' ? v.agent : p[0]
    if (!target || !['claude', 'codex', 'cherry'].includes(target))
      throw new Failure('USAGE', 'Choose codex, claude or cherry.')
    req.target = target
  }
  return {
    req,
    json: !!v.json,
    root: ['help', 'version', 'skill install', 'update'].includes(command) ? '' : profileRoot(v.profile)
  }
}
