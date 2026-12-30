// Hosts the console (apps/console) on the CRT: a grid of its own cut to the
// canvas, the pointer, the text input, and the way to the terminal and back.
//
// The shell's grid is not resized. It stays at the size the tty booted with and
// is written while the console covers it; Screen.show() picks which one the CRT
// draws.

import type { CrtScreen } from '@cyberspace/crt'
import { Term } from '@cyberspace/crt/term'
import { familyOf, fetchFont } from '@cyberspace/crt/fonts'
import type { Sound } from '@cyberspace/crt/audio'
import type { ApiClient, InboxService, Notice } from '@cyberspace/apps'
import { decodeOutlines } from '@cyberspace/apps/data'
import { Console, WIDE_COLS, type Drag, type Face } from '@cyberspace/console'
import type { KeyInput } from '@cyberspace/tui'
import { RTDB_URL } from './config'
import { pictureBits, pictureHost } from './image'
import type { Overlay } from './input'
import { phosphorTint } from './prefs'
import { store } from './store'

/** Width of a cell to aim for, in CSS px. 36 columns on a 390 px phone. */
const CELL_W = 10.8
/** Column counts divide evenly into the key row: 3 keys and 4 tiles, or the 8 modules. */
const NARROW_STEP = 12
const WIDE_STEP = 8
const MIN_COLS = 36
const MAX_COLS = 136
const MIN_ROWS = 10
const PAD = 5

/** Laid over the screen preset. The raster fills the canvas, and the spot is wider: there are twice as many lines to the inch as on the terminal's grid. The shorter tail keeps a scrolled page readable. */
const TUBE = { decay: 0.5, fill: 0.985, curve: 0.012, glass: 0.02, vignette: 0.2, scanMin: 0.5, scanMax: 0.8, bloomAmt: 0.8, maskAmt: 0.45 }

/** Pointer travel in CSS px before a press is a drag. */
const SLOP = 8
/** Share of the scroll speed kept per 16 ms after a flick, and the speed in rows per ms at which it stops. */
const GLIDE = 0.94
const GLIDE_MIN = 0.004
/** After a terminal program ends, its last output stays up this long. */
const LINGER_MS = 1200
/** A program that has not taken the terminal by then is taken to have failed. */
const START_MS = 8000

const TINTS = ['matrix', 'vt320', 'brutalist', 'bubblegum', 'white']

export interface DeskDeps {
  screen: CrtScreen
  snd: Sound
  api: ApiClient
  inbox(): InboxService | null
  /** Start a command line as the foreground job. False while no shell is reading. */
  launch(line: string): boolean
  /** Whether a job holds the terminal. */
  busy(): boolean
  /** Open the settings box over the terminal; resolves when it closes. */
  settings(): Promise<void>
  /** Any press: unlocks audio and restarts the idle timer. */
  wake(): void
  /** The console went up or came down, for the parts of the page that belong to the terminal. */
  onSwitch(up: boolean): void
}

interface Press {
  id: number
  x: number
  y: number
  lastX: number
  lastY: number
  at: number
  moved: boolean
  drag: Drag | null
}

export class Desk implements Overlay {
  open = false

  private con: Console | null = null
  private term: Term | null = null
  /** The canvas the grid was cut to, in CSS px, and its width over height. */
  private box = ''
  private aspect = 1
  private faces = new Map<string, Promise<Face>>()
  private building = false
  private press: Press | null = null
  /** Scrolled distance not yet a whole row, and the speed of a flick in rows per ms. */
  private owed = 0
  private speed = 0
  private lastFrame = 0
  private field: HTMLTextAreaElement
  /** A program started from the console; the console returns when it ends. */
  private away: { line: string; asked: boolean; seen: boolean; at: number } | null = null

  constructor(private d: DeskDeps, private slot: HTMLElement) {
    this.field = this.makeField()
    slot.addEventListener('pointerdown', e => this.down(e))
    slot.addEventListener('pointermove', e => this.move(e))
    slot.addEventListener('pointerup', e => this.up(e))
    slot.addEventListener('pointercancel', () => this.cancel())
    // Keeps the focus, and with it the soft keyboard, in the field while keys are tapped.
    slot.addEventListener('mousedown', e => { if (this.open && e.target !== this.field) e.preventDefault() })
    slot.addEventListener('wheel', e => {
      if (!this.open) return
      e.preventDefault()
      this.speed = 0
      this.scroll(e.deltaY / this.cell().h)
    }, { passive: false })
    const vv = window.visualViewport
    if (vv) {
      // iOS pans the visual viewport when the soft keyboard opens; the page is moved under it.
      const fit = (): void => {
        const root = document.documentElement.style
        root.setProperty('--inset', `${Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop))}px`)
        root.setProperty('--pan', `${Math.max(0, Math.round(vv.offsetTop))}px`)
      }
      vv.addEventListener('resize', fit)
      vv.addEventListener('scroll', fit)
      fit()
    }
  }

