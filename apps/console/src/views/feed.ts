// The feed as stacked records, and one entry with its thread.

import type { ApiClient } from '@cyberspace/apps'
import {
  keep, keepReply, loadFilter, toEntry, toReply, when, OPEN_FILTER,
  type ApiPost, type ApiReply, type FeedEntry, type FeedFilter, type FeedReply,
} from '@cyberspace/apps/data'
import { BRIGHT, BOLD, DIM, MUTED, NORMAL, type Page } from '../page.js'
import { blockRows, type Line } from '../text.js'
import { View, type Action, type Module, type Position } from '../view.js'
import { MemberView } from './member.js'
import { WriteView } from './write.js'

const PAGE = 20
/** Pages pulled for one screenful when the filter leaves few entries. */
const ROUNDS = 5
/** Rows of a record in the list; the thread shows it whole. */
const BODY_MAX = 8
const POLL_MS = 60_000
const REPLIES_MAX = 200
const REPLY_PAGE = 50
const RAIL = 5
const PIC_ROWS = 14

/** A member's list or everybody's, a page at a time. */
export class Posts {
  entries: FeedEntry[] = []
  cursor: string | null | undefined = undefined
  private filter: FeedFilter | null = null

  constructor(private api: ApiClient, private author?: string) {}

  get done(): boolean { return this.cursor === null }

  private get path(): string {
    return this.author ? `/v1/users/${encodeURIComponent(this.author)}/posts` : '/v1/posts'
  }

  private async rules(): Promise<FeedFilter> {
    this.filter ??= this.api.authed ? (await loadFilter(this.api)).filter : OPEN_FILTER
    return this.filter
  }

  async more(): Promise<void> {
    const filter = await this.rules()
    let got = 0
    for (let i = 0; i < ROUNDS && got < PAGE && this.cursor !== null; i++) {
      const at: string = this.cursor ? `&cursor=${encodeURIComponent(this.cursor)}` : ''
      const page = await this.api.page<ApiPost>(`${this.path}?limit=${PAGE}${at}`)
      this.cursor = page.cursor
      const rows = page.rows.filter(p => keep(p, filter)).map(toEntry)
      got += rows.length
      this.entries.push(...rows)
    }
  }

  /** Entries newer than the ones held. */
  async fresh(): Promise<FeedEntry[]> {
    const filter = await this.rules()
    const page = await this.api.page<ApiPost>(`${this.path}?limit=${PAGE}`)
    const have = new Set(this.entries.map(e => e.id))
    return page.rows.filter(p => keep(p, filter) && !have.has(p.postId)).map(toEntry)
  }
}

/** One record: a frame titled with the author, its text, the counts in the bottom rule. */
export function record(entry: FeedEntry, cols: number): { rows: Line[]; cut: boolean } {
  const all: Line[] = [
    ...(entry.title ? [{ text: entry.title.slice(0, cols - 4) }, { text: '' }] : []),
    ...blockRows(entry.body, cols - 4),
  ]
  if (entry.image) all.push({ text: '[IMG]', quiet: true })
  return { rows: all.slice(0, BODY_MAX), cut: all.length > BODY_MAX }
}

export function drawRecord(p: Page, y: number, entry: FeedEntry, act: () => void, lit = false): number {
  const { rows, cut } = record(entry, p.cols)
  const r = { x: 0, y, w: p.cols, h: rows.length + 2 }
  p.box(r, `@${entry.username}`, when(entry.at), lit)
  rows.forEach((l, i) => p.text(2, y + 1 + i, l.text, entry.title && !i ? BOLD : l.quiet ? DIM : lit ? NORMAL : MUTED))
  const n = entry.replies
  p.foot(r, [cut ? '...' : '', n ? `${n} ${n === 1 ? 'reply' : 'replies'}` : ''].filter(Boolean).join('  '),
    entry.topics.map(t => '#' + t).join(' '))
  p.hit(entry.id, r, act)
  return r.h
}

export class FeedView extends View {
  readonly title = 'FEED'
  readonly module: Module = 'FEED'
  override get mark(): string[] { return ['FEED'] }

