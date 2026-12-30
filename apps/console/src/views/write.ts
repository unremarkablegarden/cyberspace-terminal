// The composer, for an entry or a reply. An entry is public, so its TRANSMIT key
// works only while the arm key is turned; that is the confirmation the feed(1)
// composer asks for.

import { loadFilter } from '@cyberspace/apps/data'
import { DIM, NORMAL, circle, glyph, path, type Page } from '../page.js'
import type { Action, Module, View } from '../view.js'
import { TextAreaView } from './textarea.js'

/** Same limit as feed(1), in characters. */
const MAX_BODY = 32768
const PANEL_ROWS = 13
/** Rows of the area above which the full transmitter is drawn instead of two keys. */
const PANEL_MIN = 28

export type Target =
  | { kind: 'post' }
  | { kind: 'reply'; postId: string; to: string; parentId?: string }

const keyOf = (to: Target): string => (to.kind === 'post' ? 'post' : `${to.postId} ${to.parentId ?? ''}`)

export class WriteView extends TextAreaView {
  readonly title = 'WRITE'
  readonly module: Module = 'WRITE'
  override get mark(): string[] { return this.to.kind === 'post' ? ['WRITE'] : ['reply', this.to.postId, this.to.to, this.to.parentId ?? ''] }
  private armed = false
  private busy = false

  constructor(c: View['c'], private to: Target) {
    super(c, c.draft(keyOf(to)) ?? '', MAX_BODY, 'Entry')
  }

  private save(): void { this.c.keep(keyOf(this.to), this.body.value || null) }

  override leave(): void { this.armed = false }

  override typed(): void {
    this.save()
    this.armed = false
    this.status = ''
  }

  override actions(): Action[] {
    const clear: Action = { text: 'CLEAR', off: !this.body.value, filled: false, act: () => this.clear() }
    // An entry is sent from the transmitter.
    if (this.to.kind === 'post') return [clear, { text: 'FEED', icon: 'FEED', act: () => this.c.go('FEED') }]
    return [{ text: 'SEND', icon: 'SEND', off: !this.ready, act: () => { void this.send() } }, clear]
  }

  private get ready(): boolean {
    return !this.busy && !!this.body.value.trim() && (this.armed || this.to.kind === 'reply')
  }

  private clear(): void {
    if (!this.body.value) { this.c.snd.beep(220, 0.04); return }
    // Two presses: the text is not kept anywhere once cleared.
    if (this.status !== 'CLEAR AGAIN') { this.status = 'CLEAR AGAIN'; this.c.redraw(); return }
    this.wipe()
    this.status = 'CLEARED'
    this.c.redraw()
  }

  private wipe(): void {
    this.body.value = ''
    this.body.caret = 0
    this.save()
    this.c.deps.onField?.()
  }

  private async send(): Promise<void> {
    if (!this.ready) {
      this.c.snd.beep(220, 0.04)
      if (!this.busy) this.status = this.body.value.trim() ? 'SET THE KEY' : 'EMPTY'
      this.c.redraw()
      return
    }
    this.busy = true
    this.loading = true
    this.c.redraw()
    const { api } = this.c
    const content = this.body.value.trim()
    try {
      if (this.to.kind === 'post') {
        // Whether an entry shows outside the site is the member's own default, as in feed(1).
        const { blog } = await loadFilter(api)
        await api.post('/v1/posts', { content, topics: [], isNSFW: false, isPublic: blog })
      } else {
        await api.post('/v1/replies', {
          postId: this.to.postId, content, ...(this.to.parentId && { parentReplyId: this.to.parentId }),
        })
      }
      this.wipe()
      this.c.snd.blip(660, 0.06, 0)
      this.busy = this.loading = this.armed = false
      if (this.c.top !== this) return
      if (this.to.kind === 'post') this.c.go('FEED')
      else this.c.back()
    } catch (e) {
      this.busy = this.loading = this.armed = false
      this.status = (e as Error).message || 'POST FAILED'
      this.c.snd.beep(220, 0.12)
      this.c.redraw()
    }
  }

  draw(p: Page): void {
    this.drawText(p, this.to.kind === 'post' ? 'TO FEED' : `TO @${this.to.to}`, `${this.body.value.length} CH`)
  }

  private panel(rows: number): boolean {
    return this.to.kind === 'post' && rows >= PANEL_MIN
  }

  override footRows(_cols: number, rows: number): number {
    if (this.panel(rows)) return PANEL_ROWS
    // A reply is sent with the key row alone.
    return this.to.kind === 'post' ? 3 : 0
  }

  override drawFoot(p: Page): void {
    const arm = (): void => { this.armed = !this.armed; this.status = ''; this.c.redraw() }
    const send = (): void => { void this.send() }
    if (p.rows < PANEL_ROWS) {
      p.keys(0, 3, [
        { id: 'arm', text: this.armed ? 'ARMED' : 'ARM', act: arm, filled: this.armed },
        { id: 'transmit', text: 'TRANSMIT', act: send, filled: this.ready, off: !this.ready },
      ])
      return
    }
    const w = p.cols, h = p.rows
    p.box({ x: 0, y: 0, w, h }, 'TRANSMITTER', this.busy ? 'SENDING' : this.armed ? 'ARMED' : 'SAFE')
    // The dial is a square of 14 columns; the key beside it takes the same rows.
    const left = Math.max(1, (w - 32) >> 1)
    p.vector({ x: left, y: 1, w: 14, h: h - 2 }, m => {
      // Left of the middle: ARM is written to the right of the dial.
      const x = m.w / 2 - 14, r = Math.min(x - 4, (m.h - 44) / 2), y = m.h - r - 6
      circle(m, x, y, r)
      circle(m, x, y, r - 2)
      const a = this.armed ? Math.PI / 4 : 0
      const turn = (pts: number[]): number[] => pts.map((_, i) => {
        const u = pts[i & ~1]!, v = pts[i | 1]!
        return i & 1 ? y + u * Math.sin(a) + v * Math.cos(a) : x + u * Math.cos(a) - v * Math.sin(a)
      })
      const k = r * 0.7, b = r * 0.15
      path(m, turn([-b, -k, b, -k, b, k, -b, k, -b, -k]))
      path(m, turn([0, -k + 5, 0, -k * 0.3]))
      m.line(x, y - r - 4, x, y - r - 12)
      const d = (r + 4) * Math.SQRT1_2, e = (r + 12) * Math.SQRT1_2
      m.line(x + d, y - d, x + e, y - e)
      const say = (s: string, sx: number, sy: number): void => [...s].forEach((c, i) => glyph(m, sx + i * p.cw, sy, c, p.face.bold))
      say('SAFE', x - 2 * p.cw, y - r - 14 - p.ch)
      say('ARM', x + e + 4, y - e - 6)
    }, this.armed ? NORMAL : DIM)
    p.hit('arm', { x: left, y: 1, w: 14, h: h - 2 }, arm, { unmarked: true })
    p.key('transmit', { x: left + 15, y: 2, w: 17, h: h - 4 }, 'TRANSMIT', send, { filled: this.ready, off: !this.ready, scale: 2 })
  }
}

