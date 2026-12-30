// The console: a stack of views on one cell grid, driven by taps, drags and keys.
//
// From the top: the masthead, the view's fixed head, its scrolling body with an
// optional rail to the right, its fixed foot, and the key row. Below WIDE_COLS
// the key row is Index or Back and the view's two actions, and on the index its
// actions alone; from there up it is
// the module row, and the actions sit above it.
//
// No DOM here. The host owns the tube, the pointer, the timer and the text
// input, and is reached through ConsoleDeps.

import type { CellGrid, Term } from '@cyberspace/crt/term'
import type { ApiClient, HomeKey, InboxService, Notice } from '@cyberspace/apps'
import type { Setting } from '@cyberspace/crt/settings'
import type { ChessInvite } from '@cyberspace/apps/chess'
import type { ChatSound, GlobePin, Outlines } from '@cyberspace/apps/data'
import type { KeyInput, Rect, Span } from '@cyberspace/tui'
import { BOLD, DIM, NORMAL, Page, type Drag, type Face, type Hit } from './page.js'
import { Atlas } from './map.js'
import type { KeyIcon } from './keyicons.js'
import { ChessTable, type ChessDeps, type ParkedGame } from './chess.js'
import { Ties } from './ties.js'
import type { Action, Module, Place, TextSpec, View } from './view.js'
import { BoardView } from './views/board.js'
import { ChessView } from './views/chess.js'
import { ConfigView } from './views/config.js'
import { DirectoryView } from './views/directory.js'
import { FilesView, type ConsoleFiles } from './views/files.js'
import { FeedView, ThreadView } from './views/feed.js'
import { GlobeView, MemberView } from './views/member.js'
import { LoginView } from './views/login.js'
import { InboxView } from './views/inbox.js'
import { MailView, MailThreadView, RoomView } from './views/chat.js'
import { WriteView } from './views/write.js'

/** Columns from which the module row and the wide board are used. */
export const WIDE_COLS = 88
/** Reading column of a view that does not take the whole width. Divides by 3 and by 4. */
const COLUMN = 84
const KEY_ROWS = 3
const NOTICE_MS = 6000
/** Same frames and rate as the tui Spinner. */
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const SPIN_MS = 80
/** The member map is refetched after this long. */
const PINS_MS = 10 * 60_000

const MODULES: Module[] = ['INDEX', 'INBOX', 'FEED', 'cIRC', 'C-MAIL', 'GLOBE', 'WRITE', 'CONFIG']
const MODULE_ICONS: Record<Module, KeyIcon> = {
  INDEX: 'INDEX', INBOX: 'INBOX', FEED: 'FEED', cIRC: 'ROOMS', 'C-MAIL': 'MAIL', GLOBE: 'GLOBE', WRITE: 'WRITE', CONFIG: 'CONFIG',
}
/** Modules that show a member's own data. */
const NEEDS_LOGIN = new Set<Module>(['INBOX', 'FEED', 'cIRC', 'C-MAIL', 'WRITE'])

/** Pictures, for a host that can decode them: rows of cell bitmaps, undefined where unlit. */
export interface ConsolePictures {
  load(src: string, cols: number, rows: number): Promise<(ArrayLike<number> | undefined)[][]>
}

/** The console as stored for a reload. JSON. */
export interface Parked {
  /** The member it belongs to, '' for a guest. It is opened for nobody else. */
  uid: string
  /** From the index up. */
  places: Place[]
  game: ParkedGame | null
}

export interface ConsoleDeps {
  api: ApiClient
  rtdbUrl: string
  inbox(): InboxService | null
  outlines(): Promise<Outlines>
  pictures?: ConsolePictures
  snd: ChatSound
  /** Absent on a host without home sync; the login then leaves the home alone. */
  homeKey?: HomeKey
  /** A login here is complete, the home's key included. */
  signedIn?(): void
  /** End the session as logout(1) does: jobs killed, a last home sync, the home's key cleared. */
  signOut(): Promise<void>
  /** Run a command line in the terminal and come back when it ends. */
  terminal(line: string): void
  /** The settings of the F1 box, read again on every draw. */
  settings(): Setting[]
  chess: ChessDeps
  files: ConsoleFiles
  /** Unsent writing, kept between visits. */
  draft: { get(): string | null; set(v: string | null): void }
  /** What park() gave before the reload, or null for a fresh start. */
  parked: Parked | null
  /** Opens or closes the on-screen input after a view change. `caret`: the view has moved the caret itself. */
  onField?(caret?: boolean): void
}

