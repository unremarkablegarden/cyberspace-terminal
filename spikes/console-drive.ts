// The console driven headless with a fake API: every screen drawn at phone and
// desktop size, taps by label, keyboard focus, sending, scrolling, the notice.
// Run: bun spikes/console-drive.ts [dir]   With a directory, each screen is also written there as a PNG.

import { deflateSync } from 'node:zlib'
import { parseBDF } from '../packages/crt/src/bdf.js'
import { Term } from '../packages/crt/src/term.js'
import { Console, type ConsoleDeps } from '../apps/console/src/index.ts'
import { decodeOutlines } from '../apps/cyberspace/src/data.ts'

const g = globalThis as Record<string, unknown>
g.window = globalThis
g.document = { hidden: false }
g.matchMedia = () => ({ matches: true })
/** The live stream: the last one opened, and a way to push an event into it. */
class FakeStream {
  static CLOSED = 2
  static last: FakeStream | null = null
  static open = 0
  readyState = 1
  onerror = null
  private on = new Map<string, (e: { data: string }) => void>()
  constructor(readonly url: string) {
    FakeStream.last = this
    FakeStream.open++
    setTimeout(() => this.push('put', '/', messages(url)), 1)
  }
  addEventListener(type: string, fn: (e: { data: string }) => void): void { this.on.set(type, fn) }
  push(type: string, path: string, data: unknown): void { this.on.get(type)?.({ data: JSON.stringify({ path, data }) }) }
  close(): void { if (this.readyState !== 2) FakeStream.open--; this.readyState = 2 }
}
g.EventSource = FakeStream

