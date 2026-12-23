import fs from 'bare-fs'
import path from 'bare-path'
import b4a from 'b4a'
import { MODEL } from './host.mjs'
import { decodeMeshInvite } from '@qvac/core/invite'
import { Fail, pause } from './errors.mjs'
import { add, read, search } from './documents.mjs'
import { asDocument, liveEntries } from './eligibility.mjs'

const hex = (key) => key && b4a.toString(key, 'hex')
const usable = (m) => !['kicked', 'leaving', 'error', 'needs-upgrade'].includes(m.state)
const brief = (p) => ({ projectId: p.projectId, name: p.name })
function within(parent, child) {
  const relative = path.relative(parent, child)
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
}

async function first(stream) {
  try {
    return (await stream[Symbol.asyncIterator]().next()).value
  } finally {
    stream.destroy()
  }
}

export function session(host, root, existed) {
  const { engine, harness } = host
  const prefs = path.join(root, 'profile.json')
  let state = fs.existsSync(prefs) ? JSON.parse(fs.readFileSync(prefs, 'utf8')) : {}
  const online = new Map()
  const save = () => {
    fs.writeFileSync(prefs + '.tmp', JSON.stringify(state), { mode: 0o600 })
    fs.renameSync(prefs + '.tmp', prefs)
  }
  async function workspaces() {
    return ((await engine.listMeshes({})).meshes || []).filter((m) => m.workspace && usable(m))
  }
  async function projects(workspaceId) {
    const rows = []
    for (const w of await workspaces()) {
      if (workspaceId && w.meshId !== workspaceId) continue
      for (const p of (await engine.listProjects({ meshId: w.meshId })).projects || []) {
        rows.push({ workspaceId: w.meshId, ...brief(p) })
      }
    }
    return rows
  }
  async function context(args, withEntries = true) {
    const id = args.project || state.projectId
    if (!id) throw new Fail('NO_PROJECT', 'Create or join a vault, or use <vault-id> to select one.')
    const workspace = args.workspace || (id === state.projectId ? state.workspaceId : undefined)
    const p = (await projects(workspace)).find((p) => p.projectId === id)
    if (!p) throw new Fail('PROJECT_UNAVAILABLE', 'This vault is unavailable to your identity.')
    if (!withEntries) return p
    const base = await engine.listKnowledgeBase({ meshId: id })
    return { ...p, entries: liveEntries(base.entries), usedBytes: base.usedBytes, capBytes: base.capBytes }
  }
  // The directory a command runs in decides its vault. A shared default could mix up vaults of different people.
  async function resolveVault({ from, project, workspace }) {
    const dirs = JSON.parse(from)
    const shared = Object.entries(state.folders || {})
    let near = []
    for (const dir of dirs) {
      near = shared.filter(([, folder]) => within(folder, dir) || within(dir, folder)).map(([id]) => id)
      if (near.length) break
    }
    const rows = await projects(near.length ? undefined : workspace)
    const list = (ids) =>
      ids.map((id) => (rows.find((p) => p.projectId === id)?.name || 'Unavailable vault') + ' ' + id).join(', ')
    if (project) {
      if (!near.length || near.includes(project)) return project
      throw new Fail('WRONG_VAULT', 'Refused. This directory belongs to ' + list(near) + ', not to the vault you named.')
    }
    const choices = near.length ? near : rows.map((p) => p.projectId)
    if (choices.length > 1)
      throw new Fail('CHOOSE_VAULT', 'Choose one of your vaults with --vault <id>: ' + list(choices))
    return choices[0]
  }
  async function resolveWorkspace(args) {
    const available = await workspaces()
    const id = args.workspace || (available.length === 1 && available[0].meshId)
    if (!id || !available.some((w) => w.meshId === id))
      throw new Fail('NO_WORKSPACE', 'Choose a joined workspace with --workspace <id>.')
    return id
  }
  function selectVault(p) {
    state.workspaceId = p.workspaceId
    state.projectId = p.projectId
    delete state.opening
    save()
  }
  async function members(meshId) {
    const [{ members }, { devices }, { id }] = await Promise.all([
      engine.listMembers({ meshId }),
      engine.listDevices({ meshId }),
      engine.deviceInfo({})
    ])
    const own = hex(devices?.find((d) => b4a.equals(d.id, id))?.memberId)
    return (members || [])
      .filter((m) => !m.removed)
      .map((m) => ({
        memberId: hex(m.id),
        name: m.name,
        role: m.role,
        self: own === hex(m.id)
      }))
  }
  async function vaults() {
    const rows = await projects()
    const pending = []
    for (const [vaultId, workspaceId] of Object.entries(state.joins || {})) {
      const available = rows.find((p) => p.projectId === vaultId && p.workspaceId === workspaceId)
      if (available) {
        delete state.joins[vaultId]
        if (state.opening === vaultId) selectVault(available)
        else save()
        continue
      }
      const mesh = (await workspaces()).find((w) => w.meshId === workspaceId && w.writable)
      const own = mesh && (await members(workspaceId)).find((m) => m.self)
      pending.push({
        vaultId,
        state: own ? 'awaiting-approval' : 'connecting',
        memberCode: own ? 'peer-kb:' + vaultId + ':' + own.memberId : null
      })
    }
    return {
      vaults: rows.map((p) => ({
        vaultId: p.projectId,
        name: p.name,
        folder: state.folders?.[p.projectId] || null
      })),
      selected: rows.some((p) => p.projectId === state.projectId) ? state.projectId : null,
      pending
    }
  }
  const meshOf = (id) => host.core._meshes.get(id)?.mesh
  // The engine's helper servers keep encrypted copies, so people can catch up while this computer is off.
  const mirrored = (mesh, people) => {
    const core = mesh?.blobs.core
    return !!core?.length &&
      core.peers.some((p) => p.remoteContiguousLength >= core.length && !people.includes(hex(p.remotePublicKey)))
  }
  // People other than you in each vault, and which of their computers are connected right now.
  async function peers(project) {
    const [network, mesh, { id: own }] = await Promise.all([
      first(engine.networkWatch({})),
      first(engine.meshStatusWatch({})),
      engine.deviceInfo({})
    ])
    const connected = host.core.peerDeviceIds
    const now = Date.now()
    const came = connected.some((id) => !online.has(id))
    const left = [...online.keys()].filter((id) => !connected.includes(id))
    if (came || left.length) {
      state.seen = { ...state.seen, ...Object.fromEntries(online), ...Object.fromEntries(connected.map((id) => [id, now])) }
      for (const id of left) online.delete(id)
    }
    for (const id of connected) online.set(id, now)
    if (came || left.length) save()
    const rows = (await projects()).filter((p) => !project || p.projectId === project)
    return {
      network: network.state,
      connected,
      mirrors: mesh.blindPeersConnected || 0,
      vaults: await Promise.all(rows.map(async (p) => {
        const [people, { devices }, base] = await Promise.all([
          members(p.workspaceId),
          engine.listDevices({ meshId: p.workspaceId }),
          engine.listKnowledgeBase({ meshId: p.projectId })
        ])
        return {
          vaultId: p.projectId,
          name: p.name,
          folder: state.folders?.[p.projectId] || null,
          files: liveEntries(base.entries).length,
          mirrored: mirrored(meshOf(p.projectId), connected),
          people: people.filter((m) => !m.self).map((m) => {
            const ids = (devices || [])
              .filter((d) => !d.revoked && !b4a.equals(d.id, own) && hex(d.memberId) === m.memberId)
              .map((d) => hex(d.id))
            const seen = ids.map((id) => online.get(id) ?? state.seen?.[id]).filter(Boolean)
            return {
              name: m.name.replace(/^pee[rk]-kb · /, '').replace(/\.local$/, ''),
              devices: ids,
              online: ids.some((id) => connected.includes(id)),
              seenAt: seen.length ? Math.max(...seen) : null
            }
          })
        }
      }))
    }
  }
  return async function run(args) {
    if (args.from) {
      const report = ['vaults', 'status'].includes(args.command)
      const project = await resolveVault(args).catch((e) => {
        if (!report || e.code !== 'CHOOSE_VAULT') throw e
      })
      args = { ...args, project }
    }
    const ctx = () => context(args)
    switch (args.command) {
      case 'create':
      case 'init': {
        const simple = args.command === 'create'
        const name = simple ? args.name : args.workspace.trim()
        const projectName = simple ? name : args.project.trim()
        let pending = simple ? state.creations?.find((r) => r.project === name) : state.init
        if (
          (pending && (pending.workspace !== name || pending.project !== projectName)) ||
          (!simple && !pending && state.workspaceId)
        ) {
          throw new Fail('PROFILE_IN_USE', 'Choose a new profile to initialize another workspace.')
        }
        if (!pending) {
          pending = {
            workspace: name,
            project: projectName,
            before: (await workspaces()).map((w) => w.meshId)
          }
          if (simple) (state.creations ??= []).push(pending)
          else state.init = pending
          save()
        }
        const init = pending
        // Previous profiles only recorded the selection after creating the workspace.
        if (!init.before && !init.workspaceId) init.workspaceId = state.workspaceId
        if (!init.workspaceId) {
          const candidates = (await workspaces()).filter(
            (w) => w.name === name && !init.before?.includes(w.meshId)
          )
          if (candidates.length > 1)
            throw new Fail(
              'INIT_AMBIGUOUS',
              'Multiple new workspaces match this interrupted initialization. Inspect projects and select one.'
            )
          init.workspaceId =
            candidates[0]?.meshId || (await engine.createWorkspace({ config: { name } })).meshId
          delete init.before
          save()
        }
        if (!init.projectId) {
          const candidates = (await projects(init.workspaceId)).filter((p) => p.name === projectName)
          if (candidates.length > 1)
            throw new Fail(
              'INIT_AMBIGUOUS',
              'Several projects match this interrupted initialization. Use an explicit project ID.'
            )
          init.projectId =
            candidates[0]?.projectId ||
            (await engine.createProject({ meshId: init.workspaceId, config: { name: projectName } }))
              .projectId
          save()
        }
        const result = await context({ workspace: init.workspaceId, project: init.projectId }, false)
        selectVault(result)
        return simple ? { vaultId: result.projectId, name: result.name } : result
      }
      case 'vaults':
        return { ...(await vaults()), ...(args.from && { here: args.project ?? null }) }
      case 'projects':
        return {
          projects: await projects(args.workspace),
          workspaces: (await workspaces()).map((w) => ({ workspaceId: w.meshId, name: w.name || w.label })),
          selected: state.projectId || null
        }
      case 'use': {
        const p = await context(args, false)
        selectVault(p)
        return { ...p, vaultId: p.projectId }
      }
      case 'share':
      case 'invite': {
        const target = args.command === 'share' ? await context(args, false) : null
        const id = target?.workspaceId || (args.device ? undefined : await resolveWorkspace(args))
        const { invite } = await engine.meshInvite(args.device ? {} : { member: true, meshId: id })
        if (!invite) throw new Fail('INVITE_UNAVAILABLE', 'Core could not create an invitation.')
        if (target)
          return { vaultId: target.projectId, invite: 'peer-kb://join/' + target.projectId + '#' + invite }
        return { invite, kind: args.device ? 'device' : 'workspace' }
      }
      case 'join':
      case 'pair': {
        const invite = decodeMeshInvite(args.invite)
        if (!invite) throw new Fail('BAD_INVITE', 'Core could not decode the invitation.')
        if (!!invite.memberInvite !== (args.command === 'join'))
          throw new Fail('WRONG_INVITE_KIND', 'Use join for people and pair for your own Workbench device.')
        if (args.command === 'pair' && (existed || state.bound || state.workspaceId))
          throw new Fail('PROFILE_IN_USE', 'Pair into a fresh profile to protect the existing identity.')
        const targetId = hex(invite.baseKey)
        const known = (await engine.listMeshes({})).meshes?.find((m) => m.meshId === targetId && usable(m))
        if (!known || args.command === 'pair') {
          try {
            await engine.joinMesh({ invite: args.invite })
          } catch {
            throw new Fail('JOIN_FAILED', 'Could not join with this invitation.')
          }
        }
        if (args.project && args.command === 'join') {
          state.joins ??= {}
          state.joins[args.project] = targetId
          state.opening = args.project
        }
        state.bound = true
        existed = true
        save()
        const until = Date.now() + (args.waitMs ?? 12000)
        let writable = false
        do {
          const meshes = (await engine.listMeshes({})).meshes || []
          const mesh = meshes.find((m) => m.meshId === targetId)
          if (mesh?.writable && usable(mesh)) {
            writable = true
            if (mesh.workspace && !state.projectId) {
              state.workspaceId = mesh.meshId
              save()
            }
            break
          }
          await pause(250)
        } while (Date.now() < until)
        if (args.project && args.command === 'join') {
          const info = await vaults()
          return (
            info.pending.find((p) => p.vaultId === args.project) || { state: 'joined', vaultId: args.project }
          )
        }
        return {
          kind: args.command === 'join' ? 'member' : 'device',
          state: writable ? 'joined' : 'joining',
          workspaceId: args.command === 'join' ? targetId : null
        }
      }
      case 'members': {
        const meshId = await resolveWorkspace(args)
        return { workspaceId: meshId, members: await members(meshId) }
      }
      case 'approve':
      case 'grant': {
        const p = await context(args, false)
        if (args.command === 'approve' && p.projectId !== args.sourceId)
          throw new Fail('WRONG_VAULT', 'This member code belongs to a different vault.')
        const memberId = b4a.from(args.memberId, 'hex')
        const { members } = await engine.listMembers({ meshId: p.workspaceId })
        if (!members?.some((m) => !m.removed && b4a.equals(m.id, memberId)))
          throw new Fail('MEMBER_NOT_FOUND', 'Wait for this participant to appear in members.')
        const updated = await engine.addProjectMember({
          meshId: p.workspaceId,
          projectId: p.projectId,
          memberId
        })
        return args.command === 'approve'
          ? { vaultId: p.projectId, memberId: args.memberId, approved: true }
          : { ...brief(updated), memberId: args.memberId }
      }
      case 'allow-add': {
        const p = await context(args, false)
        const allowed = new Set(state.allowed || [])
        if (args.off) allowed.delete(p.projectId)
        else allowed.add(p.projectId)
        state.allowed = [...allowed]
        save()
        return { projectId: p.projectId, addEnabled: !args.off }
      }
      case 'folder': {
        const p = await context(args, false)
        const folders = { ...state.folders }
        if (args.off) delete folders[p.projectId]
        else {
          const current = folders[p.projectId]
          if (current && current !== args.folder)
            throw new Fail('FOLDER_VAULT', p.name + ' already syncs ' + current + '. Turn that off with sync --off.')
          for (const [id, other] of Object.entries(folders))
            if (id !== p.projectId && (within(other, args.folder) || within(args.folder, other)))
              throw new Fail('FOLDER_OVERLAP', 'Another vault already shares ' + other + '. Choose a separate folder.')
          if (within(root, args.folder) || within(args.folder, root))
            throw new Fail('PROFILE_SOURCE', 'Choose a folder outside the peer-kb profile.')
          folders[p.projectId] = args.folder
        }
        state.folders = folders
        save()
        return { vaultId: p.projectId, name: p.name, folder: folders[p.projectId] || null }
      }
      case 'folders': {
        const rows = new Map((await projects()).map((p) => [p.projectId, p.name]))
        return {
          folders: Object.entries(state.folders || {}).map(([vaultId, folder]) => ({
            vaultId,
            folder,
            name: rows.get(vaultId) ?? null
          }))
        }
      }
      case 'embed': {
        await context(args, false)
        const [vector] = await harness.embed({ model: MODEL, texts: [args.query] })
        return { vector: Array.from(vector) }
      }
      case 'remove': {
        const p = await context(args, false)
        if (!state.folders?.[p.projectId]) throw new Fail('NO_FOLDER', 'This vault has no synced folder.')
        await engine.removeKnowledge({ meshId: p.projectId, knowledgeId: args.sourceId, at: Date.now() })
        return { sourceId: args.sourceId, removed: true }
      }
      case 'add':
      case 'add path':
      case 'add with capacity':
        return add(host, ctx, args, state, save)
      case 'read':
        return read(host, ctx, args)
      case 'search':
        return search(host, ctx, args)
      case 'files':
      case 'list': {
        const p = await context(args, false)
        const cache = (await engine.listLocalFiles({ meshId: p.projectId })).files || []
        const { entries, usedBytes, capBytes } = await ctx()
        const documents = entries.map((e) => ({
          ...asDocument(e, cache),
          ...(host.stores.retired(meshOf(p.projectId), e.knowledge.blobId) && { resend: true })
        }))
        if (args.command === 'files')
          return { vaultId: p.projectId, name: p.name, usedBytes, capBytes, documents }
        return { ...p, usedBytes, capBytes, documents }
      }
      case 'peers':
        return peers(args.project)
      case 'check': {
        const { connected, vaults: all } = await peers()
        let repaired = false
        for (const { vaultId, folder } of all) {
          const mesh = meshOf(vaultId)
          if (!folder || !mesh?.blobs.core.writable || !(await host.stores.stuck(mesh))) continue
          host.stores.retire(mesh)
          repaired = true
        }
        return { connected, repaired, others: all.flatMap((v) => v.people.flatMap((p) => p.devices)) }
      }
      case 'status': {
        const network = await first(engine.networkWatch({}))
        const summary = {
          network: network.state,
          connectedPeers: network.peerCount,
          selected: state.projectId || null,
          embeddingModel: MODEL,
          vaults: (await peers(args.project)).vaults,
          pending: (await vaults()).pending
        }
        if (!args.project && (args.from || !state.projectId)) return summary
        const { projectId, entries } = await ctx()
        const sync = await first(engine.syncStatusWatch({ meshId: projectId }))
        return {
          ...summary,
          projectId,
          sync: sync.state,
          pendingOps: sync.pendingOps,
          pendingUploads: sync.pendingUploads,
          documents: entries.length,
          loaded: entries.filter((e) => e.loaded).length,
          addEnabled: !!state.allowed?.includes(projectId)
        }
      }
      case 'model status':
      case 'model fetch': {
        if (args.command === 'model fetch') {
          for await (const event of harness.download({ model: MODEL, addon: 'embeddings' })) {
            if (event.type === 'error' || event.type === 'aborted')
              throw new Fail('MODEL_UNAVAILABLE', event.message || 'The model download stopped.')
          }
        }
        const row = (await harness.list({ type: 'embeddings', cachedOnly: true })).find(
          (m) => m.name === MODEL || m.name === 'EmbeddingGemma-300M-Q4_0'
        )
        return {
          model: MODEL,
          cached: !!row?.isCached,
          bytes: row?.actualSize || null,
          modelsDir: host.modelsDir
        }
      }
      default:
        throw new Fail('UNKNOWN_COMMAND', 'Unknown command.')
    }
  }
}
