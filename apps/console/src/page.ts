// A drawing area of the console: a cell grid of its own, the regions on it that
// take a tap, and the shapes the screens share. console.ts copies the visible
// rows onto the tube's grid, so a page can be taller than the screen.

import { CellGrid, NORMAL, BRIGHT, BOLD, DIM, MUTED } from '@cyberspace/crt/term'
import { keyIcon, keyIconSize, type KeyIcon } from './keyicons.js'
import type { TextSpec } from './view.js'
import { frame, hline, label, plain, wrap, PixelCanvas, type Grid, type PixelFont, type Rect, type Span } from '@cyberspace/tui'

/** The two cuts of the face the console draws in. */
export interface Face {
  regular: PixelFont
  bold: PixelFont
}

/** A drag that starts in a region, in pixels of the grid. */
export interface Drag {
  /** The press, in pixels from the region's top left. False declines it, and the press is a tap or a scroll. */
  start?(x: number, y: number): boolean
  move(dx: number, dy: number, x: number, y: number): void
  end?(): void
  /** The one direction it answers to. A press that sets off the other way scrolls the page. */
  axis?: 'x' | 'y'
}

export interface Hit extends Rect {
  /** Stable across redraws; the keyboard focus is kept by it. */
  id: string
  /** x and y are the tapped point in pixels from the region's top left. */
  act(x: number, y: number): void
  drag?: Drag
  /** Left and Right while it has the keyboard focus; Enter then steps up. */
  step?(by: 1 | -1): void
  /** Arrows while it has the keyboard focus. False passes the arrow on. The region draws its own focus. */
  steer?(dx: number, dy: number): boolean
  /** Enter while it has the keyboard focus, in place of act. */
  enter?(): void
  /** Left out of keyboard focus: a region with a control of its own elsewhere. */
  pointer?: boolean
  /** Not marked while pressed. Keyboard focus still marks it. */
  unmarked?: boolean
}

export interface KeyLook {
  filled?: boolean
  /** Drawn dim. */
  off?: boolean
  /** Size of the text, in whole steps. */
  scale?: number
  icon?: KeyIcon
}

/** Pixels between a key's icon and its word. */
const ICON_GAP = 7

/** Pixel layers of one area: main, faint and ground, the planes of crt cellgrid.js putGlyph. */
export type Layers = (main: PixelCanvas, faint: PixelCanvas, ground: PixelCanvas) => void

const DOUBLE = new Map([...'─═│║┌╔┐╗└╚┘╝├╠┤╣┬╦┴╩┼╬'].reduce<[number, number][]>(
  (out, ch, i, all) => (i % 2 ? out : [...out, [ch.codePointAt(0)!, all[i + 1]!.codePointAt(0)!]]), []))

export class Page {
  readonly g: CellGrid
  readonly hits: Hit[] = []
  /** Where the text fields are drawn, and how far inside each the text starts, in cells. The host lays real inputs over them. */
  readonly fields: (Rect & { padX: number; padY: number; spec: TextSpec })[] = []

  constructor(readonly face: Face, readonly cols: number, readonly rows: number) {
    this.g = new CellGrid(face.regular, Math.max(1, cols), Math.max(1, rows))
  }

  /** The grid as the tui widgets take it. */
  get grid(): Grid { return this.g as unknown as Grid }
  /** Cell size in pixels, the join column included. */
  get cw(): number { return this.g.advance }
  get ch(): number { return this.face.regular.cellH }

  text(x: number, y: number, s: string, attr = NORMAL, inv = 0): void {
    this.g.text(x, y, s, attr, inv)
  }

  /** Text cut to `w` cells. */
  clip(x: number, y: number, w: number, s: string, attr = NORMAL): void {
    if (w > 0) this.text(x, y, [...s].slice(0, w).join(''), attr)
  }

  right(x: number, y: number, s: string, attr = NORMAL): void {
    this.text(x - [...s].length, y, s, attr)
  }

  /** Paragraphs wrapped to `w`, at most `max` rows. Returns the rows used. */
  para(x: number, y: number, w: number, s: string, attr = NORMAL, max = Infinity): number {
    const lines = wrap(plain(s), Math.max(1, w)).slice(0, max)
    lines.forEach((l, i) => this.text(x, y + i, l, attr))
    return lines.length
  }

  hit(id: string, r: Rect, act: Hit['act'], more: Partial<Hit> = {}): void {
    this.hits.push({ id, ...r, act, ...more })
  }

