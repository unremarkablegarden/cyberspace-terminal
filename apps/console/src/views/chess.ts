// Chess: the choices for a game, the players online, and the board. A piece is
// tapped and put down with a second tap, or dragged. The game is in chess.ts.

import {
  TIME_CONTROLS, formatClock, getPiece, isCheck, moveRows, remaining, sameSquare,
  type ChatLine, type Color, type Square,
} from '@cyberspace/apps/chess'
import { hline, plain, wrap, type PixelCanvas } from '@cyberspace/tui'
import { CHAT_MAX, LEVELS, type Ask, type ChessTable, type PieceArt } from '../chess.js'
import { BOLD, DIM, MUTED, NORMAL, glyph, type Page } from '../page.js'
import { View, type Action, type Module, type TextSpec } from '../view.js'

const KEY_H = 3
const FIELD_H = 3
/** Rows beside the board on a narrow grid: two name rows, the state and the moves. */
const AROUND = 4
/** Chat rows kept under the board. */
const CHAT_ROWS = 4
/** Smallest square in pixels. Below it the page scrolls instead. */
const SQUARE_MIN = 32
/** Width from which the moves and the chat go beside the board. */
const BESIDE = 72
const LETTER = { pawn: 'P', knight: 'N', bishop: 'B', rook: 'R', queen: 'Q', king: 'K' }

type Rect = { x: number; y: number; w: number; h: number }

export class ChessView extends View {
  readonly title = 'CHESS'
  readonly module: Module = 'INDEX'
  override get mark(): string[] { return ['chess'] }

  private line: TextSpec = { value: '', caret: 0, multiline: false, max: CHAT_MAX, label: 'Chat' }
  private sure = false
  /** The keyboard's square, shown while the board has the focus. */
  private cursor: Square | null = null
  /** A piece in the air: its square, and the pointer in pixels of the board. */
  private air: { from: Square; x: number; y: number; moved: boolean } | null = null
  private art = new Map<number, PieceArt | null>()
  private shownClock = ''

  constructor(c: View['c'], private t: ChessTable) { super(c) }

  /** The field is there only while there is someone to talk to. Set before each draw. */
  private syncText(): void {
    const { t } = this
    const open = t.screen === 'lobby' ? !t.lobby.status : t.screen === 'game' && !!t.online && !t.watching
    this.text = open && !t.asks.length ? this.line : null
  }

  override enter(): void { this.t.enter() }

  override leave(): void {
    this.sure = false
    this.air = null
    this.t.leave()
  }

  override animate(): boolean {
    if (this.t.flag()) return true
    const now = this.clocks()
    if (now === this.shownClock) return false
    this.shownClock = now
    return true
  }

  private clocks(): string {
    const { clock } = this.t
    return clock ? `${formatClock(remaining(clock, 'white'))} ${formatClock(remaining(clock, 'black'))}` : ''
  }

  override submit(): void {
    const said = this.line.value.trim()
    if (!said) return
    if (this.t.screen === 'lobby') this.t.deps.online.sendLobbyChat?.(said)
    else this.t.online?.sendChat(said)
    this.line.value = ''
    this.line.caret = 0
    this.c.redraw()
    this.c.deps.onField?.()
  }

  override actions(): Action[] {
    const { t } = this
    if (t.screen === 'menu') return [{ text: 'PLAY', act: () => t.start() }]
    if (t.screen === 'lobby') return [{ text: 'SEND', icon: 'SEND', off: !this.line.value.trim(), act: () => this.submit() }, { text: 'BACK', icon: 'LEFT', act: () => t.toMenu() }]
    const out = (): void => { this.sure = false; if (t.online) t.toLobby(); else t.toMenu() }
    if (t.watching) return [{ text: 'LEAVE', filled: false, act: out }]
    if (t.result.over) {
      return [t.online ? { text: 'REMATCH', act: () => t.rematch() } : { text: 'AGAIN', act: () => t.start() }, { text: 'LEAVE', act: out }]
    }
    // Leaving loses the game, so it takes two presses.
    return [{ text: this.sure ? 'CONFIRM' : 'QUIT', filled: this.sure, act: () => { if (this.sure) out(); else { this.sure = true; this.c.redraw() } } }]
  }

  // --- layout ---------------------------------------------------------------------

