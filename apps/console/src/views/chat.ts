// cIRC and C-Mail: a log that keeps to its end, with a line to type under it.
// The rows are laid out by the same code as circ(1), so a message reads the same
// in both.

import { hline, plain, type LogLine } from '@cyberspace/tui'
import { drawLog } from '@cyberspace/tui'
import type { ApiClient } from '@cyberspace/apps'
import { MAIL_ID, type Notice } from '@cyberspace/apps'
import {
  artLines, bodyOf, entryLines, followList, hasStyle, mentions, narrowLines, routeSlash, systemLines, when,
  type ChatMessage, type MsgBody,
} from '@cyberspace/apps/data'
import { BOLD, BRIGHT, DIM, MUTED, NORMAL, path, type Page } from '../page.js'
import { trace } from '../scope.js'
import { View, type Action, type Module, type TextSpec } from '../view.js'
import { MemberView } from './member.js'

export interface Room {
  id: string
  slug: string
  name: string
  onlineCount: number
  lastMessageAt?: number
}

export interface Conversation {
  conversationId: string
  otherUser: { userId: string; username: string; deleted?: boolean }
  lastMessage: string
  lastMessageAt: number
  unreadCount: number
}

interface Msg extends MsgBody {
  id: string
  username?: string
  senderUsername?: string
  timestamp?: number
  isAction?: boolean
  isSystem?: boolean
  deleted?: boolean
}

const MAX_MSGS = 200
const MAX_LINE = 2048
/** Rows of the area below which only the log and the line are shown, as with the soft keyboard up. */
const TALL = 28
/** Columns from which messages hang under a gutter rather than a header row. */
const GUTTER_COLS = 60
const SCOPE_ROWS = 6
const TUNER_ROWS = 5
/** Pixels between stations on the tuner. */
const STATION = 100
/** One read mark per this long, however many messages arrive. */
const READ_MS = 2000

/** The mailbox. Threads opened but never written in, and those with a deleted member, are left out, as in cmail(1). */
export async function listMail(api: ApiClient): Promise<Conversation[]> {
  const rows = await api.get<Conversation[]>('/v1/cmail')
  const gone = (u: Conversation['otherUser']): boolean => {
    const name = (u.username ?? '').trim()
    return u.deleted === true || !name || name === '[deleted]'
  }
  return rows
    .filter(c => (c.lastMessage ?? '') !== '' && !gone(c.otherUser))
    .map(c => ({ ...c, otherUser: { ...c.otherUser, username: plain(c.otherUser.username) }, lastMessage: plain(c.lastMessage) }))
    .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
}

/** A live log and the line under it. */
abstract class LogView extends View {
  override readonly stick = true
  override text: TextSpec = { value: '', caret: 0, multiline: false, max: MAX_LINE, label: 'Message' }

  protected msgs = new Map<string, Msg>()
  /** Lines from this side: a refused command, a server reply. */
  private notes: { at: number; text: string }[] = []
  private stop: (() => void) | null = null
  private primed = false
  private readAt = 0
  private lines: { cols: number; rows: LogLine[] } | null = null

  /** The route messages are sent to and read marks go under, or null before one is open. */
  protected abstract get route(): string | null
  protected abstract readonly surface: 'chat' | 'dm'

  protected follow(list: string): void {
    this.unfollow()
    this.msgs.clear()
    this.notes = []
    this.primed = false
    this.loading = true
    this.touch()
    this.stop = followList(
      this.c.api,
      token => `${this.c.rtdb}/${list}.json?orderBy=%22timestamp%22&limitToLast=100&auth=${encodeURIComponent(token)}`,
      (id, data, snapshot, rest) => {
        const before = new Set(this.msgs.keys())
        if (id === null) {
          if (snapshot) this.msgs.clear()
          for (const [k, raw] of Object.entries(data ?? {})) this.put(k, raw as Partial<Msg> | null)
        } else if (rest.length === 1) {
          // One field of a message was written; `data` is its value.
          this.put(id, { [rest[0]!]: data } as Partial<Msg>)
        } else this.put(id, data as Partial<Msg> | null)
        this.arrived(before)
      })
  }

  protected unfollow(): void {
    this.stop?.()
    this.stop = null
  }

