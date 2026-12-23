import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Failure, parse, type Request } from './args.js'
import type { Peers } from './exchange.js'
import { invitation } from './invite.js'
import { lastOnline } from './sync.js'
import { Archive, snapshot, saveSnapshot, type Snapshot } from './msgvault.js'
import { Terminal, Navigation, type Row } from './terminal.js'

type Vault = { vaultId: string; name: string }
type Pending = { vaultId: string; state: string; memberCode?: string }
type Vaults = { vaults: Vault[]; selected: string | null; here?: string | null; pending: Pending[] }
type Doc = {
  sourceId: string
  name: string
  bytes: number
  localIndex: string
  indexing: string
  mime: string
  reason?: string
}
type Problem = { name: string; reason: string }
type Selection = {
  kind: 'file' | 'folder'
  name: string
  files: { name: string; bytes: number }[]
  skipped: Problem[]
  review: string
  capacity: { selectedBytes: number; usedBytes: number; capBytes: number; proposedBytes: number | null }
}
type FolderResult = { documents: Doc[]; failed: Problem[] }
type Hit = { sourceId: string; name: string; excerpt: string; chunkId: string; page: number | null }
const actions = [
  ['files', 'Browse files'],
  ['search', 'Find a passage'],
  ['add', 'Add a file or folder'],
  ['people', 'See who is online'],
  ['share', 'Invite or approve a peer'],
  ['switch', 'Choose a vault'],
  ['create', 'Create a vault'],
  ['join', 'Join with an invite'],
  ['import msgvault', 'Read a local MsgVault archive'],
  ['quit', 'Close peer-kb']
]
function size(n: number) {
  if (n < 1024) return n + ' B'
  if (n < 1024 ** 2) return Math.ceil(n / 1024) + ' KiB'
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MiB'
  return (n / 1024 ** 3).toFixed(2) + ' GiB'
}
const limitSize = (n: number) =>
  n >= 1024 ** 2 && n % (1024 ** 2) === 0 ? (n / 1024 ** 2).toLocaleString('en-US') + ' MiB' : size(n)
const localPath = (p: string) =>
  p === '~' ? homedir() : path.resolve(p.startsWith('~/') ? path.join(homedir(), p.slice(2)) : p)

function droppedPath(input: string) {
  const literal = localPath(input)
  if (existsSync(literal)) return literal
  const quote = input[0]
  if ((quote === "'" || quote === '"') && input.endsWith(quote)) {
    input = input.slice(1, -1)
    if (quote === "'" && process.platform !== 'win32') input = input.replaceAll("'\\''", "'")
  } else if (process.platform !== 'win32') {
    // Terminals commonly shell-escape Finder drops. Decode the path without evaluating it.
    input = input.replace(/\\(.)/gu, '$1')
  }
  return input.startsWith('file://') ? fileURLToPath(input) : localPath(input)
}

function indexLabel(d: Doc) {
  if (d.indexing === 'failed')
    return /empty|no.text|no (extractable|searchable) text/i.test(d.reason || '')
      ? 'no searchable text'
      : 'index failed'
  return d.localIndex === 'loaded' ? 'searchable' : 'indexing'
}

async function copy(text: string) {
  const commands =
    process.platform === 'darwin'
      ? [['pbcopy']]
      : process.platform === 'win32'
        ? [['clip.exe']]
        : [['wl-copy'], ['xclip', '-selection', 'clipboard']]
  for (const [command, ...args] of commands) {
    const ok = await new Promise<boolean>((resolve) => {
      const p = spawn(command, args, {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
        timeout: 4000
      })
      p.once('error', () => resolve(false))
      p.once('exit', (code) => resolve(code === 0))
      p.stdin.on('error', () => {})
      p.stdin.end(text)
    })
    if (ok) return true
  }
  return false
}

