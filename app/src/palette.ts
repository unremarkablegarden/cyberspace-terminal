// The job switcher: CMD-K over the machine, on the CRT grid outside the pty.
// CTRL-K off a Mac, the platform's own modifier either way; see config.ts.
//
// The key combination opens an ordinary list on the current row: arrows, digits
// and Enter choose, Escape leaves, Delete kills the selected job after a confirm.
// Pressing it again while the list is up moves down, with Shift up, and from then
// letting the modifier go takes the row. Any other key cancels that again. The
// switch itself is the kernel's (Jobs.switchTo); the shell picks it up at its prompt.
//
// Jobs are listed most recently used first (Jobs.recent), so CMD-K K and a release goes back to the job last left.
// The digits follow that order.

import type { CrtScreen } from '@cyberspace/crt'
import type { Sound } from '@cyberspace/crt/audio'
import { RENDER } from '@cyberspace/crt/config'
import type { Job, Kernel } from '@cyberspace/kernel'
import { ConfirmPopup, MUTED, ScreenStack, SelectPopup, YES_NO, type KeyInput } from '@cyberspace/tui'
import { grid } from './grid'
import type { Overlay } from './input'

/** Programs offered as launchers when no job of theirs is running. */
const MAIN = ['inbox', 'feed', 'circ', 'cmail', 'globe']
/** Launchers that exit with `not logged in` when logged out. Shown FAINT and not selectable until login. */
export const NEEDS_LOGIN = new Set(['feed', 'circ', 'cmail', 'inbox', 'directory', 'browse'])
const TITLE = 'PROGRAMS'
const GAP = 2

type Row = { kind: 'job'; job: Job } | { kind: 'launch'; name: string } | { kind: 'shell' } | { kind: 'config' } | { kind: 'console' }

export interface PaletteHooks {
  /** Unread items behind a program, by command word; drawn after its name. */
  badge?: (name: string) => number
  authed?: () => boolean
  /** The config box. */
  config?: () => void
  /** The console, the last row. */
  console?: () => void
}

export class JobPalette implements Overlay {
  private stack: ScreenStack | null = null
  private rows: Row[] = []
  private items: string[] = []
  /** True unless the last key was a repeat of the key combination: letting go of Cmd then does not choose. */
  private sticky = true
  private cursorWas = true

  constructor(
    private screen: CrtScreen,
    private snd: Sound,
    private kernel: () => Kernel | null,
    private hooks: PaletteHooks = {},
  ) {}

  private badge(name: string): number {
    return this.hooks.badge?.(name) ?? 0
  }

  private authed(): boolean {
    return this.hooks.authed?.() ?? true
  }

  get open(): boolean {
    return !!this.stack?.active
  }

  /**
   * Cmd+K: open on the current row, or move the selection by `dir` and choose on release.
   * `over` opens it over an overlay that yields, which holds the grid lock.
   */
  step(dir: 1 | -1, over = false): void {
    if (this.open) {
      this.stack!.key(arrow(dir))
      this.sticky = false
      return
    }
    const kernel = this.kernel()
    if (!kernel || (grid.locked && !over)) return
    this.build(kernel)
    const jobs = kernel.jobs
    const here = this.rows.findIndex(r => jobs.fg ? r.kind === 'job' && r.job === jobs.fg : r.kind === 'shell')
    this.show(Math.max(0, here))
  }

  /** Cmd let go: take the selected row, unless another key made the list ordinary. */
  release(): void {
    if (!this.open || this.sticky) return
    this.stack!.key({ key: 'Enter', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })
  }

  key(k: KeyInput): void {
    this.sticky = true
    this.stack?.key(k)
  }

  silentKey(k: KeyInput): boolean {
    return !!this.stack?.top?.silentKey?.(k)
  }

  private build(kernel: Kernel): void {
    const jobs = kernel.jobs
    // Most recently used first, so the job just left is one step down from the current one.
    this.rows = jobs.recent().map(job => ({ kind: 'job', job }) as Row)
    // Logged out, login is offered first among the launchers.
    if (!this.authed() && kernel.resolveProgram('login')) this.rows.push({ kind: 'launch', name: 'login' })
    for (const name of MAIN) {
      if (!jobs.byName(name) && kernel.resolveProgram(name)) this.rows.push({ kind: 'launch', name })
    }
    this.rows.push({ kind: 'shell' })
    if (this.hooks.config) this.rows.push({ kind: 'config' })
    if (this.hooks.console) this.rows.push({ kind: 'console' })
    this.items = this.rows.map((r, i) => this.text(r, i))
  }

