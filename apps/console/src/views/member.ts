// The globe with the member under the selected pin, and a member's own page.

import { plain, wrap } from '@cyberspace/tui'
import { fetchProfile, latLonToVector3, lookAt, type FeedProfile } from '@cyberspace/apps/data'
import type { View as Eye } from '@cyberspace/tui'
import { BOLD, BRIGHT, DIM, MUTED, NORMAL, path, type Page } from '../page.js'
import { scaleFor } from '../map.js'
import type { Tie } from '../ties.js'
import { View, type Action, type Module } from '../view.js'
import { MailThreadView } from './chat.js'
import { Posts, ThreadView, drawRecord, record } from './feed.js'

const FOCAL = 6
/** ms between frames while the globe moves. */
const TICK_MS = 50
/** Radians per tick of the idle spin. The site's 0.0005 per frame at 60 Hz, as in globe(1). */
const SPIN = 0.0005 * 60 * TICK_MS / 1000
/** Share of the way to the pin covered per tick, and the remainder in radians covered at once. */
const EASE = 0.25
const DONE = 0.004
/** Pixels around a tap within which a pin is taken. */
const REACH = 24
const KEY_H = 3
const TIES = { follow: ['FOLLOW', 'UNFOLLOW'], mute: ['MUTE', 'UNMUTE'], block: ['BLOCK', 'UNBLOCK'] } as const
const FACE = { w: 14, h: 12 }
/** Columns from which the globe and the card stand side by side. */
const BESIDE = 60

/** The placeholder for a member without a picture: a wireframe head. */
function head(p: Page, x: number, y: number): void {
  p.vector({ x, y, w: FACE.w, h: FACE.h }, m => {
    const k = Math.min(m.h / 124, m.w / 104)
    const ox = (m.w - 104 * k) / 2
    for (const pts of [
      [52, 14, 74, 30, 76, 58, 64, 82, 52, 90, 40, 82, 28, 58, 30, 30, 52, 14],
      [30, 30, 52, 42, 74, 30], [52, 42, 52, 66, 28, 58], [52, 66, 76, 58], [40, 82, 52, 74, 64, 82],
      [52, 14, 52, 42], [34, 52, 46, 52], [58, 52, 70, 52], [40, 82, 36, 98, 6, 123], [64, 82, 68, 98, 98, 123], [36, 98, 52, 108, 68, 98],
    ]) path(m, pts, ox, 0, k)
  })
}

/** Profiles and portraits by name, for as long as the page is open. */
class People {
  private known = new Map<string, FeedProfile | null>()
  private faces = new Map<string, (ArrayLike<number> | undefined)[][]>()
  private asked = new Set<string>()

  get(v: View['c'], who: string): FeedProfile | null | undefined {
    const key = who.toLowerCase()
    if (!this.asked.has(key)) {
      this.asked.add(key)
      void fetchProfile(v.api, who).then(p => { this.known.set(key, p); v.redraw() })
    }
    return this.known.get(key)
  }

  face(v: View['c'], p: FeedProfile, ch: number): (ArrayLike<number> | undefined)[][] | undefined {
    if (!p.picture || !v.deps.pictures) return undefined
    const key = `${p.picture} ${ch}`
    if (!this.asked.has(key)) {
      this.asked.add(key)
      v.deps.pictures.load(p.picture, FACE.w, FACE.h).then(rows => { this.faces.set(key, rows); v.redraw() }, () => {})
    }
    return this.faces.get(key)
  }
}

const people = new People()

