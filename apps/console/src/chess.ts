// The chess table: the game, the machine player and the online room, without
// any drawing. It belongs to the console and not to the view, so a game is kept
// while another screen is open. chess(1) has its own; both use apps chess/.

import {
  applyMove, gamesOf, getMoves, getPiece, newChessState, remaining, replay, resultOf, sameSquare, san, switchClock,
  timeLabel, timeoutResult,
  type ChatLine, type ChessGameSnapshot, type ChessInvite, type ChessMultiplayerGame, type ChessMultiplayerTransport,
  type ChessRoomEvent, type ChessState, type Clock, type Color, type GameResult, type Kind, type LobbyGame, type LobbyView,
  type Move, type MultiplayerFriend, type Square,
} from '@cyberspace/apps/chess'
import type { ChatSound } from '@cyberspace/apps/data'

/** The machine player. */
export interface ChessPlayer {
  /** `level` 1 to 5. */
  chooseMove(state: ChessState, level: number): Promise<Move | null>
  dispose(): void
}

/** Pieces as `size` x `size` pixels, row-major: 0 outside, 1 the body, 2 the drawn lines. */
export type PieceArt = Record<Kind, Uint8Array>

export interface ChessDeps {
  player(): ChessPlayer
  online: ChessMultiplayerTransport
  pieces?(size: number): Promise<PieceArt>
}

export const LEVELS = ['EASY', 'MEDIUM', 'HARD', 'EXPERT', 'MASTER']
export const CHAT_MAX = 120
const CHAT_KEPT = 50
/** Pause before the machine answers, in ms. */
const MACHINE_DELAY = 350

/** A question or a message laid over the board. */
export interface Ask {
  title: string
  text: string
  options: { text: string; act(): void }[]
}

/** A game against the machine as stored for a reload. */
export interface ParkedGame {
  state: ChessState
  color: Color
  level: number
  timeMs: number
  /** Stopped, so its times are absolute. */
  clock: Clock | null
  history: string[]
  last: { from: Square; to: Square } | null
  /** Set when the game was lost on time. */
  lost: GameResult | null
}

const nameOf = (u: MultiplayerFriend): string => u.displayName ?? u.username ?? u.userId

export class ChessTable {
  screen: 'menu' | 'lobby' | 'game' = 'menu'
  /** The choices for the next game. */
  want: Color | 'random' = 'random'
  level = 3
  timeMs = 0

  state = newChessState()
  /** The side at the bottom of the board. */
  color: Color = 'white'
  online: ChessMultiplayerGame | null = null
  watching = false
  watchers = 0
  names: Record<Color, string> = { white: 'White', black: 'Black' }
  clock: Clock | null = null
  history: string[] = []
  last: { from: Square; to: Square } | null = null
  selected: Square | null = null
  moves: Move[] = []
  /** The other side is to move, or a move is on its way to the room. */
  waiting = false
  note = ''
  chat: ChatLine[] = []
  lobby: LobbyView = { users: [], chat: [], status: '' }
  asks: Ask[] = []

  /** A loss on time, or the room's result. Null while the position decides. */
  private override: GameResult | null = null
  private player: ChessPlayer | null = null
  private request = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The side whose clock ran when a machine game was paused. */
  private paused: Color | null = null
  private invite: ChessInvite | null = null
  private opponent = ''
  private stops: (() => void)[] = []
  private stopLobby: (() => void) | null = null

  /** `changed` asks for a redraw; `moved` reports the opponent's move in an online game. */
  constructor(readonly deps: ChessDeps, private snd: ChatSound, private changed: () => void, private moved: (name: string) => void) {
    deps.online.watchInviteResults(invite => this.answered(invite))
  }

  get result(): GameResult { return this.override ?? resultOf(this.state) }
  get games(): LobbyGame[] { return gamesOf(this.lobby.users) }
  get mine(): boolean { return !this.waiting && !this.watching && !this.result.over && this.state.turn === this.color }

  // --- on and off screen ----------------------------------------------------------

