// The index: the home screen. Each tile shows what its module holds now.

import { plain, wrap } from '@cyberspace/tui'
import { MAIL_ID, noticeText, openLine, type Notice } from '@cyberspace/apps'
import { loadFilter, keep, toEntry, when, type ApiPost, type FeedEntry } from '@cyberspace/apps/data'
import { BOLD, DIM, MUTED, NORMAL, type Page } from '../page.js'
import { Atlas } from '../map.js'
import { icon } from '../icons.js'
import { trace } from '../scope.js'
import { blockRows } from '../text.js'
import { View, type Action, type Module } from '../view.js'
import { listMail, type Conversation, type Room } from './chat.js'
import { ThreadView } from './feed.js'

const REFRESH_MS = 60_000
/** The narrow layout's rows of tiles. No DOOM: it needs held keys, which a phone's key bar does not give. */
const TILES = [['MEMBERS', 'CHESS', 'EDIT', 'CONFIG']]
/** Logged out there are no cIRC and C-Mail panels, so both are tiles; they open the login first. */
const GUEST_TILES = [['cIRC', 'C-MAIL', 'MEMBERS'], ['CHESS', 'EDIT', 'CONFIG']]
/** Beside the login panel in the wide layout. */
const WIDE_TILES = ['MEMBERS', 'CHESS', 'DOOM', 'EDIT']
const TILE_H = 6
const PANEL_H = 5
const PAIR_H = 7

export class BoardView extends View {
  readonly title = 'CYBERSPACE'
  readonly module: Module = 'INDEX'
  override readonly full = true

