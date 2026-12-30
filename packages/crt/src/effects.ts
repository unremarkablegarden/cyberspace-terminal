// The display in standby, powering on and powering off. strike() is implode()
// in reverse.
//
// All three draw directly onto the Term planes. The host must stop feeding the
// grid while one runs, and repaint afterwards.
//
// Phases are paced by wall clock rather than step count, so a throttled tab,
// where timers are clamped to 1s, skips frames instead of stretching the
// sequence.

import { BRIGHT, BOLD, DIM, FAINT, NORMAL } from './term.js'
import type { Sound } from './audio.js'

interface TermLike {
  cols: number
  rows: number
  dirty: boolean
  clear(): void
  put(x: number, y: number, ch: string | number, attr?: number, inv?: number): void
  text(x: number, y: number, str: string, attr?: number, inv?: number): number
  putGlyph(x: number, y: number, bits: ArrayLike<number>, attr?: number, inv?: number): void
}

/** A picture for the standby screen: one bitmap per cell, row-major, undefined where unlit. */
export interface StandbyArt {
  cols: number
  rows: number
  cells: (ArrayLike<number> | undefined)[]
}

/** Thrown when an effect is skipped. The caller handles the end state. */
export class Aborted extends Error {}

/** Resolves after `ms`. Rejects with Aborted when `signal` fires. */
export const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) return Promise.reject(new Aborted())
  return new Promise<void>((res, rej) => {
    const timer = setTimeout(() => { cleanup(); res() }, ms)
    const onAbort = () => { clearTimeout(timer); cleanup(); rej(new Aborted()) }
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Call draw(progress 0..1) until dur elapses. Always ends at exactly 1. */
async function anim(dur: number, draw: (p: number) => void, signal?: AbortSignal): Promise<void> {
  const t0 = performance.now()
  for (;;) {
    const p = Math.min(1, (performance.now() - t0) / dur)
    draw(p)
    if (p >= 1) return
    await sleep(16, signal)
  }
}

function line(term: TermLike, midX: number, midY: number, half: number): void {
  term.clear()
  for (let col = Math.max(0, midX - half); col <= Math.min(term.cols - 1, midX + half); col++) {
    term.put(col, midY, '█', BRIGHT | BOLD)
  }
  term.dirty = true
}

/**
 * A choice on the standby screen, drawn as keys side by side. The host changes
 * `selected` and calls redraw().
 */
export interface StandbyMenu {
  options: string[]
  selected: number
  /** Set while standby() runs. */
  redraw?: () => void
  /** The option at a cell of the grid, or -1. Set while standby() runs. */
  at?: (x: number, y: number) => number
}

const STANDBY_NAME = 'CYBERSPACE TERMINAL'
const STANDBY_HEAD = 'STANDBY'
const STANDBY_HINT = 'Press any key to power ON'
const STANDBY_PICK = 'Select to power ON'
/** Rows of a key of the menu, and the blank columns between two. */
const PICK_ROWS = 3
const PICK_GAP = 2
/** Standby blink period in ms. Slower than the cursor's, so the two do not read alike. */
const STANDBY_BLINK = 900

/**
 * Standby: the machine off, waiting to be switched on. Resolves when `signal`
 * aborts, which the host does on the first keypress or tap.
 *
 * A cold start waits here because an AudioContext unlocks only on a user
 * gesture, and every sound strike() and the boot sequence make is dropped while
 * it is suspended. Booting unprompted therefore boots silent.
 *
 * DIM for the name: FAINT (level 100) is a fill for shadows and panels, and
 * the name is read on an unlit screen. The hint alone dips to FAINT, as the
 * low end of its blink.
 */
export async function standby(term: TermLike, signal: AbortSignal, art?: StandbyArt, menu?: StandbyMenu): Promise<void> {
  // The block: the picture, a blank, the two name rows, a blank, the menu and a blank if any, the hint.
  const artRows = art ? art.rows + 1 : 0
  const menuRows = menu ? PICK_ROWS + 1 : 0
  const top = Math.max(0, (term.rows - (artRows + menuRows + 4)) >> 1)
  const nameRow = top + artRows
  const pickRow = nameRow + 3
  const pickW = menu ? Math.max(...menu.options.map(o => o.length)) + 6 : 0
  const pickX = menu ? (term.cols - menu.options.length * (pickW + PICK_GAP) + PICK_GAP) >> 1 : 0
  const drawMenu = (m: StandbyMenu): void => m.options.forEach((name, i) => {
    const on = i === m.selected
    const x = pickX + i * (pickW + PICK_GAP)
    const [tl, tr, bl, br, h, v] = [...(on ? '╔╗╚╝═║' : '┌┐└┘─│')]
    const attr = on ? BRIGHT : DIM
    term.text(x, pickRow, tl + h!.repeat(pickW - 2) + tr, attr)
    term.text(x, pickRow + 1, v + ' '.repeat(pickW - 2) + v, attr)
    term.text(x, pickRow + 2, bl + h!.repeat(pickW - 2) + br, attr)
    term.text(x + ((pickW - name.length) >> 1), pickRow + 1, name, on ? BRIGHT | BOLD : DIM)
  })
  const centred = (text: string, y: number, attr: number) =>
    term.text((term.cols - text.length) >> 1, y, text, attr)
  const draw = (lit: boolean) => {
    term.clear()
    if (art) {
      const x0 = (term.cols - art.cols) >> 1
      for (let y = 0; y < art.rows; y++) {
        for (let x = 0; x < art.cols; x++) {
          const bits = art.cells[y * art.cols + x]
          if (bits) term.putGlyph(x0 + x, top + y, bits, DIM)
        }
      }
    }
    centred(STANDBY_NAME, nameRow, DIM | BOLD)
    centred(STANDBY_HEAD, nameRow + 1, DIM)
    // The blink swings between the dimmest text and the brightest rather than off.
    if (menu) drawMenu(menu)
    centred(menu ? STANDBY_PICK : STANDBY_HINT, nameRow + 3 + menuRows, lit ? BRIGHT : FAINT)
    term.dirty = true
  }

  let lit = true
  draw(lit)
  if (menu) {
    menu.redraw = () => draw(lit)
    // A row above and below the keys counts as theirs: they are 44 px tall on a phone at the least.
    menu.at = (x, y) => {
      if (y < pickRow - 1 || y > pickRow + PICK_ROWS) return -1
      const i = Math.floor((x - pickX + PICK_GAP / 2) / (pickW + PICK_GAP))
      return i >= 0 && i < menu.options.length ? i : -1
    }
  }
  while (!signal.aborted) {
    // Aborted here is the power switch, not a failure.
    await sleep(STANDBY_BLINK, signal).catch(() => {})
    if (signal.aborted) break
    draw(lit = !lit)
  }
  if (menu) menu.redraw = menu.at = undefined
  term.clear()
  term.dirty = true
}

/**
 * The power-on sequence. A CRT does not fade up: the gun fires before the yoke
 * deflects fully, so the picture appears as a dot, expands to a line, and then
 * opens into a raster.
 */
export async function strike(term: TermLike, snd?: Sound, signal?: AbortSignal): Promise<void> {
  const { cols, rows } = term
  const midX = cols >> 1
  const midY = rows >> 1

  // Contact, then the transformer taking load. Nothing is drawn yet.
  await sleep(420, signal)

  term.put(midX, midY, '●', BRIGHT | BOLD)
  term.dirty = true
  snd?.degauss()
  await sleep(280, signal)

  // Expand the dot into a horizontal line.
  await anim(300, p => line(term, midX, midY, Math.max(2, Math.round(p * midX))), signal)

  // Open the line into a raster, faint: a warming tube is dim rather than bright.
  await anim(420, p => {
    const half = Math.round(p * midY)
    term.clear()
    for (let row = midY - half; row <= midY + half; row++) {
      for (let col = 0; col < cols; col++) {
        const centre = row === midY
        term.put(col, row, centre ? '█' : (Math.random() < 0.5 ? '▒' : '░'),
          centre ? BRIGHT | BOLD : NORMAL)
      }
    }
    term.dirty = true
  }, signal)

  snd?.hiss(0.30, 0.10)
  await sleep(120, signal)
  // Settled. The phosphor decay clears the remaining wash.
  term.clear()
  term.dirty = true
  await sleep(420, signal)
}

/**
 * The power-off sequence: the raster collapses to a bright line, then a dot,
 * then out. Does not clear first, so whatever is displayed is what collapses.
 */
export async function implode(term: TermLike, snd?: Sound): Promise<void> {
  const { cols, rows } = term
  const midY = rows >> 1
  const midX = cols >> 1

  snd?.powerOff()

  // Collapse to a line, keeping some noise so the picture reads as compressed.
  await anim(950, p => {
    const half = Math.round((1 - p) * midY)
    term.clear()
    for (let row = midY - half; row <= midY + half; row++) {
      for (let col = 0; col < cols; col++) {
        const ch = half === 0 || Math.random() < 0.55 ? '█' : '▓'
        term.put(col, row, ch, BRIGHT | BOLD)
      }
    }
    term.dirty = true
  })

  // Collapse the line to a dot.
  await anim(340, p => line(term, midX, midY, Math.round((1 - p) * midX)))

  term.clear()
  term.put(midX, midY, '●', BRIGHT | BOLD)
  term.dirty = true
  await sleep(420)

  // Extinguish. The phosphor decay takes a few more frames.
  term.clear()
  term.dirty = true
  await sleep(900)
}