/** Portrait left, facts right, within a frame. Returns the rows it needs. */
function card(v: View['c'], p: Page | null, r: { x: number; y: number; w: number; h: number }, who: string, place?: string): number {
  const at = people.get(v, who)
  const tx = r.x + FACE.w + 2, tw = r.w - FACE.w - 2
  if (p) {
    const face = at && people.face(v, at, p.ch)
    if (face?.length) face.forEach((row, i) => row.forEach((b, k) => { if (b) p.g.putGlyph(r.x + k, r.y + i, b, NORMAL) }))
    else head(p, r.x, r.y)
  }
  let y = r.y
  const put = (s: string, attr: number, max = Infinity): void => {
    for (const l of wrap(plain(s), Math.max(6, tw)).slice(0, max)) {
      if (p && y < r.y + r.h) p.text(tx, y, l, attr)
      y++
    }
  }
  put(at?.displayName ?? who, BOLD | BRIGHT, 2)
  if (at === null) put('No such member', MUTED)
  if (at?.badges.length) put(at.badges.join(' '), DIM)
  const where = at?.location ?? place
  if (where) { y++; put('LOCATION', DIM); put(where, NORMAL, 2) }
  if (at?.bio) { y++; put('BIO', DIM); put(at.bio, NORMAL) }
  if (at?.website) { y++; put('WEBSITE', DIM); put(at.website.text, NORMAL, 2) }
  if (at?.joined) { y++; put('JOINED', DIM); put(new Date(at.joined).toISOString().slice(0, 10), NORMAL) }
  return Math.max(FACE.h, y - r.y)
}

/** C-Mail, or login first. */
function mail(c: View['c'], who: string): void {
  if (c.api.authed) c.push(new MailThreadView(c, who))
  else c.login(() => mail(c, who))
}

export class GlobeView extends View {
  readonly title = 'GLOBE'
  readonly module: Module = 'GLOBE'
  override get mark(): string[] { return ['GLOBE', this.c.pins[this.sel]?.username ?? this.want ?? ''] }

  private yaw = 0
  private pitch = 0
  private sel = -1
  private goal: { yaw: number; pitch: number } | null = null
  private held = false
  /** The idle spin stops at the first touch. */
  private spinning = !matchMedia('(prefers-reduced-motion: reduce)').matches
  private last = 0
  private seen: { i: number; x: number; y: number }[] = []

  /** `want`: the member whose pin is selected once the pins are in. */
  constructor(c: View['c'], private want?: string) {
    super(c)
    // Central Europe, where globe(1) opens.
    Object.assign(this, lookAt(latLonToVector3(50, 15)))
  }

  override enter(): void {
    void this.c.loadPins().then(() => {
      const i = this.want ? this.c.pins.findIndex(p => p.username === this.want) : -1
      this.want = undefined
      if (i >= 0 && this.sel < 0) this.select(i)
    })
  }

  override animate(now: number): boolean {
    if (now - this.last < TICK_MS) return false
    this.last = now
    if (this.goal) {
      const dy = wrapAngle(this.goal.yaw - this.yaw), dp = this.goal.pitch - this.pitch
      const near = Math.abs(dy) + Math.abs(dp) < DONE || !this.motion
      this.yaw += near ? dy : dy * EASE
      this.pitch += near ? dp : dp * EASE
      if (near) this.goal = null
      return true
    }
    if (!this.spinning || this.held) return false
    this.yaw += SPIN
    return true
  }

  private get motion(): boolean { return !matchMedia('(prefers-reduced-motion: reduce)').matches }

  private select(i: number): void {
    const { pins } = this.c
    if (!pins.length) return
    this.sel = (i + pins.length) % pins.length
    const pin = pins[this.sel]!
    this.spinning = false
    this.status = ''
    this.goal = lookAt(latLonToVector3(pin.lat, pin.lon))
    // Tilted so the pin sits above the middle; a pole is not turned past.
    this.goal.pitch *= 0.8
    this.c.redraw()
  }

  override actions(): Action[] {
    const pin = this.c.pins[this.sel]
    const none = !this.c.pins.length
    if (!pin) {
      return [
        { text: 'RANDOM', icon: 'RANDOM', off: none, act: () => this.select(Math.floor(Math.random() * this.c.pins.length)) },
        { text: 'MEMBERS', icon: 'MEMBER', act: () => this.c.members() },
      ]
    }
    return [
      { text: 'C-MAIL', icon: 'MAIL', act: () => mail(this.c, pin.username) },
      { text: 'MEMBER', icon: 'MEMBER', act: () => this.c.push(new MemberView(this.c, pin.username)) },
    ]
  }

  height(_cols: number, view: number): number { return view }