  // --- up and down ----------------------------------------------------------------

  /** Draw the console. */
  async show(): Promise<void> {
    this.away = null
    if (this.open) return
    this.open = true
    this.d.onSwitch(true)
    this.con ??= await this.make()
    if (!this.open) return
    await this.fit()
    if (!this.open) return
    this.draw()
    this.con.show()
    this.place()
  }

  /** Draw the terminal again. */
  hide(): void {
    if (!this.open) return
    this.open = false
    this.cancel()
    this.con?.hide()
    this.field.style.display = 'none'
    this.field.blur()
    this.d.screen.show(null)
    this.d.onSwitch(false)
  }

  /** The member changed. */
  reset(): void { this.con?.reset() }

  /** A notice, unless the view on screen already shows it. */
  announce(n: Notice | null, text: string, line: string | null, opened?: () => void): void {
    if (n && this.con?.showing(n)) return
    this.con?.announce(text, line, opened)
  }

  private async make(): Promise<Console> {
    const { d } = this
    await this.fit()
    return new Console({
      api: d.api,
      rtdbUrl: RTDB_URL,
      inbox: d.inbox,
      outlines: async () => {
        const r = await fetch('/world.bin')
        if (!r.ok) throw new Error(String(r.status))
        return decodeOutlines(new Uint8Array(await r.arrayBuffer()))
      },
      pictures: {
        load: async (src, cols, rows) => {
          const t = this.term!
          const host = pictureHost({ font: t.font, advance: t.advance, stretch: 1 })
          try {
            const pic = await host.load(src, src, cols, rows)
            // The bitmaps are taken out of the bank, so the slots are free again at once.
            return pic.lines.map(l => [...l].map(ch => pictureBits(ch.codePointAt(0)!)))
          } finally {
            host.release()
          }
        },
      },
      snd: {
        tick: () => d.snd.tick(),
        beep: (hz, dur) => d.snd.beep(hz, dur),
        blip: (hz, dur, jitter) => d.snd.blip(hz, dur, jitter),
      },
      terminal: line => this.terminal(line),
      settings: () => {
        this.hide()
        void d.settings().then(() => this.show())
      },
      phosphor: () => {
        const at = TINTS.indexOf(store.get('phosphor', 'matrix'))
        store.set('phosphor', TINTS[(at + 1) % TINTS.length]!)
        d.screen.crt.setPhosphor(phosphorTint())
      },
      draft: {
        get: () => store.get('console.draft', '') || null,
        set: v => (v ? store.set('console.draft', v) : store.remove('console.draft')),
      },
      onField: () => this.place(),
    }, this.term!, this.face!)
  }

  private terminal(line: string): void {
    if (!line) {
      this.hide()
      store.set('mode', 'terminal')
      return
    }
    this.away = { line, asked: false, seen: false, at: performance.now() }
    this.follow(performance.now())
    if (this.away.asked) return
    this.con!.top.status = 'STARTING'
    this.con!.redraw()
  }

  /**
   * Start and watch a program asked for from the console. Runs every frame. The
   * console stays up until a shell is reading: keys typed before that would go
   * to its prompt and not to the program.
   */
  private follow(now: number): void {
    const a = this.away
    if (!a) return
    if (!a.asked) {
      if (!this.d.launch(a.line)) return
      a.asked = true
      a.at = now
      if (this.con) this.con.top.status = ''
      this.hide()
      return
    }
    if (this.d.busy()) { a.seen = true; a.at = now; return }
    if (now - a.at > (a.seen ? LINGER_MS : START_MS)) void this.show()
  }

  // --- the grid -------------------------------------------------------------------

  private face: Face | null = null

  private load(name: string): Promise<Face> {
    let face = this.faces.get(name)
    if (!face) {
      // Terminus whatever F1 FONT says: the layout counts on its box drawing and its bold.
      const family = familyOf(name)
      face = Promise.all([fetchFont(family.regular), fetchFont(family.bold!)])
        .then(([regular, bold]) => ({ regular, bold }) as Face)
      face.catch(() => this.faces.delete(name))
      this.faces.set(name, face)
    }
    return face
  }