  private notices: Notice[] = []
  private rooms: Room[] = []
  private mail: Conversation[] = []
  private posts: FeedEntry[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private unwatch: (() => void) | null = null
  private run = 0

  override get mark(): string[] { return ['INDEX'] }

  override enter(): void {
    void this.c.loadPins()
    void this.load()
    this.timer = setInterval(() => { if (!document.hidden) void this.load() }, REFRESH_MS)
    this.unwatch = this.c.deps.inbox()?.watch(() => this.c.redraw()) ?? null
  }

  override leave(): void {
    this.run++
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.unwatch?.()
    this.unwatch = null
  }

  private async load(): Promise<void> {
    const { api } = this.c
    if (!api.authed) return
    const mine = ++this.run
    this.loading = !this.posts.length
    // Each tile fills on its own; one that fails keeps what it had.
    const put = <T>(p: Promise<T>, set: (v: T) => void): Promise<void> => p.then(v => {
      if (mine !== this.run) return
      set(v)
      this.c.redraw()
    }, () => { if (mine === this.run && !this.posts.length) this.status = 'NO CARRIER' })
    await Promise.all([
      put(api.page<Notice>('/v1/notifications?limit=4'), v => { this.notices = v.rows }),
      put(api.get<Room[]>('/v1/circ'), v => { this.rooms = [...v].sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0)) }),
      put(listMail(api), v => { this.mail = v }),
      put(Promise.all([api.page<ApiPost>('/v1/posts?limit=8'), loadFilter(api)]), ([page, { filter }]) => {
        this.posts = page.rows.filter(p => keep(p, filter)).map(toEntry)
        this.status = ''
      }),
    ])
    if (mine !== this.run) return
    this.loading = false
    this.c.redraw()
  }

  override actions(): Action[] {
    const { c } = this
    // The wide layout has both as keys of the module row.
    if (c.wide) return []
    if (!c.api.authed) return [{ text: 'LOGIN', act: () => c.login() }]
    return [{ text: 'WRITE', icon: 'WRITE', act: () => c.go('WRITE') }, { text: 'PROFILE', icon: 'MEMBER', act: () => c.profile() }]
  }

  private mapRows(p: { cw: number; ch: number }, cols: number): number {
    return Math.round(Atlas.height((cols - 2) * p.cw) / p.ch) + 2
  }

  /** The cell is 10 x 20 on a narrow grid and 8 x 16 on a wide one, plus the join column. */
  private get cell(): { cw: number; ch: number } {
    return this.c.wide ? { cw: 9, ch: 16 } : { cw: 11, ch: 20 }
  }

  private get tiles(): string[][] { return this.c.api.authed ? TILES : GUEST_TILES }

  height(cols: number, view: number): number {
    if (this.c.wide) return Math.max(view, 24)
    return this.mapRows(this.cell, cols) + (this.c.api.authed ? PANEL_H * 2 + PAIR_H : PANEL_H) + TILE_H * this.tiles.length
  }

  draw(p: Page, view: number): void {
    if (this.c.wide) this.drawWide(p, view)
    else this.drawNarrow(p)
  }

  private drawNarrow(p: Page): void {
    const w = p.cols, half = w >> 1
    let y = 0
    const map = this.mapRows(this.cell, w)
    this.drawMap(p, { x: 0, y, w, h: map }, false)
    y += map
    if (this.c.api.authed) {
      this.drawInbox(p, { x: 0, y, w, h: PANEL_H })
      y += PANEL_H
      this.drawRooms(p, { x: 0, y, w: half, h: PAIR_H })
      this.drawMail(p, { x: half, y, w: half, h: PAIR_H })
      y += PAIR_H
      this.drawPost(p, { x: 0, y, w, h: PANEL_H }, 0)
      y += PANEL_H
    } else {
      this.drawGuest(p, { x: 0, y, w, h: PANEL_H })
      y += PANEL_H
    }
    this.tiles.forEach((row, k) => {
      const tw = w / row.length
      row.forEach((name, i) => this.drawTile(p, { x: i * tw, y: y + k * TILE_H, w: tw, h: TILE_H }, name))
    })
  }

  private drawWide(p: Page, view: number): void {
    const w = p.cols
    const h = Math.max(view, 24)
    const low = Math.max(9, Math.min(12, h - this.mapRows(this.cell, w)))
    this.drawMap(p, { x: 0, y: 0, w, h: h - low }, true)
    const y = h - low
    if (!this.c.api.authed) {
      this.drawGuest(p, { x: 0, y, w: w / 2, h: low })
      const tw = Math.floor(w / 2 / 4)
      WIDE_TILES.forEach((name, i) => this.drawTile(p, { x: w / 2 + i * tw, y, w: tw, h: low }, name))
      return
    }
    const q = w / 4
    this.drawInbox(p, { x: 0, y, w: q, h: low })
    this.drawRooms(p, { x: q, y, w: q, h: low })
    this.drawPost(p, { x: q * 2, y, w: q, h: low }, 0)
    this.drawPost(p, { x: q * 3, y, w: q, h: low }, 1)
  }

  private drawMap(p: Page, r: { x: number; y: number; w: number; h: number }, names: boolean): void {
    const { atlas, pins } = this.c
    p.box(r, 'MEMBERS', pins.length ? `${pins.length} LOCATED` : '')
    if (atlas) {
      p.vector({ x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 },
        (m, f, g) => atlas.flat(m, f, g, pins, names ? p.face.bold : undefined))
    }
    p.hit('map', r, () => this.c.go('GLOBE'))
  }

  private drawGuest(p: Page, r: { x: number; y: number; w: number; h: number }): void {
    // A saved session is resumed at boot; until it answers the member is neither in nor out.
    if (this.c.api.hasSavedSession) {
      const i = p.box(r, 'CARRIER')
      p.text(i.x + 1, i.y, 'CONNECTING', MUTED)
      return
    }
    const i = p.box(r, 'LOGIN', '', true)
    p.para(i.x + 1, i.y, i.w - 2, 'Not logged in. Inbox, feed, cIRC, C-Mail and Members need an account.', NORMAL, i.h)
    p.hit('login', r, () => this.c.login())
  }

  private drawInbox(p: Page, r: { x: number; y: number; w: number; h: number }): void {
    const n = this.c.deps.inbox()?.count ?? 0
    const i = p.box(r, 'INBOX', n ? `${n > 100 ? '100+' : n} NEW` : '', n > 0)
    this.notices.slice(0, i.h).forEach((row, k) => {
      const time = when(Date.parse(row.createdAt)).slice(-5)
      p.clip(i.x + 1, i.y + k, i.w - 8, plain(noticeText(row)), row.read ? MUTED : BOLD)
      p.right(i.x + i.w - 1, i.y + k, time, DIM)
    })
    if (!this.notices.length && !this.loading) p.text(i.x + 1, i.y, 'No notifications', MUTED)
    p.hit('inbox', r, () => this.c.go('INBOX'))
  }

  private drawRooms(p: Page, r: { x: number; y: number; w: number; h: number }): void {
    const on = this.rooms.reduce((n, room) => n + room.onlineCount, 0)
    const i = p.box(r, 'cIRC', on ? `${on} ON` : '')
    const rows = Math.min(i.h - 1, 4)
    // One pulse per room, at its last message.
    p.vector({ x: i.x, y: i.y, w: i.w, h: rows },
      trace(this.rooms.map(room => ({ at: room.lastMessageAt ?? 0, size: 0.4 + Math.min(0.6, room.onlineCount / 10) }))))
    this.rooms.slice(0, i.h - rows).forEach((room, k) => {
      p.clip(i.x + 1, i.y + rows + k, i.w - 6, '#' + room.slug, k ? MUTED : BOLD)
      p.right(i.x + i.w - 1, i.y + rows + k, String(room.onlineCount), DIM)
    })
    p.hit('circ', r, () => this.c.go('cIRC'))
  }

  private drawMail(p: Page, r: { x: number; y: number; w: number; h: number }): void {
    const n = this.mail.filter(m => m.unreadCount > 0).length
    const i = p.box(r, 'C-MAIL', n ? (r.w < 20 ? String(n) : `${n} NEW`) : '', n > 0)
    this.mail.slice(0, i.h).forEach((m, k) => {
      const lit = m.unreadCount > 0
      if (lit) p.text(i.x + 1, i.y + k, '■', NORMAL)
      p.clip(i.x + 3, i.y + k, i.w - 8, m.otherUser.username, lit ? BOLD : MUTED)
      p.right(i.x + i.w - 1, i.y + k, age(m.lastMessageAt), DIM)
    })
    if (!this.mail.length && !this.loading) p.text(i.x + 1, i.y, 'No C-Mail', MUTED)
    p.hit('mail', r, () => this.c.go('C-MAIL'))
  }

  private drawPost(p: Page, r: { x: number; y: number; w: number; h: number }, at: number): void {
    const post = this.posts[at]
    const i = p.box(r, at ? '' : 'FEED', post ? when(post.at).slice(-5) : '')
    if (post) {
      p.text(i.x + 1, i.y, `@${post.username}`, BOLD)
      const said = [post.title, ...blockRows(post.body, 400).map(l => l.text)].filter(Boolean).join(' ')
      wrap(said || '[IMG]', i.w - 2).slice(0, i.h - 1).forEach((l, k) => p.text(i.x + 1, i.y + 1 + k, l, MUTED))
    }
    // The narrow tile opens the feed; a wide one is one entry among several.
    p.hit(`post${at}`, r, () => (this.c.wide && post ? this.c.push(new ThreadView(this.c, { entry: post })) : this.c.go('FEED')))
  }

  private drawTile(p: Page, r: { x: number; y: number; w: number; h: number }, name: string): void {
    p.box(r)
    const text = name.length < r.w - 3 ? ` ${name} ` : name
    p.text(r.x + ((r.w - text.length) >> 1), r.y + r.h - 1, text, BOLD)
    p.vector({ x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2 }, m => icon(m, name))
    p.hit('tile' + name, r, () => this.open(name))
  }

  private open(name: string): void {
    const { deps } = this.c
    if (name === 'CHESS') this.c.chess()
    else if (name === 'MEMBERS') this.c.members()
    else if (name === 'EDIT') this.c.files()
    else if (name === 'cIRC' || name === 'C-MAIL' || name === 'CONFIG') this.c.go(name)
    else deps.terminal(name.toLowerCase())
  }
}

/** How long ago in three cells: `5m`, `3h`, then the weekday, then `23d`. */
function age(at: number): string {
  const m = Math.max(0, Math.floor((Date.now() - at) / 60_000))
  if (m < 60) return `${m}m`
  if (m < 24 * 60) return `${Math.floor(m / 60)}h`
  if (m < 7 * 24 * 60) return new Date(at).toDateString().slice(0, 3)
  return `${Math.min(99, Math.floor(m / 1440))}d`
}

/** Open a notice and mark it read. A C-Mail notice has no row on the server; its thread clears its own count. */
export async function openNotice(v: View, c: BoardView['c'], n: Notice): Promise<void> {
  if (!n.read && !n.id.startsWith(MAIL_ID)) {
    n.read = true
    c.deps.inbox()?.seen()
    void c.api.patch(`/v1/notifications/${encodeURIComponent(n.id)}`, {}).catch(() => {})
  }
  const line = await openLine(c.api, n)
  if (c.top !== v) return
  if (line) c.open(line)
  else c.snd.beep(220, 0.04)
}