  private beside(cols: number): boolean { return cols >= BESIDE }

  /** The side of a square in pixels, even. The width decides; a low view makes the board smaller, down to SQUARE_MIN. */
  private square(p: { cols: number; cw: number; ch: number }, view: number): number {
    const wide = this.beside(p.cols)
    const chat = this.t.online && !wide ? CHAT_ROWS : 0
    const across = ((wide ? p.cols - 28 : p.cols) * p.cw - 2) / 8
    const down = ((view - (wide ? 2 : AROUND + chat)) * p.ch - 2) / 8
    return Math.floor(Math.min(across, Math.max(SQUARE_MIN, down)) / 2) * 2
  }

  override footRows(): number {
    this.syncText()
    return this.text ? FIELD_H : 0
  }

  override drawFoot(p: Page): void {
    p.input({ x: 0, y: 0, w: p.cols, h: FIELD_H }, this.line, true)
  }

  height(cols: number, view: number): number {
    if (this.t.screen === 'game') {
      const m = this.c.metrics
      const rows = Math.ceil((this.square({ cols, ...m }, view) * 8 + 2) / m.ch)
      return Math.max(view, rows + (this.beside(cols) ? 2 : AROUND + (this.t.online ? CHAT_ROWS : 0)))
    }
    const need = this.t.screen === 'menu' ? this.menu(null, cols) : this.players(null, cols, view)
    return Math.max(view, need)
  }

  draw(p: Page, view: number): void {
    if (this.t.screen === 'menu') this.menu(p, p.cols)
    else if (this.t.screen === 'lobby') this.players(p, p.cols, view)
    else this.game(p, view)
    const ask = this.t.asks.at(-1)
    if (ask) this.card(p, ask, view)
  }

  private card(p: Page, a: Ask, view: number): void {
    const w = Math.min(p.cols - 2, 44)
    const lines = a.text ? wrap(plain(a.text), w - 4) : []
    const across = Math.min(2, a.options.length)
    const h = lines.length + KEY_H * Math.ceil(a.options.length / across) + 3
    const r = { x: (p.cols - w) >> 1, y: this.scroll + Math.max(0, (view - h) >> 1), w, h }
    for (let y = 0; y < h; y++) p.text(r.x, r.y + y, ' '.repeat(w))
    // Nothing under the card can be tapped.
    p.hits.length = 0
    p.box(r, a.title, '', true)
    lines.forEach((l, i) => p.text(r.x + 2, r.y + 1 + i, l, BOLD))
    const kw = Math.floor((w - 2) / across)
    a.options.forEach((o, i) => p.key(`ask${i}`,
      { x: r.x + 1 + (i % across) * kw, y: r.y + h - 1 - KEY_H * (Math.ceil(a.options.length / across) - Math.floor(i / across)), w: kw, h: KEY_H },
      o.text, o.act, { filled: i === 0 }))
  }

  // --- the choices ----------------------------------------------------------------

  /** Draws when given a page. Returns the rows used. */
  private menu(p: Page | null, cols: number): number {
    const { t } = this
    let y = 0
    const group = (title: string, list: string[], at: number, across: number, set: (i: number) => void): void => {
      if (p) {
        hline(p.grid, y, 0, cols - 1, DIM)
        p.text(2, y, ` ${title} `, BOLD)
      }
      y++
      const kw = Math.floor(cols / across)
      list.forEach((name, i) => p?.key(`${title}${i}`,
        { x: (i % across) * kw, y: y + Math.floor(i / across) * KEY_H, w: kw, h: KEY_H },
        name, () => { set(i); this.c.redraw() }, { filled: i === at }))
      y += Math.ceil(list.length / across) * KEY_H
    }
    const sides = ['random', 'white', 'black'] as const
    group('PLAY AS', sides.map(s => s.toUpperCase()), sides.indexOf(t.want), 3, i => { t.want = sides[i]! })
    group('CLOCK', TIME_CONTROLS.map(c => c.label.toUpperCase()), TIME_CONTROLS.findIndex(c => c.ms === t.timeMs),
      cols >= BESIDE ? 6 : 3, i => { t.timeMs = TIME_CONTROLS[i]!.ms })
    if (p) {
      const r = { x: 0, y, w: cols, h: KEY_H }
      p.box(r, 'MACHINE', `${t.level}/${LEVELS.length}`)
      const name = LEVELS[t.level - 1]!
      p.text((cols - name.length) >> 1, y + 1, name, BOLD)
      p.text(2, y + 1, '‹', BOLD)
      p.right(cols - 2, y + 1, '›', BOLD)
      const step = (by: number) => (): void => { t.level = (t.level - 1 + by + LEVELS.length) % LEVELS.length + 1; this.c.redraw() }
      p.hit('level-', { ...r, w: cols >> 1 }, step(-1))
      p.hit('level+', { ...r, x: cols >> 1, w: cols - (cols >> 1) }, step(1))
    }
    y += KEY_H
    if (p) {
      const n = t.lobby.users.length
      hline(p.grid, y, 0, cols - 1, DIM)
      p.text(2, y, ' HUMAN ', BOLD)
      p.key('human', { x: 0, y: y + 1, w: cols, h: KEY_H }, n ? `PLAYERS ONLINE ${n}` : 'PLAYERS ONLINE', () => this.human())
    }
    return y + 1 + KEY_H
  }