  private put(id: string, raw: Partial<Msg> | null): void {
    if (raw === null) this.msgs.delete(id)
    else this.msgs.set(id, { ...this.msgs.get(id), ...raw, id })
  }

  private arrived(before: Set<string>): void {
    const all = this.ordered()
    for (const m of all.slice(0, Math.max(0, all.length - MAX_MSGS))) this.msgs.delete(m.id)
    if (this.primed) {
      const fresh = all.filter(m => !before.has(m.id) && this.author(m).toLowerCase() !== this.c.me.toLowerCase())
      if (fresh.some(m => mentions(m.content ?? '', this.c.me))) this.c.snd.blip(2500, 0.06)
      else if (fresh.length) this.c.snd.blip(900)
    }
    this.primed = true
    this.loading = false
    this.read()
    this.touch()
  }

  private author(m: Msg): string { return m.username ?? m.senderUsername ?? '' }

  protected ordered(): Msg[] {
    return [...this.msgs.values()].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
  }

  protected read(): void {
    if (!this.route || Date.now() - this.readAt < READ_MS) return
    this.readAt = Date.now()
    void this.c.api.post(`${this.route}/read`, {}).catch(() => {})
  }

  /** The log changed; its rows are laid out again on the next draw. */
  protected touch(): void {
    this.lines = null
    this.c.redraw()
  }

  protected note(text: string): void {
    this.notes.push(...text.split('\n').map(t => ({ at: Date.now(), text: t })))
    this.touch()
  }

  private layout(cols: number): LogLine[] {
    if (this.lines?.cols === cols) return this.lines.rows
    const w = cols - 2
    const gutter = cols >= GUTTER_COLS
    const namesMe = (said: string): boolean => mentions(said, this.c.me)
    const entries: { at: number; rows: LogLine[] }[] = this.ordered().map(m => {
      const said: ChatMessage = {
        id: m.id, username: this.author(m), timestamp: m.timestamp, content: bodyOf(m, { art: true }),
        action: m.isAction, status: m.isAction && hasStyle(m.style, 'localtime'),
        system: m.isSystem, deleted: m.deleted, art: artLines(m),
      }
      const opts = { namesMe, code: true }
      return { at: m.timestamp ?? 0, rows: gutter ? entryLines(said, w, opts) : [...narrowLines(said, w, opts), { text: '' }] }
    })
    for (const n of this.notes) entries.push({ at: n.at, rows: systemLines(plain(n.text), w, gutter ? undefined : 0) })
    const rows = entries.sort((a, b) => a.at - b.at).flatMap(e => e.rows)
    this.lines = { cols, rows }
    return rows
  }

  height(cols: number): number { return this.layout(cols).length }

  draw(p: Page): void {
    const rows = this.layout(p.cols)
    drawLog(p.grid, { x: 1, y: 0, w: p.cols - 2, h: p.rows }, rows, 0)
    if (!rows.length && !this.loading) p.text(1, p.rows - 1, 'No messages', MUTED)
  }

  protected drawLine(p: Page, y: number): void {
    const w = p.cols
    hline(p.grid, y, 0, w - 1, NORMAL, 'double')
    hline(p.grid, y + 2, 0, w - 1, NORMAL, 'double')
    const t = this.text
    const room = w - 14
    const from = Math.max(0, t.caret - room)
    p.text(1, y + 1, '>', BOLD)
    p.text(3, y + 1, t.value.slice(from, from + room))
    p.text(3 + t.caret - from, y + 1, t.value[t.caret] ?? ' ', NORMAL, 1)
    p.text(w - 9, y + 1, '  SEND  ', DIM, 1)
    p.hit('send', { x: w - 9, y, w: 9, h: 3 }, () => this.submit())
    p.fields.push({ x: 0, y, w: w - 9, h: 3, padX: 3, padY: 1, spec: this.text })
  }

  override submit(): void {
    const text = this.text.value.trim()
    const { route } = this
    if (!text || !route) { this.c.snd.beep(220, 0.04); return }
    const slash = routeSlash(text, this.surface)
    if (slash && 'unknown' in slash) { this.note(`${slash.unknown}: unknown command`); this.c.snd.beep(220, 0.04); return }
    if (slash && 'help' in slash) { this.note('/me /roll /8ball and the rest: help in circ'); return }
    this.text.value = ''
    this.text.caret = 0
    this.c.deps.onField?.()
    void this.send(route, text)
  }