  /** A titled frame. `lit` draws it double, the weight feed(1) gives the selected record. */
  box(r: Rect, title = '', note = '', lit = false): Rect {
    const inner = frame(this.grid, r, lit ? NORMAL : DIM, lit ? 'double' : 'single')
    const room = r.w - 4
    const noteW = note ? [...note].length + 2 : 0
    if (title) label(this.grid, r, title, { attr: lit ? BOLD | BRIGHT : BOLD, max: room - noteW })
    if (note && noteW <= room) label(this.grid, r, note, { align: 'right' })
    return inner
  }

  foot(r: Rect, left: string, right = ''): void {
    const room = r.w - 4
    if (left) label(this.grid, r, left, { edge: 'bottom', max: room })
    if (right && [...left].length + [...right].length + 5 <= room) label(this.grid, r, right, { edge: 'bottom', align: 'right' })
  }

  /** A one-line field with its value and caret, `on` while it is the one being edited. */
  input(r: Rect, f: TextSpec, on: boolean, title = ''): void {
    this.box(r, title, '', on)
    const room = r.w - 4
    const shown = f.kind === 'password' ? '*'.repeat(f.value.length) : f.value
    // A value wider than the box is shown from where the caret still fits.
    const from = on ? Math.max(0, f.caret - room + 1) : 0
    this.text(r.x + 2, r.y + 1, shown.slice(from, from + room), NORMAL)
    if (on) this.text(r.x + 2 + f.caret - from, r.y + 1, shown[f.caret] ?? ' ', NORMAL, 1)
    this.fields.push({ ...r, padX: 2, padY: 1, spec: f })
  }

  /** The title rule across the top, as feed(1) draws its masthead. */
  masthead(title: string, notes: Span[]): void {
    const r = { x: 0, y: 0, w: this.cols, h: 1 }
    hline(this.grid, 0, -1, this.cols)
    label(this.grid, r, [{ text: ` ${title} `, inverse: true, attr: DIM }])
    label(this.grid, r, notes, { align: 'right' })
  }

  /** Draw lines and fills at pixel resolution into an area of cells. */
  vector(r: Rect, draw: Layers, attr = NORMAL): void {
    if (r.w < 1 || r.h < 1) return
    const m = { cellW: this.face.regular.cellW, cellH: this.ch, advance: this.cw, stretch: 1 }
    const layers = [0, 1, 2].map(() => new PixelCanvas(m, r.w, r.h))
    draw(layers[0]!, layers[1]!, layers[2]!)
    for (let y = 0; y < r.h; y++) {
      for (let x = 0; x < r.w; x++) {
        const planes = layers.map(l => l.cell(x, y))
        if (!planes[0] && !planes[1] && !planes[2]) continue
        const bits = new Uint16Array(this.ch * 3)
        planes.forEach((p, i) => { if (p) bits.set(p, i * this.ch) })
        this.g.putGlyph(r.x + x, r.y + y, bits, attr)
      }
    }
  }

  /**
   * A filled key. Its edge is the line a framed key's rule runs on, half a cell
   * inside the cells it covers, so both kinds are the same size in one row.
   */
  private fill(r: Rect, ink: (c: PixelCanvas) => void, attr: number): void {
    this.vector(r, main => {
      const dx = (this.cw >> 1) - 1, dy = (this.ch >> 1) - 1
      for (let y = dy; y < main.h - dy; y++) main.hspan(y, dx, main.w - dx)
      const c = new PixelCanvas({ cellW: this.face.regular.cellW, cellH: this.ch, advance: this.cw, stretch: 1 }, r.w, r.h)
      ink(c)
      for (let y = 0; y < main.h; y++) for (let x = 0; x < main.w; x++) if (c.lit(x, y)) main.erase(x, y, 1, 1)
    }, attr)
  }

  /** Pixels a key's label takes: the word, the icon, or both with the gap between them. */
  private labelW(text: string, icon?: KeyIcon, k = 1): number {
    const word = [...text].length * (k === 1 ? this.cw : this.face.bold.cellW * k)
    return word + (icon ? keyIconSize(icon)[0] + (text ? ICON_GAP : 0) : 0)
  }