  draw(p: Page, view: number): void {
    const beside = p.cols >= BESIDE
    const pin = this.c.pins[this.sel]
    // Square in pixels, with room under it for the card when they are stacked.
    const w = beside ? Math.floor(p.cols * 0.6) : p.cols
    const square = Math.round((w - 2) * p.cw / p.ch) + 2
    const h = beside ? view : pin ? Math.max(8, Math.min(square, view - 3 - 8)) : view - 3
    const r = { x: 0, y: 0, w, h }
    p.box(r, '', this.c.pins.length ? `${this.sel < 0 ? '' : this.sel + 1 + '/'}${this.c.pins.length}` : '')
    const { atlas, pins } = this.c
    const area = { x: 1, y: 1, w: w - 2, h: h - 2 }
    if (atlas) {
      p.vector(area, (m, f, g) => {
        const eye: Eye = { yaw: this.yaw, pitch: this.pitch, focal: FOCAL, ox: m.w / 2, oy: m.h / 2, scale: scaleFor(Math.min(m.w, m.h) / 2 - 3) }
        this.seen = atlas.globe(m, f, g, eye, pins, this.sel, p.face.bold)
      })
    }
    p.hit('globe', r, (x, y) => {
      const near = this.seen
        .map(s => ({ i: s.i, d: Math.hypot(s.x - (x - p.cw), s.y - (y - p.ch)) }))
        .sort((a, b) => a.d - b.d)[0]
      this.spinning = false
      if (near && near.d < REACH) this.select(near.i)
    }, {
      pointer: true,
      drag: {
        move: (dx, dy) => {
          this.held = true
          this.spinning = false
          this.goal = null
          const k = 2 / Math.min(area.w * p.cw, area.h * p.ch)
          this.yaw += dx * k
          this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - dy * k))
          this.c.redraw()
        },
        end: () => { this.held = false },
      },
    })

    const side = beside ? { x: w, y: 0, w: p.cols - w, h: view } : { x: 0, y: h, w: p.cols, h: view - h }
    if (pin && side.h > 5) {
      const box = { ...side, h: side.h - 3 }
      const i = p.box(box, `@${pin.username}`, '', true)
      card(this.c, p, { x: i.x + 1, y: i.y, w: i.w - 2, h: i.h }, pin.username, pin.name)
      p.hit('card', box, () => this.c.push(new MemberView(this.c, pin.username)))
    }
    if (pins.length) {
      const y = side.y + side.h - 3, kw = side.w >> 1
      p.key('prev', { x: side.x, y, w: kw, h: 3 }, '', () => this.select(this.sel < 0 ? -1 : this.sel - 1), { icon: 'LEFT' })
      p.key('next', { x: side.x + kw, y, w: kw, h: 3 }, '', () => this.select(this.sel + 1), { icon: 'RIGHT' })
    }
  }
}

/** To the range -pi to pi, so a turn takes the short way round. */
const wrapAngle = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a))

export class MemberView extends View {
  readonly title = 'MEMBER'
  readonly module: Module = 'GLOBE'
  override get mark(): string[] { return ['member', this.who] }
  private posts: Posts
  /** LOGOUT takes two presses; the first turns it into CONFIRM. */
  private sure = false
  /** BLOCK takes two as well: it ends the follows both ways, and unblocking does not bring them back. */
  private blocking = false
  private busy = false

  constructor(c: View['c'], private who: string) {
    super(c)
    this.posts = new Posts(c.api, who)
  }

  override enter(): void {
    if (this.posts.cursor === undefined) void this.more()
    this.c.ties.load()
  }

  override leave(): void { this.sure = this.blocking = false }

  /** Keys for another member. None on the own card, or logged out. */
  private get tied(): boolean { return this.c.api.authed && this.who.toLowerCase() !== this.c.me.toLowerCase() }

