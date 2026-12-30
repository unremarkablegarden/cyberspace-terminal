// The files of the home and the editor for one of them. Unsaved text is kept
// with the drafts, so leaving the editor loses nothing.

import { plain } from '@cyberspace/tui'
import { when } from '@cyberspace/apps/data'
import { BOLD, DIM, MUTED, type Page } from '../page.js'
import { View, type Action, type Module, type Place, type TextSpec } from '../view.js'
import { TextAreaView } from './textarea.js'

export interface FileEntry {
  name: string
  dir: boolean
  /** Bytes. */
  size: number
  /** ms since epoch. */
  at: number
}

export interface ConsoleFiles {
  /** The home directory of whoever is logged in. */
  home(): string
  list(dir: string): Promise<FileEntry[]>
  read(path: string): Promise<string>
  write(path: string, text: string): Promise<void>
}

/** Largest file edited here, in bytes: the whole text is wrapped on every key. Larger ones open in edit(1). */
const MAX_BYTES = 64 * 1024
const ROW_H = 2
const FIELD_H = 3
const KEY_H = 3
/** Steps UNDO goes back, and the pause in ms that ends one. */
const STEPS = 100
const STEP_MS = 600

const draftOf = (path: string): string => `file ${path}`
const sizeOf = (n: number): string => (n < 1024 ? `${n} B` : `${Math.ceil(n / 1024)} KB`)
const reason = (e: unknown): string => {
  const { reason, code, message } = e as { reason?: string; code?: string; message?: string }
  return reason ?? (code === 'ENOENT' ? 'NO SUCH FILE' : code) ?? message ?? 'FAILED'
}

export class FilesView extends View {
  readonly title = 'FILES'
  readonly module: Module = 'INDEX'
  override get mark(): string[] { return ['files', this.dir] }
  override text: TextSpec | null = { value: '', caret: 0, multiline: false, max: 64, label: 'New file' }

  private rows: FileEntry[] = []
  private readonly dir: string

  /** `again`: the editor that was open over this list before a reload. */
  constructor(c: View['c'], dir?: string, private again?: Place) {
    super(c)
    this.dir = dir ?? c.deps.files.home()
  }

  override enter(): void {
    void this.load()
    const { again } = this
    this.again = undefined
    if (again) void this.edit(again.mark[1]!, !!again.mark[2], again)
  }

  private async load(): Promise<void> {
    this.loading = true
    try {
      this.rows = (await this.c.deps.files.list(this.dir))
        .filter(f => !f.name.startsWith('.'))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
      this.status = ''
    } catch (e) {
      this.status = reason(e)
    }
    this.loading = false
    this.c.redraw()
  }

  override actions(): Action[] {
    return [{ text: 'NEW', icon: 'PLUS', off: !this.text!.value.trim(), act: () => this.submit() }]
  }

  override submit(): void {
    const name = this.text!.value.trim()
    if (!name || name.includes('/')) {
      this.c.snd.beep(220, 0.04)
      this.status = name ? 'NO / IN A NAME' : 'NAME IT BELOW'
      this.c.redraw()
      return
    }
    this.text!.value = ''
    this.text!.caret = 0
    this.open(this.rows.find(f => f.name === name) ?? { name, dir: false, size: 0, at: 0 }, !this.rows.some(f => f.name === name))
  }

  private open(f: FileEntry, fresh = false): void {
    const path = `${this.dir}/${f.name}`
    if (f.dir) this.c.push(new FilesView(this.c, path))
    else if (f.size > MAX_BYTES) this.c.deps.terminal(`edit '${path.replaceAll("'", "'\\''")}'`)
    else void this.edit(path, fresh)
  }