interface Region {
  page: Page
  x: number
  y: number
  w: number
  h: number
  scroll: number
}

export interface FieldRect extends Rect {
  /** Cells between the edge and the text. */
  padX: number
  padY: number
  spec: TextSpec
  /** Rows of the text scrolled off above. */
  above: number
}

export class Console {
  readonly api: ApiClient
  readonly snd: ChatSound
  readonly rtdb: string
  readonly table: ChessTable
  ties: Ties
  atlas: Atlas | null = null
  pins: GlobePin[] = []

  private stack: View[] = []
  /** Held until a saved session has resumed and names the member. */
  private parked: Parked | null
  private regions: Region[] = []
  private dirty = true
  private shown = false
  private focusId: string | null = null
  private pressed: { hit: Hit; region: Region } | null = null
  private pinsAt = 0
  private minute = -1
  private spinAt = 0
  private spin = 0
  private notice: { text: string; until: number; open(): void } | null = null

  constructor(readonly deps: ConsoleDeps, private term: Term, private face: Face) {
    this.api = deps.api
    this.snd = deps.snd
    this.rtdb = deps.rtdbUrl.replace(/\/$/, '')
    this.ties = new Ties(this.api, () => this.redraw())
    this.table = new ChessTable(deps.chess, deps.snd, () => this.redraw(), name => {
      if (!this.shown || !(this.top instanceof ChessView)) this.announce(`${name} moved`, 'chess')
    })
    this.parked = deps.parked
    this.stack = this.begin()
    void deps.outlines().then(o => { this.atlas = new Atlas(o); this.redraw() }, () => {})
  }

  get top(): View { return this.stack[this.stack.length - 1]! }
  get wide(): boolean { return this.term.cols >= WIDE_COLS }
  /** A cell in pixels of the grid. */
  get metrics(): { cw: number; ch: number } { return { cw: this.term.advance, ch: this.term.font.cellH } }
  get me(): string { return this.api.username ?? '' }

  // --- the host's side ----------------------------------------------------------

  /** A new grid: the canvas or the face changed. */
  resize(term: Term, face: Face): void {
    this.term = term
    this.face = face
    this.redraw()
  }

  show(): void {
    if (this.shown) return
    this.shown = true
    this.top.enter()
    this.redraw()
  }

  hide(): void {
    if (!this.shown) return
    this.shown = false
    this.pressed = null
    this.top.leave()
  }

  /** The session changed. Views hold the last member's data, so the stack starts over. */
  reset(): void {
    if (!this.api.authed) this.table.signedOut()
    this.ties = new Ties(this.api, () => this.redraw())
    const held = this.top.holds ? this.top : null
    if (this.shown && !held) this.top.leave()
    this.stack = held ? [new BoardView(this), held] : this.begin()
    this.ended = true
    this.pinsAt = 0
    this.focusId = null
    if (this.shown && !held) this.top.enter()
    this.redraw()
  }

  /** The stack to start from: the one from before a reload when it was this member's, else the index. */
  private begin(): View[] {
    const board = new BoardView(this)
    const { parked } = this
    // The id is known only after the session has resumed, which calls reset().
    if (!parked || (this.api.hasSavedSession && !this.api.userId)) return [board]
    this.parked = null
    if (parked.uid !== (this.api.userId ?? '')) return [board]
    if (parked.game) this.table.unpark(parked.game)
    const stack: View[] = [board]
    const [index, ...rest] = parked.places
    if (index) board.settle(index)
    rest.forEach((at, i) => {
      const next = rest[i + 1]
      const view = this.make(at.mark, next?.mark[0] === 'edit' ? next : undefined)
      if (!view) return
      view.settle(at)
      stack.push(view)
    })
    return stack
  }

  /** The console for a reload. Null while the last one still waits for its member. */
  park(): Parked | null {
    if (this.parked) return null
    const places: Place[] = []
    for (const v of this.stack) {
      const { place } = v
      if (!place) break
      places.push(place)
    }
    return { uid: this.api.userId ?? '', places, game: this.table.park() }
  }