  private async send(route: string, text: string): Promise<void> {
    this.status = 'SENDING'
    this.c.redraw()
    try {
      const r = await this.c.api.post<{ reply?: string; messageId?: string }>(route, { content: text })
      this.status = ''
      if (r?.reply) this.note(r.reply)
      // Shown from the reply; the stream's copy, with the server's time, replaces
      // it. A command is left to the stream, since the server sets its style.
      if (r?.messageId && !text.startsWith('/') && !this.msgs.has(r.messageId) && this.route === route) {
        this.put(r.messageId, { username: this.c.me, senderUsername: this.c.me, content: text, timestamp: Date.now() })
      }
    } catch (e) {
      this.status = 'SEND FAILED'
      this.note((e as Error).message)
      this.c.snd.beep(220, 0.14)
      // Handed back, unless something else has been typed since.
      if (!this.text.value) {
        this.text.value = text
        this.text.caret = text.length
        this.c.deps.onField?.()
      }
    }
    this.touch()
  }
}

/** The presence interval until the server names one. */
const HEARTBEAT_MS = 30_000

export class RoomView extends LogView {
  readonly title = 'cIRC'
  readonly module: Module = 'cIRC'
  override get mark(): string[] { return ['cIRC', this.want ?? this.room?.slug ?? ''] }
  protected readonly surface = 'chat'

  private rooms: Room[] = []
  private room: Room | null = null
  private beat: ReturnType<typeof setInterval> | null = null
  /** Pixels the tuner's band is off the tuned station, while it is dragged. */
  private slide = 0
  private tuning = 0

  constructor(c: View['c'], private want?: string) { super(c) }

  protected get route(): string | null { return this.room && `/v1/circ/${this.room.id}` }

  override shows(n: Notice): boolean { return !!this.room && n.targetId === this.room.id }

  override enter(): void { void this.start() }

  override leave(): void { this.part() }

