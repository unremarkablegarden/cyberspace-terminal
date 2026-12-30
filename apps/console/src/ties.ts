// What the member has done about others: follows, mutes, blocks and pokes. Read
// once per session and kept in step with what is changed here.

import { ApiError, type ApiClient } from '@cyberspace/apps'

/** Pages of the following list read, 50 a page, as directory(1) does. A member past them shows as not followed. */
const FOLLOW_PAGES = 10

export type Tie = 'follow' | 'mute' | 'block'

const at = (who: string): string => encodeURIComponent(who)

export class Ties {
  /** User ids for follow, usernames in lower case for the others. Null until read. */
  private lists: Record<Tie, Set<string> | null> = { follow: null, mute: null, block: null }
  private poked = new Set<string>()
  private asked = false

  constructor(private api: ApiClient, private changed: () => void) {}

  load(): void {
    if (this.asked || !this.api.authed) return
    this.asked = true
    const put = (tie: Tie, read: Promise<string[]>): void => {
      read.then(ids => { this.lists[tie] = new Set(ids); this.changed() }, () => { this.asked = false })
    }
    const names = async (list: string): Promise<string[]> =>
      (await this.api.page<{ username: string }>(`/v1/users/me/${list}`)).rows.map(r => r.username.toLowerCase())
    put('follow', this.following())
    put('mute', names('mutes'))
    put('block', names('blocks'))
  }

  private async following(): Promise<string[]> {
    const ids: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < FOLLOW_PAGES; page++) {
      const res: { rows: { followedId?: string }[]; cursor: string | null } =
        await this.api.page(`/v1/follows?type=following&limit=50${cursor ? `&cursor=${at(cursor)}` : ''}`)
      ids.push(...res.rows.flatMap(r => r.followedId ?? []))
      cursor = res.cursor
      if (!cursor) break
    }
    return ids
  }

  /** Undefined until the list is read. */
  has(tie: Tie, who: string, id: string | undefined): boolean | undefined {
    const key = tie === 'follow' ? id : who.toLowerCase()
    return key ? this.lists[tie]?.has(key) : undefined
  }

  /** Change one the other way. Answers what it is afterwards. */
  async toggle(tie: Tie, who: string, id: string): Promise<boolean> {
    const list = this.lists[tie]!
    const key = tie === 'follow' ? id : who.toLowerCase()
    const on = !list.has(key)
    try {
      if (tie !== 'follow') await (on ? this.api.post(`/v1/users/${at(who)}/${tie}`, {}) : this.api.delete(`/v1/users/${at(who)}/${tie}`))
      else if (on) await this.api.post('/v1/follows', { followedId: id })
      else await this.api.delete(`/v1/follows/${at(`${this.api.userId}_${id}`)}`)
    } catch (e) {
      // The list was behind: followed already, or not any more.
      const settled = tie === 'follow' && e instanceof ApiError && e.status === (on ? 409 : 404)
      if (!settled) throw e
    }
    if (on) list.add(key)
    else list.delete(key)
    // A block ends the follow both ways on the server.
    if (tie === 'block' && on) this.lists.follow?.delete(id)
    return on
  }

  /** One poke each per session. False when this member has had it. */
  async poke(who: string): Promise<boolean> {
    if (this.poked.has(who)) return false
    await this.api.post(`/v1/users/${at(who)}/poke`, {})
    this.poked.add(who)
    return true
  }
}
