import { execFile } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Failure } from './args.js'

const run = promisify(execFile)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const clean = (value: string) =>
  stripVTControlCharacters(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
const label = (value: string) => clean(value).replace(/\s+/g, ' ').trim()
export type Account = { id: number; type: string; identifier: string; email?: string; display_name?: string }
export type Thread = { id: number; message: number; reference: string; title: string }
type Message = {
  id: number
  conversation_id: number
  source_conversation_id: string
  source_message_id: string
  sent_at: string
  from?: { name?: string; email?: string }[]
  body_text?: string
  deleted_from_source_at?: string
}
type ThreadPage = {
  conversation_id: number
  total: number
  offset: number
  has_more: boolean
  messages: Message[]
}
export type Snapshot = { text: string; name: string; requestId: string; count: number }

export class Archive {
  constructor(readonly home: string) {}
  private async json<T>(args: string[]): Promise<T> {
    try {
      const { stdout } = await run('msgvault', ['--home', this.home, '--local', ...args], {
        timeout: 60000,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true
      })
      return JSON.parse(stdout)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT')
        throw new Failure('MSGVAULT_MISSING', 'Install MsgVault 0.26 or later to use this importer.')
      if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        throw new Failure('MSGVAULT_LIMIT', 'This archive page exceeds the reader’s size limit.')
      throw new Failure(
        'MSGVAULT_READ',
        'MsgVault could not read this selection. Check the local archive and its daemon with msgvault daemon status.'
      )
    }
  }
  async accounts() {
    if (!(await fs.stat(this.home).catch(() => null))?.isDirectory())
      throw new Failure('MSGVAULT_HOME', 'Choose an existing local MsgVault archive directory.')
    if (
      !(await fs.stat(path.join(this.home, 'msgvault.db')).catch(() => null)) &&
      !(await fs.stat(path.join(this.home, 'config.toml')).catch(() => null))
    )
      throw new Failure('MSGVAULT_HOME', 'This directory has no MsgVault database or configuration.')
    return (await this.json<Account[]>(['list-accounts', '--json'])).filter(
      (a) => Number.isSafeInteger(a.id) && a.identifier
    )
  }
  async threads(account: Account, query: string, kind: 'chat' | 'email') {
    if (kind === 'chat') {
      const page = await this.json<{
        results: {
          source_id: number
          conversation_id: number
          message_id: number
          source_conversation_id: string
          title: string
        }[]
        has_more: boolean
      }>(['find-chat', '--json', '--source-id', String(account.id), '--limit', '100', '--', query])
      return {
        threads: page.results
          .filter((r) => r.source_id === account.id)
          .map((r) => ({
            id: r.conversation_id,
            message: r.message_id,
            reference: r.source_conversation_id,
            title: r.title
          })),
        more: page.has_more
      }
    }
    const results = await this.json<
      { id: number; conversation_id: number; source_conversation_id: string; subject: string }[]
    >(['search', '--json', '--mode', 'fts', '--limit', '100', '--account', account.identifier, '--', query])
    const unique = new Map<number, Thread>()
    for (const r of results)
      if (!unique.has(r.conversation_id))
        unique.set(r.conversation_id, {
          id: r.conversation_id,
          message: r.id,
          reference: r.source_conversation_id,
          title: r.subject || 'Untitled thread'
        })
    return { threads: [...unique.values()], more: results.length === 100 }
  }
  page(thread: Thread, offset: number, limit: number) {
    return this.json<ThreadPage>([
      'show-thread',
      String(thread.message),
      '--json',
      '--strip-quoted=false',
      '--limit',
      String(limit),
      '--offset',
      String(offset)
    ])
  }
}

function dayBound(value: string, following: boolean) {
  if (!value) return following ? Infinity : -Infinity
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Failure('DATE_RANGE', 'Enter a calendar date as YYYY-MM-DD.')
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day)
    throw new Failure('DATE_RANGE', 'That calendar date does not exist.')
  if (following) date.setDate(day + 1)
  return date.getTime()
}