  private async start(): Promise<void> {
    this.loading = true
    try {
      this.rooms = await this.c.api.get<Room[]>('/v1/circ')
    } catch (e) {
      this.loading = false
      this.status = (e as Error).message
      this.c.redraw()
      return
    }
    if (this.c.top !== this) return
    const slug = (this.want ?? this.room?.slug ?? '').replace(/^#/, '').toLowerCase()
    const latest = [...this.rooms].sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0))[0]
    const room = this.rooms.find(r => r.slug.toLowerCase() === slug || r.id === slug) ?? latest
    this.want = undefined
    if (room) await this.join(room)
    else { this.loading = false; this.status = 'NO ROOMS'; this.c.redraw() }
  }

  private async join(room: Room): Promise<void> {
    const mine = ++this.tuning
    this.part()
    this.room = room
    this.slide = 0
    this.loading = true
    this.touch()
    let every = HEARTBEAT_MS
    const ping = (): Promise<{ heartbeatMs?: number }> =>
      this.c.api.post(`/v1/circ/${room.id}/presence`, { lastActivity: Date.now() })
    try {
      every = (await ping())?.heartbeatMs ?? every
    } catch (e) {
      if (mine !== this.tuning) return
      this.loading = false
      this.status = (e as Error).message
      this.c.redraw()
      return
    }
    // The tuner moved on, or the view closed, while the request was out.
    if (mine !== this.tuning || this.c.top !== this) return
    this.status = ''
    this.follow(`chat_messages/${encodeURIComponent(room.id)}`)
    this.beat = setInterval(() => { void ping().catch(() => {}) }, every)
  }

  private part(): void {
    this.unfollow()
    if (this.beat) {
      clearInterval(this.beat)
      this.beat = null
      if (this.room) void this.c.api.delete(`/v1/circ/${this.room.id}/presence`).catch(() => {})
    }
  }

  private tune(by: number): void {
    const n = this.rooms.length
    if (!n || !this.room) return
    const at = this.rooms.findIndex(r => r.id === this.room!.id)
    const to = Math.max(0, Math.min(n - 1, at + by))
    this.slide = 0
    if (to === at) { this.c.snd.beep(220, 0.04); this.c.redraw(); return }
    this.c.snd.blip(420, 0.12, 0)
    void this.join(this.rooms[to]!)
  }

  override actions(): Action[] {
    const at = this.rooms.findIndex(r => r.id === this.room?.id)
    return [
      { text: 'ROOMS', icon: 'ROOMS', act: () => this.c.push(new RoomsView(this.c, this.rooms, r => { this.want = r.slug })) },
      { text: 'NEXT', icon: 'RIGHT', off: at < 0 || this.rooms.length < 2, act: () => (at === this.rooms.length - 1 ? this.tune(-at) : this.tune(1)) },
    ]
  }

  override headRows(_cols: number, rows: number): number { return rows >= TALL ? SCOPE_ROWS : 1 }

  override drawHead(p: Page): void {
    const name = this.room ? '#' + this.room.slug : ''
    const on = this.room ? `${this.room.onlineCount} ON` : ''
    if (p.rows === 1) {
      hline(p.grid, 0, 0, p.cols - 1, DIM)
      p.text(2, 0, ` ${name} `, BOLD)
      p.right(p.cols - 2, 0, ` ${on} `)
      return
    }
    const i = p.box({ x: 0, y: 0, w: p.cols, h: p.rows }, name, on)
    p.vector(i, trace(this.ordered().map(m => ({ at: m.timestamp ?? 0, size: 0.7 }))))
  }

  override footRows(_cols: number, rows: number): number { return 3 + (rows >= TALL ? TUNER_ROWS : 0) }

  override drawFoot(p: Page): void {
    this.drawLine(p, 0)
    if (p.rows > 3) this.drawTuner(p, 3)
  }

  /** The band slides under a fixed needle. A station is a room, STATION pixels from the next. */
  private drawTuner(p: Page, y: number): void {
    const r = { x: 0, y, w: p.cols, h: TUNER_ROWS }
    const at = Math.max(0, this.rooms.findIndex(room => room.id === this.room?.id))
    const i = p.box(r, 'TUNER', this.rooms.length ? `${at + 1}/${this.rooms.length}` : '')
    const mid = i.w * p.cw / 2
    const place = (n: number): number => mid + (n - at) * STATION + this.slide
    p.vector(i, m => {
      const first = Math.ceil((0 - place(0)) / 10), last = Math.floor((m.w - place(0)) / 10)
      for (let k = first; k <= last; k++) m.line(place(0) + k * 10, 0, place(0) + k * 10, k % 5 ? 8 : 16)
      for (let k = -1; k <= 1; k++) m.line(mid + k, 0, mid + k, 34)
      path(m, [mid - 6, 24, mid, 36, mid + 6, 24])
    }, DIM)
    this.rooms.forEach((room, n) => {
      const name = room.slug.slice(0, 9)
      const x = i.x + Math.round(place(n) / p.cw - name.length / 2)
      if (x < i.x || x + name.length > i.x + i.w) return
      const on = Math.abs(place(n) - mid) < STATION / 2
      p.text(x - 1, i.y + i.h - 1, ` ${name} `, on ? DIM : MUTED, on ? 1 : 0)
    })
    const settle = (): void => {
      const by = -Math.round(this.slide / STATION)
      if (by) this.tune(by)
      else { this.slide = 0; this.c.redraw() }
    }
    p.hit('tuner', r, x => {
      const by = Math.round((x - i.x * p.cw - mid) / STATION)
      if (by) this.tune(by)
    }, { pointer: true, drag: { move: dx => { this.slide += dx; this.c.redraw() }, end: settle } })
  }
}

/** Every room, for when the band is long. */
class RoomsView extends View {
  readonly title = 'ROOMS'
  readonly module: Module = 'cIRC'

  constructor(c: View['c'], private rooms: Room[], private pick: (r: Room) => void) { super(c) }

  height(): number { return this.rooms.length * 3 }

  draw(p: Page): void {
    this.rooms.forEach((r, i) => {
      const y = i * 3
      p.clip(1, y, p.cols - 10, '#' + r.slug, BOLD)
      if (r.name && r.name.toLowerCase() !== r.slug.toLowerCase()) p.clip(1, y + 1, p.cols - 2, plain(r.name), MUTED)
      p.right(p.cols - 1, y, `${r.onlineCount} ON`, r.onlineCount ? NORMAL : DIM)
      p.text(0, y + 2, '─'.repeat(p.cols), DIM)
      p.hit(r.id, { x: 0, y, w: p.cols, h: 2 }, () => { this.pick(r); this.c.back() })
    })
  }
}