export async function browser(
  root: string,
  dispatch: (req: Request) => Promise<unknown>,
  signal?: AbortSignal,
  from?: string
) {
  const ui = new Terminal(signal)
  const request = <T>(req: Request) => dispatch(req) as Promise<T>
  const cmd = <T>(...args: string[]) => request<T>(parse(['--profile', root, '--json', ...args]).req)
  let notice = ''
  async function copyView(title: string, value: string, explanation: string, timeout = 0) {
    if (await ui.view(title, explanation + '\n\n' + value, { key: 'c', label: 'Copy' }, timeout)) {
      notice = (await copy(value))
        ? 'Copied to clipboard.'
        : 'Clipboard unavailable. Select the text or use the equivalent CLI command.'
    }
  }
  async function preview(d: Doc, vault: string) {
    let body = size(d.bytes) + ' · ' + d.mime + '\nSource ' + d.sourceId + '\nSearch · ' + indexLabel(d)
    if (d.reason && d.indexing === 'failed') body += '\n' + d.reason
    try {
      body += '\n\n' + (await cmd<{ text: string }>('read', d.sourceId, '--vault', vault, '--wait', '5')).text
    } catch (e) {
      if ((e as Failure).code !== 'OUTPUT_REQUIRED') throw e
      body += '\n\nExport this original to open the full file.'
    }
    if (await ui.view(d.name, body, { key: 'e', label: 'Export original' })) {
      const target = localPath(await ui.ask('Save original to a new file'))
      await cmd('read', d.sourceId, '--vault', vault, '--output', target)
      notice = 'Saved ' + target
    }
  }
  async function addSelection(vault: Vault, file: string, messages?: Snapshot) {
    ui.busy('Checking files…')
    const req = { command: 'add', file, project: vault.vaultId, requestId: messages?.requestId, limit: 5 }
    const plan = await request<Selection>({ ...req, preview: true })
    const folder = plan.kind === 'folder'
    const count = plan.files.length
    const skipped = plan.skipped.map((s) => s.name + ' · ' + s.reason)
    const summary = count + (count === 1 ? ' file' : ' files')
    const { selectedBytes, usedBytes, capBytes, proposedBytes } = plan.capacity
    const parts = folder
      ? [plan.name, ...plan.files.map((f) => f.name + ' · ' + size(f.bytes))]
      : [messages?.text ?? file]
    const available = size(Math.max(0, capBytes - usedBytes))
    parts.unshift(size(selectedBytes) + ' selected · ' + available + ' available', '')
    if (proposedBytes)
      parts.unshift(`Vault limit would increase from ${limitSize(capBytes)} to ${limitSize(proposedBytes)}.`)
    if (skipped.length) parts.push('', 'Skipped (' + skipped.length + ')', ...skipped)
    if (!count) {
      await ui.view('No files to add', parts.join('\n') + (skipped.length ? '' : '\nThis folder is empty.'))
      return
    }
    const title = messages
      ? messages.count + (messages.count === 1 ? ' message → ' : ' messages → ') + vault.name
      : 'Share ' + (folder ? summary : 'this file') + ' with ' + vault.name + '?'
    const action = {
      key: 's',
      label: proposedBytes ? 'Review capacity increase' : 'Save to this vault',
      confirm: true
    }
    if (!(await ui.view(title, parts.join('\n'), action))) return
    if (proposedBytes) {
      const body = [
        vault.name, '',
        'Current limit  ' + limitSize(capBytes),
        'New limit      ' + limitSize(proposedBytes), '',
        'This changes the storage limit for everyone in this vault.'
      ].join('\n')
      const raise = { key: 'r', label: 'Raise limit and save', confirm: true }
      if (!(await ui.view('Raise the vault limit?', body, raise))) return
    }
    ui.busy('Saving and indexing ' + summary + '…')
    const result = await request<FolderResult | Doc>({
      ...req,
      confirmed: true,
      settleIndex: true,
      review: plan.review,
      growToBytes: proposedBytes ?? undefined
    })
    if ('documents' in result) {
      notice =
        result.documents.length +
        (result.documents.length === 1 ? ' file in vault' : ' files in vault') +
        (skipped.length ? ' · ' + skipped.length + ' skipped' : '')
      const issues = [
        ...result.failed,
        ...result.documents
          .filter((d) => d.indexing === 'failed')
          .map((d) => ({ name: d.name, reason: d.reason || 'Indexing failed' }))
      ]
      if (issues.length)
        await ui.view(
          notice + ' · ' + issues.length + ' need attention',
          issues.map((f) => f.name + ' · ' + f.reason).join('\n')
        )
    } else notice = messages ? 'Saved ' + result.name : 'Added ' + result.name + ' · ' + indexLabel(result)
  }
  async function history(vault: Vault) {
    const home = await ui.ask('Local MsgVault archive directory', {
      initial: process.env.MSGVAULT_HOME || path.join(homedir(), '.msgvault')
    })
    const archive = new Archive(localPath(home))
    ui.busy('Opening the local archive…')
    const accounts = await archive.accounts()
    if (!accounts.length) throw new Failure('EMPTY_ARCHIVE', 'This archive has no message sources yet.')
    const id = await ui.menu(
      'Choose an archive source',
      accounts.map((a) => ({ id: String(a.id), label: a.display_name || a.identifier, detail: a.type }))
    )
    const account = accounts.find((a) => String(a.id) === id)!
    const modes = [
      { id: 'chat', label: 'Find a chat by name' },
      { id: 'email', label: 'Find an email thread by keyword' }
    ]
    if (/mail|imap|mbox|outlook|exchange|graph|pst/i.test(account.type)) modes.reverse()
    const kind = (await ui.menu('Find a conversation', modes)) as 'chat' | 'email'
    const query = await ui.ask(kind === 'chat' ? 'Chat name or participant' : 'Email search words')
    ui.busy('Finding conversations…')
    const { threads, more } = await archive.threads(account, query, kind)
    if (!threads.length)
      throw new Failure('NO_THREADS', 'No conversations found. Try a different name or search word.')
    const chosen = await ui.menu(
      more ? 'Choose a thread · refine the search for more' : 'Choose a thread',
      threads.map((t) => ({ id: String(t.id), label: t.title, detail: String(t.id) }))
    )
    const thread = threads.find((t) => String(t.id) === chosen)!
    const range = await ui.menu('Which messages?', [
      { id: 'all', label: 'Whole conversation' },
      { id: 'dates', label: 'Select a date range' }
    ])
    const start =
      range === 'dates' ? await ui.ask('From local date · YYYY-MM-DD or blank', { optional: true }) : ''
    const end =
      range === 'dates' ? await ui.ask('Through local date · YYYY-MM-DD or blank', { optional: true }) : ''
    ui.busy('Preparing the preview…')
    const item = await snapshot(archive, account, thread, start, end)
    await saveSnapshot(item, (file) => addSelection(vault, file, item))
  }
  let palette = false
  let located = !from
  let open: string | undefined
  let asking = false
  const people = async () => {
    const { vaults } = await request<Peers>({ command: 'peers', project: open, limit: 5 })
    return vaults[0]?.people ?? []
  }
  const pulse = setInterval(async () => {
    if (asking || !open) return
    asking = true
    try {
      const all = await people()
      const live = all.filter((p) => p.online).length
      ui.live(all.length ? (live ? '● ' + live + ' of ' + all.length + ' online' : '○ nobody else online') : '')
    } catch {
      ui.live('')
    } finally {
      asking = false
    }
  }, 3000)
  try {
    for (;;) {
      try {
        if (!located) {
          located = true
          const { here, selected, pending } = await request<Vaults>({ command: 'vaults', from, limit: 5 })
          if (here && here !== selected && !pending.length) await cmd('use', here)
        }
        const info = await cmd<Vaults>('vaults')
        const current = info.vaults.find((v) => v.vaultId === info.selected)
        ui.context = current?.name || ''
        if (open !== current?.vaultId) ui.live('')
        open = current?.vaultId
        let docs: Doc[] = [],
          rows: Row[] = []
        if (current) {
          docs = (await cmd<{ documents: Doc[] }>('files', '--vault', current.vaultId)).documents
          rows = docs.map((d) => ({
            id: d.sourceId,
            label: d.name,
            detail: size(d.bytes) + ' · ' + indexLabel(d)
          }))
          if (!docs.length) rows.push({ id: 'add', label: 'Add your first file or folder' })
          rows.push({ id: 'commands', label: '/ Commands' })
        } else {
          rows = [
            { id: 'create', label: 'Create a vault' },
            { id: 'join', label: 'Join with an invite' }
          ]
          if (info.vaults.length) rows.push({ id: 'switch', label: 'Open an existing vault' })
        }
        for (const p of info.pending)
          rows.unshift({
            id: 'pending:' + p.vaultId,
            label: p.memberCode
              ? 'Waiting for vault approval · show member code'
              : 'Connecting to the inviting peer…',
            detail: p.vaultId.slice(0, 8)
          })
        const heading =
          notice ||
          (current
            ? docs.length
              ? 'Files · ' + docs.length
              : 'This vault is empty'
            : 'Choose your first vault')
        const options = {
          commands: true,
          hint: '↑ ↓  Select   Enter  Open   /  Commands   Q  Quit',
          timeout: info.pending.length ? 2200 : 0
        }
        let action = palette ? 'commands' : await ui.menu(heading, rows, options)
        palette = false
        notice = ''
        if (action === 'commands') {
          const available = actions.filter(
            ([id]) => current || ['create', 'join', 'switch', 'quit'].includes(id)
          )
          action = await ui.menu(
            'peer-kb commands',
            available.map(([id, label]) => ({ id, label: '/' + id, detail: label })),
            { palette: true, hint: 'Type to filter   ↑ ↓  Select   Enter  Run   Esc  Back' }
          )
        }
        if (action === 'quit') break
        if (action === 'files') continue
        if (action === 'create') {
          const name = await ui.ask('Name your vault')
          ui.busy('Creating vault…')
          await cmd('create', '--', name)
          continue
        }
        if (action === 'join') {
          const input = await ui.ask('Paste a private vault invite', { secret: true })
          ui.busy('Joining the vault…')
          await request(invitation({ command: 'join', limit: 5, waitMs: 2000 }, input))
          continue
        }
        if (action === 'switch') {
          if (!info.vaults.length) {
            notice = 'Create or join a vault first.'
            continue
          }
          const id = await ui.menu(
            'Open a vault',
            info.vaults.map((v) => ({ id: v.vaultId, label: v.name, detail: v.vaultId.slice(0, 10) }))
          )
          await cmd('use', id)
          continue
        }
        if (action.startsWith('pending:')) {
          const p = info.pending.find((p) => 'pending:' + p.vaultId === action)!
          if (p.memberCode) {
            for (;;) {
              try {
                await copyView(
                  'Your member code',
                  p.memberCode,
                  'Give this code to any current member of this vault. They can approve your access.',
                  2500
                )
                break
              } catch (e) {
                if (!(e instanceof Navigation) || e.where !== 'refresh') throw e
                if (!(await cmd<Vaults>('vaults')).pending.some((entry) => entry.vaultId === p.vaultId)) break
              }
            }
          } else
            await ui.view(
              'Connecting',
              'Keep the inviting peer online. This request is saved on this device.',
              undefined,
              2200
            )
          continue
        }
        if (!current) continue
        const vault = current.vaultId
        if (action === 'people') {
          for (;;) {
            const all = await people()
            const lines = all.map((p) => (p.online ? '●  ' + p.name + '   online' : '○  ' + p.name + '   ' + lastOnline(p)))
            try {
              await ui.view(
                'Who is here',
                (lines.join('\n') || 'Nobody else has joined this vault yet.') +
                  '\n\nChanges travel by themselves while sync runs on both computers.',
                undefined,
                3000
              )
              break
            } catch (e) {
              if (!(e instanceof Navigation) || e.where !== 'refresh') throw e
            }
          }
        } else if (action === 'add') {
          const file = droppedPath(await ui.ask('Path to the file or folder to add'))
          await addSelection(current, file)
        } else if (action === 'import msgvault') await history(current)
        else if (action === 'share') {
          const what = await ui.menu('Share ' + current.name, [
            { id: 'invite', label: 'Create an invitation', detail: 'Workspace administrators' },
            { id: 'approve', label: 'Approve a member code', detail: 'Any member of this vault' }
          ])
          if (what === 'invite') {
            const { invite } = await cmd<{ invite: string }>('share', '--vault', vault)
            await copyView(
              'Private vault invite',
              invite,
              'Send this invitation privately. After your guest joins the workspace, ' +
                'any member of this vault can approve their member code.'
            )
          } else {
            const code = await ui.ask('Paste the workspace member’s code for this vault')
            if (
              await ui.view('Give this person access to ' + current.name + '?', code, {
                key: 'a',
                label: 'Approve access',
                confirm: true
              })
            ) {
              await cmd('approve', code, '--vault', vault)
              notice = 'Access approved.'
            }
          }
        } else if (action === 'search') {
          const query = await ui.ask('Search this vault')
          ui.busy('Finding passages…')
          const result = await cmd<{ hits: Hit[]; pending: string[]; failed: unknown[] }>(
            'search',
            '--vault',
            vault,
            '--wait',
            '5',
            '--',
            query
          )
          if (!result.hits.length) {
            notice = result.pending.length
              ? 'Files are indexing. Try searching again shortly.'
              : result.failed.length
                ? 'No matches. Some files failed to index.'
                : 'No matching passages.'
            continue
          }
          const hit =
            result.hits[
              Number(
                await ui.menu(
                  'Matching passages',
                  result.hits.map((h, i) => ({
                    id: String(i),
                    label: h.name,
                    detail: h.excerpt.slice(0, 110)
                  }))
                )
              )
            ]
          await ui.view(
            hit.name,
            'Source ' +
              hit.sourceId +
              '\nChunk ' +
              hit.chunkId +
              (hit.page ? '\nPage ' + hit.page : '') +
              '\n\n' +
              hit.excerpt
          )
        } else {
          const d = docs.find((d) => d.sourceId === action)
          if (d) await preview(d, vault)
        }
      } catch (e) {
        if (e instanceof Navigation) {
          if (e.where === 'quit') break
          palette = e.where === 'commands'
        } else {
          try {
            await ui.view('Could not complete this action', (e as Error).message)
          } catch (nav) {
            if (!(nav instanceof Navigation)) throw nav
            if (nav.where === 'quit') break
          }
        }
      }
    }
  } finally {
    clearInterval(pulse)
    ui.close()
  }
}
