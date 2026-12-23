import fs from 'bare-fs'
import path from 'bare-path'
import b4a from 'b4a'
import SessionState from 'hypercore/lib/session-state.js'

const hex = (key) => b4a.toString(key, 'hex')
const noop = () => {}

// Deleting a replaced file also deletes its Merkle nodes. A peer that stopped syncing inside that range can then
// never verify anything newer from this log. The nodes are small, so keep them and delete only the file data.
const { clear } = SessionState.prototype
SessionState.prototype.clear = function (...range) {
  const state = new Proxy(this, {
    get(target, key) {
      if (key !== 'createWriteBatch') return target[key]
      return () => Object.assign(target.createWriteBatch(), { deleteTreeNode: noop, deleteTreeNodeRange: noop })
    }
  })
  return clear.apply(state, range)
}

// Logs damaged before that change cannot be mended, because no peer has the missing nodes. This device then
// continues the vault in a new log, and the sync sends its current files again.
export class Stores {
  constructor(root) {
    this.file = path.join(root, 'stores.json')
    this.saved = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}
    this.suspects = new Set()
  }
  use(core) {
    const newMesh = core._newMesh
    core._newMesh = (...args) => {
      const mesh = newMesh.apply(core, args)
      const nameOf = mesh._blobCoreName
      mesh._blobCoreName = async (namespace) => {
        const name = await nameOf.call(mesh, namespace)
        const retired = this.saved[hex(mesh.discoveryKey)]
        return retired ? name + '/peer-kb-' + retired.length : name
      }
      return mesh
    }
  }
  retired(mesh, reference) {
    const keys = mesh && this.saved[hex(mesh.discoveryKey)]
    return !!keys && keys.some((key) => reference.includes(key))
  }
  // True once a peer is stuck in two consecutive looks. A single look can fall into the middle of an upload.
  async stuck(mesh) {
    const { core } = mesh.blobs
    const id = hex(mesh.discoveryKey)
    for (const peer of core.peers) {
      const { remoteLength: length, remoteFork: fork } = peer
      if (!peer.remoteSynced || fork !== core.fork || !length || length >= core.length) continue
      if (await peer._canUpgrade(length, fork) || length >= core.length || length !== peer.remoteLength) continue
      if (this.suspects.delete(id)) return true
      this.suspects.add(id)
      return false
    }
    this.suspects.delete(id)
    return false
  }
  retire(mesh) {
    ;(this.saved[hex(mesh.discoveryKey)] ??= []).push(hex(mesh.blobs.core.key))
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.saved), { mode: 0o600 })
    fs.renameSync(this.file + '.tmp', this.file)
  }
}