  private async edit(path: string, fresh: boolean, at?: Place): Promise<void> {
    try {
      const saved = fresh ? '' : await this.c.deps.files.read(path)
      if (saved.includes('\0') || saved.includes('\ufffd')) throw new Error('NOT TEXT')
      if (this.c.top !== this) return
      const view = new EditView(this.c, path, saved, fresh)
      if (at) view.settle(at)
      this.c.push(view)
    } catch (e) {
      this.status = reason(e)
      this.c.snd.beep(220, 0.12)
      this.c.redraw()
    }
  }

  override headRows(): number { return 1 }

  override drawHead(p: Page): void {
    const home = this.c.deps.files.home()
    p.clip(1, 0, p.cols - 2, plain(this.dir === home ? '~' : this.dir.replace(`${home}/`, '~/')), BOLD)
  }

  height(): number { return this.rows.length * (ROW_H + 1) }

  draw(p: Page): void {
    let y = 0
    for (const f of this.rows) {
      const draft = !f.dir && this.c.draft(draftOf(`${this.dir}/${f.name}`)) !== null
      p.clip(1, y, p.cols - 2, plain(f.name) + (f.dir ? '/' : ''), BOLD)
      p.text(1, y + 1, f.dir ? 'DIRECTORY' : draft ? 'NOT SAVED' : sizeOf(f.size), MUTED)
      if (f.at) p.right(p.cols - 1, y + 1, when(f.at), DIM)
      p.text(0, y + ROW_H, '─'.repeat(p.cols), DIM)
      p.hit(`f${f.name}`, { x: 0, y, w: p.cols, h: ROW_H }, () => this.open(f))
      y += ROW_H + 1
    }
    if (!y && !this.loading) p.text(1, 0, this.status || 'No files', MUTED)
  }

  override footRows(): number { return FIELD_H }

  override drawFoot(p: Page): void {
    p.input({ x: 0, y: 0, w: p.cols, h: FIELD_H }, this.text!, true, 'NEW FILE')
  }
}

export class EditView extends TextAreaView {
  readonly title = 'EDIT'
  readonly module: Module = 'INDEX'
  override get mark(): string[] { return ['edit', this.path, this.fresh ? 'new' : ''] }

  private busy = false
  /** REVERT was pressed once and shows CONFIRM. */
  private sure = false
  /** Texts before and after this one, for UNDO and REDO. */
  private past: string[] = []
  private future: string[] = []
  private now: string
  private typedAt = 0
  private find: TextSpec = { value: '', caret: 0, multiline: false, max: 64, label: 'Find', kind: 'find' }
  private finding = false
  private readonly name: string

  constructor(c: View['c'], private path: string, private saved: string, private fresh: boolean) {
    super(c, c.draft(draftOf(path)) ?? saved, MAX_BYTES, 'File')
    this.name = path.slice(path.lastIndexOf('/') + 1)
    // A file is read from its start.
    this.body.caret = 0
    this.now = this.body.value
  }

  private get modified(): boolean { return this.fresh || this.body.value !== this.saved }

  override typed(): void {
    this.status = ''
    this.sure = false
    if (this.body.value !== this.now) this.record()
  }

  /** Keys close together are one step. */
  private record(): void {
    const at = performance.now()
    if (at - this.typedAt > STEP_MS || !this.past.length) this.past = [...this.past, this.now].slice(-STEPS)
    this.typedAt = at
    this.future = []
    this.now = this.body.value
    this.stash()
  }

  private stash(): void {
    this.c.keep(draftOf(this.path), this.body.value === this.saved ? null : this.body.value)
  }

  override actions(): Action[] {
    return [
      { text: 'SAVE', filled: !this.sure, off: !this.modified || this.busy, act: () => { void this.save() } },
      { text: this.sure ? 'CONFIRM' : 'REVERT', filled: this.sure, off: this.body.value === this.saved || this.busy, act: () => this.revert() },
    ]
  }