  enter(): void {
    this.stopLobby ??= this.deps.online.watchLobby?.(view => { this.lobby = view; this.changed() }) ?? null
    if (this.deps.online.signedIn?.()) this.deps.online.online?.()
    if (this.paused && this.clock) this.clock = switchClock(this.clock, this.paused)
    this.paused = null
    if (this.screen === 'game' && !this.online && !this.result.over && this.state.turn !== this.color) this.think()
  }

  /** A machine game stops: its clock and the search. An online game goes on. */
  leave(): void {
    this.stopLobby?.()
    this.stopLobby = null
    if (this.online || this.screen !== 'game') return
    this.paused = this.clock?.running ?? null
    if (this.clock) this.clock = switchClock(this.clock, null)
    this.stopPlayer()
  }

  /** The machine game, or null without one. An online game ends with the connection. */
  park(): ParkedGame | null {
    if (this.screen !== 'game' || this.online) return null
    const { state, color, level, timeMs, clock, history, last } = this
    return { state, color, level, timeMs, clock: clock && switchClock(clock, null), history, last, lost: this.override }
  }

  /** Lay a stored game out again, paused until the view is entered. */
  unpark(g: ParkedGame): void {
    this.seat(g.color)
    this.state = g.state
    this.level = g.level
    this.timeMs = g.timeMs
    this.clock = g.clock
    this.history = g.history
    this.last = g.last
    this.override = g.lost
    this.paused = g.clock && !this.result.over ? g.state.turn : null
    this.screen = 'game'
  }

  /** The session ended. */
  signedOut(): void {
    this.asks = []
    if (this.online || this.screen === 'lobby') this.toMenu()
  }

  // --- a game against the machine -------------------------------------------------

  start(): void {
    this.close(true)
    this.stopPlayer()
    this.seat(this.want === 'random' ? (Math.random() < 0.5 ? 'white' : 'black') : this.want)
    this.clear()
    this.clock = this.timeMs ? { white: this.timeMs, black: this.timeMs, running: 'white', at: performance.now() } : null
    this.screen = 'game'
    if (this.state.turn !== this.color) this.think()
    this.changed()
  }

  private seat(color: Color): void {
    this.color = color
    this.names = { white: 'Machine', black: 'Machine', [color]: 'You' } as Record<Color, string>
  }

  private clear(): void {
    this.state = newChessState()
    this.override = null
    this.clock = null
    this.history = []
    this.last = null
    this.chat = []
    this.asks = []
    this.note = ''
    this.waiting = false
    this.paused = null
    this.drop()
  }

