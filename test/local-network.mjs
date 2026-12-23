// Runs the given tests on a discovery network inside this computer, without the internet or helper servers.
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

const createTestnet = createRequire(new URL('../native/package.json', import.meta.url))('hyperdht/testnet')
const testnet = await createTestnet(3)
const env = { ...process.env, PEER_KB_BOOTSTRAP: '127.0.0.1:' + testnet.bootstrap[0].port }
const job = spawn(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit', env })
job.on('exit', async (code) => {
  await testnet.destroy()
  process.exit(code ?? 1)
})
