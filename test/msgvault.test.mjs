import { strict as assert } from 'node:assert'
import { promises as fs } from 'node:fs'
import test from 'node:test'
import { snapshot, saveSnapshot } from '../dist/msgvault.js'
import { invitation } from '../dist/invite.js'
import { parse } from '../dist/args.js'

const account = { type: 'telegram', id: 1, identifier: 'private-account@example.test' }
const thread = { id: 4, title: 'Team notes', reference: 'room-3', message: 119 }
const date = new Date(2025, 5, 3, 12).toISOString()
const rows = Array.from({ length: 113 }, (_, i) => ({
  id: i + 1,
  conversation_id: 4,
  source_conversation_id: 'room-3',
  sent_at: i < 104 ? new Date(2025, 5, 2, 12).toISOString() : date,
  from: [{ name: 'Ada' }],
  body_text: 'Message ' + (i + 1),
  bcc: [{ email: 'private-bcc' }],
  attachments: [{ filename: 'private-file' }],
  body_html: '<b>private-html</b>'
}))
const archive = (messages, amend = (p) => p) => ({
  async page(t, offset, limit) {
    assert.equal(t, thread)
    return amend({
      conversation_id: 4,
      offset,
      total: messages.length,
      has_more: offset + limit < messages.length,
      messages: messages.slice(offset, offset + limit)
    })
  }
})

test('history preview pages one thread, filters local calendar days and shares only reviewed fields', async () => {
  const messages = rows.map((r) => ({ ...r }))
  messages[111].deleted_from_source_at = date
  messages[112].body_text = ''
  const item = await snapshot(archive(messages), account, thread, '2025-06-03', '2025-06-03')
  assert.equal(item.count, 7)
  assert.match(item.text, /MsgVault message 105/)
  assert.doesNotMatch(item.text, /message 104|private-|message 112|message 113/)
  let staged
  await saveSnapshot(item, async (file, id) => {
    staged = file
    assert.equal(id, item.requestId)
    assert.equal(await fs.readFile(file, 'utf8'), item.text)
  })
  await assert.rejects(fs.stat(staged), { code: 'ENOENT' })
  assert.deepEqual(await snapshot(archive(messages), account, thread, '2025-06-03', '2025-06-03'), item)
  messages[104].body_text = 'Explicitly edited'
  assert.notEqual(
    (await snapshot(archive(messages), account, thread, '2025-06-03', '2025-06-03')).requestId,
    item.requestId
  )
  await assert.rejects(snapshot(archive(messages), account, thread, '2025-02-31'), { code: 'DATE_RANGE' })
  await assert.rejects(snapshot(archive(messages), account, thread, '2025-12-01', '2025-01-01'), {
    code: 'DATE_RANGE'
  })
  await assert.rejects(snapshot(archive(messages), account, thread, '2026-01-01'), { code: 'EMPTY_HISTORY' })
})

test('history import rejects mixed threads, repeated records and truncated pages', async () => {
  for (const amend of [
    (p) => ({ ...p, conversation_id: 5 }),
    (p) => ({ ...p, offset: 1 }),
    (p) => ({ ...p, has_more: false }),
    (p) => ({ ...p, messages: [{ ...rows[0], source_conversation_id: 'wrong' }] }),
    (p) => ({ ...p, messages: [rows[0], rows[0]] })
  ])
    await assert.rejects(snapshot(archive(rows, amend), account, thread), { code: 'ARCHIVE_CHANGED' })
})

test('vault invite and member code bind the target vault, and native invitations remain usable', () => {
  const id = 'a'.repeat(64),
    member = 'b'.repeat(64),
    raw = 'qvac://workspace/abcde'
  const req = parse(['join']).req
  assert.equal(invitation(req, raw).invite, raw)
  assert.equal(invitation(req, 'peer-kb://join/' + id + '#' + raw).project, id)
  assert.throws(() => invitation(parse(['pair']).req, 'peer-kb://join/' + id + '#' + raw), {
    code: 'BAD_INVITE'
  })
  assert.throws(() => parse(['approve', 'peer-kb:' + id + ':' + member, '--vault', member]), {
    code: 'WRONG_VAULT'
  })
  assert.equal(parse(['files', '--vault', id]).req.project, id)
  assert.throws(() => parse(['create', 'a'.repeat(101)]), { code: 'USAGE' })
})