  private human(): void {
    if (!this.c.api.authed) { this.c.login(() => this.c.chess(true)); return }
    this.t.toLobby()
    this.t.deps.online.online?.()
  }

  // --- the players online -----------------------------------------------------------

  private players(p: Page | null, cols: number, view: number): number {
    const { t } = this
    let y = 0
    const head = (title: string, note = ''): void => {
      if (p) {
        hline(p.grid, y, 0, cols - 1, DIM)
        p.text(2, y, ` ${title} `, BOLD)
        if (note) p.right(cols - 2, y, ` ${note} `, DIM)
      }
      y++
    }
    const row = (id: string, name: string, note: string, act: () => void): void => {
      if (p) {
        p.box({ x: 0, y, w: cols, h: KEY_H })
        p.clip(2, y + 1, cols - 14, plain(name), BOLD)
        p.right(cols - 2, y + 1, note, MUTED)
        p.hit(id, { x: 0, y, w: cols, h: KEY_H }, act)
      }
      y += KEY_H
    }
    const clock = TIME_CONTROLS.find(c => c.ms === t.timeMs)!.label
    head('PLAYERS', clock)
    if (t.lobby.status || !t.lobby.users.length) {
      p?.text(2, y, t.lobby.status || 'No players online', MUTED)
      y++
    }
    for (const u of t.lobby.users) {
      const busy = u.status === 'playing'
      row(`u${u.userId}`, u.displayName ?? u.username ?? u.userId, busy ? 'PLAYING' : 'CHALLENGE',
        () => { if (busy) this.c.snd.beep(220, 0.04); else t.challenge(u) })
    }
    if (t.games.length) {
      head('GAMES')
      for (const g of t.games) row(`g${g.gameId}`, g.names.join(' - '), 'WATCH', () => t.watch(g))
    }
    if (t.lobby.chat.length) {
      head('CHAT')
      const rows = this.said(t.lobby.chat, cols - 4)
      const room = Math.max(5, view - y)
      rows.slice(-room).forEach((l, i) => p?.text(2, y + i, l.text, l.attr))
      y += Math.min(room, rows.length)
    }
    return y
  }

  private said(chat: ChatLine[], w: number): { text: string; attr: number }[] {
    const me = this.t.lobby.me
    return chat.flatMap(l => wrap(plain(l.userName ? `${l.userName}: ${l.text}` : l.text), Math.max(8, w))
      .map(text => ({ text, attr: !l.userName ? MUTED : l.userId === me ? BOLD : NORMAL })))
  }

  // --- the board ---------------------------------------------------------------------