  /** The view a mark stands for. Null for an editor, which its file list opens, and for a mark of another version. */
  private make([name, a, b, d]: string[], over?: Place): View | null {
    switch (name) {
      case 'INBOX': return new InboxView(this)
      case 'FEED': return new FeedView(this)
      case 'cIRC': return new RoomView(this, a)
      case 'C-MAIL': return new MailView(this)
      case 'GLOBE': return new GlobeView(this, a)
      case 'CONFIG': return new ConfigView(this)
      case 'WRITE': return new WriteView(this, { kind: 'post' })
      case 'chess': return new ChessView(this, this.table)
      case 'files': return new FilesView(this, a, over)
      case 'members': return new DirectoryView(this, a, b)
      case 'member': return a ? new MemberView(this, a) : null
      case 'mail': return a ? new MailThreadView(this, a) : null
      case 'thread': return a ? new ThreadView(this, { id: a }) : null
      case 'reply': return a && b ? new WriteView(this, { kind: 'reply', postId: a, to: b, parentId: d || undefined }) : null
      default: return null
    }
  }

  redraw(): void { this.dirty = true }

  /** Once per frame. Draws when something changed. */
  frame(now: number): void {
    if (!this.shown) return
    const minute = Math.floor(Date.now() / 60_000)
    if (minute !== this.minute) { this.minute = minute; this.dirty = true }
    if (this.notice && now >= this.notice.until) { this.notice = null; this.dirty = true }
    if (this.top.loading && now - this.spinAt >= SPIN_MS) {
      this.spinAt = now
      this.spin = (this.spin + 1) % SPIN.length
      this.dirty = true
    }
    if (this.top.animate(now)) this.dirty = true
    if (this.dirty) this.draw()
  }

  showing(n: Notice): boolean { return this.shown && this.top.shows(n) }

  /** A notification: over the masthead until it is tapped or NOTICE_MS has passed. */
  announce(text: string, line: string | null, opened?: () => void): void {
    this.notice = {
      text, until: performance.now() + NOTICE_MS,
      open: () => { opened?.(); this.open(line ?? 'inbox') },
    }
    this.snd.blip(2500, 0.06)
    this.redraw()
  }

  // --- moving about -------------------------------------------------------------

  /** Open a module from the index, dropping whatever was open. */
  go(m: Module): void {
    if (NEEDS_LOGIN.has(m) && !this.api.authed) { this.login(() => this.go(m)); return }
    if (m === 'INDEX') { this.replace([this.stack[0]!]); return }
    if (this.top.module === m && this.stack.length === 2) { this.top.scroll = 0; this.redraw(); return }
    this.replace([this.stack[0]!, this.make([m])!])
  }

  /** Log in, then run `then`, or stay on the index without one. */
  login(then?: () => void): void {
    // A saved session is being resumed; it answers on its own.
    if (this.api.authed || this.api.hasSavedSession) { this.snd.beep(220, 0.04); return }
    if (this.top instanceof LoginView) return
    this.push(new LoginView(this, then))
  }

  /** The chess table, as it was left. `online` goes to the players. */
  chess(online = false): void {
    if (online) {
      this.table.toLobby()
      this.table.deps.online.online?.()
    }
    if (!(this.top instanceof ChessView)) this.replace([this.stack[0]!, new ChessView(this, this.table)])
  }

  /** A challenge arrived. It waits on the table until answered. */
  invited(invite: ChessInvite): void {
    this.table.invited(invite)
    if (!(this.top instanceof ChessView)) this.announce(`${invite.fromName || invite.fromUserId} wants to play Chess`, 'chess')
  }

  files(): void { this.push(new FilesView(this)) }

  /** Unsent writing under a key, or null. */
  draft(key: string): string | null { return this.drafts()[key] ?? null }

  keep(key: string, text: string | null): void {
    const all = this.drafts()
    if (text === null) delete all[key]
    else all[key] = text
    this.deps.draft.set(Object.keys(all).length ? JSON.stringify(all) : null)
  }

  private drafts(): Record<string, string> {
    try { return JSON.parse(this.deps.draft.get() ?? '{}') as Record<string, string> } catch { return {} }
  }

  /** The member directory, after a login if there is none yet. */
  members(): void {
    if (this.api.authed) this.push(new DirectoryView(this))
    else this.login(() => this.members())
  }

