import { openHost } from '../native/host.mjs'

const [root, workspaceId, projectId, memberHex] = Bare.argv.slice(2)
const memberId = Uint8Array.from(memberHex.match(/../g), (byte) => Number.parseInt(byte, 16))
const host = await openHost(root)
try {
  await host.engine.removeProjectMember({ meshId: workspaceId, projectId, memberId })
  // Keep the synthetic grantor reachable while the removed participant catches up.
  await new Promise((resolve) => setTimeout(resolve, 8000))
} finally {
  await host.close()
}
Bare.exit(0)
