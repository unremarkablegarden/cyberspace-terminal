// The settings, from the same list the F1 box of the terminal shows
// (crt settings.ts Setting). Each kind of setting has its own control: faders
// for levels, switches for on and off, keys for a short list, a dial with two
// ends for a long one. A change applies at once; there is nothing to confirm.

import type { Setting } from '@cyberspace/crt/settings'
import { hline, type Knob, type PixelCanvas, type TuneSpec } from '@cyberspace/tui'
import { BOLD, DIM, MUTED, NORMAL, type Drag, type Page } from '../page.js'
import { View, type Action, type Module } from '../view.js'

/** The settings that change something in the console, in order. The console has a font and a grid of its own and no screensaver or key bar. */
const SHOWN = ['PHOSPHOR', 'SCREEN', 'AUDIO', 'NOTIFICATIONS', 'SYNC CONFIG']

const KEY_H = 3
const MIXER_H = 9
const SWITCH_H = 4
/** Most values shown as keys side by side; more are stepped through one at a time. */
const KEYS_MAX = 6
/** Longest value that fits a key on a third of the narrowest grid. */
const KEY_TEXT = 10
/** From this many columns all the keys of a setting go in one row. */
const ONE_ROW = 72

type Row =
  | { kind: 'head'; text: string }
  | { kind: 'mixer'; set: Setting[] }
  | { kind: 'switches'; set: Setting[] }
  | { kind: 'keys'; set: Setting }
  | { kind: 'stepper'; set: Setting }
  | { kind: 'tune'; set: Setting; spec: TuneSpec }

const isSwitch = (s: Setting): boolean => s.values.join() === 'on,off'

export class ConfigView extends View {
  readonly title = 'CONFIG'
  readonly module: Module = 'CONFIG'
  override get mark(): string[] { return ['CONFIG'] }

  private rows(): Row[] {
    const all = this.c.deps.settings()
    return this.group(SHOWN.flatMap(l => all.find(s => s.label === l) ?? []))
  }

  private group(list: Setting[], child = false): Row[] {
    const out: Row[] = []
    for (const s of list) {
      const last = out.at(-1)
      if (s.children) out.push({ kind: 'head', text: s.label }, ...this.group(s.children, true))
      else if (s.level) {
        if (last?.kind === 'mixer') last.set.push(s)
        else out.push({ kind: 'mixer', set: [s] })
      } else if (isSwitch(s)) {
        if (last?.kind === 'switches' && last.set.length < 2) last.set.push(s)
        else out.push({ kind: 'switches', set: [s] })
      } else if (child || s.values.length > KEYS_MAX || s.values.some(v => v.length > KEY_TEXT)) out.push({ kind: 'stepper', set: s })
      else {
        out.push({ kind: 'head', text: s.label }, { kind: 'keys', set: s })
        const spec = s.tune?.(s.current())
        if (spec) out.push({ kind: 'tune', set: s, spec })
      }
    }
    return out
  }

  private across(s: Setting, cols: number): number {
    return cols >= ONE_ROW || s.values.length < 4 ? s.values.length : s.values.length === 4 ? 2 : 3
  }

  private rowH(r: Row, cols: number): number {
    if (r.kind === 'head') return 1
    if (r.kind === 'mixer') return MIXER_H
    if (r.kind === 'switches') return SWITCH_H
    if (r.kind === 'keys') return KEY_H * Math.ceil(r.set.values.length / this.across(r.set, cols))
    return KEY_H
  }

  height(cols: number): number { return this.rows().reduce((n, r) => n + this.rowH(r, cols), 0) }

  private set(s: Setting, value: string): void {
    // Of the settings only the font is async, and it is not shown here.
    void s.select(value)
    this.c.redraw()
  }