  private step(from: string[], to: string[]): void {
    const next = from.pop()
    if (!next) { this.c.snd.beep(220, 0.04); return }
    const was = this.now
    to.push(was)
    this.now = next
    this.typedAt = 0
    // The caret goes to the end of what changed.
    let same = 0
    while (same < Math.min(was.length, next.length) && was.at(-1 - same) === next.at(-1 - same)) same++
    this.set(next, next.length - same)
    this.stash()
  }

  /** Change the text or the caret from here rather than from the input. */
  private set(value: string, caret: number): void {
    this.body.value = value
    this.body.caret = Math.max(0, Math.min(value.length, caret))
    this.follow = true
    this.status = ''
    this.sure = false
    this.c.redraw()
    this.c.deps.onField?.(true)
  }

  private tab(): void {
    const { value, caret } = this.body
    if (value.length >= MAX_BYTES) { this.c.snd.beep(220, 0.04); return }
    this.set(`${value.slice(0, caret)}\t${value.slice(caret)}`, caret + 1)
    this.record()
  }

  private toggleFind(): void {
    this.finding = !this.finding
    this.text = this.finding ? this.find : this.body
    this.status = ''
    this.sure = false
    this.c.redraw()
  }

  /** Enter in the find field: the next match after the caret, from the start again after the last. */
  override submit(): void {
    const { value, caret } = this.body
    const want = this.find.value.toLowerCase()
    if (!this.finding || !want) return
    const all = value.toLowerCase()
    const next = all.indexOf(want, caret + 1)
    const at = next < 0 ? all.indexOf(want) : next
    if (at < 0) {
      this.status = 'NOT FOUND'
      this.c.snd.beep(220, 0.04)
      this.c.redraw()
    } else this.set(value, at)
  }

  override footRows(): number { return KEY_H + (this.finding ? FIELD_H : 0) }

  override drawFoot(p: Page): void {
    if (this.finding) p.input({ x: 0, y: 0, w: p.cols, h: FIELD_H }, this.find, this.text === this.find, 'FIND')
    const move = (by: number) => (): void => this.set(this.body.value, this.body.caret + by)
    p.keys(this.finding ? FIELD_H : 0, KEY_H, [
      { id: 'undo', text: '', icon: 'UNDO', off: !this.past.length, act: () => this.step(this.past, this.future) },
      { id: 'redo', text: '', icon: 'REDO', off: !this.future.length, act: () => this.step(this.future, this.past) },
      { id: 'tab', text: '', icon: 'TAB', act: () => this.tab() },
      { id: 'left', text: '', icon: 'LEFT', act: move(-1) },
      { id: 'right', text: '', icon: 'RIGHT', act: move(1) },
      { id: 'find', text: '', icon: 'FIND', filled: this.finding, act: () => this.toggleFind() },
    ])
  }

  private async save(): Promise<void> {
    if (!this.modified || this.busy) { this.c.snd.beep(220, 0.04); return }
    const text = this.body.value
    this.sure = false
    this.busy = this.loading = true
    this.c.redraw()
    try {
      await this.c.deps.files.write(this.path, text)
      this.saved = text
      this.fresh = false
      // Typed on while the write was out: that part is still a draft.
      this.c.keep(draftOf(this.path), this.body.value === text ? null : this.body.value)
      this.status = 'SAVED'
      this.c.snd.blip(660, 0.06, 0)
    } catch (e) {
      this.status = reason(e)
      this.c.snd.beep(220, 0.12)
    }
    this.busy = this.loading = false
    this.c.redraw()
  }

  /** Two presses, since the draft goes. */
  private revert(): void {
    if (this.body.value === this.saved) { this.c.snd.beep(220, 0.04); return }
    if (!this.sure) { this.sure = true; this.status = ''; this.c.redraw(); return }
    this.typedAt = 0
    this.set(this.saved, this.body.caret)
    // UNDO brings the text back.
    this.record()
    this.status = 'REVERTED'
  }

  draw(p: Page): void {
    this.drawText(p, plain(this.name), this.modified ? 'NOT SAVED' : sizeOf(this.saved.length))
  }
}
