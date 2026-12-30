// The inbox: notifications, with unread C-Mail first. A row opens what it is about.

import { plain, wrap } from '@cyberspace/tui'
import { noticeText, type Notice } from '@cyberspace/apps'
import { when } from '@cyberspace/apps/data'
import { BOLD, DIM, MUTED, NORMAL, type Page } from '../page.js'
import { View, type Action, type Module } from '../view.js'
import { openNotice } from './board.js'
import { listMail, type Conversation } from './chat.js'

const PAGE = 30
/** Calls to read-all in one go; the server marks a bounded batch per call. */
const READ_ROUNDS = 10

export class InboxView extends View {
  readonly title = 'INBOX'
  readonly module: Module = 'INBOX'
  override get mark(): string[] { return ['INBOX'] }

  private rows: Notice[] = []
  private mail: Conversation[] = []
  private cursor: string | null | undefined = undefined
  private run = 0

  override enter(): void {
    this.cursor = undefined
    void this.load()
  }

  override leave(): void { this.run++ }

  private async load(): Promise<void> {
    if (this.loading && this.cursor !== undefined) return
    const { api } = this.c
    const mine = ++this.run
    const first = this.cursor === undefined
    this.loading = true
    this.c.redraw()
    try {
      const at = this.cursor ? `&cursor=${encodeURIComponent(this.cursor)}` : ''
      const [page, mail] = await Promise.all([
        api.page<Notice>(`/v1/notifications?limit=${PAGE}${at}`),
        first ? listMail(api).catch(() => []) : Promise.resolve(this.mail),
      ])
      if (mine !== this.run) return
      this.rows = first ? page.rows : [...this.rows, ...page.rows]
      this.mail = mail.filter(m => m.unreadCount > 0)
      this.cursor = page.cursor
      this.status = ''
    } catch (e) {
      if (mine !== this.run) return
      this.status = (e as Error).message
      this.cursor = null
    }
    this.loading = false
    this.c.redraw()
  }

  override nearEnd(): void {
    if (this.cursor && !this.loading) void this.load()
  }

  override actions(): Action[] {
    const unread = this.rows.some(r => !r.read)
    return [
      { text: 'READ ALL', act: () => { void this.readAll() }, off: !unread },
      { text: 'RELOAD', icon: 'RELOAD', act: () => { this.scroll = 0; this.cursor = undefined; void this.load() } },
    ]
  }

  private async readAll(): Promise<void> {
    const n = this.rows.filter(r => !r.read).length
    if (!n) { this.c.snd.beep(220, 0.04); return }
    this.loading = true
    this.c.redraw()
    try {
      let more = true
      for (let i = 0; i < READ_ROUNDS && more; i++) {
        more = (await this.c.api.post<{ hasMore?: boolean }>('/v1/notifications/read-all', {})).hasMore === true
      }
      for (const r of this.rows) r.read = true
      const inbox = this.c.deps.inbox()
      inbox?.seen(inbox.count)
    } catch (e) {
      this.status = (e as Error).message
      this.c.snd.beep(220, 0.12)
    }
    this.loading = false
    this.c.redraw()
  }

  /** Rows of one entry: its lines, and a rule under it. */
  private lines(text: string, cols: number): string[] {
    return wrap(plain(text), cols - 12)
  }

  height(cols: number): number {
    const text = [...this.mail.map(mailText), ...this.rows.map(noticeText)]
    return text.reduce((n, t) => n + Math.max(2, this.lines(t, cols).length) + 1, 0)
  }

  draw(p: Page): void {
    let y = 0
    const row = (id: string, text: string, at: number, unread: boolean, act: () => void): void => {
      const lines = this.lines(text, p.cols)
      const h = Math.max(2, lines.length)
      if (unread) p.text(0, y, '■', NORMAL)
      lines.forEach((l, i) => p.text(2, y + i, l, unread ? BOLD : MUTED))
      const [day, clock] = when(at).split(' ')
      p.right(p.cols - 1, y, clock ?? day ?? '', DIM)
      if (clock) p.right(p.cols - 1, y + 1, day!, DIM)
      p.text(0, y + h, '─'.repeat(p.cols), DIM)
      p.hit(id, { x: 0, y, w: p.cols, h }, act)
      y += h + 1
    }
    for (const m of this.mail) {
      row(m.conversationId, mailText(m), m.lastMessageAt, true, () => this.c.open(`cmail @${m.otherUser.username}`))
    }
    for (const n of this.rows) row(n.id, noticeText(n), Date.parse(n.createdAt), !n.read, () => { void openNotice(this, this.c, n) })
    if (!y && !this.loading) p.text(2, 0, this.status || 'No notifications', MUTED)
  }
}

const mailText = (m: Conversation): string => `@${m.otherUser.username} sent you C-Mail (${m.unreadCount})`
