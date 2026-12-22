import fs from '#fs'
import path from '#path'
import crypto from '#crypto'
import b4a from 'b4a'
import { MAX_KNOWLEDGE_BYTES } from '@qvac/core/rag/limits'
import { isSupportedRagDocument } from 'rag-extract'
import { Fail } from './errors.mjs'

const mimeTypes = {
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.html': 'text/html',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}

export const mimeFor = (name) => mimeTypes[path.extname(name).toLowerCase()] || 'application/octet-stream'
export const searchable = (name, bytes) =>
  isSupportedRagDocument({ fileName: name, mimeType: mimeFor(name), bytes: bytes.subarray(0, 4096) })
export const stamp = (st) => [st.dev, st.ino, st.size, Math.trunc(st.mtimeMs), Math.trunc(st.ctimeMs)].join(':')
export const hash = (parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex')
// Node's native resolver expands Windows short paths the same way as the transfer's asynchronous check.
const realpath = fs.realpathSync.native ?? fs.realpathSync

function probe(file, name, st, anyType) {
  if (!st.isFile()) return 'Not a regular file'
  if (st.size > MAX_KNOWLEDGE_BYTES) return 'Over 100 MiB'
  const fd = fs.openSync(file, 'r')
  try {
    if (stamp(fs.fstatSync(fd)) !== stamp(st)) return 'Changed while reading'
    // Core sniffs the same first 4096 bytes when it admits a knowledge upload.
    const bytes = b4a.alloc(Math.min(st.size, 4096))
    const n = bytes.length ? fs.readSync(fd, bytes, 0, bytes.length, 0) : 0
    return anyType || searchable(name, bytes.subarray(0, n)) ? null : 'Unsupported by QVAC Core'
  } finally {
    fs.closeSync(fd)
  }
}

export function planImport(input, profile, anyType = false) {
  const root = realpath(input)
  const stat = fs.statSync(root)
  const folder = stat.isDirectory()
  const name = path.basename(input) || path.basename(root)
  const files = []
  const skipped = []
  const profileDir = realpath(profile)
  const relative = path.relative(profileDir, root)
  if (
    relative === '' ||
    (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))
  )
    throw new Fail('PROFILE_SOURCE', 'Choose documents outside the active peer-kb profile.')

  function collect(file, label, st) {
    const reason = probe(file, label, st, anyType)
    if (reason) skipped.push({ name: label, reason })
    else files.push({ file, name: label, bytes: st.size, stamp: stamp(st) })
  }

  function walk(dir, prefix) {
    for (const part of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, part)
      const label = prefix ? prefix + '/' + part : part
      try {
        const st = fs.lstatSync(file)
        if (part.startsWith('.')) skipped.push({ name: label, reason: 'Hidden entry' })
        else if (st.isSymbolicLink()) skipped.push({ name: label, reason: 'Symbolic link' })
        else if (file === profileDir) skipped.push({ name: label, reason: 'Active peer-kb profile' })
        else if (st.isDirectory() && part === 'node_modules')
          skipped.push({ name: label, reason: 'Dependency folder' })
        else if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(part))
          skipped.push({ name: JSON.stringify(label), reason: 'Control characters in name' })
        else if (st.isDirectory()) walk(file, label)
        else collect(file, label, st)
      } catch (e) {
        if (!['EPERM', 'EACCES', 'ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code)) throw e
        skipped.push({ name: label, reason: 'Unavailable (' + e.code + ')' })
      }
    }
  }
  if (folder) walk(root, name)
  else collect(root, name, stat)
  const kind = folder ? 'folder' : 'file'
  const review = hash([kind, root, files.map((f) => [f.name, f.stamp])])
  return { kind, name, files, skipped, review }
}