  /** A key: framed, or filled for the main one. The label is centred to the pixel. With no text the icon stands alone. */
  key(id: string, r: Rect, text: string, act: () => void, opts: KeyLook = {}): void {
    const { icon, scale: k = 1 } = opts
    const s = [...text]
    const adv = k === 1 ? this.cw : this.face.bold.cellW * k
    const x0 = (r.w * this.cw - this.labelW(text, icon, k)) >> 1
    const y0 = (r.h * this.ch - this.ch * k) >> 1
    const [iw, ih] = icon ? keyIconSize(icon) : [0, 0]
    // An arrow to the right follows its word.
    const after = icon === 'RIGHT'
    const wordX = x0 + (icon && !after ? iw + ICON_GAP : 0)
    const iconX = x0 + (after && text ? s.length * adv + ICON_GAP : 0)
    const ink = (ox: number, oy: number) => (c: PixelCanvas): void => {
      s.forEach((ch, i) => glyph(c, wordX + i * adv - ox, y0 - oy, ch, this.face.bold, k))
      if (icon) keyIcon(c, icon, iconX - ox, ((r.h * this.ch - ih) >> 1) - oy)
    }
    if (opts.filled) this.fill(r, ink(0, 0), DIM)
    else {
      frame(this.grid, r, DIM)
      this.vector({ x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 }, ink(this.cw, this.ch), opts.off ? DIM : NORMAL)
    }
    this.hit(id, r, act)
  }

  /**
   * Equal keys side by side over the whole width. The width is expected to divide by the count.
   * When one word does not fit beside its icon, every word in the row goes without.
   */
  keys(y: number, h: number, list: (KeyLook & { id: string; text: string; act: () => void })[]): void {
    const w = Math.floor(this.cols / list.length)
    const fits = list.every(k => !k.text || !k.icon || this.labelW(k.text, k.icon) <= (w - 2) * this.cw)
    list.forEach((k, i) => {
      // A place with no label is left blank and keeps the others in line.
      if (!k.text && !k.icon) return
      this.key(k.id, { x: i * w, y, w, h }, k.text, k.act, { ...k, icon: k.text && !fits ? undefined : k.icon })
    })
  }

  /** Mark a region as holding the keyboard focus: its rule goes double, or its row inverse when it has none. */
  focus(r: Rect): void {
    const { g } = this
    let ruled = 0
    const at = (x: number, y: number): number => y * g.cols + x
    const on = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < g.cols && y < g.rows
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const edge = x === r.x || y === r.y || x === r.x + r.w - 1 || y === r.y + r.h - 1
        if (!edge || !on(x, y)) continue
        const to = DOUBLE.get(g.chars[at(x, y)]!)
        if (to === undefined) continue
        g.put(x, y, to, BRIGHT)
        ruled++
      }
    }
    if (ruled) return
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        if (!on(x, y)) continue
        const i = at(x, y)
        // A filled key is a bitmap: it goes to full beam. Text is inverted.
        if (g.gfx[i]) g.attrs[i] = BRIGHT
        else { g.inverse[i] = 1; g.attrs[i] = DIM }
      }
    }
    g.dirty = true
  }
}

/** One character at `k` times its size. */
export function glyph(c: PixelCanvas, x: number, y: number, ch: string, font: PixelFont, k = 1): void {
  const rows = font.glyphs.get(ch.codePointAt(0)!)
  if (!rows) return
  for (let gy = 0; gy < font.cellH; gy++) {
    for (let gx = 0; gx < font.cellW; gx++) {
      if (!((rows[gy]! >>> (font.cellW - 1 - gx)) & 1)) continue
      for (let i = 0; i < k; i++) c.hspan(y + gy * k + i, x + gx * k, x + gx * k + k)
    }
  }
}

/** A path through x, y pairs, scaled and offset. */
export function path(c: PixelCanvas, pts: number[], ox = 0, oy = 0, k = 1): void {
  for (let i = 2; i < pts.length; i += 2) {
    c.line(ox + pts[i - 2]! * k, oy + pts[i - 1]! * k, ox + pts[i]! * k, oy + pts[i + 1]! * k)
  }
}

export function circle(c: PixelCanvas, x: number, y: number, r: number): void {
  const n = Math.max(12, Math.min(180, Math.round(r * 2)))
  for (let i = 0; i < n; i++) {
    const a = i * 2 * Math.PI / n, b = (i + 1) * 2 * Math.PI / n
    c.line(x + r * Math.cos(a), y + r * Math.sin(a), x + r * Math.cos(b), y + r * Math.sin(b))
  }
}

export { NORMAL, BRIGHT, BOLD, DIM, MUTED }