  /** The member's own card, which has the logout. */
  profile(): void {
    if (this.api.authed) this.push(new MemberView(this, this.me))
  }

  push(view: View): void { this.replace([...this.stack, view]) }

  back(): void {
    if (this.stack.length < 2) { this.snd.beep(220, 0.04); return }
    this.replace(this.stack.slice(0, -1))
  }

  private replace(stack: View[]): void {
    if (this.shown) this.top.leave()
    // Moved on before the session resumed: the old screens are not brought up over this one.
    this.parked = null
    this.stack = stack
    this.ended = true
    this.focusId = null
    this.pressed = null
    if (this.shown) this.top.enter()
    this.snd.blip(520, 0.05)
    this.redraw()
    this.draw()
    this.deps.onField?.()
  }

  /** Open what a command line names: the lines apps inbox.ts openLine gives, or any other in the terminal. */
  open(line: string): void {
    const [cmd, a, b, d] = line.trim().split(/\s+/)
    const who = a?.replace(/^@/, '')
    if (cmd === 'login') this.login()
    else if (cmd === 'directory') this.members()
    else if (cmd === 'chess') this.chess()
    else if (cmd === 'inbox') this.go('INBOX')
    else if (cmd === 'feed' && a === '-p' && b) this.push(new ThreadView(this, { id: b, reply: d }))
    else if (cmd === 'feed' && who) this.push(new MemberView(this, who))
    else if (cmd === 'circ') this.push(new RoomView(this, a))
    else if (cmd === 'cmail' && who) this.push(new MailThreadView(this, who))
    else this.deps.terminal(line)
  }

  async loadPins(): Promise<void> {
    // The route needs a session; a guest gets the bare map.
    if (!this.api.authed) { this.pins = []; return }
    if (this.pins.length && Date.now() - this.pinsAt < PINS_MS) return
    this.pinsAt = Date.now()
    try {
      this.pins = await this.api.get<GlobePin[]>('/v1/globe')
    } catch {
      // The map is drawn without pins; the next visit asks again.
      this.pinsAt = 0
    }
    this.redraw()
  }

  /** Unread notices and C-Mail, 5 (none) to 1. Drawn in the masthead. */
  get condition(): number {
    const n = this.deps.inbox()?.total ?? 0
    return n === 0 ? 5 : n < 3 ? 4 : n < 10 ? 3 : n < 25 ? 2 : 1
  }

  // --- drawing ------------------------------------------------------------------

