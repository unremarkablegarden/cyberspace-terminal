// The composer, for an entry or a reply. An entry is public, so its TRANSMIT key
// works only while the arm key is turned; that is the confirmation the feed(1)
// composer asks for.

import { loadFilter } from '@cyberspace/apps/data'
import { DIM, NORMAL, circle, glyph, path, type Page } from '../page.js'
import { caretAt, rowsOf } from '../text.js'
import { View, type Action, type Module, type TextSpec } from '../view.js'

/** Same limit as feed(1), in characters. */
const MAX_BODY = 32768
const PANEL_ROWS = 13
/** Rows of the area above which the full transmitter is drawn instead of two keys. */
const PANEL_MIN = 28

export type Target =
  | { kind: 'post' }
  | { kind: 'reply'; postId: string; to: string; parentId?: string }

/** Drafts by target, stored together. */
type Drafts = Record<string, string>

export class WriteView extends View {
  readonly title = 'WRITE'
  readonly module: Module = 'WRITE'
  override text: TextSpec

  private armed = false
  private busy = false
  /** The caret moved or the text changed since the last draw, so the body follows it. */
  private follow = true
  private drawnCaret = -1

  constructor(c: View['c'], private to: Target) {
    super(c)
    const value = this.drafts()[this.key] ?? ''
    this.text = { value, caret: value.length, multiline: true, max: MAX_BODY, label: 'Entry' }
  }

  private get key(): string {
    return this.to.kind === 'post' ? 'post' : `${this.to.postId} ${this.to.parentId ?? ''}`
  }

  private drafts(): Drafts {
    try { return JSON.parse(this.c.deps.draft.get() ?? '{}') as Drafts } catch { return {} }
  }

  private save(): void {
    const all = this.drafts()
    if (this.text.value) all[this.key] = this.text.value
    else delete all[this.key]
    this.c.deps.draft.set(Object.keys(all).length ? JSON.stringify(all) : null)
  }

  override leave(): void { this.armed = false }

  override typed(): void {
    this.save()
    this.armed = false
    this.status = ''
  }

  override actions(): Action[] {
    const clear: Action = { text: 'CLEAR', off: !this.text.value, plain: true, act: () => this.clear() }
    // An entry is sent from the transmitter.
    if (this.to.kind === 'post') return [clear, { text: 'FEED', act: () => this.c.go('FEED') }]
    return [{ text: 'SEND', off: !this.ready, act: () => { void this.send() } }, clear]
  }

  private get ready(): boolean {
    return !this.busy && !!this.text.value.trim() && (this.armed || this.to.kind === 'reply')
  }

  private clear(): void {
    if (!this.text.value) { this.c.snd.beep(220, 0.04); return }
    // Two presses: the text is not kept anywhere once cleared.
    if (this.status !== 'CLEAR AGAIN') { this.status = 'CLEAR AGAIN'; this.c.redraw(); return }
    this.wipe()
    this.status = 'CLEARED'
    this.c.redraw()
  }

  private wipe(): void {
    this.text.value = ''
    this.text.caret = 0
    this.save()
    this.c.deps.onField?.()
  }

  private async send(): Promise<void> {
    if (!this.ready) {
      this.c.snd.beep(220, 0.04)
      if (!this.busy) this.status = this.text.value.trim() ? 'SET THE KEY' : 'EMPTY'
      this.c.redraw()
      return
    }
    this.busy = true
    this.loading = true
    this.c.redraw()
    const { api } = this.c
    const content = this.text.value.trim()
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

  /** The body is as tall as its text and the frame, or fills the area. */
  height(cols: number, view: number): number {
    const rows = rowsOf(this.text.value, cols - 4)
    const total = Math.max(view, rows.length + 3)
    if (this.text.caret !== this.drawnCaret || this.follow) {
      this.drawnCaret = this.text.caret
      this.follow = false
      const y = caretAt(rows, this.text.caret).row + 1
      if (y < this.scroll + 1) this.scroll = y - 1
      else if (y > this.scroll + view - 3) this.scroll = y - view + 3
    }
    return total
  }

  draw(p: Page): void {
    const to = this.to.kind === 'post' ? 'TO FEED' : `TO @${this.to.to}`
    const i = p.box({ x: 0, y: 0, w: p.cols, h: p.rows }, to, `${this.text.value.length} CH`, true)
    const rows = rowsOf(this.text.value, p.cols - 4)
    rows.forEach((r, k) => p.text(2, 1 + k, r.text, NORMAL))
    const at = caretAt(rows, this.text.caret)
    const under = rows[at.row]!.text[at.col] ?? ' '
    p.text(2 + at.col, 1 + at.row, under, NORMAL, 1)
    p.field = { ...i, padX: 1, padY: 0 }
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
    p.hit('arm', { x: left, y: 1, w: 14, h: h - 2 }, arm)
    p.key('transmit', { x: left + 15, y: 2, w: 17, h: h - 4 }, 'TRANSMIT', send, { filled: this.ready, off: !this.ready, scale: 2 })
  }
}

