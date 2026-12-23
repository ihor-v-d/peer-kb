import os from 'node:os'

const minute = 60000
const settle = 20000
const patience = 3 * minute

export function addresses() {
  return Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((a) => !a.internal && !a.address.startsWith('fe80'))
    .map((a) => a.address)
    .sort()
    .join(' ')
}

// The engine can keep running on sockets that died with the previous network. A fresh connection finds the
// other computers in seconds, so this decides when to ask for one.
export class Watchdog {
  private last = 0
  private network = ''
  private connected: string[] = []
  private lost = new Set<string>()
  private changed = 0
  private alone = 0
  private wait = patience

  check(now: number, network: string, connected: string[], others: string[]) {
    const slept = now - this.last > minute
    if (this.last && (slept || network !== this.network)) {
      this.changed = now
      for (const id of this.connected) this.lost.add(id)
    }
    this.last = now
    this.network = network
    this.connected = connected
    if (!network) return null
    if (this.changed) {
      if (now - this.changed < settle) return null
      this.changed = 0
      const missing = [...this.lost].some((id) => others.includes(id) && !connected.includes(id))
      this.lost.clear()
      if (missing) {
        this.alone = now
        return 'The network changed'
      }
    }
    if (!others.length || others.some((id) => connected.includes(id))) {
      this.alone = 0
      this.wait = patience
      return null
    }
    this.alone ||= now
    if (now - this.alone < this.wait) return null
    this.alone = now
    this.wait = Math.min(this.wait * 2, 30 * minute)
    return 'Nobody has answered for a while'
  }
}