  private async tie(kind: Tie | 'poke'): Promise<void> {
    const { ties, snd } = this.c
    const id = people.get(this.c, this.who)?.userId
    if (this.busy || !id || (kind !== 'poke' && ties.has(kind, this.who, id) === undefined)) { snd.beep(220, 0.04); return }
    if (kind === 'block' && !this.blocking && !ties.has('block', this.who, id)) {
      this.blocking = true
      this.c.redraw()
      return
    }
    this.blocking = false
    this.busy = true
    try {
      if (kind === 'poke') this.status = await ties.poke(this.who) ? 'POKED' : 'ALREADY POKED'
      else {
        const on = await ties.toggle(kind, this.who, id)
        this.status = { follow: ['UNFOLLOWED', 'FOLLOWING'], mute: ['UNMUTED', 'MUTED'], block: ['UNBLOCKED', 'BLOCKED'] }[kind][Number(on)]!
      }
      snd.blip(660, 0.06, 0)
    } catch (e) {
      this.status = (e as Error).message
      snd.beep(220, 0.12)
    }
    this.busy = false
    this.c.redraw()
  }

  private keyRows(cols: number): number { return this.tied ? KEY_H * (cols >= BESIDE ? 1 : 2) : 0 }

  private drawTies(p: Page, y: number): void {
    const id = people.get(this.c, this.who)?.userId
    const across = p.cols >= BESIDE ? 4 : 2, w = Math.floor(p.cols / across)
    const key = (i: number, text: string, act: () => void, opts: { filled?: boolean; off?: boolean }): void =>
      p.key(`tie${i}`, { x: (i % across) * w, y: y + Math.floor(i / across) * KEY_H, w, h: KEY_H }, text, act, opts)
    const tie = (i: number, kind: Tie): void => {
      const on = this.c.ties.has(kind, this.who, id)
      const sure = kind === 'block' && this.blocking
      key(i, sure ? 'CONFIRM' : TIES[kind][Number(!!on)]!, () => { void this.tie(kind) }, { filled: sure, off: on === undefined })
    }
    tie(0, 'follow')
    key(1, 'POKE', () => { void this.tie('poke') }, { off: !id })
    tie(2, 'mute')
    tie(3, 'block')
  }

  private async logout(): Promise<void> {
    if (!this.sure) { this.sure = true; this.c.redraw(); return }
    this.sure = false
    this.status = 'LOGGING OUT'
    this.c.redraw()
    // The session change that follows puts the console back on the index.
    await this.c.deps.signOut()
  }

  private async more(): Promise<void> {
    if (this.loading || this.posts.done || !this.c.api.authed) return
    this.loading = true
    try { await this.posts.more() } catch { this.posts.cursor = null }
    this.loading = false
    this.c.redraw()
  }

  override nearEnd(): void { if (this.posts.entries.length) void this.more() }

  override actions(): Action[] {
    if (this.who === this.c.me) {
      return [{ text: this.sure ? 'CONFIRM' : 'LOGOUT', filled: this.sure, off: !!this.status, act: () => { if (!this.status) void this.logout() } }]
    }
    return [
      { text: 'C-MAIL', icon: 'MAIL', act: () => mail(this.c, this.who) },
      { text: 'INDEX', icon: 'INDEX', act: () => this.c.go('INDEX') },
    ]
  }

  private cardRows(cols: number): number {
    return card(this.c, null, { x: 2, y: 1, w: cols - 4, h: 0 }, this.who) + 2
  }

  height(cols: number): number {
    return this.cardRows(cols) + this.keyRows(cols) + 1 + this.posts.entries.reduce((n, e) => n + record(e, cols).rows.length + 3, 0)
  }

  draw(p: Page): void {
    const h = this.cardRows(p.cols)
    p.box({ x: 0, y: 0, w: p.cols, h }, `@${this.who}`, '', true)
    card(this.c, p, { x: 2, y: 1, w: p.cols - 4, h: h - 2 }, this.who)
    if (this.tied) this.drawTies(p, h)
    let y = h + this.keyRows(p.cols) + 1
    for (const e of this.posts.entries) y += drawRecord(p, y, e, () => this.c.push(new ThreadView(this.c, { entry: e }))) + 1
    if (!this.posts.entries.length && !this.loading && this.c.api.authed) p.text(1, y - 1, 'No entries', MUTED)
  }
}
