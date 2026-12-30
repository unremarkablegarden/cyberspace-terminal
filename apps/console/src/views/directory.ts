// The members with a profile picture, as a grid. A tap opens the member's page.

import { type DirectoryEntry } from '@cyberspace/apps'
import { plain } from '@cyberspace/tui'
import { BOLD, DIM, MUTED, NORMAL, type Page } from '../page.js'
import { View, type Action, type Module, type TextSpec } from '../view.js'
import { MemberView } from './member.js'

type Bits = (ArrayLike<number> | undefined)[][]

const SORTS = ['new', 'old', 'name', 'eman', 'random'] as const
const LABEL = { new: 'NEWEST', old: 'OLDEST', name: 'A-Z', eman: 'Z-A', random: 'RANDOM' }
const PAGE = 60
/** Columns of a tile. Divides the narrow grid and the reading column. */
const TILE_W = 12
const FIELD_H = 3
/** Quiet after the last key before the search is sent, ms. */
const SEARCH_MS = 200
/** Picture fetches in flight at once. */
const LOADS = 6

/** Pictures by address and size, kept while the page is open. Null for one that cannot be read. */
const faces = new Map<string, Bits | null>()

export class DirectoryView extends View {
  readonly title = 'MEMBERS'
  readonly module: Module = 'GLOBE'
  override get mark(): string[] { return ['members', this.sort, String(this.seed)] }
  override text: TextSpec | null = { value: '', caret: 0, multiline: false, max: 32, label: 'Find' }

  private rows: DirectoryEntry[] = []
  /** The next page, null after the last. */
  private cursor: string | null = '0'
  private sort: (typeof SORTS)[number] = 'new'
  private seed = Math.floor(Math.random() * 2 ** 32)
  /** Changed with the list, so a page for the old one is dropped. */
  private run = 0
  private failed = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private flying = new Set<string>()

  constructor(c: View['c'], sort?: string, seed?: string) {
    super(c)
    this.sort = SORTS.find(s => s === sort) ?? this.sort
    this.seed = Number(seed) || this.seed
  }

  override enter(): void { if (!this.rows.length) void this.more() }

  override leave(): void { clearTimeout(this.timer) }

  private async more(): Promise<void> {
    if (this.loading || this.failed || this.cursor === null) return
    const run = this.run
    const q = this.text!.value.trim()
    const params = new URLSearchParams({
      sort: this.sort, limit: String(PAGE), cursor: this.cursor,
      ...(this.sort === 'random' && { seed: String(this.seed) }), ...(q && { q }),
    })
    this.loading = true
    this.c.redraw()
    try {
      const page = await this.c.api.page<DirectoryEntry>(`/v1/directory?${params}`)
      if (run !== this.run) return
      this.rows.push(...page.rows.filter(r => r.username && r.picture))
      this.cursor = page.cursor
      this.status = ''
    } catch {
      if (run !== this.run) return
      this.failed = true
      this.status = 'NO CARRIER'
    }
    this.loading = false
    this.c.redraw()
  }

  private relist(): void {
    clearTimeout(this.timer)
    this.run++
    this.rows = []
    this.cursor = '0'
    this.loading = this.failed = false
    this.scroll = 0
    void this.more()
  }

  override typed(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.relist(), SEARCH_MS)
  }

  override submit(): void { this.relist() }

  override nearEnd(): void { void this.more() }

  override actions(): Action[] {
    return [
      {
        text: LABEL[this.sort], filled: false, act: () => {
          this.sort = SORTS[(SORTS.indexOf(this.sort) + 1) % SORTS.length]!
          this.seed = Math.floor(Math.random() * 2 ** 32)
          this.relist()
        },
      },
      { text: 'TOP', icon: 'TOP', off: !this.scroll, act: () => { this.scroll = 0; this.c.redraw() } },
    ]
  }

  override headRows(): number { return FIELD_H }

  override drawHead(p: Page): void {
    p.input({ x: 0, y: 0, w: p.cols, h: FIELD_H }, this.text!, true, 'FIND')
  }

  private get picture(): { w: number; h: number } {
    const { cw, ch } = this.c.metrics
    const w = TILE_W - 2
    return { w, h: Math.round(w * cw / ch) }
  }

  height(cols: number): number {
    return Math.ceil(this.rows.length / Math.floor(cols / TILE_W)) * (this.picture.h + 2)
  }

  draw(p: Page, view: number): void {
    const across = Math.floor(p.cols / TILE_W), { w, h } = this.picture
    const th = h + 2
    // The rows on screen and one screen after them.
    const first = Math.floor(this.scroll / th) * across
    const last = Math.ceil((this.scroll + view * 2) / th) * across
    this.rows.slice(first, last).forEach((e, k) => {
      const i = first + k
      const x = (i % across) * TILE_W, y = Math.floor(i / across) * th
      const r = { x, y, w: TILE_W, h: th }
      const bits = this.face(e.picture, w, h)
      p.box(r)
      if (bits) {
        const ox = x + 1 + ((w - (bits[0]?.length ?? 0)) >> 1), oy = y + 1 + ((h - bits.length) >> 1)
        bits.forEach((row, dy) => row.forEach((b, dx) => { if (b) p.g.putGlyph(ox + dx, oy + dy, b, NORMAL) }))
      }
      const name = [...plain(e.username)].slice(0, w).join('')
      p.text(x + ((TILE_W - name.length) >> 1), y + th - 1, name, BOLD)
      p.hit(`m${e.userId}`, r, () => this.c.push(new MemberView(this.c, e.username)))
    })
    if (!this.rows.length && !this.loading) p.text(1, 0, this.failed ? 'No carrier' : 'No members', this.failed ? DIM : MUTED)
  }

  private face(src: string, w: number, h: number): Bits | null | undefined {
    const key = `${src} ${w}x${h}`
    const got = faces.get(key)
    if (got !== undefined || this.flying.size >= LOADS || this.flying.has(key) || !this.c.deps.pictures) return got
    this.flying.add(key)
    this.c.deps.pictures.load(src, w, h).then(b => faces.set(key, b), () => faces.set(key, null)).finally(() => {
      this.flying.delete(key)
      this.c.redraw()
    })
    return undefined
  }
}
