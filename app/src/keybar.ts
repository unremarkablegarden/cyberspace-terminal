// The phone key bar: a row of keys the soft keyboard lacks, under the canvas and
// above the soft keyboard. Phones and Android tablets; an iPad keeps the desktop layout.
//
// Caps act on pointerdown with preventDefault, so focus stays in the hidden
// field and the soft keyboard stays up. Ported from the legacy /terminal page.

import { PHOSPHORS } from '@cyberspace/crt/config'
import { ANDROID_TABLET } from './config'
import { extraKeys, onExtraKeys, phosphorTint } from './prefs'
import { store } from './store'
import type { Keyboard } from './input'

interface Cap {
  key: string
  cap: string
  label: string
  /** Arrow and symbol glyphs sit small in their em box and are set larger than lettered caps. */
  glyph?: boolean
}

/** ESC and TAB left of the arrows. No Enter: the soft keyboard has one. */
const PADS: Cap[] = [
  { key: 'Escape', cap: 'ESC', label: 'Escape' },
  { key: 'Tab', cap: 'TAB', label: 'Tab' },
  { key: 'ArrowLeft', cap: '←', label: 'Left', glyph: true },
  { key: 'ArrowRight', cap: '→', label: 'Right', glyph: true },
  { key: 'ArrowUp', cap: '↑', label: 'Up', glyph: true },
  { key: 'ArrowDown', cap: '↓', label: 'Down', glyph: true },
]

/** Console boot only, where the soft keyboard stays down for a program that needs no typing. */
const ENTER: Cap = { key: 'Enter', cap: '↵', label: 'Enter', glyph: true }

/** The rows while ^ is armed: the control keys the shell and job control read, F1 for the config box, and the clipboard. */
const CTRL_KEYS: Cap[][] = [
  [
    { key: 'c', cap: '^C', label: 'Interrupt' },
    { key: 'd', cap: '^D', label: 'End of file' },
    { key: 'z', cap: '^Z', label: 'Suspend' },
    { key: 'l', cap: '^L', label: 'Clear' },
    { key: 'u', cap: '^U', label: 'Kill line' },
    { key: 'w', cap: '^W', label: 'Kill word' },
  ],
  [
    { key: 'F1', cap: 'F1', label: 'Settings' },
    { key: 'copy', cap: 'COPY', label: 'Copy screen' },
    { key: 'paste', cap: 'PASTE', label: 'Paste' },
  ],
]

export interface Clipboard {
  /** The text on screen, for COPY. A phone has no Shift to make a selection with. */
  screen(): string
  paste(text: string): void
}

/**
 * Big layout height in CSS px: two rows of 44px caps, a 4px gap, 6px padding
 * top and bottom. Must match the #keys and .cap rules in index.html.
 */
export const BIG_H = 44 * 2 + 4 + 12
/**
 * How far the big layout may shrink the canvas, in CSS px of height. An
 * iPhone 17 with the soft keyboard up is about 4px short of fitting it at
 * full width; 24px keeps the raster within 8% of full size.
 */
const BIG_SHRINK = 24

/**
 * Soft keyboard height in CSS px above which the soft keyboard counts as open.
 * Below it, the gap between innerHeight and the visual viewport is browser chrome or rounding.
 */
const SOFT_KBD_MIN = 100

/** Keys a keyboard needs before the bar hides for it: the ones the bar supplies. */
const FULL_KEYS = new Set(['Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'])

/** Beam levels for cap text and cap borders, as fractions of the phosphor colour. */
const CAP_FG = 0.78
const CAP_EDGE = 0.45

export class KeyBar {
  private armed = false
  /** Two rows with the arrows as an inverted T, used when the screen has room for it. */
  private big = false
  /** A full hardware keyboard is in use, and no soft keyboard is open. */
  private hw = false

  /** Whether the bar has an Enter cap. */
  private enter = false