let fail = 0
const ok = (label: string, cond: boolean, extra: unknown = ''): void => {
  if (!cond) fail++
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${label}${!cond && extra !== '' ? '  ' + JSON.stringify(extra) : ''}`)
}
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

const ROOT = new URL('..', import.meta.url).pathname
const face = async (n: string) => ({
  regular: parseBDF(await Bun.file(`${ROOT}packages/crt/fonts/ter-u${n}n.bdf`).text()),
  bold: parseBDF(await Bun.file(`${ROOT}packages/crt/fonts/ter-u${n}b.bdf`).text()),
})
const faces = { small: await face('16'), large: await face('20') }
const outlines = decodeOutlines(new Uint8Array(await Bun.file(`${ROOT}app/public/world.bin`).arrayBuffer()))

// --- the fake API -----------------------------------------------------------------

const now = Date.now()
const ago = (min: number): string => new Date(now - min * 60_000).toISOString()
const NAMES = ['lowtide', 'kestrel', 'ozalid', 'vantage', 'halfduplex']
const TEXT = [
  'Found a box of 8-inch floppies at the recycling centre.\n\nThree still read. One is a payroll system from 1981. The other two are a novel, in two halves, with no ending.',
  'The numbers station on 6.8 MHz changed its schedule.\n\n> Same voice, forty minutes later\n\n- one extra group\n- at the end',
  'Plotter works again. It wanted a new belt and an apology. ❤️',
  'Night shift. ```\nfor (;;) wait()\n``` Clouds from one horizon to the other.',
]
const posts = Array.from({ length: 45 }, (_, i) => ({
  postId: `p${i}`, authorId: `u${i % 5}`, authorUsername: NAMES[i % 5], content: TEXT[i % 4],
  title: i % 6 === 1 ? 'A title over the text' : undefined, topics: i % 2 ? ['hardware'] : [], repliesCount: i % 4,
  createdAt: ago(i * 37 + 3), repliesDisabled: i === 2,
}))
const rooms = ['lobby', 'hardware', 'music', 'nightshift', 'writing', 'radio'].map((slug, i) => ({
  id: `r${i}`, slug, name: slug, onlineCount: 9 - i, lastMessageAt: now - i * 9 * 60_000 - 1000,
}))
function messages(url: string): unknown {
  const dm = url.includes('dm_messages')
  return Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`m${i}`, {
    [dm ? 'senderUsername' : 'username']: NAMES[i % 3], content: i === 38 ? '@tester have two. one hums' : `message ${i} about a spare Shugart 801 drive`,
    timestamp: now - (40 - i) * 70_000,
  }]))
}
const calls: string[] = []
let failSend = false
const api = {
  authed: true, username: 'tester', userId: 'u-me', supporter: true, hasSavedSession: true,
  token: async () => 'token',
  async page(path: string) {
    calls.push('PAGE ' + path)
    const at = Number(new URLSearchParams(path.split('?')[1]).get('cursor') ?? 0)
    if (path.includes('/replies')) {
      return { rows: [
        { replyId: 'x1', authorUsername: 'kestrel', content: 'Which drive?', createdAt: ago(2) },
        { replyId: 'x2', authorUsername: 'lowtide', content: 'A Shugart. It hums.', createdAt: ago(1), parentReplyId: 'x1', parentReplyAuthor: 'kestrel' },
      ], cursor: null }
    }
    if (path.includes('/posts')) return { rows: posts.slice(at, at + 20), cursor: at + 20 < posts.length ? String(at + 20) : null }
    if (path.startsWith('/v1/notifications')) {
      return { rows: [
        { id: 'n1', type: 'reply', actorUsername: 'kestrel', targetId: 'p0', metadata: { postId: 'p0', replyId: 'x1' }, read: false, createdAt: ago(3) },
        { id: 'n2', type: 'chat_mention', actorUsername: 'lowtide', targetId: 'r1', metadata: { roomSlug: 'hardware' }, read: false, createdAt: ago(17) },
        { id: 'n3', type: 'poke', actorUsername: 'ozalid', read: true, createdAt: ago(3000) },
      ], cursor: null }
    }
    throw new Error('unexpected ' + path)
  },
  async get(path: string) {
    calls.push('GET ' + path)
    if (path === '/v1/circ') return rooms
    if (path === '/v1/cmail') return NAMES.map((n, i) => ({ conversationId: `c${i}`, otherUser: { userId: `u${i}`, username: n }, lastMessage: 'the plotter is alive', lastMessageAt: now - i * 8.7e7, unreadCount: i ? 0 : 2 }))
    if (path === '/v1/settings' || path === '/v1/users/me') return {}
    if (path === '/v1/globe') return [[59.3, 18.1], [64.1, -21.9], [45.5, -73.6], [-23.5, -46.6], [35.7, 139.7]].map(([lat, lon], i) => ({ username: NAMES[i], lat, lon, name: 'Somewhere' }))
    if (path.endsWith('/guilds')) return []
    if (path.startsWith('/v1/users/')) return { username: path.split('/')[3], userId: 'u1', bio: 'Reads old disks.', locationName: 'Stockholm', createdAt: '2024-02-01T00:00:00Z', isSupporter: true }
    if (path.startsWith('/v1/posts/')) return posts[0]
    throw new Error('unexpected ' + path)
  },
  async post(path: string, body: unknown) {
    calls.push('POST ' + path + ' ' + JSON.stringify(body))
    if (path === '/v1/cmail') return { conversationId: 'c0', otherUser: { username: 'lowtide' } }
    if (failSend && !/read|presence/.test(path)) throw new Error('Rate limit exceeded')
    if (path === '/v1/circ/r1' || path === '/v1/circ/r0' || path === '/v1/cmail/c0') return { messageId: 'sent1' }
    return {}
  },
  async patch(path: string) { calls.push('PATCH ' + path); return {} },
  async delete(path: string) { calls.push('DELETE ' + path); return {} },
}
const inbox = { count: 2, mail: 1, get total() { return this.count + this.mail }, watch: () => () => {}, seen(n = 1) { this.count = Math.max(0, this.count - n) } }

// --- the console and what is on its grid --------------------------------------------

type Rig = ReturnType<typeof rig>
const lines: string[] = []
let draft: string | null = null
function rig(cols: number, rows: number, size: keyof typeof faces) {
  const term = new Term(faces[size].regular, cols, rows, 5, 5) as any
  term.bold = faces[size].bold
  term.showCursor = false
  const deps = {
    api, rtdbUrl: 'https://db.example/', inbox: () => inbox, outlines: async () => outlines,
    snd: { tick() {}, beep() {}, blip() {} },
    terminal: (l: string) => lines.push(l), settings: () => lines.push('F1'), phosphor: () => lines.push('phosphor'),
    draft: { get: () => draft, set: (v: string | null) => { draft = v } },
  } as unknown as ConsoleDeps
  const con = new Console(deps, term, faces[size] as never)
  const text = (): string => {
    let out = ''
    for (let y = 0; y < rows; y++) out += String.fromCharCode(...term.chars.slice(y * cols, (y + 1) * cols)) + '\n'
    return out
  }
  const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) { await sleep(6); con.frame(performance.now() + i * 100) } }
  /** Tap the middle of the region with this id. */
  const tap = async (id: string): Promise<void> => {
    const regions = (con as any).regions as { page: { hits: any[] }; x: number; y: number; scroll: number }[]
    for (const r of regions) {
      const h = r.page.hits.find(h => h.id === id)
      if (!h) continue
      const x = (r.x + h.x + h.w / 2) * term.advance, y = (r.y + h.y - r.scroll + Math.min(h.h, 3) / 2) * term.font.cellH
      con.press(x, y)
      con.tap(x, y)
      await settle()
      return
    }
    ok(`region ${id} is on the screen`, false, regions.flatMap(r => r.page.hits.map(h => h.id)))
  }
  const key = async (k: string, shiftKey = false): Promise<void> => { con.key({ key: k, shiftKey, ctrlKey: false, altKey: false, metaKey: false }); await settle() }
  return { con, term, text, settle, tap, key }
}

const OUT = process.argv[2]
function png(r: Rig, name: string): void {
  if (!OUT) return
  r.term.raster()
  const { w, h, fb } = r.term
  const raw = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y++) raw.set(fb.subarray(y * w, (y + 1) * w), y * (w + 1) + 1)
  const chunk = (t: string, d: Buffer): Buffer => {
    const b = Buffer.concat([Buffer.from(t), d]), out = Buffer.alloc(b.length + 8)
    out.writeUInt32BE(d.length, 0); b.copy(out, 4); out.writeUInt32BE(Bun.hash.crc32(b), b.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8
  void Bun.write(`${OUT}/${name}.png`, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

// --- a phone ------------------------------------------------------------------------

const p = rig(36, 42, 'large')
p.con.show()
await p.settle()
ok('board: tiles are filled', /INBOX/.test(p.text()) && /@kestrel replied/.test(p.text()) && /#lobby/.test(p.text()) && /@lowtide/.test(p.text()), p.text())
ok('board: condition from the unread count', /COND 3/.test(p.text()))
png(p, 'board')
await p.tap('tileCHESS')
ok('board: a tile runs its program', lines.at(-1) === 'chess')
await p.tap('tileTUBE')
ok('board: TUBE steps the phosphor', lines.at(-1) === 'phosphor')

await p.tap('inbox')
ok('inbox: lists notices and unread C-Mail', /mentioned you/.test(p.text()) && /sent you C-Mail/.test(p.text()))
png(p, 'inbox')
await p.tap('n1')
ok('inbox: a notice opens its thread and is marked read', /ENTRY/.test(p.text()) && calls.includes('PATCH /v1/notifications/n1'))
ok('thread: entry and replies', /recycling/.test(p.text()) && /Which drive/.test(p.text()))
png(p, 'thread')
await p.tap('back')
ok('back returns to the inbox', p.con.top.title === 'INBOX')
await p.tap('back')
ok('then to the board', p.con.top.title === 'CYBERSPACE')

await p.tap('post0')
ok('feed: records', p.con.top.title === 'FEED' && /@lowtide/.test(p.text()))
png(p, 'feed')
for (let i = 0; i < 25; i++) { p.con.scrollBy(20); await p.settle() }
ok('feed: pages load while scrolling, once each', calls.filter(c => c.includes('/v1/posts?limit=20&cursor=20')).length === 1 && calls.some(c => c.includes('cursor=40')), calls.filter(c => c.includes('/v1/posts?')))
await p.tap('up')
ok('feed: the rail steps back', p.con.top.scroll > 0)
png(p, 'feed-scrolled')

p.con.go('cIRC')
await p.settle()
ok('cIRC: joins the latest room and shows its log', /#lobby/.test(p.text()) && /message 39/.test(p.text().replace(/\s+/g, ' ')), p.text())
ok('cIRC: presence is posted', calls.some(c => c.startsWith('POST /v1/circ/r0/presence')))
png(p, 'circ')
await p.tap('act1')
ok('cIRC: NEXT tunes the next room and parts the last', /#hardware/.test(p.text()) && calls.includes('DELETE /v1/circ/r0/presence') && FakeStream.open === 1, FakeStream.open)
p.con.input('hello', 5)
await p.key('Enter')
ok('cIRC: Enter sends', calls.includes('POST /v1/circ/r1 {"content":"hello"}') && p.con.top.text!.value === '')
ok('cIRC: the line shows at once', /hello/.test(p.text()))
FakeStream.last!.push('put', '/live1', { username: 'ozalid', content: 'fresh off the wire', timestamp: Date.now() + 1000 })
await p.settle()
ok('cIRC: a live message lands at the end', /fresh off the wire/.test(p.text()))
p.con.input('/nonsense', 9)
await p.key('Enter')
ok('cIRC: an unknown command is not sent', /unknown command/.test(p.text()) && !calls.some(c => c.includes('/nonsense"')))
failSend = true
p.con.input('keep me', 7)
await p.key('Enter')
ok('cIRC: a failed line is handed back', p.con.top.text!.value === 'keep me' && /Rate limit/.test(p.text()))
failSend = false
p.con.hide()
ok('hidden: the stream is closed', FakeStream.open === 0)
p.con.show()
await p.settle()
ok('shown: the room is joined again', FakeStream.open === 1 && /#hardware/.test(p.text()))

p.con.go('C-MAIL')
await p.settle()
ok('C-Mail: the mailbox', /lowtide/.test(p.text()) && /plotter/.test(p.text()))
png(p, 'cmail')
await p.tap('c0')
ok('C-Mail: a thread', /@lowtide/.test(p.text()) && /message 39/.test(p.text().replace(/\s+/g, ' ')))
png(p, 'cmail-thread')

p.con.go('GLOBE')
await p.settle()
png(p, 'globe-start')
await p.tap('next')
await p.settle()
ok('globe: NEXT selects a pin and its card', /lowtide/.test(p.text()) && /Stockholm/.test(p.text()), p.text())
png(p, 'globe')
await p.tap('act1')
ok('member: card and entries', p.con.top.title === 'MEMBER' && /Reads old disks/.test(p.text()))
png(p, 'member')

p.con.go('WRITE')
await p.settle()
const said = 'Testing the console from a train.\n\nIt has a key that turns.'
p.con.input(said, said.length)
await p.settle()
await p.tap('transmit')
ok('write: not sent while the key is safe', !calls.some(c => c.startsWith('POST /v1/posts ')) && /SET THE KEY/.test(p.text()))
ok('write: the draft is kept', !!draft && JSON.parse(draft).post === said)
await p.tap('arm')
png(p, 'write')
await p.tap('transmit')
ok('write: sent once armed, then the feed', calls.some(c => c.startsWith('POST /v1/posts ') && c.includes('from a train')) && p.con.top.title === 'FEED' && draft === null, p.con.top.title)

p.con.announce('@kestrel poked you', 'feed @kestrel')
await p.settle()
ok('a notice covers the masthead', /kestrel poked you/.test(p.text().split('\n')[0]!))
await p.tap('notice')
ok('and opens its target', p.con.top.title === 'MEMBER')

// The soft keyboard leaves about half the rows.
const s = rig(36, 20, 'large')
s.con.show()
s.con.go('cIRC')
await s.settle()
ok('short screen: the log keeps at least 8 rows', (s.con as any).body.h >= 8, (s.con as any).body.h)
png(s, 'short-circ')
s.con.go('WRITE')
await s.settle()
ok('short screen: the composer keeps its keys', /ARM/.test(s.text()) || (s.con as any).regions.some((r: any) => r.page.hits.some((h: any) => h.id === 'arm')))
png(s, 'short-write')
s.con.hide()

// --- a desktop ----------------------------------------------------------------------

const d = rig(120, 42, 'small')
d.con.show()
await d.settle()
png(d, 'wide-board')
ok('wide: the board has its panels', /INBOX/.test(d.text()) && /C-MAIL|cIRC/.test(d.text()))
await d.key('ArrowDown')
const first = (d.con as any).focusId
await d.key('ArrowDown')
ok('wide: arrows move the focus', !!first && (d.con as any).focusId !== first, [first, (d.con as any).focusId])
png(d, 'wide-focus')
await d.key('3')
ok('wide: 3 opens the feed', d.con.top.title === 'FEED')
png(d, 'wide-feed')
await d.key('Tab')
await d.key('Enter')
ok('wide: Tab and Enter open a record', d.con.top.title === 'ENTRY', d.con.top.title)
await d.key('Escape')
ok('wide: Escape goes back', d.con.top.title === 'FEED')
await d.key('4')
png(d, 'wide-circ')
ok('wide: a typed key stays in the field', !d.con.takes('a') && d.con.takes('Enter') && d.con.takes('Tab'))
d.con.go('GLOBE')
await d.settle()
await d.tap('next')
png(d, 'wide-globe')
d.con.go('WRITE')
await d.settle()
png(d, 'wide-write')

// Every key of a row is the same width.
for (const [name, r] of [['narrow', p], ['wide', d]] as const) {
  const nav = (r.con as any).regions.at(-1).page.hits as { w: number }[]
  ok(`${name}: the key row is even`, new Set(nav.map(h => h.w)).size === 1 && nav.reduce((n, h) => n + h.w, 0) === r.term.cols)
}

console.log(fail ? `\n${fail} failed` : '\nall ok')
process.exit(fail ? 1 : 0)
