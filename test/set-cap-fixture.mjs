import { openHost } from '../native/host.mjs'

const [profile, meshId, capacity] = Bare.argv.slice(2)
const host = await openHost(profile)
try {
  await host.engine.setKnowledgeCap({ meshId, bytes: Number(capacity) })
} finally {
  await host.close()
}
Bare.exit(0)
