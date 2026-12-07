import crypto from 'bare-crypto'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import process from 'bare-process'
import { EMBEDDINGGEMMA_300M_Q4_0 as embedding } from '@qvac/inference/models'

export const MODEL = embedding.name

export async function modelCache(root) {
  const shared = process.env.QVAC_MODEL_CACHE_PATH || path.join(os.homedir(), '.qvac', 'models')
  const probe = path.join(shared, '.peer-kb-' + crypto.randomUUID())
  try {
    fs.mkdirSync(shared, { recursive: true })
    // The SDK validates its cache by creating a file. Access bits alone can say
    // writable even when an agent's filesystem policy makes it read-only.
    fs.writeFileSync(probe, '', { flag: 'wx', mode: 0o600 })
    fs.unlinkSync(probe)
    return shared
  } catch (e) {
    if (!['EPERM', 'EACCES', 'EROFS'].includes(e.code)) throw e
  }
  const local = path.join(root, 'models')
  fs.mkdirSync(local, { recursive: true, mode: 0o700 })
  const prefix = crypto.createHash('sha256').update(embedding.registryPath).digest('hex').slice(0, 16)
  const file = prefix + '_' + embedding.modelId
  const src = path.join(shared, file)
  const dest = path.join(local, file)
  if (fs.existsSync(dest)) return local
  const tmp = dest + '.partial'
  try {
    if (fs.statSync(src).size !== embedding.expectedSize) return local
    fs.copyFileSync(src, tmp, fs.constants.COPYFILE_FICLONE)
    const digest = crypto.createHash('sha256')
    for await (const chunk of fs.createReadStream(tmp)) digest.update(chunk)
    if (digest.digest('hex') === embedding.sha256Checksum) fs.renameSync(tmp, dest)
  } catch (e) {
    // The SDK can download to the profile when the shared weight is absent or unreadable.
    if (!['ENOENT', 'EPERM', 'EACCES'].includes(e.code)) throw e
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
  }
  return local
}