  constructor(private el: HTMLElement, private keyboard: Keyboard, private clip: Clipboard) {
    this.render()
    this.tint()
    // A full hardware keyboard hides the bar. A keydown while no soft keyboard
    // is open can only come from a hardware one; e.code cannot tell them apart,
    // since Android reports an empty code for injected keys as well as soft
    // ones. Only Escape or an arrow counts: phone keyboards and many tablet
    // keyboards have neither, and the bar is their only way to send them.
    // Capture phase, because the soft-keyboard field stops propagation. The
    // choice is stored, so a deck with a keyboard boots without the bar; the
    // soft keyboard opening shows it again.
    // An Android tablet with a full keyboard shows the bar only while the soft
    // keyboard is open.
    let soft = false
    let full = store.get('hwkbd', '') === '1'
    this.hw = full
    this.showBar()
    onExtraKeys(() => this.showBar())
    window.addEventListener('keydown', e => {
      if (soft || !FULL_KEYS.has(e.key)) return
      full = true
      this.hardware(true)
    }, true)
    const vv = window.visualViewport
    if (vv) {
      // iOS pans the visual viewport instead of resizing it in some states;
      // offsetTop is the only place that shows, hence scroll as well as resize.
      const fit = () => {
        const kbd = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop))
        document.documentElement.style.setProperty('--kbd', `${kbd}px`)
        soft = kbd > SOFT_KBD_MIN
        if (soft) this.hardware(false)
        else if (ANDROID_TABLET && full) this.hardware(true)
        // The big layout only when the 4:3 canvas at full width, less
        // BIG_SHRINK, still fits above it.
        const screen = this.el.parentElement!
        const big = screen.clientHeight - kbd - screen.clientWidth * 3 / 4 + BIG_SHRINK >= BIG_H
        if (big !== this.big) {
          this.big = big
          this.render()
        }
      }
      vv.addEventListener('resize', fit)
      vv.addEventListener('scroll', fit)
      fit()
    }
  }

  showEnter(): void {
    this.enter = true
    this.render()
  }

  private hardware(on: boolean): void {
    if (this.hw === on) return
    this.hw = on
    if (on) store.set('hwkbd', '1')
    else store.remove('hwkbd')
    this.showBar()
  }

  /** The bar is hidden for a full hardware keyboard, unless F1 EXTRA KEYS is `always`. */
  private showBar(): void {
    document.documentElement.classList.toggle('hwkbd', this.hw && extraKeys() !== 'always')
  }

  /** The armed ^, taken by the next typed character. Disarms. */
  takeCtrl(): boolean {
    if (!this.armed) return false
    this.disarm()
    return true
  }

  private render(): void {
    const mod = this.button('^', 'Control', true, () => {
      this.armed = !this.armed
      this.keyboard.wake()
      this.render()
    })
    mod.classList.add('mod')
    mod.classList.toggle('armed', this.armed)
    const caps = (row: Cap[]) => row.map(c => this.cap(c))
    const jobs = this.button('≡', 'Programs', true, () => this.keyboard.switcher())
    this.el.classList.toggle('big', this.big && !this.armed)
    if (this.big && !this.armed) {
      // Grid areas in index.html: ESC TAB and ^ ≡ on the left, the arrows as
      // an inverted T on the right.
      const all = [...caps(PADS), mod, jobs]
      const areas = ['esc', 'tab', 'left', 'right', 'up', 'down', 'mod', 'jobs']
      if (this.enter) { all.push(this.cap(ENTER)); areas.push('enter') }
      all.forEach((b, i) => { b.style.gridArea = areas[i]! })
      this.el.replaceChildren(...all)
      return
    }
    // In the big layout ^ sits bottom left, so it stays there while armed.
    const rows = this.armed
      ? [caps(CTRL_KEYS[0]!), this.big ? [mod, ...caps(CTRL_KEYS[1]!)] : [...caps(CTRL_KEYS[1]!), mod]]
      : [[...caps(PADS), ...(this.enter ? [this.cap(ENTER)] : []), mod, jobs]]
    this.el.replaceChildren(...rows.map(r => {
      const div = document.createElement('div')
      div.className = 'row'
      div.append(...r)
      return div
    }))
  }

  private cap(c: Cap): HTMLButtonElement {
    if (c.key === 'copy' || c.key === 'paste') {
      // Clipboard access needs transient user activation, which iOS grants on
      // click and not on pointerdown. pointerdown still cancels the focus move.
      const b = this.button(c.cap, c.label, false, () => {})
      b.addEventListener('click', () => {
        this.disarm()
        this.keyboard.wake()
        if (c.key === 'copy') void navigator.clipboard?.writeText(this.clip.screen()).catch(() => {})
        else void navigator.clipboard?.readText().then(t => { if (t) this.clip.paste(t) }).catch(() => {})
      })
      return b
    }
    return this.button(c.cap, c.label, !!c.glyph, () => this.press(c))
  }

  private disarm(): void {
    if (!this.armed) return
    this.armed = false
    this.render()
  }

  private press(c: Cap): void {
    const ctrl = this.armed && c.key.length === 1
    this.disarm()
    if (c.key === 'F1') this.keyboard.settings()
    else this.keyboard.tap(c.key, ctrl)
  }

  private button(cap: string, label: string, glyph: boolean, act: () => void): HTMLButtonElement {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = glyph ? 'cap glyph' : 'cap'
    b.textContent = cap
    b.setAttribute('aria-label', label)
    b.addEventListener('pointerdown', e => {
      e.preventDefault()
      act()
      // A phosphor can only change through the config box, and on a phone the
      // config box is driven from these caps, so this is the one place to recheck.
      this.tint()
    })
    return b
  }

  /** Colour the caps from the live phosphor. They are DOM buttons outside the canvas, so the CRT cannot draw them. */
  private tint(): void {
    const t = phosphorTint()
    const rgb = typeof t === 'string' ? PHOSPHORS[t] ?? PHOSPHORS.matrix! : t
    const at = (level: number) => `rgb(${rgb.map(c => Math.round(c * level * 255)).join(' ')})`
    this.el.style.setProperty('--cap-fg', at(CAP_FG))
    this.el.style.setProperty('--cap-edge', at(CAP_EDGE))
  }
}