export async function snapshot(
  archive: Pick<Archive, 'page'>,
  account: Account,
  thread: Thread,
  from = '',
  through = ''
): Promise<Snapshot> {
  const start = dayBound(from, false),
    end = dayBound(through, true)
  if (start >= end) throw new Failure('DATE_RANGE', 'The end date must be on or after the start date.')
  const ref = hash([account.type, account.identifier, thread.reference || thread.id].join('\0')).slice(0, 20)
  const title = label(thread.title) || 'Untitled conversation'
  const lines = ['# ' + title, '', 'Source: MsgVault · ' + label(account.type) + ' · thread ' + ref]
  if (from || through)
    lines.push('Selected dates: ' + (from || 'beginning') + ' through ' + (through || 'latest'))
  const seen = new Set<number>()
  let total: number | undefined,
    offset = 0,
    count = 0,
    bytes = 0,
    limit = 100
  for (;;) {
    let page: ThreadPage
    try {
      page = await archive.page(thread, offset, limit)
    } catch (e) {
      if ((e as Failure).code !== 'MSGVAULT_LIMIT' || limit === 1) throw e
      limit = Math.max(1, Math.floor(limit / 2))
      continue
    }
    total ??= page.total
    if (
      page.conversation_id !== thread.id ||
      page.offset !== offset ||
      page.total !== total ||
      !Array.isArray(page.messages)
    )
      throw new Failure('ARCHIVE_CHANGED', 'The conversation changed while reading. Open the preview again.')
    for (const m of page.messages) {
      if (
        m.conversation_id !== thread.id ||
        (thread.reference && m.source_conversation_id !== thread.reference) ||
        !Number.isSafeInteger(m.id) ||
        seen.has(m.id)
      )
        throw new Failure(
          'ARCHIVE_CHANGED',
          'The conversation changed while reading. Open the preview again.'
        )
      seen.add(m.id)
      const dated = m.sent_at && !m.sent_at.startsWith('0001-') && Number.isFinite(Date.parse(m.sent_at))
      if (m.deleted_from_source_at || (!dated && (from || through))) continue
      if (dated && (Date.parse(m.sent_at) < start || Date.parse(m.sent_at) >= end)) continue
      const body = clean(m.body_text || '').trim()
      if (!body) continue
      const author =
        (m.from || [])
          .map((a) => label(a.name || a.email || ''))
          .filter(Boolean)
          .join(', ') || 'Unknown author'
      const block =
        '\n## ' +
        (dated ? new Date(m.sent_at).toISOString() : 'Undated') +
        ' · ' +
        author +
        '\n\n' +
        body +
        '\n\nMsgVault message ' +
        m.id
      bytes += Buffer.byteLength(block)
      if (bytes > 100 * 1024 * 1024 - 4096)
        throw new Failure('IMPORT_SIZE', 'Choose a shorter date range to fit the 100 MiB file limit.')
      lines.push(block)
      count++
    }
    offset += page.messages.length
    if (page.has_more ? !page.messages.length || offset >= total : offset !== total)
      throw new Failure('ARCHIVE_CHANGED', 'The conversation changed while reading. Open the preview again.')
    if (!page.has_more) break
  }
  if (!count) throw new Failure('EMPTY_HISTORY', 'No text messages fall in this selection.')
  const text = lines.join('\n') + '\n'
  const slug =
    title
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 55) || 'conversation'
  return { text, count, name: slug + '-' + ref.slice(0, 8) + '.md', requestId: 'msgvault:' + hash(text) }
}

export async function saveSnapshot<T>(item: Snapshot, add: (file: string, requestId: string) => Promise<T>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'peer-kb-import-'))
  try {
    const file = path.join(dir, item.name)
    await fs.writeFile(file, item.text, { mode: 0o600, flag: 'wx' })
    return await add(file, item.requestId)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}
