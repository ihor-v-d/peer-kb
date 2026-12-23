import os from 'bare-os'
import fs from 'bare-fs'
import path from 'bare-path'
import process from 'bare-process'
import { Core, Client } from '@qvac/core'
import { Logger } from '@qvac/core/log'
import { duplexPair } from '@qvac/harness/transport'
import { Harness } from '@qvac/harness'
import { Knowledge } from '@qvac/harness/plugins/knowledge'
import { configureSdkStorage } from '@qvac/harness/sdk-storage'
import { pdfPages } from '@qvac/harness/pdf-pages'
import { extractOfficeText, closeOfficeWorker } from '@qvac/harness/office'

import { modelCache, MODEL } from './model-cache.mjs'
import { Stores } from './stores.mjs'
export { MODEL }

export async function openHost(root, options = {}) {
  // An interrupted import from an older release can leave this private staging file behind.
  const legacyStage = path.join(root, 'staged-import.tmp')
  if (fs.existsSync(legacyStage)) fs.unlinkSync(legacyStage)
  const modelsDir = await modelCache(root)
  const sdkHome = path.join(root, 'sdk')
  const config = configureSdkStorage({ home: sdkHome, models: modelsDir })
  const harness = new Harness({
    modelsDir,
    sdkHome,
    plugins: [new Knowledge({ dir: path.join(root, 'knowledge'), model: MODEL })]
  })
  // Harness starts a live skill-overlay watcher when this variable is set. This
  // retrieval-only peer needs the SDK settings for embedding, but uses no overlay.
  process.env.QVAC_CONFIG_PATH = ''
  try {
    await harness.ready()
  } catch (error) {
    await harness.close()
    throw error
  } finally {
    process.env.QVAC_CONFIG_PATH = config
  }
  const [server, client] = duplexPair()
  const logger =
    process.env.PEER_KB_DEBUG || process.env.PEEK_KB_DEBUG
      ? new Logger({ logFile: path.join(root, 'debug.log'), logLevel: 'debug' })
      : null
  // A private discovery network, for tests and for sites that run their own.
  const bootstrap = process.env.PEER_KB_BOOTSTRAP
  const core = new Core(() => server, {
    ...(bootstrap && { bootstrapNodes: [bootstrap] }),
    logger,
    storagePath: path.join(root, 'core'),
    app: { version: '0.22.0', build: 'peer-kb/0.6.0', channel: 'prod' },
    device: {
      name: 'peer-kb · ' + os.hostname(),
      capabilityProfile: 'mid',
      recommendedModelName: '',
      platform: os.platform()
    },
    ...options
  })
  const stores = new Stores(root)
  stores.use(core)
  const engine = new Client(() => client)
  let unregister
  async function close() {
    try {
      await unregister?.()
      await engine.close()
      await core.close()
    } finally {
      client.destroy()
      await harness.close()
      await closeOfficeWorker()
      logger?.close()
    }
  }
  try {
    await Promise.all([core.ready(), engine.ready()])
    await core.meshReady()
    unregister = core.registerEmbedder(
      { model: MODEL, embed: ({ texts, signal }) => harness.embed({ model: MODEL, texts, signal }) },
      { pdfPages: (bytes, options) => pdfPages(bytes, options), office: extractOfficeText },
      {
        knowledge: {
          upsert: (artifact) => harness.knowledgeUpsert(artifact),
          remove: (id) => harness.knowledgeRemove(id),
          search: (query) => harness.knowledgeSearch(query),
          status: () => harness.knowledgeStatus()
        }
      }
    )
    return { engine, harness, core, stores, close, modelsDir, root }
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
}