  private draw(): void {
    this.dirty = false
    const { term, face } = this
    const { cols, rows } = term
    const v = this.top
    term.clear()
    this.regions = []

    const actions = v.actions().slice(0, 2)
    const extra = this.wide && (actions.length || this.stack.length > 2) ? KEY_ROWS : 0
    const room = Math.max(1, rows - 1 - KEY_ROWS - extra)
    const w = this.wide && !v.full ? COLUMN : cols
    const x = (cols - w) >> 1

    const mast = this.region(0, 0, cols, 1, 1, 0)
    this.drawMast(mast.page, v)

    const headH = Math.min(v.headRows(w, room), room - 1)
    const footH = Math.min(v.footRows(w, room), room - headH - 1)
    const viewH = room - headH - footH
    if (headH) v.drawHead(this.region(x, 1, w, headH, headH, 0).page)

    const sideW = v.sideCols(w)
    const total = Math.max(viewH, v.height(w - sideW, viewH))
    const max = total - viewH
    v.scroll = v.stick && this.ended ? max : Math.max(0, Math.min(max, v.scroll))
    if (v.seek !== null) v.scroll = Math.min(max, v.seek)
    this.ended = v.scroll >= max
    const body = this.region(x, 1 + headH, w - sideW, viewH, total, v.scroll)
    this.body = body
    v.draw(body.page, viewH)
    if (sideW) v.drawSide(this.region(x + w - sideW, 1 + headH, sideW, viewH, viewH, 0).page, { scroll: v.scroll, view: viewH, total })
    if (footH) v.drawFoot(this.region(x, 1 + headH + viewH, w, footH, footH, 0).page)

    if (extra) {
      const p = this.region((cols - COLUMN) >> 1, rows - KEY_ROWS * 2, COLUMN, KEY_ROWS, KEY_ROWS, 0).page
      p.keys(0, KEY_ROWS, [
        ...(this.stack.length > 2 ? [{ id: 'back', text: 'BACK', icon: 'LEFT' as const, act: () => this.back() }] : []),
        ...actions.map((a, i) => ({ id: `act${i}`, text: a.text, icon: a.icon, act: () => a.act(), filled: !a.off && (a.filled ?? i === 0), off: a.off })),
      ])
    }
    const nav = this.region(0, rows - KEY_ROWS, cols, KEY_ROWS, KEY_ROWS, 0).page
    if (this.wide) {
      nav.keys(0, KEY_ROWS, MODULES.map(m => ({
        id: `nav${m}`, text: m, icon: MODULE_ICONS[m], act: () => this.go(m), filled: m === v.module,
      })))
    } else {
      const deep = this.stack.length > 2
      const home = this.stack.length === 1
      // The keys share the row. Places stay blank only while a view loads, so its keys do not move.
      const slots = (actions.length || v.loading ? (actions.length === 1 ? [0] : [0, 1]) : []).map(i => actions[i] ?? { text: '', act: () => {}, off: true } as Action)
      nav.keys(0, KEY_ROWS, [
        ...(home ? [] : [{ id: 'back', text: deep ? 'BACK' : 'INDEX', icon: deep ? 'LEFT' as const : 'INDEX' as const, act: () => (deep ? this.back() : this.go('INDEX')) }]),
        ...slots.map((a, i) => ({ id: `act${i}`, text: a.text, icon: a.icon, act: () => a.act(), filled: !a.off && (a.filled ?? i === 0), off: a.off })),
      ])
    }

    const mark = this.pressed ? !this.pressed.hit.unmarked && this.pressed.hit.id : this.focusId
    if (mark) {
      for (const r of this.regions) for (const h of r.page.hits) if (h.id === mark && !h.steer) r.page.focus(h)
    }
    for (const r of this.regions) copy(r, term)
    if (total - v.scroll - viewH < viewH) v.nearEnd()
    if (v.seek !== null && (max >= v.seek || !v.loading)) v.seek = null
  }

  private body: Region | null = null
  /** The body stood at its end when it was last drawn. */
  private ended = true

  private region(x: number, y: number, w: number, h: number, total: number, scroll: number): Region {
    const r = { page: new Page(this.face, w, total), x, y, w, h, scroll }
    this.regions.push(r)
    return r
  }

  private drawMast(p: Page, v: View): void {
    const n = this.notice
    if (n) {
      for (let x = 0; x < p.cols; x++) p.text(x, 0, ' ', NORMAL, 1)
      p.g.text(1, 0, [...n.text].slice(0, p.cols - 2).join(''), DIM, 1)
      p.hit('notice', { x: 0, y: 0, w: p.cols, h: 1 }, () => { this.notice = null; n.open() })
      return
    }
    const utc = new Date().toISOString().slice(11, 16)
    const note = v.loading ? `${SPIN[this.spin]} LOADING` : v.status
    // The narrow index has a key for the profile.
    const me = this.wide && this.api.authed ? `@${this.me}` : ''
    const right: Span[] = [
      ...(me ? [{ text: me, attr: BOLD }, { text: '  ' }] : []),
      ...(note ? [{ text: note + '  ' }] : [{ text: `${utc}Z  ` }]),
      ...(this.api.authed ? [{ text: ` COND ${this.condition} `, inverse: true, attr: DIM }] : [{ text: 'GUEST', attr: BOLD }]),
    ]
    p.masthead(v.title, right)
    if (me) {
      // As label() places it: two cells of rule and a blank on the right.
      const w = right.reduce((n, s) => n + [...s.text].length, 0)
      p.hit('me', { x: p.cols - 3 - w, y: 0, w: me.length, h: 1 }, () => this.profile())
    }
  }

  // --- the pointer --------------------------------------------------------------