  private game(p: Page, view: number): void {
    const { t } = this
    const size = this.square(p, view)
    const px = size * 8 + 2
    const bw = Math.ceil(px / p.cw), bh = Math.ceil(px / p.ch)
    const wide = this.beside(p.cols)
    const x = wide ? 0 : (p.cols - bw) >> 1
    const far: Color = t.color === 'white' ? 'black' : 'white'
    this.side(p, { x, y: 0, w: bw, h: 1 }, far)
    this.board(p, { x, y: 1, w: bw, h: bh }, size)
    this.side(p, { x, y: 1 + bh, w: bw, h: 1 }, t.color)

    const text = t.result.over ? t.result.text : t.note || (t.mine ? 'Your move' : `${t.names[t.state.turn]} to move`)
    const state = text.charAt(0).toUpperCase() + text.slice(1) + (t.watchers ? `  (${t.watchers} watching)` : '')
    const moves = moveRows(t.history, false)
    if (wide) {
      const r = { x: bw + 2, w: p.cols - bw - 2 }
      const n = p.para(r.x, 1, r.w, state, t.waiting ? MUTED : BOLD, 3)
      const half = t.online ? Math.floor((bh - n - 4) / 2) : bh - n - 2
      this.log(p, { ...r, y: n + 2, h: half }, 'MOVES', moves.map(text => ({ text, attr: NORMAL })))
      if (t.online) this.log(p, { ...r, y: n + 2 + half, h: bh - n - half }, 'CHAT', this.said(t.chat, r.w - 4))
      return
    }
    let y = 2 + bh
    p.clip(1, y++, p.cols - 2, state, t.waiting ? MUTED : BOLD)
    let recent = ''
    for (const m of moves.reverse()) {
      if (recent.length + m.length + 2 > p.cols - 2) break
      recent = recent ? `${m}  ${recent}` : m
    }
    p.text(1, y++, recent, MUTED)
    if (t.online) this.said(t.chat, p.cols - 2).slice(-Math.max(CHAT_ROWS, p.rows - y)).forEach((l, i) => p.text(1, y + i, l.text, l.attr))
  }

  private log(p: Page, r: Rect, title: string, rows: { text: string; attr: number }[]): void {
    if (r.h < 3) return
    const i = p.box(r, title)
    rows.slice(-i.h).forEach((l, k) => p.clip(i.x + 1, i.y + k, i.w - 2, l.text, l.attr))
  }

  /** The name and clock of one side. The one to move is bright. */
  private side(p: Page, r: Rect, color: Color): void {
    const { t } = this
    const on = !t.result.over && t.state.turn === color
    p.clip(r.x + 1, r.y, r.w - 10, `${color === 'white' ? '■' : '░'} ${plain(t.names[color])}`, on ? BOLD : MUTED)
    if (t.clock) p.right(r.x + r.w - 1, r.y, formatClock(remaining(t.clock, color)), on ? BOLD : MUTED)
  }

  /** Between a place on the screen and a square, both ways: the board is turned for black. */
  private turn(at: Square): Square {
    return this.t.color === 'white' ? at : { row: 7 - at.row, col: 7 - at.col }
  }

  private pieces(size: number): PieceArt | null {
    const got = this.art.get(size)
    if (got !== undefined) return got
    this.art.set(size, null)
    void this.t.deps.pieces?.(size).then(a => { this.art.set(size, a); this.c.redraw() }, () => {})
    return null
  }

