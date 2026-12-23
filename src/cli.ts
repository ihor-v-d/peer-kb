import { promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { parse, places, help, Failure } from './args.js'
import { execute, reconnects } from './connection.js'
import type { Peers } from './exchange.js'
import { invitation } from './invite.js'
import type { SyncEvent } from './sync.js'

async function install(target: string, preserveCustom = false) {
  const agentRoot =
    target === 'codex'
      ? process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
      : target === 'cherry'
        ? path.join(os.homedir(), '.agents') // Cherry Studio's System search reads this shared location.
        : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  const dir = path.join(agentRoot, 'skills', 'peer-kb')
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, 'SKILL.md')
  const contents = await fs.readFile(fileURLToPath(new URL('../skills/peer-kb/SKILL.md', import.meta.url)))
  const receipt = path.join(dir, '.peer-kb-sha256')
  const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
  let status = 'installed'
  try {
    await fs.writeFile(file, contents, { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    const old = await fs.readFile(file)
    status = 'current'
    if (!old.equals(contents)) {
      const previous = await fs.readFile(receipt, 'utf8').catch(() => '')
      if (previous !== digest(old)) {
        if (preserveCustom) return { target, path: file, status: 'custom-preserved' }
        throw new Failure('SKILL_EXISTS', 'A customized skill exists at ' + file + '.')
      }
      const tmp = file + '.' + randomUUID()
      try {
        await fs.writeFile(tmp, contents, { flag: 'wx', mode: 0o600 })
        if (!(await fs.readFile(file)).equals(old))
          throw new Failure('SKILL_CHANGED', 'The skill changed during setup. Run setup again.')
        await fs.rename(tmp, file)
      } finally {
        await fs.rm(tmp, { force: true })
      }
      status = 'updated'
    }
  }
  await fs.writeFile(receipt, digest(contents), { mode: 0o600 })
  return { target, path: file, status }
}
async function inviteInput() {
  const tty = process.stdin.isTTY
  if (tty) {
    process.stderr.write('Paste the private invitation and press Enter (input hidden).\n')
    process.stdin.setRawMode(true)
  }
  let input = ''
  try {
    for await (const chunk of process.stdin) {
      input += chunk.toString()
      if (input.length > 96000) throw new Failure('BAD_INVITE', 'The invitation is too long.')
      if (tty) {
        if (input.includes('\x03')) throw new Failure('CANCELLED', 'Invitation entry cancelled.')
        const end = input.search(/[\r\n\x04]/)
        if (end >= 0) {
          input = input.slice(0, end)
          break
        }
      }
    }
  } finally {
    if (tty) process.stdin.setRawMode(false)
  }
  return input.trim()
}

// These commands act on one vault. The directory they run in decides which one.
const scoped = new Set([
  'setup', 'tui', 'vaults', 'files', 'list', 'search', 'read', 'graph', 'add', 'allow-add', 'share', 'approve',
  'grant', 'status'
])

let json = process.argv.includes('--json')
try {
  const args = parse(process.argv.slice(2))
  const { root } = args
  let { req } = args
  json = args.json
  if (scoped.has(req.command) || req.off) req.from = JSON.stringify(places())
  if (req.command === 'help') process.stdout.write(json ? JSON.stringify({ help }) + '\n' : help)
  else if (req.command === 'version') {
    const { version } = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'))
    process.stdout.write((json ? JSON.stringify({ version }) : version) + '\n')
  } else {
    if (req.command === 'join' || req.command === 'pair') req = invitation(req, await inviteInput())
    let result: unknown
    if (req.command === 'skill install') result = await install(req.target!)
    else if (req.command === 'setup') {
      const skill = await install(req.target!, true)
      const info = (await execute(root, { command: 'vaults', from: req.from, limit: 5 }, true)) as {
        here: string | null
        vaults: unknown[]
        pending: unknown[]
      }
      result = {
        skill,
        profile: root,
        ...info,
        next: info.here
          ? 'ready'
          : info.vaults.length
            ? 'choose-vault'
            : info.pending.length
              ? 'waiting-for-approval'
              : 'create-or-join'
      }
    } else if (req.command === 'tui') {
      if (!process.stdin.isTTY || !process.stdout.isTTY)
        throw new Failure('TTY_REQUIRED', 'Run peer-kb in an interactive terminal, or use vaults --json.')
      const { browser } = await import('./tui.js')
      process.stdout.write('Opening peer-kb…\n')
      await execute(root, req, false, (dispatch, signal) => browser(root, dispatch, signal, req.from))
    } else if (req.command === 'update') {
      const { update } = await import('./update.js')
      result = await update((detail) => process.stderr.write(detail + '\n'))
    } else if (req.command === 'graph') {
      const { graph, openFile } = await import('./graph.js')
      await execute(root, req, json, async (dispatch) => {
        const made = await graph(root, req, dispatch, (line) => process.stderr.write(line + '\n'))
        if (!json && process.stdout.isTTY) openFile(made.output)
        result = made
      })
    } else if (req.command === 'sync') {
      const { chooseFolder, forget, link, runSync, syncing } = await import('./sync.js')
      const background = await import('./background.js')
      const print = (event: SyncEvent) => {
        const { vault, event: kind, name, detail } = event
        const line = [new Date().toLocaleTimeString(), vault, kind, name, detail].filter(Boolean).join(' · ')
        process.stdout.write((json ? JSON.stringify(event) : line) + '\n')
      }
      if (process.send) {
        // The updater asks this process to close cleanly. It also must not outlive the updater.
        // Ctrl-C reaches both processes, so a second request must not cut the first shutdown short.
        let closing = false
        process.once('SIGINT', () => {
          closing = true
          if (!process.listenerCount('SIGINT')) process.exit(0)
        })
        const stop = () => closing || process.emit('SIGINT')
        process.on('message', (message) => message === 'stop' && stop()).once('disconnect', stop)
        process.channel?.unref()
      }
      if (req.autoUpdate) {
        const { autoUpdate } = await import('./update.js')
        const rest = process.argv.slice(2).filter((arg) => arg !== '--auto-update' && arg !== '--background')
        process.exitCode = await autoUpdate(
          rest,
          (detail, problem) => print({ vault: 'peer-kb', event: problem ? 'problem' : 'update', detail }),
          { stopFile: req.background ? background.stopFile(root) : '' }
        )
      } else if (req.off) {
        const { project, from, limit } = req
        const off = (await execute(root, { command: 'folder', off: true, project, from, limit }, json)) as {
          vaultId: string
        }
        await forget(root, off.vaultId)
        const { folders } = (await execute(root, { command: 'folders', limit }, json)) as { folders: unknown[] }
        if (!folders.length) await background.disable(root)
        result = off
      } else {
        reconnects.on('reconnect', (reason: string) =>
          print({ vault: 'peer-kb', event: 'online', detail: reason + '. Connecting again' })
        )
        if (req.folder) req.folder = await chooseFolder(req.folder)
        if (!req.folder || req.foreground || !background.supported)
          await execute(root, req, json, (dispatch, signal) => runSync(root, req, dispatch, signal, print))
        else {
          let stopped = false
          await execute(root, req, json, async (dispatch, signal) => {
            await link(req, dispatch, signal, print, root)
            stopped = signal.aborted
          })
          const say = (detail: string) => print({ vault: 'peer-kb', event: 'ready', detail })
          if (stopped) process.exitCode = 130
          else if ((await syncing(root)) && !(await background.enabled(root)))
            say('The sync that is already running now includes this folder. To start it with this computer, run: peer-kb background')
          else {
            await background.enable(root)
            say('Sync runs in the background and starts with this computer. You can close this window')
            if (await background.elevated())
              say('This window runs as administrator. Restart the computer once, so that other programs can use peer-kb')
          }
        }
      }
    } else if (req.command === 'background') {
      const background = await import('./background.js')
      if (req.login) background.startHidden(root)
      else if (req.off) result = { background: false, stopped: await background.disable(root) }
      else {
        const { folders } = (await execute(root, { command: 'folders', limit: 5 }, true)) as { folders: unknown[] }
        if (!folders.length) throw new Failure('NO_FOLDER', 'Choose a folder first: peer-kb sync <folder>')
        await background.enable(root)
        result = { background: true }
      }
    } else if (req.command === 'status') {
      const { enabled } = await import('./background.js')
      const { lastOnline, syncing } = await import('./sync.js')
      const status = (await execute(root, req, json)) as Peers & {
        pending: { memberCode: string | null }[]
      }
      const running = await syncing(root)
      const automatic = await enabled(root)
      if (json) result = { ...status, syncing: running, background: automatic }
      else {
        const lines = status.vaults.flatMap(({ name, folder, files, people, mirrored }) => [
          name + ' · ' + (people.some((p) => p.online) ? 'live' : people.length ? 'nobody else online' : 'only you so far'),
          ...people.map((p) => '  ' + (p.online ? '● ' + p.name + ' · online' : '○ ' + p.name + ' · ' + lastOnline(p))),
          '  ' + files + (files === 1 ? ' file' : ' files') + (folder ? ' · ' + folder : ''),
          ...(mirrored ? ['  ✓ An encrypted copy of your files waits for people who are offline'] : []),
          ''
        ])
        for (const { memberCode } of status.pending)
          lines.push(
            memberCode
              ? 'Waiting for approval. Send this member code to the person who invited you:\n  ' + memberCode
              : 'Connecting to the person who invited you.',
            ''
          )
        if (status.network !== 'online') lines.push('This computer has no connection to the peer network.')
        lines.push(
          !running
            ? 'Sync is not running. Start it, now and with this computer: peer-kb background'
            : automatic
              ? 'Sync runs in the background and starts with this computer.'
              : 'Sync is running, but does not start with this computer. To change that: peer-kb background'
        )
        process.stdout.write(lines.join('\n') + '\n')
      }
    } else result = await execute(root, req, json)
    if (result !== undefined) {
      if (
        req.command === 'add' &&
        typeof result === 'object' &&
        result &&
        'failed' in result &&
        Array.isArray(result.failed) &&
        result.failed.length
      )
        process.exitCode = 1
      if (!json && (req.command === 'invite' || req.command === 'share'))
        process.stdout.write((result as { invite: string }).invite + '\n')
      else if (!json && req.command === 'read' && !req.output)
        process.stdout.write((result as { text: string }).text)
      else process.stdout.write(JSON.stringify(result, null, json ? undefined : 2) + '\n')
    }
  }
} catch (e) {
  const err = e as Error & { code?: string }
  const code = err.code || 'ERROR'
  const out = json ? JSON.stringify({ error: { code, message: err.message } }) : code + ' · ' + err.message
  process.stderr.write(out + '\n')
  process.exitCode = 1
}