  /** Cut the grid to the canvas. Pixels come out square: rows follow from the columns and the canvas's shape. */
  private async fit(): Promise<void> {
    const { canvas } = this.d.screen
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight
    const box = `${w}x${h}`
    if (box === this.box || this.building) return
    this.building = true
    try {
      const want = Math.max(MIN_COLS, Math.min(MAX_COLS, w / CELL_W))
      const wide = want >= WIDE_COLS
      const step = wide ? WIDE_STEP : NARROW_STEP
      const cols = Math.max(MIN_COLS, Math.floor(want / step) * step)
      const face = await this.load(wide ? 'terminus-8x16' : 'terminus-10x20')
      const cellH = face.regular.cellH
      const tall = Math.round((cols * (face.regular.cellW + 1) + PAD * 2) * h / w)
      const rows = Math.max(MIN_ROWS, Math.floor((tall - PAD * 2) / cellH))
      const term = new Term(face.regular, cols, rows, PAD, Math.max(PAD, (tall - rows * cellH) >> 1))
      term.bold = face.bold
      term.showCursor = false
      term.fallback = (this.d.screen.term as { fallback: unknown }).fallback
      this.box = box
      this.term = term
      this.face = face
      this.con?.resize(term, face)
      this.aspect = w / h
      if (this.open) this.draw()
    } finally {
      this.building = false
    }
  }

  private draw(): void {
    this.d.screen.show({ term: this.term, aspect: this.aspect, params: TUBE })
  }

  /** Size of a cell in CSS px. */
  private cell(): { w: number; h: number } {
    const { canvas } = this.d.screen, t = this.term!
    return {
      w: canvas.clientWidth * TUBE.fill * t.advance / t.w,
      h: canvas.clientHeight * TUBE.fill * t.font.cellH / t.h,
    }
  }

  /** A client point as a pixel of the grid, margins taken off. */
  private at(e: PointerEvent): { x: number; y: number } {
    const { canvas, crt } = this.d.screen, t = this.term!
    const b = canvas.getBoundingClientRect()
    const p = crt.locate((e.clientX - b.left) / b.width, (e.clientY - b.top) / b.height) as { x: number; y: number }
    return { x: p.x * t.w - t.padX, y: p.y * t.h - t.padY }
  }

  frame(now: number): void {
    const dt = Math.min(100, now - this.lastFrame)
    this.lastFrame = now
    this.follow(now)
    if (!this.open) return
    if (!this.con) return
    void this.fit()
    if (this.speed && !this.press) {
      this.scroll(this.speed * dt)
      this.speed *= GLIDE ** (dt / 16)
      if (Math.abs(this.speed) < GLIDE_MIN) this.speed = 0
    }
    this.con.frame(now)
    this.place()
  }

  // --- the pointer ----------------------------------------------------------------

  private down(e: PointerEvent): void {
    if (!this.open || !this.con || !this.term) return
    this.d.wake()
    if (e.target === this.field || this.press || e.button > 0) return
    this.slot.setPointerCapture(e.pointerId)
    this.speed = 0
    this.owed = 0
    const p = this.at(e)
    this.press = {
      id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY,
      at: e.timeStamp, moved: false, drag: this.con.press(p.x, p.y),
    }
  }