  private show(selected: number): void {
    const jobs = this.kernel()!.jobs
    const count = this.rows.length
    this.stack ??= new ScreenStack(this.screen.term as never)
    grid.lock()
    this.cursorWas = RENDER.cursor
    RENDER.cursor = false
    this.sticky = true
    this.snd.tick()

    const picker = new SelectPopup({
      title: TITLE,
      items: this.items,
      selected,
      keys: this.rows.map((_, i) => (i < 9 ? String(i + 1) : '')),
      hint: `1-${Math.min(9, count)} ⬆⬇ ↵  DEL kill`,
      shadow: true,
      disabled: i => this.locked(this.rows[i]!),
      decorate: (term, row, i, sel) => {
        if (sel || this.locked(this.rows[i]!)) return
        const r = this.rows[i]!
        // The state column, and a launcher whole, read quieter than the jobs.
        const from = r.kind === 'launch' ? 0 : this.markCol()
        const s = this.items[i]!.slice(from)
        term.text(row.x + from, row.y, s.slice(0, Math.max(0, row.w - from)), MUTED)
      },
      onFeedback: kind => {
        if (kind === 'edge') this.snd.beep(220, 0.04)
        else if (kind === 'move') this.snd.tick()
        else if (kind === 'cancel') this.snd.blip(420, 0.09, 0)
      },
      onKey: (e, index) => {
        if (e.key !== 'Delete' && e.key !== 'Backspace') return false
        const r = this.rows[index]
        if (r?.kind !== 'job') { this.snd.beep(220, 0.04); return true }
        this.confirmKill(r.job)
        return true
      },
      onDone: (item, index) => {
        this.hide()
        if (item === null) return
        const r = this.rows[index]!
        if (r.kind === 'job') { if (r.job !== jobs.fg) void jobs.switchTo(r.job) }
        else if (r.kind === 'launch') void jobs.switchTo({ launch: r.name })
        else if (r.kind === 'config') this.hooks.config?.()
        else if (r.kind === 'console') this.hooks.console?.()
        else void jobs.switchTo('shell')
      },
    })
    this.stack.push(picker)
  }

  private locked(r: Row): boolean {
    return r.kind === 'launch' && NEEDS_LOGIN.has(r.name) && !this.authed()
  }

  private confirmKill(job: Job): void {
    const stack = this.stack!
    stack.push(new ConfirmPopup({
      title: 'KILL',
      lines: [job.line],
      hint: YES_NO,
      answer: 'yn',
      shadow: true,
      onFeedback: kind => { if (kind === 'cancel') this.snd.blip(420, 0.09, 0) },
      onDone: yes => {
        stack.pop()
        if (!yes) return
        const kernel = this.kernel()!
        kernel.jobs.kill(job)
        this.snd.beep(220, 0.06)
        // The list is narrower without the row, so the box is drawn afresh
        // rather than over its old frame. The selection stays put.
        const at = this.rows.findIndex(r => r.kind === 'job' && r.job === job)
        this.hide()
        this.build(kernel)
        this.show(Math.min(Math.max(at, 0), this.rows.length - 1))
        this.sticky = true
      },
    }))
  }

  private hide(): void {
    while (this.stack?.active) this.stack.pop()
    grid.unlock()
    RENDER.cursor = this.cursorWas
  }

  /** Column where the state mark starts, shared by every row so the marks line up. */
  private markCol(): number {
    return 1 + GAP + this.nameW() + GAP
  }

  private nameW(): number {
    return Math.max(...this.rows.map(r => this.label(r).length), 5)
  }

  /** `2  circ cyberspace   stopped`: key, line, state. */
  private text(r: Row, i: number): string {
    const key = i < 9 ? String(i + 1) : ' '
    const gap = ' '.repeat(GAP)
    const fg = this.kernel()?.jobs.fg
    const mark = r.kind !== 'job' ? '' : r.job === fg ? '·' : r.job.state
    return `${key}${gap}${this.label(r).padEnd(this.nameW())}${gap}${mark}`.trimEnd()
  }

  /** `cmail @bob (2)`: the line, and the unread count behind the program when there is one. */
  private label(r: Row): string {
    if (r.kind === 'shell') return 'shell'
    if (r.kind === 'config') return 'config'
    if (r.kind === 'console') return 'console'
    const line = r.kind === 'job' ? r.job.line : r.name
    const n = this.badge(r.kind === 'job' ? r.job.name : r.name)
    return n > 0 ? `${line} (${n > 99 ? '99+' : n})` : line
  }
}

const arrow = (dir: 1 | -1): KeyInput =>
  ({ key: dir === 1 ? 'ArrowDown' : 'ArrowUp', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })
