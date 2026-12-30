// The console driven headless with a fake API: every screen drawn at phone and
// desktop size, taps by label, keyboard focus, sending, scrolling, the notice.
// Run: bun spikes/console-drive.ts [dir]   With a directory, each screen is also written there as a PNG.

import { deflateSync } from 'node:zlib'
import { parseBDF } from '../packages/crt/src/bdf.js'
import { Term } from '../packages/crt/src/term.js'
import { Console, type ConsoleDeps } from '../apps/console/src/index.ts'
import type { Setting } from '../packages/crt/src/settings.ts'
import { decodeOutlines } from '../apps/cyberspace/src/data.ts'
import { getAllMoves, newChessState } from '../apps/cyberspace/src/chess/index.ts'
import { ApiError, HomeKey } from '../apps/cyberspace/src/index.ts'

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
    if (path.startsWith('/v1/follows')) return { rows: [{ followedId: 'u1' }], cursor: null }
    if (path.startsWith('/v1/users/me/')) return { rows: [], cursor: null }
    if (path.startsWith('/v1/directory')) return { rows: NAMES.map((username, i) => ({ username, userId: `u${i}`, picture: `https://x/${i}.png`, joined: 0 })), cursor: null }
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
const disk: Record<string, string> = { '/home/tester/notes.txt': 'line one\nline two', '/home/tester/bin/hello': '#!/bin/sh\necho hi' }
const files = {
  home: () => '/home/tester',
  list: async (dir: string) => {
    const names = new Set(Object.keys(disk).filter(p => p.startsWith(dir + '/')).map(p => p.slice(dir.length + 1).split('/')[0]!))
    return [...names].map(name => ({ name, dir: !(`${dir}/${name}` in disk), size: disk[`${dir}/${name}`]?.length ?? 0, at: now }))
  },
  read: async (p: string) => disk[p]!,
  write: async (p: string, t: string) => { disk[p] = t },
}
let signedIn = 0
const lobby = { users: [{ userId: 'u1', username: 'lowtide', status: 'idle' }, { userId: 'u2', username: 'kestrel', status: 'playing', gameId: 'g' }], chat: [{ userId: 'u1', userName: 'lowtide', text: 'anyone for five minutes?', at: 0 }], status: '' }
const room: { snap?: (s: any) => void; moves: any[]; said: string[]; left: number } = { moves: [], said: [], left: 0 }
const snapshot = { gameId: 'g1', revision: 0, state: newChessState(), moves: [] as string[], whiteUserId: '', blackUserId: '', status: 'waiting', playerColor: 'white', whiteName: 'tester', blackName: 'lowtide' }
const chess = {
  // Black answers with the first legal move.
  player: () => ({ chooseMove: async (st: any) => getAllMoves(st)[0], dispose() {} }),
  online: {
    signedIn: () => true, online() {}, setPlaying() {}, sendLobbyChat: (t: string) => room.said.push(t),
    watchLobby: (f: any) => { f(lobby); return () => {} }, watchInvites: () => () => {}, watchInviteResults: () => () => {},
    sendInvite: async () => ({ inviteId: 'i1', gameId: 'g1' }), answerInvite: async () => null,
    openGame: async () => ({
      snapshot, playerColor: 'white', submitMove: async (m: any) => { room.moves.push(m); return snapshot },
      watch: (f: any) => { room.snap = f; f(snapshot); return () => {} }, watchRoomEvents: () => () => {},
      requestRematch() {}, sendChat: (t: string) => room.said.push(t), answerRematch() {}, leave: () => { room.left++ }, close() {},
    }),
  },
}
const values: Record<string, string> = {}
const setting = (label: string, list: string[], more: Partial<Setting> = {}): Setting => {
  values[label] ??= list[0]!
  return { label, values: list, current: () => values[label]!, select: v => (values[label] = v), ...more }
}
const knob = { h: 133 }
const LEVELS = ['off', '25%', '50%', '100%']
const settings: Setting[] = [
  setting('FONT', ['Terminus 8x16', 'Spleen 8x16', 'Cozette', 'IBM VGA', 'IBM EGA', 'Unifont']),
  setting('GRID', ['44x20', '80x25', '132x43']),
  setting('SCREEN', ['sharp', 'soft', 'bright', 'user']),
  setting('PHOSPHOR', ['matrix', 'vt320', 'brutalist', 'bubblegum', 'white', 'custom'], {
    tune: v => (v !== 'custom' ? null : {
      title: 'CUSTOM', groups: [{ title: 'tint', knobs: [{ key: 'h', min: 0, max: 360, step: 1, hint: '' }] }],
      get: () => knob.h, set: (_k, v) => { knob.h = v }, reset: () => { knob.h = 133 },
    }),
  }),
  setting('AUDIO', [], { children: [
    ...['background', 'keys', 'beeps'].map(n => setting(n, LEVELS, { level: true })), setting('keyboard', ['model m', 'beam spring', 'topre']),
  ] }),
  setting('NOTIFICATIONS', ['on', 'off']),
  setting('SCREENSAVER', [], { children: [setting('enabled', ['on', 'off']), setting('after', ['1', '2', '5', '10', '15', '30']), setting('saver', ['matrix', 'pipes'])] }),
  setting('EXTRA KEYS', ['auto', 'always']),
  setting('SYNC CONFIG', ['on', 'off']),
]
let signedOut = 0
const homeKey = new HomeKey({ get: () => null, set() {} })
function rig(cols: number, rows: number, size: keyof typeof faces, parked: unknown = null) {
  const term = new Term(faces[size].regular, cols, rows, 5, 5) as any
  term.bold = faces[size].bold
  term.showCursor = false
  const deps = {
    homeKey, chess, files, signedIn: () => { signedIn++ }, signOut: async () => { signedOut++ },
    api, rtdbUrl: 'https://db.example/', inbox: () => inbox, outlines: async () => outlines,
    snd: { tick() {}, beep() {}, blip() {} },
    terminal: (l: string) => lines.push(l), settings: () => settings,
    parked,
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
await p.tap('tileEDIT')
png(p, 'files')
ok('files: the home', /notes\.txt/.test(p.text()) && /bin\//.test(p.text()), p.text())
await p.tap('fnotes.txt')
ok('edit: opens the file at its start', p.con.top.title === 'EDIT' && /line two/.test(p.text()) && p.con.top.text!.caret === 0)
p.con.input('line one\nline 2', 15)
await p.settle()
png(p, 'edit')
p.con.back()
await p.settle()
ok('edit: leaving keeps the text as a draft', /NOT SAVED/.test(p.text()) && disk['/home/tester/notes.txt']!.endsWith('two'))
await p.tap('fnotes.txt')
ok('edit: and it is there on return', p.con.top.text!.value.endsWith('line 2'))
const body = () => (p.con.top as any).body as { value: string; caret: number }
await p.tap('tab')
ok('edit: TAB', body().value.startsWith('\tline one') && body().caret === 1)
await p.tap('undo')
ok('edit: UNDO', body().value.startsWith('line one'))
await p.tap('redo')
ok('edit: REDO', body().value.startsWith('\tline one'))
await p.tap('undo')
await p.tap('right')
ok('edit: an arrow moves the caret', body().caret === 1, body().caret)
await p.tap('find')
p.con.input('LINE 2', 6)
await p.key('Enter')
ok('edit: FIND goes to the match', body().caret === 9 && body().value.endsWith('line 2'), body().caret)
await p.settle()
png(p, 'edit-find')
await p.tap('find')
await p.tap('act1')
png(p, 'edit-confirm')
ok('edit: REVERT asks first', p.con.top.actions()[1]!.text === 'CONFIRM' && body().value.endsWith('line 2'))
await p.tap('left')
ok('edit: another key drops the question', p.con.top.actions()[1]!.text === 'REVERT')
await p.tap('act1')
await p.tap('act1')
ok('edit: CONFIRM goes back to the saved text', body().value === disk['/home/tester/notes.txt'], body().value)
await p.tap('undo')
ok('edit: UNDO after it brings the text back', body().value.endsWith('line 2'), body().value)
await p.tap('act0')
ok('edit: SAVE writes the file and drops the draft', disk['/home/tester/notes.txt']!.endsWith('line 2') && draft === null, draft)
p.con.back()
await p.settle()
p.con.input('new.txt', 7)
await p.key('Enter')
ok('files: a name opens a new file', p.con.top.title === 'EDIT' && /new\.txt/.test(p.text()))
p.con.go('INDEX')
await p.settle()
await p.tap('tileMEMBERS')
png(p, 'directory')
ok('directory: the members', /lowtide/.test(p.text()) && p.con.top.title === 'MEMBERS', p.text())
p.con.input('kes', 3)
await sleep(240)
await p.settle()
ok('directory: FIND asks the server', calls.at(-1)!.includes('q=kes'), calls.at(-1))
await p.tap('act0')
ok('directory: the order steps', calls.at(-1)!.includes('sort=old'), calls.at(-1))
await p.tap('mu0')
ok('directory: a tile opens the member', p.con.top.title === 'MEMBER')
await p.settle()
png(p, 'member-ties')
ok('member: ties from the lists', (() => { const t = p.con.ties; return t.has('follow', 'lowtide', 'u1') === true && t.has('mute', 'lowtide', 'u1') === false })())
await p.tap('tie0')
ok('member: UNFOLLOW', calls.at(-1) === 'DELETE /v1/follows/u-me_u1', calls.at(-1))
await p.tap('tie1')
await p.tap('tie1')
ok('member: one poke', calls.filter(c => c.includes('/poke')).length === 1 && /ALREADY POKED/.test(p.text()))
await p.tap('tie2')
ok('member: MUTE', calls.at(-1)!.startsWith('POST /v1/users/lowtide/mute'), calls.at(-1))
await p.tap('tie3')
ok('member: BLOCK asks first', !calls.some(c => c.includes('/block ')))
await p.tap('tie3')
ok('member: then blocks', calls.some(c => c.startsWith('POST /v1/users/lowtide/block')))
p.con.go('INDEX')
await p.settle()
ok('board: no user programs', !/BROWSE/.test(p.text()))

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

// --- logged out ---------------------------------------------------------------------

Object.assign(api, { authed: false, hasSavedSession: false })
const guest = rig(36, 42, 'large')
guest.con.show()
await guest.settle()
png(guest, 'board-guest')
ok('guest: no DOOM on a phone', !/DOOM/.test(guest.text()))
await guest.tap('tileCHESS')
ok('guest: CHESS opens', guest.con.top.title === 'CHESS')
guest.con.go('INDEX')
await guest.settle()

const fill = (r: Rig, values: string[]): void => {
  r.con.fields.forEach((f, i) => { if (values[i] !== undefined) r.con.input(values[i]!, values[i]!.length, f.spec) })
}
const tries: unknown[][] = []
Object.assign(api, {
  username: null, supporter: false,
  // As ApiClient.login: the session changes before the promise resolves.
  login: async (email: string, pw: string, code?: string) => {
    tries.push([email, pw, code])
    if (pw !== 'pw') throw new ApiError('UNAUTHORIZED', '401', 401)
    if (!code) throw new ApiError('TOTP_REQUIRED', '403', 403)
    if (code !== '123456') throw new ApiError('TOTP_INVALID', '403', 403)
    Object.assign(api, { authed: true, hasSavedSession: true, username: 'tester' })
    guest.con.reset()
    return 'tester'
  },
})
const ran = lines.length
await guest.tap('tileMEMBERS')
ok('login: a locked tile opens it in the console', guest.con.top.title === 'LOGIN' && lines.length === ran)
png(guest, 'login')
fill(guest, ['a@b.c'])
await guest.key('Enter')
ok('login: Enter moves to the password', guest.con.top.text!.label === 'PASSWORD' && !tries.length)
await guest.key('Tab', true)
ok('login: Shift-Tab moves back', guest.con.top.text!.label === 'E-MAIL')
fill(guest, ['a@b.c', 'secret'])
await guest.settle()
ok('login: the password is masked', !/secret/.test(guest.text()) && /\*{6}/.test(guest.text()))
await guest.tap('act0')
ok('login: a refusal clears the password and keeps the address', /Login incorrect/.test(guest.text()) && /a@b\.c/.test(guest.text()) && !/\*/.test(guest.text()))
png(guest, 'login-refused')
fill(guest, ['a@b.c', 'pw'])
await guest.key('Enter')
ok('login: the code is asked for', /2FA CODE/.test(guest.text()))
fill(guest, ['000000'])
await guest.key('Enter')
ok('login: a wrong code', /Code incorrect/.test(guest.text()))
fill(guest, ['123456'])
await guest.key('Enter')
await guest.settle()
ok('login: then the tile that asked for it', guest.con.top.title === 'MEMBERS', [lines.at(-1), guest.con.top.title])
ok('login: signed in once', signedIn === 1, signedIn)

// cIRC and C-Mail are tiles without a session, and lead through the login.
Object.assign(api, { authed: false, hasSavedSession: false })
guest.con.reset()
await guest.settle()
for (const [tile, title] of [['cIRC', 'cIRC'], ['C-MAIL', 'C-MAIL']] as const) {
  await guest.tap('tile' + tile)
  ok(`guest: ${title} opens the login`, guest.con.top.title === 'LOGIN')
  fill(guest, ['a@b.c', 'pw'])
  await guest.key('Enter')
  fill(guest, ['123456'])
  await guest.key('Enter')
  await guest.settle()
  ok(`guest: then ${title}`, guest.con.top.module === title, guest.con.top.module)
  Object.assign(api, { authed: false, hasSavedSession: false })
  guest.con.reset()
  await guest.settle()
}

// A supporter whose home key opens only with the previous password.
Object.assign(api, { authed: false, hasSavedSession: false, supporter: true, login: async () => {
  Object.assign(api, { authed: true, hasSavedSession: true })
  guest.con.reset()
}, home: { manifest: async () => ({ rev: 1, files: [], key: { salt: 'AAAA', iterations: 1, wrapped: 'AAAA' } }), commit: async () => { throw new Error('unexpected commit') } } })
guest.con.reset()
await guest.settle()
guest.con.go('INBOX')
await guest.settle()
fill(guest, ['a@b.c', 'pw'])
await guest.key('Enter')
await sleep(300)
await guest.settle()
ok('login: the previous password is asked for', /PREVIOUS PASSWORD/.test(guest.text()), guest.text())
png(guest, 'login-previous')
await guest.tap('act1')
ok('login: SKIP asks before the server copy goes', /Discard the server copy/.test(guest.text()))
await guest.tap('act0')
ok('login: KEEP goes on to the module', guest.con.top.title === 'INBOX', guest.con.top.title)

const low = rig(36, 16, 'large')
Object.assign(api, { authed: false, hasSavedSession: false })
low.con.show()
low.con.login()
await low.settle()
ok('short screen: both fields and the key fit', /E-MAIL/.test(low.text()) && /PASSWORD/.test(low.text()))
png(low, 'short-login')
const wide = rig(120, 42, 'small')
wide.con.show()
wide.con.login()
await wide.settle()
png(wide, 'wide-login')

// --- logging out --------------------------------------------------------------------

Object.assign(api, { authed: true, hasSavedSession: true, username: 'tester' })
const own = rig(36, 42, 'large')
own.con.show()
await own.settle()
png(own, 'board-keys')
ok('index: WRITE and PROFILE', own.con.top.actions().map(a => a.text).join() === 'WRITE,PROFILE')
await own.tap('act1')
ok('profile: the own card has the logout', own.con.top.title === 'MEMBER' && own.con.top.actions()[0]!.text === 'LOGOUT')
png(own, 'profile')
await own.tap('act0')
ok('logout: the first press asks', signedOut === 0 && own.con.top.actions()[0]!.text === 'CONFIRM')
await own.tap('act0')
ok('logout: the second logs out', signedOut === 1)
wide.con.reset()
await wide.settle()
await wide.tap('me')
ok('wide: the name in the masthead opens the profile', wide.con.top.title === 'MEMBER')
png(wide, 'wide-profile')

// --- the settings ------------------------------------------------------------------

const cfg = rig(36, 60, 'large')
cfg.con.show()
await cfg.settle()
await cfg.tap('tileCONFIG')
ok('config: opens in the console', cfg.con.top.title === 'CONFIG', cfg.con.top.title)
png(cfg, 'config')
await cfg.tap('PHOSPHOR vt320')
ok('config: a key sets its value', values.PHOSPHOR === 'vt320')
await cfg.tap('NOTIFICATIONS')
ok('config: a switch flips', values.NOTIFICATIONS === 'off')
await cfg.tap('keyboard -')
ok('config: a stepper wraps', values.keyboard === 'topre', values.keyboard)
ok('config: only what the console uses', !/FONT|GRID|SCREENSAVER|EXTRA/.test(cfg.text()))
const spot = (r: Rig, id: string) => {
  for (const g of (r.con as any).regions) {
    const h = g.page.hits.find((h: any) => h.id === id)
    if (h) return { x: (g.x + h.x + h.w / 2) * r.term.advance, y: (g.y + h.y - g.scroll + h.h / 2) * r.term.font.cellH }
  }
  throw new Error(id)
}
const fader = cfg.con.press(spot(cfg, 'keys').x, spot(cfg, 'keys').y)!
fader.move(0, -60, 0, 0)
fader.move(0, -200, 0, 0)
ok('config: a fader drags up to the top and stops', values.keys === '100%' && fader.axis === 'y', values.keys)
fader.move(0, 500, 0, 0)
ok('config: and down to off', values.keys === 'off', values.keys)
await cfg.key('Tab')
for (let i = 0; i < 40 && (cfg.con as any).focusId !== 'beeps'; i++) await cfg.key('Tab')
await cfg.key('ArrowRight')
ok('config: Right steps a focused fader', values.beeps === '25%', values.beeps)
await cfg.tap('PHOSPHOR custom')
await cfg.tap('PHOSPHOR tune')
ok('config: a tuned value opens its numbers', cfg.con.top.title === 'CUSTOM')
cfg.con.press(spot(cfg, 'h').x, spot(cfg, 'h').y)!.move(40, 0, 0, 0)
ok('config: a bar drags', knob.h > 133 && Number.isInteger(knob.h), knob.h)
await cfg.settle()
png(cfg, 'config-tune')
await cfg.tap('act0')
ok('config: RESET', knob.h === 133)
await cfg.key('F1')
ok('config: F1 closes it', cfg.con.top.title === 'CYBERSPACE')
wide.con.go('CONFIG')
await wide.settle()
png(wide, 'wide-config')

// --- chess --------------------------------------------------------------------------

Object.assign(api, { authed: true, hasSavedSession: true })
const ch = rig(36, 35, 'large')
ch.con.show()
await ch.settle()
await ch.tap('tileCHESS')
png(ch, 'chess-menu')
const tb = ch.con.table
await ch.tap('PLAY AS1')
await ch.tap('CLOCK3')
await ch.tap('act0')
ok('chess: PLAY starts a game as white with a clock', tb.screen === 'game' && tb.color === 'white' && tb.clock?.white === 300_000)
/** The middle of a square, in pixels of the grid. White at the bottom. */
const sq = (r: Rig, name: string): [number, number] => {
  const g = (r.con as any).regions.find((g: any) => g.page.hits.some((h: any) => h.id === 'board'))
  const h = g.page.hits.find((h: any) => h.id === 'board')
  const w = h.w * r.term.advance, hh = h.h * r.term.font.cellH, size = (r.con.top as any).square(g.page, g.h)
  return [(g.x + h.x) * r.term.advance + (w - size * 8) / 2 + (name.charCodeAt(0) - 97 + 0.5) * size,
    (g.y + h.y - g.scroll) * r.term.font.cellH + (hh - size * 8) / 2 + (8 - Number(name[1]) + 0.5) * size]
}
const touch = async (r: Rig, name: string): Promise<void> => { r.con.press(...sq(r, name)); r.con.tap(...sq(r, name)); await r.settle() }
await touch(ch, 'e2')
ok('chess: a tap picks a piece up', tb.moves.length === 2, tb.moves.length)
png(ch, 'chess-pick')
await touch(ch, 'e2')
ok('chess: a second tap puts it down', !tb.selected)
await touch(ch, 'e2')
await touch(ch, 'e4')
ok('chess: and a tap on a square moves it', tb.history[0] === 'e4', tb.history)
await sleep(420)
await ch.settle()
ok('chess: the machine answers', tb.history.length === 2 && tb.mine, tb.history)
const drag = ch.con.press(...sq(ch, 'g1'))!
drag.move(sq(ch, 'f3')[0] - sq(ch, 'g1')[0], sq(ch, 'f3')[1] - sq(ch, 'g1')[1], 0, 0)
await ch.settle()
png(ch, 'chess-drag')
drag.end!()
ok('chess: a piece can be dragged', tb.history[2] === 'Nf3', tb.history)
ok('chess: a press on an empty square is no drag', ch.con.press(...sq(ch, 'e5')) === null)
ch.con.unpress()
ch.con.go('INDEX')
await sleep(420)
ok('chess: leaving stops the clock and the machine', tb.clock!.running === null && tb.history.length === 3)
await ch.tap('tileCHESS')
await sleep(420)
await ch.settle()
ok('chess: coming back goes on with the game', tb.history.length === 4 && tb.clock!.running === 'white', tb.history)
await ch.tap('act0')
await ch.tap('act0')
ok('chess: QUIT takes two presses', tb.screen === 'menu')
await ch.tap('human')
png(ch, 'chess-lobby')
ok('chess: the players online', /lowtide/.test(ch.text()) && /PLAYING/.test(ch.text()))
await ch.tap('uu1')
png(ch, 'chess-ask')
await ch.tap('ask0')
ok('chess: a challenge waits for its answer', /Waiting for lowtide/.test(ch.text()), ch.text())
room.snap!({ ...snapshot, status: 'active' })
await ch.settle()
ok('chess: and opens the board', tb.mine && !tb.asks.length)
await touch(ch, 'd2')
await touch(ch, 'd4')
ok('chess: a move goes to the room', room.moves.length === 1 && tb.waiting)
ch.con.input('good luck', 9)
await ch.key('Enter')
ok('chess: the chat line', room.said.at(-1) === 'good luck')
png(ch, 'chess-online')
ch.con.go('INDEX')
room.snap!({ ...snapshot, status: 'active', revision: 2, moves: ['d2d4', 'd7d5'] })
await ch.settle()
ok('chess: a move made while away is announced', /lowtide moved/.test(ch.text()))
wide.con.chess()
wide.con.table.want = 'white'
wide.con.table.start()
await wide.settle()
png(wide, 'chess-wide')
await wide.key('ArrowDown')
await wide.key('ArrowUp')
await wide.key('Enter')
ok('chess: the board takes the arrows and Enter', !!(wide.con.top as any).cursor, (wide.con as any).focusId)

// --- a reload ------------------------------------------------------------------------

Object.assign(api, { authed: true, hasSavedSession: true, username: 'tester', userId: 'u-me' })
/** A new console from what the old one stored, by way of JSON as in localStorage. */
const reload = async (r: Rig, as: Record<string, unknown> = {}): Promise<Rig> => {
  const parked = JSON.parse(JSON.stringify(r.con.park()))
  r.con.hide()
  // The page comes up before the session has resumed.
  Object.assign(api, { authed: false, userId: null, username: null })
  const n = rig(r.term.cols, r.term.rows, 'large', parked)
  n.con.show()
  await n.settle()
  ok('reload: the index until the session resumes', n.con.top.title === 'CYBERSPACE' && n.con.park() === null)
  Object.assign(api, { authed: true, userId: 'u-me', username: 'tester', ...as })
  n.con.reset()
  for (let i = 0; i < 6; i++) await n.settle()
  return n
}
const titles = (r: Rig): string => (r.con as any).stack.map((v: any) => v.title).join()

let re = rig(36, 42, 'large')
re.con.show()
re.con.go('FEED')
await re.settle()
for (let i = 0; i < 12; i++) { re.con.scrollBy(20); await re.settle() }
const deep = re.con.top.scroll
re = await reload(re)
ok('reload: the feed at the same row, past its first page', re.con.top.title === 'FEED' && deep > 200 && re.con.top.scroll === deep, [deep, re.con.top.scroll])
re.con.open('feed -p p0')
await re.settle()
re = await reload(re)
ok('reload: a thread over the feed', titles(re) === 'CYBERSPACE,FEED,ENTRY' && /Which drive/.test(re.text()), titles(re))
re.con.back()
await re.settle()
ok('reload: and the feed under it at its row', re.con.top.scroll === deep, re.con.top.scroll)

re.con.open('circ hardware')
await re.settle()
re.con.input('half a li', 9)
re = await reload(re)
ok('reload: the room and the unsent line', /#hardware/.test(re.text()) && re.con.top.text!.value === 'half a li', re.text())
await re.tap('act0')
re = await reload(re)
ok('reload: the room list falls back to its room', re.con.top.title === 'cIRC')

re.con.go('GLOBE')
await re.settle()
await re.tap('next')
await re.tap('next')
re = await reload(re)
ok('reload: the pin on the globe', re.con.top.mark!.join() === 'GLOBE,kestrel', re.con.top.mark)

re.con.go('INDEX')
re.con.files()
await re.settle()
await re.tap('fnotes.txt')
re.con.input('changed', 3)
re = await reload(re)
ok('reload: the editor over its list, with the unsaved text and the caret', titles(re) === 'CYBERSPACE,FILES,EDIT' && re.con.top.text!.value === 'changed' && re.con.top.text!.caret === 3, [titles(re), re.con.top.text])

re.con.chess()
re.con.table.want = 'white'
re.con.table.timeMs = 300_000
re.con.table.start()
await re.settle()
await touch(re, 'e2')
await touch(re, 'e4')
re = await reload(re)
await sleep(420)
await re.settle()
ok('reload: the machine game goes on', re.con.table.history.length === 2 && re.con.table.mine && re.con.table.clock?.running === 'white', re.con.table.history)

const other = await reload(re, { userId: 'u-other', username: 'other' })
ok('reload: another member starts at the index', titles(other) === 'CYBERSPACE' && other.con.table.screen === 'menu', titles(other))
other.con.hide()

// Every key of a row is the same width.
for (const [name, r] of [['narrow', p], ['wide', d]] as const) {
  const nav = (r.con as any).regions.at(-1).page.hits as { w: number }[]
  ok(`${name}: the key row is even`, new Set(nav.map(h => h.w)).size === 1 && nav.reduce((n, h) => n + h.w, 0) === r.term.cols)
}

console.log(fail ? `\n${fail} failed` : '\nall ok')
process.exit(fail ? 1 : 0)
