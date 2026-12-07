import assert from 'node:assert/strict'
import { readSync, writeSync } from 'node:fs'
import { Terminal } from '../dist/terminal.js'

const ui = new Terminal()
const row = 'Synthetic preview text. '.repeat(3) + '\n'
const body = row.repeat(Math.ceil(10 * 1024 ** 2 / row.length))
try {
  // Hold the first layout at its width measurement until the PTY driver has queued a real keystroke.
  const columns = Object.getOwnPropertyDescriptor(process.stdout, 'columns')
  Object.defineProperty(process.stdout, 'columns', {
    configurable: true,
    get() {
      Object.defineProperty(process.stdout, 'columns', columns)
      writeSync(1, 'Formatting the synthetic preview\n')
      assert.equal(readSync(Number(process.argv[2]), Buffer.alloc(1), 0, 1, null), 1)
      return process.stdout.columns
    }
  })
  assert.equal(await ui.view('Review synthetic text', body, {
    key: 's', label: 'Save reviewed text', confirm: true
  }), true)
  writeSync(1, 'Save accepted\n')
  assert.equal(await ui.view('Raise the limit?', 'Synthetic vault', {
    key: 'r', label: 'Raise reviewed limit', confirm: true
  }), true)
  writeSync(1, 'Raise accepted\n')
} finally {
  ui.close()
}
