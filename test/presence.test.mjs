import test from 'node:test'
import assert from 'node:assert/strict'

import { Presence } from '../dist/sync.js'
import { Watchdog } from '../dist/watchdog.js'

const minute = 60000
function clocked() {
  const dog = new Watchdog()
  let now = 1e12
  // The peer looks every ten seconds.
  return (seconds, network, connected, others = ['vera']) => {
    const reasons = []
    for (let i = 0; i < seconds / 10; i++) {
      now += 10000
      const reason = dog.check(now, network, connected, others)
      if (reason) reasons.push(reason)
    }
    return { reasons, sleep: (ms) => (now += ms) }
  }
}

test('a lost peer after a network change asks for a new connection once', () => {
  const pass = clocked()
  assert.deepEqual(pass(600, 'home', ['vera']).reasons, [])
  assert.deepEqual(pass(20, 'hotspot', []).reasons, [])
  assert.deepEqual(pass(60, 'hotspot', []).reasons, ['The network changed'])
  assert.deepEqual(pass(600, 'hotspot', ['vera']).reasons, [])
  // One of two people coming back is not enough.
  assert.deepEqual(pass(60, 'hotspot', ['vera', 'max'], ['vera', 'max']).reasons, [])
  assert.deepEqual(pass(60, 'home', ['max'], ['vera', 'max']).reasons, ['The network changed'])
})

test('a change that keeps everyone connected, or an absent network, restarts nothing', () => {
  const pass = clocked()
  pass(60, 'home', ['vera'])
  assert.deepEqual(pass(120, 'home vpn', ['vera']).reasons, [])
  assert.deepEqual(pass(1200, '', []).reasons, [])
  assert.deepEqual(pass(30, 'home vpn', []).reasons, ['The network changed'])
})

test('waking up counts as a change, and a long silence is retried less and less often', () => {
  const pass = clocked()
  pass(60, 'home', ['vera']).sleep(20 * minute)
  assert.deepEqual(pass(40, 'home', []).reasons, ['The network changed'])
  assert.equal(pass(3 * 60, 'home', []).reasons.length, 1)
  const day = pass(24 * 3600, 'home', []).reasons.length
  assert.ok(day >= 48 && day <= 52, String(day))
  pass(10, 'home', ['vera'])
  assert.equal(pass(4 * 60, 'home', []).reasons.length, 1)
  assert.deepEqual(clocked()(3600, 'home', [], []).reasons, [])
})

test('presence is told when it changes, without the noise of a restart', () => {
  const said = []
  const presence = new Presence((e) => said.push(e.event + ' ' + e.name), 0)
  const at = (now, online, seenAt) =>
    presence.update({ vaults: [{ vaultId: 'v', name: 'Notes', folder: '/n', people: [{ name: 'vera', devices: ['d'], online, seenAt }] }] }, now)
  at(5000, false, null)
  at(12000, true, 12000)
  at(15000, true, 15000)
  at(25000, false, 15000)
  at(30000, true, 30000)
  assert.deepEqual(said, ['online vera'])
  at(60000, false, 30000)
  at(90000, false, 30000)
  at(95000, true, 95000)
  assert.deepEqual(said, ['online vera', 'offline vera', 'online vera'])
})