export class MailView extends View {
  readonly title = 'C-MAIL'
  readonly module: Module = 'C-MAIL'
  override get mark(): string[] { return ['C-MAIL'] }

  private rows: Conversation[] = []
  private unwatch: (() => void) | null = null

  override enter(): void {
    void this.load()
    // The service follows the mailbox stream; a change in its count is a change here.
    this.unwatch = this.c.deps.inbox()?.watch(() => { void this.load() }) ?? null
  }

  override leave(): void {
    this.unwatch?.()
    this.unwatch = null
  }

  override shows(n: Notice): boolean { return n.id.startsWith(MAIL_ID) }

  private async load(): Promise<void> {
    this.loading = !this.rows.length
    try {
      this.rows = await listMail(this.c.api)
      this.status = ''
    } catch (e) {
      this.status = (e as Error).message
    }
    this.loading = false
    this.c.redraw()
  }

  override actions(): Action[] {
    return [
      { text: 'MEMBERS', icon: 'MEMBER', act: () => this.c.go('GLOBE') },
      { text: 'RELOAD', icon: 'RELOAD', act: () => { void this.load() } },
    ]
  }

  height(): number { return this.rows.length * 3 }

  draw(p: Page): void {
    this.rows.forEach((m, i) => {
      const y = i * 3, lit = m.unreadCount > 0
      if (lit) p.text(0, y, '■', NORMAL)
      p.clip(2, y, p.cols - 14, m.otherUser.username, lit ? BOLD | BRIGHT : BOLD)
      p.right(p.cols - 1, y, when(m.lastMessageAt), DIM)
      p.clip(2, y + 1, p.cols - 3, m.lastMessage.replace(/\s+/g, ' '), lit ? NORMAL : MUTED)
      p.text(0, y + 2, '─'.repeat(p.cols), DIM)
      p.hit(m.conversationId, { x: 0, y, w: p.cols, h: 2 }, () => this.c.push(new MailThreadView(this.c, m.otherUser.username)))
    })
    if (!this.rows.length && !this.loading) p.text(2, 0, this.status || 'No C-Mail', MUTED)
  }
}

export class MailThreadView extends LogView {
  readonly title = 'C-MAIL'
  readonly module: Module = 'C-MAIL'
  override get mark(): string[] { return ['mail', this.who] }
  protected readonly surface = 'dm'
  private id: string | null = null

  constructor(c: View['c'], private who: string) { super(c) }

  protected get route(): string | null { return this.id && `/v1/cmail/${this.id}` }

  override shows(n: Notice): boolean { return n.type === 'dm_message' && n.targetId === this.id }

  override enter(): void { void this.start() }

  override leave(): void { this.unfollow() }

  private async start(): Promise<void> {
    this.loading = true
    try {
      const r = await this.c.api.post<{ conversationId: string; otherUser: { username: string } }>(
        '/v1/cmail', { recipientUsername: this.who })
      this.id = r.conversationId
      this.who = plain(r.otherUser.username)
    } catch (e) {
      this.loading = false
      this.status = (e as { status?: number }).status === 404 ? 'NO SUCH MEMBER' : (e as Error).message
      this.c.redraw()
      return
    }
    if (this.c.top !== this) return
    this.follow(`dm_messages/${encodeURIComponent(this.id)}`)
  }

  override actions(): Action[] {
    return [
      { text: 'SEND', icon: 'SEND', off: !this.text.value.trim(), act: () => this.submit() },
      { text: 'MEMBER', icon: 'MEMBER', act: () => this.c.push(new MemberView(this.c, this.who)) },
    ]
  }

  override headRows(): number { return 1 }

  override drawHead(p: Page): void {
    hline(p.grid, 0, 0, p.cols - 1, DIM)
    p.text(2, 0, ` @${this.who} `, BOLD)
  }

  override footRows(): number { return 3 }

  override drawFoot(p: Page): void { this.drawLine(p, 0) }
}