  private find(x: number, y: number): { hit: Hit; region: Region; px: number; py: number } | null {
    const cw = this.term.advance, ch = this.term.font.cellH
    const cx = Math.floor(x / cw), cy = Math.floor(y / ch)
    for (const region of this.regions) {
      if (cx < region.x || cy < region.y || cx >= region.x + region.w || cy >= region.y + region.h) continue
      const lx = cx - region.x, ly = cy - region.y + region.scroll
      // Later regions are drawn over earlier ones, so the last match is the one seen.
      const hit = region.page.hits.filter(h => lx >= h.x && ly >= h.y && lx < h.x + h.w && ly < h.y + h.h).at(-1)
      if (hit) {
        return { hit, region, px: x - (region.x + hit.x) * cw, py: y - (region.y + hit.y - region.scroll) * ch }
      }
    }
    return null
  }

  /** The pointer went down at a pixel of the grid. Returns the drag that starts there, if the region has one. */
  press(x: number, y: number): Drag | null {
    const f = this.find(x, y)
    this.top.seek = null
    this.focusId = null
    let drag = f?.hit.drag ?? null
    if (f && drag?.start && !drag.start(f.px, f.py)) drag = null
    this.pressed = f && !drag ? f : null
    this.redraw()
    return drag
  }

  /** The press turned into a scroll, or ended outside. */
  unpress(): void {
    if (!this.pressed) return
    this.pressed = null
    this.redraw()
  }

  /** False when there was nothing there. */
  tap(x: number, y: number): boolean {
    const f = this.find(x, y)
    this.unpress()
    if (!f) return false
    this.snd.tick()
    f.hit.act(f.px, f.py)
    this.redraw()
    return true
  }

  /** Scroll the body by whole rows, down positive. False at the end. */
  scrollBy(rows: number): boolean {
    const v = this.top, b = this.body
    if (!b || !rows) return false
    v.seek = null
    const to = Math.max(0, Math.min(b.page.rows - b.h, v.scroll + rows))
    if (to === v.scroll) return false
    v.scroll = to
    this.ended = to >= b.page.rows - b.h
    this.redraw()
    return true
  }

  // --- the keyboard -------------------------------------------------------------

  /** Whether a key typed into the text field belongs to the console instead. */
  takes(key: string): boolean {
    const multi = this.top.text?.multiline ?? false
    if (key === 'Tab' || key === 'Escape' || key === 'F1' || key === 'PageUp' || key === 'PageDown') return true
    if (key === 'Enter') return this.focusId !== null || !multi
    if (key === 'ArrowUp' || key === 'ArrowDown') return this.focusId !== null || !multi
    if (key.startsWith('Arrow') || key === ' ') return this.focusId !== null
    return false
  }

  key(k: KeyInput): void {
    const v = this.top
    v.seek = null
    if (k.key === 'F1') { this.go(v.module === 'CONFIG' ? 'INDEX' : 'CONFIG'); return }
    if (k.key === 'Escape') { this.back(); return }
    if (k.key === 'Backspace' && !v.text) { this.back(); return }
    const page = Math.max(1, (this.body?.h ?? 2) - 1)
    if (k.key === 'PageDown') { this.scrollBy(page); return }
    if (k.key === 'PageUp') { this.scrollBy(-page); return }
    if (k.key === 'Home') { this.scrollBy(-1e6); return }
    if (k.key === 'End') { this.scrollBy(1e6); return }
    if (k.key === 'Enter' || k.key === ' ') {
      const f = this.targets().find(t => t.hit.id === this.focusId)
      if (f) {
        this.snd.tick()
        if (f.hit.enter) f.hit.enter()
        else if (f.hit.step) f.hit.step(1)
        else f.hit.act(f.hit.w * this.term.advance / 2, f.hit.h * this.term.font.cellH / 2)
        this.redraw()
      } else if (v.text) v.submit()
      return
    }
    const hop = k.key === 'ArrowDown' || (k.key === 'Tab' && !k.shiftKey) ? 1 : k.key === 'ArrowUp' || k.key === 'Tab' ? -1 : 0
    if (hop && this.focusId === null && v.hop(hop)) return
    if (k.key === 'Tab') { this.step(k.shiftKey ? -1 : 1); return }
    const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[k.key]
    if (dir) {
      const f = this.targets().find(t => t.hit.id === this.focusId)
      if (f?.hit.steer?.(dir[0]!, dir[1]!)) { this.snd.tick(); this.redraw(); return }
      if (dir[0] && f?.hit.step) { this.snd.tick(); f.hit.step(dir[0] > 0 ? 1 : -1); this.redraw(); return }
    }
    if (dir) { this.steer(dir[0]!, dir[1]!); return }
    const n = '12345678'.indexOf(k.key)
    if (n >= 0 && k.key.length === 1 && !v.text) this.go(MODULES[n]!)
  }