  private move(e: PointerEvent): void {
    const p = this.press
    if (!p || p.id !== e.pointerId || !this.con) return
    if (!p.moved) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < SLOP) return
      p.moved = true
      this.con.unpress()
    }
    const cell = this.cell(), t = this.term!
    const dx = e.clientX - p.lastX, dy = e.clientY - p.lastY
    const dt = Math.max(1, e.timeStamp - p.at)
    p.lastX = e.clientX
    p.lastY = e.clientY
    p.at = e.timeStamp
    if (p.drag) {
      const at = this.at(e)
      p.drag.move(dx / cell.w * t.advance, dy / cell.h * t.font.cellH, at.x, at.y)
      return
    }
    const rows = -dy / cell.h
    this.speed = this.speed * 0.6 + rows / dt * 0.4
    this.scroll(rows)
  }

  private up(e: PointerEvent): void {
    const p = this.press
    if (!p || p.id !== e.pointerId) return
    this.press = null
    if (p.moved) {
      p.drag?.end?.()
      // A finger that stopped before it lifted does not throw the page.
      if (p.drag || e.timeStamp - p.at > 80) this.speed = 0
      return
    }
    const at = this.at(e)
    // A tap on nothing puts the soft keyboard away.
    if (!this.con!.tap(at.x, at.y) && e.pointerType !== 'mouse') this.field.blur()
  }

  private cancel(): void {
    if (this.press?.moved) this.press.drag?.end?.()
    this.press = null
    this.speed = 0
    this.con?.unpress()
  }

  private scroll(rows: number): void {
    this.owed += rows
    const whole = Math.trunc(this.owed)
    if (!whole) return
    this.owed -= whole
    if (!this.con!.scrollBy(whole)) this.speed = 0
  }

  // --- the keyboard ---------------------------------------------------------------

  /** Combinations with a modifier stay with the browser: reload, find, a new tab. */
  readonly browserKeys = true

  key(k: KeyInput): void { this.con?.key(k) }

  silentKey(): boolean { return false }

  /**
   * The input behind the text the console draws. Editing, selection, paste and the
   * soft keyboard are the browser's; the text is drawn on the CRT from its value
   * and caret.
   */
  private makeField(): HTMLTextAreaElement {
    const f = document.createElement('textarea')
    f.setAttribute('autocorrect', 'off')
    f.setAttribute('spellcheck', 'false')
    f.className = 'desk-field'
    f.style.display = 'none'
    this.slot.appendChild(f)
    // A soft keyboard reports no usable key on keydown, so its click comes with the input.
    let soft = false
    const sync = (): void => { this.con?.input(f.value, f.selectionStart) }
    f.addEventListener('keydown', e => {
      // The CRT screen listens on window and would route the key a second time.
      e.stopPropagation()
      this.d.wake()
      soft = e.key === 'Unidentified' || e.keyCode === 229
      if (soft || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
      this.d.snd.key(e)
      if (!this.con?.takes(e.key)) return
      e.preventDefault()
      this.con.key(e)
    })
    f.addEventListener('keyup', e => e.stopPropagation())
    f.addEventListener('input', () => {
      if (soft) this.d.snd.key({ key: 'a' })
      const spec = this.con?.top.text
      // Some soft keyboards send Enter as a newline and no key.
      if (spec && !spec.multiline && f.value.includes('\n')) {
        f.value = f.value.replace(/\n+/g, ' ').trimEnd()
        sync()
        this.con!.top.submit()
        return
      }
      sync()
    })
    document.addEventListener('selectionchange', () => { if (document.activeElement === f) sync() })
    return f
  }

  /** Lay the input over the drawn field, with the text at the same size and place, so a tap lands on the right character. */
  private place(): void {
    const { field: f, con, term } = this
    const at = this.open && term ? con?.field ?? null : null
    if (!at) {
      if (f.style.display !== 'none') { f.style.display = 'none'; f.blur() }
      return
    }
    const { canvas } = this.d.screen
    const cell = this.cell()
    const edge = (1 - TUBE.fill) / 2
    const x = canvas.clientWidth * (edge + TUBE.fill * term!.padX / term!.w) + at.x * cell.w
    const y = canvas.clientHeight * (edge + TUBE.fill * term!.padY / term!.h) + at.y * cell.h
    const spec = con!.top.text!
    const style = `${x.toFixed(1)}px ${y.toFixed(1)}px ${(at.w * cell.w).toFixed(1)}px ${(at.h * cell.h).toFixed(1)}px`
    if (f.dataset.at !== style || f.style.display === 'none') {
      const fresh = f.style.display === 'none'
      f.dataset.at = style
      f.setAttribute('aria-label', at.label)
      f.maxLength = spec.max
      f.enterKeyHint = spec.multiline ? 'enter' : 'send'
      Object.assign(f.style, {
        display: 'block',
        left: `${x}px`, top: `${y}px`, width: `${at.w * cell.w}px`, height: `${at.h * cell.h}px`,
        padding: `${at.padY * cell.h}px ${at.padX * cell.w}px 0`,
        // A monospace advance is 0.6 em.
        fontSize: `${cell.w / 0.6}px`, lineHeight: `${cell.h}px`,
      })
      // A touch screen raises its keyboard on focus, so there it waits for a tap.
      if (fresh && matchMedia('(pointer: fine)').matches) f.focus({ preventScroll: true })
    }
    if (f.value !== spec.value) {
      f.value = spec.value
      f.setSelectionRange(spec.caret, spec.caret)
    }
  }
}