  draw(p: Page): void {
    const w = p.cols
    let y = 0
    for (const r of this.rows()) {
      if (r.kind === 'head') {
        hline(p.grid, y, 0, w - 1, DIM)
        p.text(2, y, ` ${r.text} `, BOLD)
      } else if (r.kind === 'mixer') {
        const cw = Math.floor(w / r.set.length)
        r.set.forEach((s, i) => this.fader(p, { x: i * cw, y, w: cw, h: MIXER_H }, s))
      } else if (r.kind === 'switches') {
        const cw = Math.floor(w / r.set.length)
        r.set.forEach((s, i) => this.toggle(p, { x: i * cw, y, w: cw, h: SWITCH_H }, s))
      } else if (r.kind === 'keys') {
        const n = this.across(r.set, w), kw = Math.floor(w / n), now = r.set.current()
        r.set.values.forEach((v, i) => p.key(`${r.set.label} ${v}`,
          { x: (i % n) * kw, y: y + Math.floor(i / n) * KEY_H, w: kw, h: KEY_H },
          v.toUpperCase(), () => this.set(r.set, v), { filled: v === now }))
      } else if (r.kind === 'stepper') this.stepper(p, y, r.set)
      else {
        p.key(`${r.set.label} tune`, { x: 0, y, w, h: KEY_H }, `TUNE ${r.spec.title}`,
          () => this.c.push(new TuneView(this.c, r.spec, r.set.label === 'SCREEN' ? 'Some of these show in the terminal only' : '')))
      }
      y += this.rowH(r, w)
    }
  }

  /** One value between two ends; each half of the box steps its way, and the list wraps. */
  private stepper(p: Page, y: number, s: Setting): void {
    const w = p.cols, half = w >> 1
    const now = s.current()
    const step = (by: number) => (): void => {
      const n = s.values.length
      this.set(s, s.values[(Math.max(0, s.values.indexOf(now)) + by + n) % n]!)
    }
    p.box({ x: 0, y, w, h: KEY_H }, s.label.toUpperCase(), `${s.values.indexOf(now) + 1}/${s.values.length}`)
    p.text(2, y + 1, '‹', BOLD)
    p.right(w - 2, y + 1, '›', BOLD)
    p.text((w - [...now].length) >> 1, y + 1, now, BOLD)
    p.hit(`${s.label} -`, { x: 0, y, w: half, h: KEY_H }, step(-1))
    p.hit(`${s.label} +`, { x: half, y, w: w - half, h: KEY_H }, step(1))
  }

  private toggle(p: Page, r: { x: number; y: number; w: number; h: number }, s: Setting): void {
    const on = s.current() === 'on'
    p.box(r)
    p.text(r.x + 2, r.y + 1, s.label.toUpperCase(), BOLD)
    p.vector({ x: r.x + 2, y: r.y + 2, w: 5, h: 1 }, m => {
      frameOf(m, 0, 1, m.w - 2, m.h - 3)
      const kw = (m.w >> 1) - 4
      const kx = on ? m.w - 5 - kw : 3
      for (let y = 4; y < m.h - 5; y++) m.hspan(y, kx, kx + kw)
    }, on ? NORMAL : DIM)
    p.text(r.x + 8, r.y + 2, on ? 'ON' : 'OFF', on ? NORMAL : MUTED)
    const flip = (): void => this.set(s, on ? 'off' : 'on')
    p.hit(s.label, r, flip, { step: by => this.set(s, by > 0 ? 'on' : 'off') })
  }