  /** The focusable regions, with their place on the screen. */
  private targets(): { hit: Hit; region: Region; x: number; y: number }[] {
    return this.regions.flatMap(region => region.page.hits.filter(h => !h.pointer).map(hit => ({
      hit, region, x: region.x + hit.x + hit.w / 2, y: region.y + hit.y - region.scroll + hit.h / 2,
    })))
  }

  /** Text typed while a key held the focus returns it to the field. */
  unfocus(): void {
    if (this.focusId === null) return
    this.focusId = null
    this.redraw()
  }

  private step(by: 1 | -1): void {
    // The name in the masthead comes last, so Tab starts in the view.
    const every = this.targets()
    const all = [...every.filter(t => t.hit.id !== 'me'), ...every.filter(t => t.hit.id === 'me')]
    if (!all.length) return
    const at = all.findIndex(t => t.hit.id === this.focusId)
    this.focus(all[at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length]!)
  }

  /** The nearest region in a direction; distance across it counts double. */
  private steer(dx: number, dy: number): void {
    const all = this.targets()
    const from = all.find(t => t.hit.id === this.focusId)
    if (!from) {
      const b = this.body
      const seen = all.filter(t => t.region === b && t.hit.y + t.hit.h > b!.scroll)
      const first = seen[0] ?? all.at(-KEY_ROWS) ?? all[0]
      if (first) this.focus(first)
      return
    }
    let best: typeof from | undefined, least = Infinity
    for (const t of all) {
      if (t === from) continue
      // A cell is twice as tall as it is wide.
      const along = (t.x - from.x) / 2 * dx + (t.y - from.y) * dy
      const across = Math.abs((t.x - from.x) / 2 * dy) + Math.abs((t.y - from.y) * dx)
      if (along < 0.5) continue
      const d = along + across * 2
      if (d < least) { least = d; best = t }
    }
    if (best) this.focus(best)
    else if (!dy || !this.scrollBy(dy * 3)) this.snd.beep(220, 0.04)
  }

  private focus(t: { hit: Hit; region: Region }): void {
    this.focusId = t.hit.id
    this.snd.tick()
    if (t.region === this.body) {
      const { hit, region } = t
      const over = hit.y + hit.h - (region.scroll + region.h)
      if (hit.y < region.scroll || hit.h > region.h) this.scrollBy(hit.y - region.scroll)
      else if (over > 0) this.scrollBy(over)
    }
    this.redraw()
  }

  // --- the text field -----------------------------------------------------------

  /** Where the text inputs go, in cells of the grid. */
  get fields(): FieldRect[] {
    return this.regions.flatMap(r => r.page.fields.map(f => ({
      ...f, x: r.x + f.x, y: Math.max(r.y, r.y + f.y - r.scroll), h: Math.min(f.h, r.h),
      above: Math.max(0, r.scroll - f.y),
    })))
  }

  /** The host's input for this text took the focus. */
  edit(spec: TextSpec): void {
    if (this.top.text === spec) return
    this.top.text = spec
    this.unfocus()
    this.redraw()
  }

  /** The host's input changed. Autofill changes one that is not being edited. */
  input(value: string, caret: number, t: TextSpec | null = this.top.text): void {
    if (!t) return
    const changed = value !== t.value
    t.value = value
    t.caret = caret
    if (changed) { this.unfocus(); this.top.typed() }
    this.redraw()
  }
}

/** Copy the visible rows of a region onto the tube's grid. */
function copy(r: Region, to: CellGrid): void {
  const from = r.page.g
  for (let y = 0; y < r.h; y++) {
    const sy = y + r.scroll, dy = y + r.y
    if (sy >= from.rows || dy >= to.rows) break
    for (let x = 0; x < r.w; x++) {
      const s = sy * from.cols + x, d = dy * to.cols + x + r.x
      to.chars[d] = from.chars[s]!
      to.attrs[d] = from.attrs[s]!
      to.inverse[d] = from.inverse[s]!
      to.gfx[d] = from.gfx[s]
    }
  }
  to.dirty = true
}