  private think(): void {
    const request = ++this.request
    this.waiting = true
    this.note = 'Machine is thinking'
    this.changed()
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.answer(request) }, MACHINE_DELAY)
  }

  private async answer(request: number): Promise<void> {
    let move: Move | null = null
    try {
      this.player ??= this.deps.player()
      move = await this.player.chooseMove(this.state, this.level)
    } catch {
      if (request === this.request) { this.note = 'Machine unavailable'; this.changed() }
      return
    }
    if (request !== this.request) return
    this.waiting = false
    this.note = ''
    if (move) {
      this.last = { from: move.from, to: move.to }
      this.apply(move)
      this.snd.beep(440, 0.09)
    }
    this.changed()
  }

  private stopPlayer(): void {
    this.request++
    clearTimeout(this.timer)
    this.player?.dispose()
    this.player = null
  }

  private apply(move: Move): void {
    this.history.push(san(this.state, move))
    this.state = applyMove(this.state, move)
    if (this.clock) this.clock = switchClock(this.clock, this.result.over ? null : this.state.turn)
    if (this.result.over) this.snd.beep(330, 0.2)
  }

  /** Called every frame. The room flags its own games; the client only shows 0.0. */
  flag(): boolean {
    const side = this.clock?.running
    if (this.online || !side || remaining(this.clock!, side) > 0) return false
    this.clock = switchClock(this.clock!, null)
    this.override = timeoutResult(this.state, side)
    this.stopPlayer()
    this.waiting = false
    this.note = ''
    this.drop()
    this.snd.beep(330, 0.2)
    return true
  }

  // --- moving a piece -------------------------------------------------------------

  drop(): void {
    this.selected = null
    this.moves = []
  }

  /** Pick up the piece on a square. False when it cannot move now. */
  pick(at: Square): boolean {
    if (!this.mine || getPiece(this.state, at)?.color !== this.color) return false
    this.selected = at
    this.moves = getMoves(this.state, at)
    return true
  }

  /** A tap on a square: pick up, put down, or change the piece. */
  touch(at: Square): void {
    if (this.selected && sameSquare(this.selected, at)) this.drop()
    else if (!this.put(at) && !this.pick(at)) {
      if (this.mine || this.selected) this.snd.beep(220, 0.04)
      this.drop()
    }
    this.changed()
  }

  /** Put the piece in hand on a square. False when it cannot go there. */
  put(at: Square): boolean {
    const to = this.moves.filter(m => sameSquare(m.to, at))
    if (!to.length) return false
    this.drop()
    if (to.length === 1) this.play(to[0]!)
    else {
      this.asks.push({
        title: 'PROMOTE', text: '',
        options: to.map(m => ({ text: m.promotion!.toUpperCase(), act: () => { this.asks.pop(); this.play(m) } })),
      })
    }
    this.changed()
    return true
  }

  private play(move: Move): void {
    if (!this.mine) return
    this.snd.beep(880, 0.06)
    if (this.online) {
      this.waiting = true
      this.note = 'Sending move'
      this.online.submitMove(move).catch(() => {
        this.waiting = false
        this.note = 'Move rejected'
        this.changed()
      })
      return
    }
    this.last = null
    this.note = ''
    this.apply(move)
    if (!this.result.over) this.think()
  }

  // --- online ---------------------------------------------------------------------

  private say(title: string, text: string, options: Ask['options'] = [{ text: 'OK', act: () => { this.asks.pop(); this.changed() } }]): void {
    this.asks.push({ title, text, options })
    this.changed()
  }

  challenge(user: MultiplayerFriend): void {
    const name = nameOf(user)
    this.say('CHALLENGE', `${name}, ${timeLabel(this.timeMs)}`, [
      { text: 'SEND', act: () => { this.asks.pop(); void this.send(user) } },
      { text: 'BACK', act: () => { this.asks.pop(); this.changed() } },
    ])
  }

  private async send(user: MultiplayerFriend): Promise<void> {
    const { online } = this.deps
    try {
      const invite = await online.sendInvite(user.userId, 'random', this.timeMs)
      const game = await online.openGame(invite)
      this.invite = invite
      this.opponent = nameOf(user)
      this.sit(game)
      // Closed by the first active snapshot, a refusal, or CANCEL.
      this.say('CHALLENGE', `Waiting for ${this.opponent}`, [{ text: 'CANCEL', act: () => this.toLobby() }])
    } catch {
      this.say('CHALLENGE', 'Player offline')
    }
  }

  /** A challenge from another member. */
  invited(invite: ChessInvite): void {
    const from = invite.fromName || invite.fromUserId
    const answer = (accept: boolean) => (): void => {
      this.asks.pop()
      if (accept) { this.invite = invite; this.opponent = from }
      this.deps.online.answerInvite(invite.inviteId, accept)
        .then(game => { if (game) this.sit(game) }, () => this.say('CHALLENGE', 'Challenge expired'))
      this.changed()
    }
    this.say('CHALLENGE', `${from} wants to play. ${timeLabel(invite.timeMs ?? 0)}`, [
      { text: 'ACCEPT', act: answer(true) }, { text: 'DECLINE', act: answer(false) },
    ])
  }

  private answered(invite: ChessInvite): void {
    if (invite.status !== 'declined' || this.invite?.inviteId !== invite.inviteId || !this.online) return
    const name = this.opponent
    this.toLobby()
    this.say('CHALLENGE', `${name} declined`)
  }

  watch(game: LobbyGame): void {
    this.deps.online.watchGame?.(game.gameId).then(g => this.sit(g, true), () => this.say('WATCH', 'Game unavailable'))
  }

  private sit(game: ChessMultiplayerGame, watching = false): void {
    this.stopPlayer()
    this.close(true)
    this.clear()
    this.online = game
    this.watching = watching
    this.names = { white: 'White', black: 'Black' }
    this.screen = 'game'
    if (!watching) this.deps.online.setPlaying?.(game.snapshot.gameId)
    let revision = game.snapshot.revision
    this.stops = [
      game.watchRoomEvents(e => this.room(e)),
      game.watch(s => {
        if (this.online !== game) return
        const theirs = watching ? s.revision === revision + 1 : s.revision > revision && !!s.moves?.length && (s.state.turn === (s.playerColor ?? game.playerColor))
        // A rematch starts the room again at revision 0.
        if (s.revision < revision) this.asks = []
        revision = s.revision
        this.take(s, game)
        if (theirs) {
          this.snd.beep(440, 0.09)
          if (!watching) this.moved(this.opponent)
        }
        this.changed()
      }),
    ]
  }

  private take(s: ChessGameSnapshot, game: ChessMultiplayerGame): void {
    this.state = s.state
    this.color = this.watching ? 'white' : s.playerColor ?? game.playerColor
    this.watchers = s.watchers ?? 0
    this.names = { white: s.whiteName || this.names.white, black: s.blackName || this.names.black }
    this.clock = s.clock ? { ...s.clock, at: performance.now() } : null
    const over = this.override
    // The room's result covers a loss on time, which the position alone does not show.
    this.override = s.status === 'finished' && s.result ? { over: true, text: s.result } : null
    if (this.override && !over) this.snd.beep(330, 0.2)
    const played = replay(s.moves ?? [])
    this.history = played.san
    this.last = this.watching || s.state.turn === this.color ? played.moves.at(-1) ?? null : null
    if (!this.watching) this.opponent = this.names[this.color === 'white' ? 'black' : 'white']
    this.waiting = !this.watching && (s.status === 'waiting' || s.state.turn !== this.color)
    this.note = s.status === 'waiting' ? 'Waiting for players' : ''
    if (s.status !== 'waiting' && this.asks.at(-1)?.options[0]?.text === 'CANCEL') this.asks.pop()
    this.drop()
  }

  private room(e: ChessRoomEvent): void {
    if (e.type === 'chat' || e.type === 'notice') {
      const line = e.type === 'chat' ? e.line : { userId: '', userName: '', text: e.text, at: Date.now() }
      this.chat = [...this.chat, line].slice(-CHAT_KEPT)
      if (e.type === 'chat') this.snd.blip(1800, 0.02, 0)
      this.changed()
      return
    }
    const name = e.userName || e.userId
    if (e.type === 'rematch-request') {
      const answer = (accept: boolean) => (): void => {
        this.asks.pop()
        this.online?.answerRematch(e.requestId, accept)
        if (!accept) this.toLobby()
        this.changed()
      }
      this.say('REMATCH', `${name} wants a rematch`, [{ text: 'ACCEPT', act: answer(true) }, { text: 'DECLINE', act: answer(false) }])
      return
    }
    if (e.type === 'rematch-result' && e.accepted) { this.asks = []; this.changed(); return }
    this.toLobby(false)
    this.say('CHESS', e.type === 'left' ? `${name} left` : `${name} declined the rematch`)
  }

  rematch(): void {
    this.online?.requestRematch()
    this.say('REMATCH', `Waiting for ${this.opponent}`, [{ text: 'CANCEL', act: () => this.toLobby() }])
  }

  private close(leave: boolean): void {
    if (!this.online) return
    if (!this.watching) this.deps.online.setPlaying?.(null)
    for (const stop of this.stops.splice(0)) stop()
    if (leave && !this.watching) this.online.leave()
    else this.online.close()
    this.online = null
    this.watching = false
    this.invite = null
  }

  toLobby(leave = true): void {
    this.close(leave)
    this.clear()
    this.screen = 'lobby'
    this.changed()
  }

  toMenu(): void {
    this.close(true)
    this.stopPlayer()
    this.clear()
    this.screen = 'menu'
    this.changed()
  }
}