  /** A fader with a notch at each value, the lowest at the foot. */
  private fader(p: Page, r: { x: number; y: number; w: number; h: number }, s: Setting): void {
    const n = s.values.length - 1
    const at = (): number => Math.max(0, s.values.indexOf(s.current()))
    const to = (i: number): void => {
      const next = Math.max(0, Math.min(n, Math.round(i)))
      if (next !== at()) this.set(s, s.values[next]!)
    }
    const i = p.box(r, '', s.current())
    const name = s.label.toUpperCase()
    p.text(r.x + ((r.w - name.length) >> 1), i.y + i.h - 1, name, BOLD)
    const slot = { x: i.x, y: i.y, w: i.w, h: i.h - 1 }
    // Room for half the cap above the top notch and below the last.
    const pad = 8, run = slot.h * p.ch - pad * 2
    p.vector(slot, (m, faint) => {
      const x = m.w >> 1
      for (let k = 0; k <= n; k++) faint.line(x - 20, pad + run * k / n, x + 20, pad + run * k / n)
      m.line(x, pad, x, pad + run)
      const y = Math.round(pad + run * (1 - at() / n))
      m.erase(x - 14, y - 6, 29, 13)
      frameOf(m, x - 14, y - 6, 28, 12)
      for (let k = -1; k <= 1; k++) m.hspan(y + k, x - 11, x + 12)
    })
    let from: number | null = null, moved = 0
    const drag: Drag = {
      axis: 'y',
      move: (_dx, dy) => { from ??= at(); moved += dy; to(from - moved / run * n) },
    }
    p.hit(s.label, r, (_x, y) => to((1 - (y - (slot.y - r.y) * p.ch - pad) / run) * n), { drag, step: by => to(at() + by) })
  }
}

/** The numbers behind a tuned value, a bar each. */
class TuneView extends View {
  readonly module: Module = 'CONFIG'
  readonly title: string

  constructor(c: View['c'], private spec: TuneSpec, private note: string) {
    super(c)
    this.title = spec.title
  }

  override actions(): Action[] {
    return [{ text: 'RESET', filled: false, act: () => { this.spec.reset(); this.c.redraw() } }]
  }

  private get top(): number { return this.note ? 1 : 0 }

  height(): number { return this.top + this.spec.groups.reduce((n, g) => n + 1 + g.knobs.length * KEY_H, 0) }

  draw(p: Page): void {
    if (this.note) p.clip(0, 0, p.cols, this.note, MUTED)
    let y = this.top
    for (const g of this.spec.groups) {
      hline(p.grid, y, 0, p.cols - 1, DIM)
      p.text(2, y++, ` ${g.title.toUpperCase()} `, BOLD)
      for (const k of g.knobs) { this.bar(p, y, k); y += KEY_H }
    }
  }

  private bar(p: Page, y: number, k: Knob): void {
    const { spec } = this
    const span = k.max - k.min
    const to = (v: number): void => {
      const next = Math.max(k.min, Math.min(k.max, k.min + Math.round((v - k.min) / k.step) * k.step))
      if (next !== spec.get(k.key)) { spec.set(k.key, next); this.c.redraw() }
    }
    const digits = Math.max(0, Math.ceil(-Math.log10(k.step) - 1e-9))
    const r = { x: 0, y, w: p.cols, h: KEY_H }
    const i = p.box(r, k.key.length > 1 ? k.key : k.hint, spec.get(k.key).toFixed(digits))
    const wide = i.w * p.cw
    p.vector(i, m => {
      const x = Math.max(0, Math.min(1, (spec.get(k.key) - k.min) / span)) * (m.w - 1)
      const mid = m.h >> 1
      m.line(0, mid, m.w - 1, mid)
      for (let yy = mid - 3; yy <= mid + 3; yy++) m.hspan(yy, 0, x)
      for (let yy = 1; yy < m.h - 1; yy++) m.hspan(yy, x - 2, x + 3)
    })
    let from: number | null = null, moved = 0
    p.hit(k.key, r, x => to(k.min + (x - (i.x - r.x) * p.cw) / wide * span), {
      drag: { axis: 'x', move: dx => { from ??= spec.get(k.key); moved += dx; to(from + moved / wide * span) } },
      step: by => to(spec.get(k.key) + by * Math.max(k.step, span / 50)),
    })
  }
}

function frameOf(c: PixelCanvas, x: number, y: number, w: number, h: number): void {
  c.line(x, y, x + w, y)
  c.line(x, y + h, x + w, y + h)
  c.line(x, y, x, y + h)
  c.line(x + w, y, x + w, y + h)
}