  private posts = new Posts(this.c.api)
  private queued: FeedEntry[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private open = true
  /** First row of each record in the body as last drawn. */
  private tops: number[] = []

  override enter(): void {
    this.open = true
    if (this.posts.cursor === undefined) void this.more()
    else void this.poll()
    this.timer = setInterval(() => { if (!document.hidden) void this.poll() }, POLL_MS)
  }

  override leave(): void {
    this.open = false
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private async more(): Promise<void> {
    if (this.loading || this.posts.done) return
    this.loading = true
    this.c.redraw()
    try {
      await this.posts.more()
      this.status = ''
    } catch (e) {
      this.status = (e as Error).message
      // The end marker stops nearEnd() from asking again on every draw.
      if (this.posts.entries.length) this.posts.cursor = null
    }
    this.loading = false
    this.c.redraw()
  }

  private async poll(): Promise<void> {
    if (this.loading) return
    const fresh = await this.posts.fresh().catch(() => [])
    const have = new Set(this.queued.map(e => e.id))
    this.queued = [...fresh.filter(e => !have.has(e.id)), ...this.queued]
    if (this.open) this.c.redraw()
  }

  override nearEnd(): void {
    if (this.posts.entries.length) void this.more()
  }

  override actions(): Action[] {
    const n = this.queued.length
    return [
      n ? { text: `${n} NEW`, act: () => this.take() } : { text: 'WRITE', icon: 'WRITE', act: () => this.c.push(new WriteView(this.c, { kind: 'post' })) },
      { text: 'TOP', icon: 'TOP', act: () => { this.scroll = 0; this.c.redraw() }, off: this.scroll === 0 },
    ]
  }

  private take(): void {
    this.posts.entries.unshift(...this.queued)
    this.queued = []
    this.scroll = 0
    this.c.redraw()
  }

  height(cols: number): number {
    let y = 0
    this.tops = this.posts.entries.map(e => {
      const at = y
      y += record(e, cols).rows.length + 3
      return at
    })
    return Math.max(0, y - 1)
  }

  /** The record at the top of the screen. */
  private get current(): number {
    let i = 0
    while (i + 1 < this.tops.length && this.tops[i + 1]! <= this.scroll + 1) i++
    return i
  }

  draw(p: Page): void {
    const { entries } = this.posts
    const lit = this.current
    entries.forEach((e, i) => {
      drawRecord(p, this.tops[i]!, e, () => this.c.push(new ThreadView(this.c, { entry: e })), i === lit)
    })
    if (entries.length) return
    if (this.status) {
      p.para(1, 1, p.cols - 2, this.status, MUTED)
      p.hit('retry', { x: 0, y: 0, w: p.cols, h: 4 }, () => { this.status = ''; void this.more() })
    } else if (!this.loading) p.text(1, 1, 'No entries', MUTED)
  }

  override sideCols(): number { return RAIL }

  /** The rail: a key to step either way, and a tape between them that drags. */
  override drawSide(p: Page, at: Position): void {
    const h = p.rows
    const step = (by: number): void => {
      const to = this.tops[Math.max(0, Math.min(this.tops.length - 1, this.current + by))] ?? 0
      if (!this.c.scrollBy(to - this.scroll)) this.c.snd.beep(220, 0.04)
    }
    p.key('up', { x: 0, y: 0, w: RAIL, h: 3 }, '', () => step(-1), { icon: 'UP' })
    p.key('down', { x: 0, y: h - 3, w: RAIL, h: 3 }, '', () => step(1), { icon: 'DOWN' })
    for (const k of p.hits) k.pointer = true
    if (h < 12) return
    const tape = { x: 0, y: 3, w: RAIL, h: h - 6 }
    p.box(tape)
    const inner = tape.h - 2
    p.vector({ x: 1, y: tape.y + 1, w: RAIL - 2, h: inner }, m => {
      for (let y = 5, i = 0; y < m.h; y += 10, i++) m.line(m.w - (i % 5 ? 8 : 18), y, m.w - 1, y)
    }, DIM)
    const travel = inner - 1
    const span = Math.max(1, at.total - at.view)
    const y = tape.y + 1 + Math.round(travel * Math.min(1, at.scroll / span))
    p.text(1, y, String(this.current + 1).padStart(RAIL - 2), DIM, 1)
    // The tape moves the body by the same share of its length.
    let owed = 0
    p.hit('tape', tape, () => {}, {
      pointer: true,
      drag: {
        move: (_dx, dy) => {
          owed += dy / p.ch * span / Math.max(1, travel)
          const rows = Math.trunc(owed)
          if (rows) { owed -= rows; this.c.scrollBy(rows) }
        },
      },
    })
  }
}

export class ThreadView extends View {
  readonly title = 'ENTRY'
  readonly module: Module = 'FEED'
  override get mark(): string[] { return ['thread', this.id] }

  private entry: FeedEntry | null
  private replies: FeedReply[] = []
  private open = true
  private asked = false
  private picture: (ArrayLike<number> | undefined)[][] | null = null
  private pictureFor = ''
  /** The reply to stop at, for a thread opened from the inbox, and whether the body went there. */
  private target: string | undefined
  private jumped = false

  constructor(c: View['c'], private from: { entry: FeedEntry } | { id: string; reply?: string }) {
    super(c)
    this.entry = 'entry' in from ? from.entry : null
    this.target = 'id' in from ? from.reply : undefined
  }

  private get id(): string {
    return 'entry' in this.from ? this.from.entry.id : this.from.id
  }

  override enter(): void {
    this.open = true
    void this.load()
  }

  override leave(): void { this.open = false }

  /** The entry when only its id is known, then its replies. Runs again after a reply was written. */
  private async load(): Promise<void> {
    const { api } = this.c
    this.loading = true
    this.c.redraw()
    try {
      if (!this.entry) this.entry = toEntry(await api.get<ApiPost>(`/v1/posts/${encodeURIComponent(this.id)}`))
      this.c.redraw()
      const { filter } = await loadFilter(api)
      const list: FeedReply[] = []
      let cursor: string | null = null
      do {
        const at: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
        const page: { rows: ApiReply[]; cursor: string | null } =
          await api.page<ApiReply>(`/v1/posts/${encodeURIComponent(this.id)}/replies?limit=${REPLY_PAGE}${at}`)
        list.push(...page.rows.filter(r => keepReply(r, filter)).map(toReply))
        cursor = page.cursor
      } while (cursor && list.length < REPLIES_MAX)
      this.replies = list
      this.status = ''
    } catch (e) {
      this.status = (e as { status?: number }).status === 404 ? 'NO SUCH ENTRY' : (e as Error).message
    }
    this.loading = false
    this.asked = true
    if (this.open) this.c.redraw()
  }

  override actions(): Action[] {
    const e = this.entry
    if (!e) return []
    return [
      { text: 'REPLY', icon: 'REPLY', off: e.noReply, act: () => (e.noReply ? this.c.snd.beep(220, 0.04) : this.write(e)) },
      { text: 'MEMBER', icon: 'MEMBER', act: () => this.c.push(new MemberView(this.c, e.username)) },
    ]
  }

  private write(e: FeedEntry, parent?: FeedReply): void {
    this.c.push(new WriteView(this.c, { kind: 'reply', postId: e.id, to: parent?.username ?? e.username, parentId: parent?.id }))
  }

  private rows(cols: number): Line[] {
    const e = this.entry!
    return [...(e.title ? [{ text: e.title.slice(0, cols - 4) }, { text: '' }] : []), ...blockRows(e.body, cols - 4)]
  }

  private replyRows(r: FeedReply, cols: number): Line[] {
    const rows = blockRows(r.body, cols - 6)
    if (r.image) rows.push({ text: '[IMG]', quiet: true })
    return rows
  }

  private get picRows(): number {
    return this.entry?.image && this.c.deps.pictures ? PIC_ROWS + 1 : 0
  }

  height(cols: number): number {
    if (!this.entry) return 3
    return this.rows(cols).length + 2 + this.picRows + 1
      + this.replies.reduce((n, r) => n + this.replyRows(r, cols).length + 3, 0)
      + (this.asked && !this.replies.length ? 1 : 0)
  }

  draw(p: Page): void {
    const e = this.entry
    if (!e) {
      if (!this.loading) p.text(1, 1, this.status, MUTED)
      return
    }
    const rows = this.rows(p.cols)
    const h = rows.length + 2 + this.picRows
    const r = { x: 0, y: 0, w: p.cols, h }
    p.box(r, `@${e.username}`, when(e.at), true)
    rows.forEach((l, i) => p.text(2, 1 + i, l.text, e.title && !i ? BOLD | BRIGHT : l.quiet ? MUTED : NORMAL))
    if (this.picRows) this.drawPicture(p, rows.length + 2)
    p.foot(r, e.bookmarks ? `${e.bookmarks} saved` : '', e.topics.map(t => '#' + t).join(' '))

    let y = h + 1
    for (const reply of this.replies) {
      const lines = this.replyRows(reply, p.cols)
      const box = { x: 2, y, w: p.cols - 2, h: lines.length + 2 }
      const lit = reply.id === this.target
      p.box(box, `@${reply.username}`, when(reply.at), lit)
      lines.forEach((l, i) => p.text(4, y + 1 + i, l.text, l.quiet ? DIM : NORMAL))
      if (reply.parentUsername) p.foot(box, `to @${reply.parentUsername}`)
      p.hit(reply.id, box, () => (e.noReply ? this.c.snd.beep(220, 0.04) : this.write(e, reply)))
      if (lit && this.asked && !this.jumped) {
        // Once: the operator can scroll away from it.
        const at = y
        this.jumped = true
        queueMicrotask(() => this.c.scrollBy(Math.max(0, at - 2) - this.scroll))
      }
      y += box.h + 1
    }
    if (this.asked && !this.replies.length) p.text(2, y, e.noReply ? 'Replies are off' : 'No replies', MUTED)
  }

  private drawPicture(p: Page, y: number): void {
    const src = this.entry!.image!
    const cols = p.cols - 4
    const key = `${src} ${cols}x${p.ch}`
    if (this.pictureFor !== key) {
      this.pictureFor = key
      this.picture = null
      this.c.deps.pictures!.load(src, cols, PIC_ROWS).then(rows => {
        if (this.pictureFor !== key) return
        this.picture = rows
        this.c.redraw()
      }, () => { this.picture = [] })
    }
    if (!this.picture) { p.text(2, y, 'LOADING', DIM); return }
    if (!this.picture.length) { p.text(2, y, '[IMG]', DIM); return }
    const x = (p.cols - (this.picture[0]?.length ?? 0)) >> 1
    this.picture.forEach((row, i) => row.forEach((bits, k) => { if (bits) p.g.putGlyph(x + k, y + i, bits, NORMAL) }))
  }
}
