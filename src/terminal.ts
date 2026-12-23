import { emitKeypressEvents, type Key } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'

export const safe = (s: string) =>
  stripVTControlCharacters(String(s)).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
const flat = (s: string) => safe(s).replace(/[\r\n]/g, ' ')
export type Row = { id: string; label: string; detail?: string }
export class Navigation extends Error {
  constructor(readonly where: 'back' | 'quit' | 'commands' | 'refresh') {
    super(where)
  }
}
type Stroke = { text: string; key: Key }

function afterInputDrains(ready: () => void) {
  let received = true
  let next: NodeJS.Immediate
  const onData = () => { received = true }
  const cancel = () => {
    clearImmediate(next)
    process.stdin.off('data', onData)
  }
  const check = () => {
    // Consecutive check phases include an I/O poll. A paste can take several polls to drain.
    if (received || process.stdin.readableLength) {
      received = false
      next = setImmediate(check)
    } else {
      cancel()
      ready()
    }
  }
  process.stdin.on('data', onData)
  next = setImmediate(check)
  return cancel
}

export class Terminal {
  context = ''
  status = ''
  private key?: (s: Stroke) => void
  private redraw?: () => void
  private cancel?: (e: Error) => void
  private queued: Stroke[] = []
  private quitting = false
  private previouslyRaw = !!process.stdin.isRaw
  private press = (text: string | undefined, key: Key) => {
    if (key.ctrl && (key.name === 'c' || key.name === 'd')) return this.stop()
    const stroke = { text: text || '', key }
    if (this.key) this.key(stroke)
    else if (this.queued.length < 96000) this.queued.push(stroke)
  }
  private resize = () => this.redraw?.()
  private stop = () => {
    this.quitting = true
    this.cancel?.(new Navigation('quit'))
  }
  constructor(private signal?: AbortSignal) {
    this.quitting = !!signal?.aborted
    signal?.addEventListener('abort', this.stop, { once: true })
    emitKeypressEvents(process.stdin)
    process.stdin.setRawMode(true).resume().on('keypress', this.press).on('end', this.stop)
    process.stdout.on('resize', this.resize)
    process.on('SIGTERM', this.stop)
    process.on('SIGINT', this.stop)
    process.stdout.write('\x1b[?1049h\x1b[?25l')
  }
  close() {
    this.signal?.removeEventListener('abort', this.stop)
    process.stdin.off('keypress', this.press).off('end', this.stop).setRawMode(this.previouslyRaw).pause()
    process.stdout.off('resize', this.resize)
    process.off('SIGTERM', this.stop).off('SIGINT', this.stop)
    process.stdout.write('\x1b[0m\x1b[?25h\x1b[?1049l')
  }
  private get width() {
    return Math.max(12, (process.stdout.columns || 80) - 3)
  }
  private get height() {
    return Math.max(2, (process.stdout.rows || 24) - 8)
  }
  private draw(title: string, lines: string[], hint: string, active = -1, written?: () => void) {
    const clip = (s: string) => Array.from(flat(s)).slice(0, this.width).join('')
    const color = (s: string, n: string) => (process.env.NO_COLOR ? s : '\x1b[' + n + 'm' + s + '\x1b[0m')
    const content = [
      color(clip('peer-kb' + (this.context ? '  /  ' + this.context : '') + (this.status ? '   ' + this.status : '')), '38;5;183;1'),
      '',
      color(clip(title), '1'),
      '',
      ...lines.slice(0, this.height).map((s, i) => (i === active ? color(clip(s), '38;5;183;1') : clip(s))),
      '',
      color(clip(hint), '90')
    ]
    process.stdout.write('\x1b[H\x1b[J' + content.map((s) => ' ' + s).join('\r\n'), written)
  }
  live(status: string) {
    if (status === this.status) return
    this.status = status
    this.redraw?.()
  }
  busy(title: string) {
    this.draw(title, [], 'Ctrl+C  Quit')
  }
  private async input<T>(
    paint: (armed: boolean, written?: () => void) => void,
    handle: (s: Stroke, done: (v: T) => void) => void,
    timeout = 0,
    confirmKey?: string
  ): Promise<T> {
    if (this.quitting) throw new Navigation('quit')
    let timer: ReturnType<typeof setTimeout> | undefined
    let repaint: NodeJS.Immediate | undefined
    let cancelDrain: (() => void) | undefined
    try {
      return await new Promise<T>((resolve, reject) => {
        this.cancel = reject
        const done = (v: T) => {
          this.key = undefined
          resolve(v)
        }
        let armed = !confirmKey
        let frame = 0
        const redraw = () => {
          if (armed) return paint(true)
          cancelDrain?.()
          const current = ++frame
          paint(false, () => {
            if (this.key !== receive || current !== frame) return
            cancelDrain = afterInputDrains(() => {
              armed = true
              paint(true)
            })
          })
        }
        const receive = (s: Stroke) => {
          if (!armed && s.text.toLowerCase() === confirmKey) return
          if (s.key.name === 'escape') {
            this.key = undefined
            reject(new Navigation('back'))
            return
          }
          try {
            handle(s, done)
          } catch (e) {
            this.key = undefined
            reject(e)
            return
          }
          if (this.key && !repaint)
            repaint = setImmediate(() => {
              repaint = undefined
              redraw()
            })
        }
        this.redraw = redraw
        this.key = receive
        redraw()
        const backlog = this.queued.splice(0)
        if (!confirmKey) {
          for (const stroke of backlog) this.press(stroke.text, stroke.key)
        }
        if (timeout) {
          timer = setTimeout(() => reject(new Navigation('refresh')), timeout)
          timer.unref()
        }
      })
    } finally {
      this.key = undefined
      this.cancel = undefined
      this.redraw = undefined
      cancelDrain?.()
      clearTimeout(timer)
      if (repaint) clearImmediate(repaint)
    }
  }
  async menu(
    title: string,
    rows: Row[],
    options: { palette?: boolean; commands?: boolean; hint?: string; timeout?: number } = {}
  ) {
    let index = 0,
      filter = ''
    const entries = () =>
      options.palette ? rows.filter((r) => r.label.toLowerCase().includes(filter.toLowerCase())) : rows
    return this.input<string>(
      () => {
        const items = entries()
        index = Math.min(index, Math.max(0, items.length - 1))
        const start = Math.max(0, index - this.height + 1)
        this.draw(
          options.palette ? title + '  /' + filter + '▏' : title,
          items.length
            ? items
                .slice(start, start + this.height)
                .map(
                  (r, i) =>
                    (start + i === index ? '› ' : '  ') + r.label + (r.detail ? '    ' + r.detail : '')
                )
            : ['No matches'],
          options.hint || '↑ ↓  Select   Enter  Open   Esc  Back',
          index - start
        )
      },
      ({ key, text }, done) => {
        const items = entries()
        if (key.name === 'up' || key.name === 'down' || key.name === 'tab')
          index = items.length ? (index + (key.name === 'up' ? -1 : 1) + items.length) % items.length : 0
        else if (key.name === 'home') index = 0
        else if (key.name === 'end') index = Math.max(0, items.length - 1)
        else if (key.name === 'return' && items[index]) done(items[index].id)
        else if (options.commands && text === '/') throw new Navigation('commands')
        else if (options.palette && key.name === 'backspace') {
          filter = filter.slice(0, -1)
          index = 0
        } else if (options.palette && text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text)) {
          filter += text
          index = 0
        } else if (!options.palette && text === 'q') throw new Navigation('quit')
      },
      options.timeout
    )
  }
  async ask(title: string, options: { secret?: boolean; initial?: string; optional?: boolean } = {}) {
    let value = options.initial || ''
    return this.input<string>(
      () =>
        this.draw(
          title,
          [
            options.secret
              ? value
                ? 'Invitation entered •••'
                : 'Paste invitation ▏'
              : value.slice(-this.width + 2) + '▏'
          ],
          'Enter  Continue   Esc  Cancel'
        ),
      ({ key, text }, done) => {
        if (key.name === 'return') {
          if (value.trim() || options.optional) done(value.trim())
        } else if (key.name === 'backspace') value = Array.from(value).slice(0, -1).join('')
        else if (key.ctrl && key.name === 'u') value = ''
        else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(text) && value.length < 96000)
          value += text
      }
    )
  }
  async view(
    title: string,
    body: string,
    action?: { key: string; label: string; confirm?: boolean },
    timeout = 0
  ) {
    let top = 0,
      lines: string[] = [],
      lastWidth = -1
    return this.input<boolean>(
      (armed, written) => {
        if (lastWidth !== this.width) {
          lastWidth = this.width
          lines = []
          for (const raw of safe(body).split('\n')) {
            const chars = Array.from(raw.replace(/\t/g, '    '))
            for (let i = 0; i < Math.max(1, chars.length); i += lastWidth)
              lines.push(chars.slice(i, i + lastWidth).join(''))
          }
        }
        top = Math.min(top, Math.max(0, lines.length - this.height))
        this.draw(
          title,
          lines.slice(top, top + this.height),
          (action && armed ? action.key.toUpperCase() + '  ' + action.label + '   ' : '') +
            (lines.length > this.height ? '↑ ↓  Scroll   ' : '') +
            'Esc  Back',
          -1,
          written
        )
      },
      ({ key, text }, done) => {
        if (action && text.toLowerCase() === action.key) done(true)
        else if (key.name === 'up' || key.name === 'pageup')
          top = Math.max(0, top - (key.name === 'up' ? 1 : this.height))
        else if (key.name === 'down' || key.name === 'pagedown' || text === ' ')
          top += key.name === 'down' ? 1 : this.height
        else if (key.name === 'home') top = 0
        else if (key.name === 'end') top = lines.length
        else if (key.name === 'return' || text === 'q') done(false)
      },
      timeout,
      action?.confirm ? action.key : undefined
    )
  }
}