  private board(p: Page, r: Rect, size: number): void {
    const { t } = this
    const art = this.pieces(size)
    const off = { x: (r.w * p.cw - size * 8) >> 1, y: (r.h * p.ch - size * 8) >> 1 }
    const at = (x: number, y: number): Square | null => {
      const col = Math.floor((x - off.x) / size), row = Math.floor((y - off.y) / size)
      return row < 0 || col < 0 || row > 7 || col > 7 ? null : this.turn({ row, col })
    }
    p.vector(r, (main, faint, ground) => {
      const x0 = off.x, y0 = off.y
      main.line(x0 - 1, y0 - 1, x0 + size * 8, y0 - 1)
      main.line(x0 - 1, y0 + size * 8, x0 + size * 8, y0 + size * 8)
      main.line(x0 - 1, y0 - 1, x0 - 1, y0 + size * 8)
      main.line(x0 + size * 8, y0 - 1, x0 + size * 8, y0 + size * 8)
      const checked = isCheck(t.state, t.state.turn)
      for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
          const sq = this.turn({ row, col })
          const x = x0 + col * size, y = y0 + row * size
          if ((row + col) % 2) fill(ground, x, y, size, size)
          const piece = getPiece(t.state, sq)
          const held = !!t.selected && sameSquare(t.selected, sq)
          if (held || (t.last && (sameSquare(t.last.from, sq) || sameSquare(t.last.to, sq)))) fill(faint, x, y, size, size)
          if (held || (this.cursor && sameSquare(this.cursor, sq))) ring(main, x, y, size, 2)
          if (checked && piece?.kind === 'king' && piece.color === t.state.turn) ring(main, x + 2, y + 2, size - 4, 2)
          const flying = this.air?.moved && sameSquare(this.air.from, sq)
          if (piece && !flying) this.piece(p, art, main, faint, ground, x, y, size, piece)
          if (t.moves.some(m => sameSquare(m.to, sq))) {
            // A dot on an empty square, a frame round a piece that can be taken.
            if (piece) ring(main, x + 1, y + 1, size - 2, 3)
            else fill(main, x + (size >> 1) - 4, y + (size >> 1) - 4, 8, 8)
          }
        }
      }
      const a = this.air
      const piece = a?.moved ? getPiece(t.state, a.from) : null
      if (a && piece) this.piece(p, art, main, faint, ground, Math.round(a.x - size / 2), Math.round(a.y - size / 2), size, piece)
    })
    p.hit('board', r, (x, y) => {
      this.cursor = null
      const sq = at(x, y)
      if (sq) t.touch(sq)
    }, {
      drag: {
        start: (x, y) => {
          const sq = at(x, y)
          const held = t.selected
          if (!sq || !t.pick(sq)) return false
          this.cursor = null
          // The tap that follows puts a piece already in hand down again, so the pick is undone for it.
          if (!held || !sameSquare(held, sq)) t.drop()
          if (held) t.pick(held)
          this.air = { from: sq, x, y, moved: false }
          return true
        },
        move: (dx, dy) => {
          const a = this.air
          if (!a) return
          if (!a.moved) t.pick(a.from)
          a.moved = true
          a.x += dx
          a.y += dy
          this.c.redraw()
        },
        end: () => {
          const a = this.air
          this.air = null
          if (!a?.moved) return
          const sq = at(a.x, a.y)
          // Let go on a square it cannot reach: it goes back and stays in hand.
          if (sq && !sameSquare(sq, a.from) && !t.put(sq)) this.c.snd.beep(220, 0.04)
          this.c.redraw()
        },
      },
      steer: (dx, dy) => {
        const from = this.cursor ? this.turn(this.cursor) : { row: dy < 0 ? 8 : dy > 0 ? -1 : 6, col: dx < 0 ? 8 : dx > 0 ? -1 : 4 }
        const to = { row: from.row + dy, col: from.col + dx }
        if (to.row < 0 || to.col < 0 || to.row > 7 || to.col > 7) { this.cursor = null; return false }
        this.cursor = this.turn(to)
        return true
      },
      enter: () => {
        if (this.cursor) t.touch(this.cursor)
        else this.cursor = this.turn({ row: 6, col: 4 })
      },
    })
  }

  /** White is a solid piece with its lines cut out, black the lines alone. The shade under a piece is cleared. */
  private piece(p: Page, art: PieceArt | null, main: PixelCanvas, faint: PixelCanvas, ground: PixelCanvas, x: number, y: number, size: number, piece: { kind: keyof typeof LETTER; color: Color }): void {
    if (!art) {
      glyph(main, x + ((size - p.face.bold.cellW * 2) >> 1), y + ((size - p.ch * 2) >> 1), piece.color === 'white' ? LETTER[piece.kind] : LETTER[piece.kind].toLowerCase(), p.face.bold, 2)
      return
    }
    const bits = art[piece.kind]
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const v = bits[py * size + px]
        if (!v) continue
        main.erase(x + px, y + py, 1, 1)
        faint.erase(x + px, y + py, 1, 1)
        ground.erase(x + px, y + py, 1, 1)
        if ((v === 1) === (piece.color === 'white')) main.plot(x + px, y + py)
      }
    }
  }
}

function fill(c: PixelCanvas, x: number, y: number, w: number, h: number): void {
  for (let i = 0; i < h; i++) c.hspan(y + i, x, x + w)
}

function ring(c: PixelCanvas, x: number, y: number, size: number, t: number): void {
  fill(c, x, y, size, t)
  fill(c, x, y + size - t, size, t)
  fill(c, x, y, t, size)
  fill(c, x + size - t, y, t, size)
}
