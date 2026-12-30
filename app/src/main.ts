// Entry point for the web faceplate: wires the CRT canvas, the xterm parser,
// the rate limiter and the keyboard to a kernel booted in this page, then
// drives the whole thing from the render loop.

import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { mount, type CrtScreen } from '@cyberspace/crt'
import { RENDER, GRID } from '@cyberspace/crt/config'
import { Sound } from '@cyberspace/crt/audio'
import { standby, strike, implode, Aborted, type StandbyMenu } from '@cyberspace/crt/effects'
import type { Term } from '@cyberspace/crt/term'
import { bootSequence } from '@cyberspace/crt/boot'
import { loadFamily, loadFallback, familyOf } from '@cyberspace/crt/fonts'
import { Tty, bytes, type Proc, type Kernel } from '@cyberspace/kernel'
import { ApiClient, HomeKey, MAIL_ID, noticeInView, noticeText, openLine, type CsHooks, type InboxService, type Notice } from '@cyberspace/apps'
import { fs } from '@zenfs/core'
import { syncTerm } from './vt'
import { Baud } from './baud'
import { VERSION } from './changelog'
import { API_URL, COLD_AFTER, COLS, CPS, ENV, GRID_SIZE, MAC, MOBILE, PHONE, ROWS, SOUNDS, STORE_PREFIX, TABLET, homeOf, pathOf, setGrid } from './config'
import { store } from './store'
import { grid, withGrid } from './grid'
import { pictureHost, standbyArt } from './image'
import { bootMachine } from './machine'
import { writeMotd } from './motd'
import { ConfigBox, reapplySettings, restoreSettings, settings } from './settings'
import { SettingsSync } from './prefsync'
import { Screensaver } from './saver'
import { Doom } from './doom'
import { doomsdayProgram } from './doomsday'
import { JobPalette } from './palette'
import { Chess } from './chess'
import { PartyKitChessMultiplayer } from '@cyberspace/apps/chess'
import { pieceArt } from './chess/art'
import { ChessEngine } from './chess/engine'
import { Launcher, launchables } from './launcher'
import { NoticeBar } from './bar'
import { Desk, TUBE } from './desk'
import { saverPrefs } from './prefs'
import { Scrollback } from './scrollback'
import { Keyboard } from './input'
import { BIG_H, KeyBar } from './keybar'
import { parseSession, runSession, SESSION_VERSION, type TerminalSession } from './session'
import { armUpdates, rebootOnto, updateWaiting } from './update'

armUpdates()

RENDER.cursor = true
GRID.cols = COLS
GRID.rows = ROWS

const snd = new Sound({ bootupUrl: SOUNDS.bootup })

const api = new ApiClient(API_URL, {
  get: () => localStorage.getItem('csterm.auth'),
  set: v => (v ? localStorage.setItem('csterm.auth', v) : localStorage.removeItem('csterm.auth')),
})
// The home's master key, beside the refresh token: the same trust boundary.
const homeKey = new HomeKey({
  get: () => localStorage.getItem('csterm.homekey'),
  set: v => (v ? localStorage.setItem('csterm.homekey', v) : localStorage.removeItem('csterm.homekey')),
})
// Unsent writing in feed's composers, beside the session: the same store, and
// the factory reset takes it with every other csterm.* key.
const drafts = {
  get: () => localStorage.getItem('csterm.feeddrafts'),
  set: (v: string | null) =>
    (v ? localStorage.setItem('csterm.feeddrafts', v) : localStorage.removeItem('csterm.feeddrafts')),
}
// The last home sync before the session ends; set once the machine is up.
let flushHome: () => Promise<void> = () => Promise.resolve()

api.onAuthChange = user => {
  if (!user) bar.clear()
  desk?.reset()
  const home = homeOf(user)
  ENV.USER = user ?? 'guest'
  ENV.HOME = home
  ENV.PATH = pathOf(home)
  // The running shell keeps its own copy of the environment, so move it too:
  // the prompt is drawn from it on every line, and cwd is the shell's own.
  if (shell) {
    Object.assign(shell.env, { USER: ENV.USER, HOME: home, PATH: ENV.PATH, PWD: home })
    shell.cwd = home
  }
  void writeMotd(user)
}

/** The browser's file chooser. Resolves null when dismissed. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise(done => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.style.display = 'none'
    document.body.appendChild(input)
    const finish = (value: File | null) => { input.remove(); done(value) }
    input.addEventListener('cancel', () => finish(null), { once: true })
    input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true })
    input.click()
  })
}

/**
 * The browser's own download. The object URL is revoked late: the click only
 * starts the save, and revoking in the same tick cancels it in some browsers.
 */
function saveFile(name: string, bytes: Uint8Array, type: string): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

const xt = new Terminal({ cols: COLS, rows: ROWS, scrollback: 1000, allowProposedApi: true })
const ser = new SerializeAddon()
xt.loadAddon(ser)

const scroll = new Scrollback(xt, () => ROWS, snd)
const tx = new Baud(data => { scroll.reset(); xt.write(data) }, CPS, 'char')
// A held key drops its repeat click; instead the screen change the repeat causes
// bleeps. repeatAt is the time of the last auto-repeat keydown, cleared on a
// fresh press, and REPEAT_BLIP_MS is how long after it an echo still counts as
// the repeat's doing (repeats arrive well inside it).
const REPEAT_BLIP_MS = 250
let repeatAt = 0
// Time of the last keydown. The caret is held solid for one blink period after
// it, so a moving cursor is never caught in its off phase.
let keyAt = 0

// Echo is written urgent so keystrokes never queue behind program output. Echo
// during the repeat window is a held key changing the screen, so it bleeps like
// output; a plain keystroke's echo does not, since repeatAt is 0 by then.
const tty = new Tty((data, urgent) => {
  if (urgent) {
    tx.now(data.slice())
    if (repeatAt && performance.now() - repeatAt < REPEAT_BLIP_MS) snd.blip(1400)
  } else {
    tx.write(data.slice())
  }
}, COLS, ROWS)
// Copy and cut reach the system clipboard here; the kernel has no DOM. Paste
// comes back the other way, through the window paste handler below.
tty.clipboard = text => { void navigator.clipboard?.writeText(text) }

xt.onBell(() => { if (!desk?.open) snd.beep(880, 0.09) })
// The reveal blip a kernel program asks for. See OSC_BLIP in kernel/tty.ts.
xt.parser.registerOscHandler(777, data => {
  if (data !== 'blip') return false
  if (!desk?.open) snd.blip(1400)
  return true
})

let halted = false
let killSession: (() => void) | null = null
/** The running shell, for the working directory a parked session keeps. */
let shell: Proc | null = null
/** Resolves once the filesystems are mounted and the kernel is up. */
let up!: () => void
const ready = new Promise<void>(res => { up = res })
/** The kernel, once it is up. Null while it is still booting. */
let machine: Kernel | null = null
/** Non-null only while the cold-boot sequence plays; ^C aborts it. */
let bootAbort: AbortController | null = null
/** Set once the shell is reading the tty. Typing during the boot is discarded. */
let live = false
/** Non-null only while the machine sits in standby; a key or a tap aborts it. */
let standbyAbort: AbortController | null = null

/** What the machine opens into. The last one used is kept, and a warm boot returns to it. */
type Mode = 'console' | 'terminal'
const MODES: Mode[] = ['console', 'terminal']
/** First visit: the console on a phone, the terminal elsewhere. A machine used before there was a choice keeps its terminal. */
const savedMode = store.get('mode', store.get('lastSeen', '') || !MOBILE ? 'terminal' : 'console')
let mode: Mode = savedMode === 'console' ? 'console' : 'terminal'
/** The choice on the standby screen. */
const menu: StandbyMenu = { options: ['CONSOLE', 'TERMINAL'], selected: MODES.indexOf(mode) }
let desk: Desk | null = null
/** The grid standby and the boot sequence draw on: the console's on a phone, else the terminal's. */
let bootTerm: Term | null = null

/** Height in CSS px of a terminal grid cut to the console's size. 0 for the usual 4:3 one. */
let tall = 0
/** That grid as it was cut, with the soft keyboard down. */
let boot = { cols: 0, rows: 0, height: 0 }
let keys: KeyBar | null = null

/** Give the terminal the console's size. Before the shell starts, as the tty is not resized later. */
function matchConsole(s: CrtScreen): void {
  const g = desk?.terminalGrid(PHONE ? BIG_H : 0)
  if (!g) return
  tall = cutTo = g.height
  boot = g
  setGrid(g.cols, g.rows)
  xt.resize(g.cols, g.rows)
  tty.cols = g.cols
  tty.rows = g.rows
  s.term.resize(g.cols, g.rows, g.face)
  s.overrides = TUBE
  const root = document.documentElement
  root.style.setProperty('--tall', `${g.height}px`)
  root.classList.add('tall')
  keys?.showEnter()
}

/** The slot's height the terminal was last cut to, and since when the slot has had another. */
let cutTo = 0
let slotAt = { h: 0, at: 0 }
/** The slot height settles for this long before a new cut, as the soft keyboard slides in. */
const SETTLE_MS = 120

/**
 * Cut the console-sized terminal to the room above the soft keyboard, for a
 * program that takes a new size (edit, directory). For any other it goes back
 * to the boot size and followCaret() moves it.
 */
function fitTerminal(s: CrtScreen, now: number): void {
  if (!PHONE || desk?.open || grid.locked) return
  const room = canvas.parentElement!.clientHeight
  if (room !== slotAt.h) { slotAt = { h: room, at: now }; return }
  if (now - slotAt.at < SETTLE_MS) return
  const want = tty.resizable ? Math.min(boot.height, room) : boot.height
  if (want === cutTo) return
  const rows = Math.max(8, Math.floor(boot.rows * want / boot.height))
  cutTo = tall = want
  xt.resize(boot.cols, rows)
  s.term.resize(boot.cols, rows, canvas.clientWidth / want)
  document.documentElement.style.setProperty('--tall', `${want}px`)
  setGrid(boot.cols, rows)
  tty.resize(boot.cols, rows)
}

/** With the soft keyboard up, move the console-sized terminal so the caret shows, or its middle without one. */
let shift = 0
function followCaret(s: CrtScreen): void {
  const room = canvas.parentElement!.clientHeight
  const over = PHONE && tall && !desk?.open ? Math.max(0, tall - room) : 0
  const at = s.term.showCursor ? (s.term.cy + 1) / s.term.rows * tall - room * 0.7 : over / 2
  const to = Math.round(Math.max(0, Math.min(over, at)))
  if (to === shift) return
  shift = to
  canvas.style.transform = to ? `translateY(${-to}px)` : ''
}

/** Show the console and boot into it from now on. */
function openConsole(): void {
  mode = 'console'
  store.set('mode', mode)
  void desk?.show()
}

/**
 * A key or a press in standby. C and T choose, the arrows and Tab move, and any
 * other key or a press off the menu takes the option already selected.
 *
 * A phone has no key bar during the boot sequence, so there a press skips it, as ^C does.
 */
function powerOn({ key, press }: { key?: string; press?: PointerEvent }): boolean {
  if (!standbyAbort) {
    if (!press || !bootAbort || !desk?.staged) return false
    bootAbort.abort()
    return true
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Tab') {
    menu.selected = key === 'ArrowLeft' ? 0 : key === 'ArrowRight' ? 1 : 1 - menu.selected
    menu.redraw?.()
    return true
  }
  const letter = key?.toLowerCase()
  if (letter === 'c') menu.selected = 0
  else if (letter === 't') menu.selected = 1
  else if (press) {
    const b = canvas.getBoundingClientRect()
    const p = screen.crt.locate((press.clientX - b.left) / b.width, (press.clientY - b.top) / b.height) as { x: number; y: number }
    const term = bootTerm ?? screen.term as Term
    const at = menu.at?.(
      Math.floor((p.x * term.w - term.padX) / term.advance), Math.floor((p.y * term.h - term.padY) / term.font.cellH)) ?? -1
    if (at >= 0) menu.selected = at
  }
  mode = MODES[menu.selected]!
  store.set('mode', mode)
  standbyAbort.abort()
  return true
}

let screen!: CrtScreen
let config: ConfigBox | null = null
let saver: Screensaver | null = null
let doom: Doom | null = null
let palette: JobPalette | null = null
let chess: Chess | null = null
/** Whether the notice bar was painted over Chess on the last frame. */
let barOverChess = false
let launcher: Launcher | null = null
/** The notification service, once the kernel has made it. */
let inbox: InboxService | null = null
/** Home mount and first sync after a login in the console. Null while the kernel boots, which runs both itself. */
let afterLogin: CsHooks['onAuth'] | null = null
const bar = new NoticeBar(
  MAC ? 'CMD-I' : 'CTRL-I',
  // circ's mention tone.
  () => snd.blip(2500, 0.06),
  () => store.get('notices', 'on') !== 'off',
)

/** A notice from the service goes on the bar with the line that opens it, unless the program in front already shows it. */
function announce(n: Notice): void {
  if (!desk?.open && noticeInView(n, machine?.jobs.fg?.line ?? null)) return
  void openLine(api, n).then(line => {
    const seen = line && !n.id.startsWith(MAIL_ID) ? () => {
      inbox?.seen()
      void api.patch(`/v1/notifications/${encodeURIComponent(n.id)}`, {}).catch(() => {})
    } : undefined
    if (desk?.open) {
      if (store.get('notices', 'on') !== 'off') desk.announce(n, noticeText(n), line, seen)
      return
    }
    bar.show({
      text: noticeText(n),
      line: line ?? 'inbox',
      // A C-Mail notice has no row on the server; cmail clears its own count.
      onOpen: seen,
    })
  })
}

/** The inbox chord: the bar's target while it is up, else the inbox itself. */
function openInbox(): void {
  if (!machine || !live || halted) return
  const item = bar.take()
  if (item?.line === 'chess') {
    item.onOpen?.()
    snd.tick()
    return
  }
  if (!api.authed) return
  item?.onOpen?.()
  snd.tick()
  void machine.jobs.switchTo({ launch: item?.line ?? 'inbox' })
}
/** Time of the last key or pointer press, for the idle screensaver. */
let lastActive = Date.now()

const keyboard = new Keyboard({
  tty,
  tx,
  snd,
  scroll,
  config: () => config,
  palette: () => palette,
  inbox: openInbox,
  // The console covers the terminal and everything drawn on it. Then the config
  // box and the switcher: they open over Chess.
  overlay: () => (desk?.open ? desk : config?.open ? config : palette?.open ? palette : chess?.open ? chess : doom?.open ? doom : saver?.open ? saver : launcher?.open ? launcher : null),
  activity: () => { lastActive = Date.now() },
  skipBoot: () => {
    if (!bootAbort) return false
    bootAbort.abort()
    return true
  },
  powerOn,
  live: () => live,
  // A fresh press clears the window, so its echo does not bleep; a repeat opens
  // it, so the echo it causes does.
  markRepeat: repeat => {
    keyAt = performance.now()
    repeatAt = repeat ? keyAt : 0
  },
})

/** Resolves once the rate limiter has released everything queued. */
function waitForDrain(): Promise<void> {
  return new Promise(res => {
    const poll = () => (tx.idle ? res() : setTimeout(poll, 60))
    poll()
  })
}

// --- halt and reboot ----------------------------------------------------------

const sleep = (ms: number) => new Promise<void>(res => setTimeout(res, ms))

async function shutdownProgram(p: Proc): Promise<number> {
  p.out('\nTHE SYSTEM IS HALTED\n')
  await flushHome()
  await waitForDrain()
  halted = true
  live = false
  await withGrid(() => implode(screen.term, snd))
  machine?.jobs.killAll()
  killSession?.()
  return 0
}

/** One raw keypress. True on y or Y; anything else, EOF or ^C is no. */
async function confirm(p: Proc, prompt: string): Promise<boolean> {
  const t = p.tty
  if (!t) return false
  p.out(prompt)
  await waitForDrain()
  t.setRaw()
  try {
    const chunk = await p.stdin.read()
    const ch = chunk ? String.fromCharCode(chunk[0]) : ''
    t.echo(ch >= ' ' ? ch + '\n' : '\n')
    return ch === 'y' || ch === 'Y'
  } finally {
    t.setCooked()
  }
}

/**
 * Factory state for a guest: every csterm.* key in localStorage, the OPFS home,
 * the service worker and its caches. Members log out first; their home is
 * theirs and the saved session would only be resumed.
 */
async function resetProgram(p: Proc): Promise<number> {
  if (api.authed) { p.err('reset: not while logged in\n'); return 1 }
  if (!(await confirm(p, 'Erase this machine and start as new? (y/N) '))) return 1
  p.out('ERASING ...\n')
  await waitForDrain()
  halted = true
  live = false
  for (const k of Object.keys(localStorage)) if (k.startsWith(STORE_PREFIX)) localStorage.removeItem(k)
  // keys() is missing from the DOM lib types, though every OPFS browser has it.
  const root = await navigator.storage.getDirectory() as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }
  for await (const name of root.keys()) await root.removeEntry(name, { recursive: true }).catch(() => {})
  for (const r of await navigator.serviceWorker?.getRegistrations() ?? []) await r.unregister()
  for (const c of await caches.keys()) await caches.delete(c)
  await withGrid(() => implode(screen.term, snd))
  location.reload()
  return 0
}

/** config(1): the F1 box. Keys reach it through the overlay route, not the pty. */
async function configProgram(p: Proc): Promise<number> {
  if (!p.tty) { p.err('config: not a tty\n'); return 1 }
  await waitForDrain()
  if (!config || grid.locked) { p.err('config: screen busy\n'); return 1 }
  config.toggle()
  await config.closed()
  return 0
}

/** console(1): the console in place of the terminal. The shell keeps running under it. */
async function consoleProgram(p: Proc): Promise<number> {
  if (!p.tty) { p.err('console: not a tty\n'); return 1 }
  await waitForDrain()
  openConsole()
  return 0
}

/** launch(1): the program list. The choice runs as its own job after this one exits. */
async function launchProgram(p: Proc): Promise<number> {
  if (!p.tty) { p.err('launch: not a tty\n'); return 1 }
  const programs = await launchables(p, api.authed)
  await waitForDrain()
  if (!launcher || grid.locked) { p.err('launch: screen busy\n'); return 1 }
  const line = await launcher.pick(programs)
  if (line) p.kernel.jobs.launchAfter(line)
  return 0
}

/** screensaver(1): the picker. Keys reach it through the overlay route, not the pty. */
async function chessProgram(p: Proc): Promise<number> {
  if (!p.tty) { p.err('chess: not a tty\n'); return 1 }
  if (!chess || chess.open || grid.locked) { p.err('chess: screen busy\n'); return 1 }
  await waitForDrain()
  const game = chess
  // The switcher stops the job: Chess hides and keeps its games. A kill closes it.
  p.onStop = () => game.suspend()
  p.onCont = () => game.resume()
  const kill = () => game.close()
  p.signal.addEventListener('abort', kill, { once: true })
  await game.play()
  p.signal.removeEventListener('abort', kill)
  return 0
}

async function screensaverProgram(p: Proc): Promise<number> {
  if (!p.tty) { p.err('screensaver: not a tty\n'); return 1 }
  await waitForDrain()
  await saver?.pick()
  return 0
}

async function rebootProgram(p: Proc): Promise<number> {
  p.out('\nThe system is going down for reboot NOW.\n')
  p.out('SHUTTING DOWN ...\n')
  await waitForDrain()
  await sleep(300)
  p.out('SYNCING BUILD ...\n')
  await flushHome()
  await waitForDrain()
  snd.beep(880, 0.08)
  await sleep(400)
  halted = true
  live = false
  await withGrid(() => implode(screen.term, snd))
  coldReboot()
  return 0
}

/** Reload into a cold boot, without the parked session. */
function coldReboot(): void {
  halted = true
  live = false
  machine?.jobs.killAll()
  // Drop the mark that would make the reload a warm boot.
  store.remove('lastSeen')
  rebootOnto()
}

// --- the parked session -------------------------------------------------------

/** Scrollback rows stored with a parked session, out of the 1000 xterm keeps. */
const SESSION_SCROLLBACK = 200

/**
 * Store the current screen and resume point so a refresh comes back to it.
 *
 * Called on the way out rather than on a timer: the screen changes on every
 * keystroke, and nothing needs saving that is not already rendered.
 */
function saveSession(): void {
  if (halted) store.remove('console.parked')
  else {
    desk?.park()
    // The boot after a long visit is warm too: COLD_AFTER counts from here.
    if (live) store.set('lastSeen', String(Date.now()))
  }
  // Halted, or never booted. Removing the key stops a stale session making the
  // next reboot look like a flicker.
  if (halted || !machine || !shell) {
    store.remove('session')
    return
  }
  const blob: TerminalSession = {
    v: SESSION_VERSION,
    at: Date.now(),
    uid: api.userId ?? '',
    // excludeAltBuffer stores the shell scrollback underneath a full-screen
    // program rather than the program's own painting, which comes back when
    // the resume line runs the program again.
    grid: GRID_SIZE,
    screen: ser.serialize({
      scrollback: SESSION_SCROLLBACK,
      excludeAltBuffer: true,
      excludeModes: true,
    }),
    cwd: shell.env.PWD || ENV.HOME,
    ...machine.jobs.park(),
  }
  try {
    store.set('session', JSON.stringify(blob))
  } catch {
    // Storage quota, or private mode. A session that cannot be saved is a cold boot.
    store.remove('session')
  }
}

/** The parked session, or null to come up clean. */
function loadSession(): TerminalSession | null {
  let raw: unknown = null
  try {
    raw = JSON.parse(store.get('session', 'null'))
  } catch {
    return null
  }
  return parseSession(raw, api.userId ?? '', Date.now())
}

// --- boot --------------------------------------------------------------------

let last = 0

const program = {
  async init(s: CrtScreen): Promise<void> {
    screen = s
    // After a new font, and after a new grid size.
    const applied = [() => void writeMotd(api.username), () => location.reload()] as const
    const online = new PartyKitChessMultiplayer({
      // Dev uses the live world Worker too, so local and deployed terminals share one lobby.
      baseUrl: 'https://world.cyberspace.online',
      token: () => api.token(),
      profile: () => (api.userId
        ? { userId: api.userId, username: api.username ?? undefined, displayName: api.username ?? undefined }
        : null),
    })
    desk = new Desk({
      screen, snd, api, homeKey,
      signedIn: () => { void Promise.resolve(afterLogin?.(api.username)).catch(() => {}) },
      // The order of logout(1): the last sync needs the token, and the key goes with the session.
      signOut: async () => {
        machine?.jobs.killAll()
        await flushHome().catch(() => {})
        homeKey.clear()
        api.logout()
      },
      files: {
        home: () => homeOf(api.username),
        list: async dir => {
          await ready
          const names = await fs.promises.readdir(dir)
          return Promise.all(names.map(async name => {
            const st = await fs.promises.stat(`${dir}/${name}`)
            return { name, dir: st.isDirectory(), size: st.size, at: st.mtimeMs }
          }))
        },
        read: async path => await fs.promises.readFile(path, 'utf8') as string,
        write: (path, text) => fs.promises.writeFile(path, text),
      },
      chess: { online, player: () => new ChessEngine(), pieces: pieceArt },
      inbox: () => inbox,
      launch: launchLine,
      busy: () => !!machine?.jobs.fg,
      settings: () => settings(s, snd, ...applied),
      wake: () => keyboard.wake(),
      onSwitch: (up, typing) => {
        document.documentElement.classList.toggle('console', up)
        // Under a console boot the key bar has an Enter, so only an editor raises the soft keyboard.
        keyboard.softInput(!up, !tall || typing)
      },
    }, document.getElementById('slot')!)
    void snd.load()
    void loadFallback(s.term)

    restoreSettings(s, snd)
    // A warm reload: pagehide parks the session, and it resumes at the new size.
    config = new ConfigBox(s, snd, ...applied)
    // A pull during the boot animation waits for it: a font swap changes the
    // cell size under a sequence laid out for the old one.
    let booted!: () => void
    const bootDone = new Promise<void>(res => { booted = res })
    new SettingsSync(api, async () => {
      await bootDone
      await reapplySettings(s, snd)
      void writeMotd(api.username)
    })
    saver = new Screensaver(s, snd, () => halted || !live)
    doom = new Doom(s, snd, waitForDrain)
    launcher = new Launcher(s, snd)
    chess = new Chess(s, snd, online, invite => {
      const from = invite.fromName || invite.fromUserId
      if (desk?.open) {
        // The console has a table of its own.
        chess?.forget(invite.inviteId)
        desk.invited(invite)
        return
      }
      bar.show({
        text: `${from} wants to play Chess`,
        line: 'chess',
        onOpen: () => chess?.openInvite(invite),
      })
    }, {
      covered: () => !!config?.open || !!palette?.open,
      foreground: () => void machine?.jobs.switchTo({ launch: 'chess' }),
      background: () => void machine?.jobs.switchTo('shell'),
    })
    palette = new JobPalette(s, snd, () => machine, {
      badge: name => !inbox ? 0 : name === 'inbox' ? inbox.total : name === 'cmail' ? inbox.mail : 0,
      authed: () => api.authed,
      config: () => config?.toggle(),
      console: openConsole,
    })
    // The idle timer. Coarse on purpose: the timeout is in minutes.
    setInterval(() => {
      const prefs = saverPrefs()
      if (!prefs.enabled || saver?.open || desk?.open) return
      if (Date.now() - lastActive >= Math.max(1, prefs.minutes) * 60_000) void saver?.start()
    }, 5000)

    // Cold start: first visit, or away longer than COLD_AFTER.
    const cold = Date.now() - Number(store.get('lastSeen', '0')) > COLD_AFTER
    // On a phone standby and the boot fill the screen as the console does. A warm boot into the console does everywhere.
    const staged = (cold ? PHONE : mode === 'console') ? desk.stage() : null

    // Load the saved font before the first paint, so no frame renders in the default.
    const savedFont = store.get('font', 'terminus-8x16')
    if (savedFont !== 'terminus-8x16') {
      await loadFamily(s.term, familyOf(savedFont)).catch(() => {})
      s.crt.setSource(s.term.w, s.term.h)
    }

    // The kernel boots while the animation plays. bootMachine never touches the grid.
    const kernelP = bootMachine({
      api,
      homeKey,
      snd,
      host: {
        shutdown: shutdownProgram, reboot: rebootProgram, reset: resetProgram, screensaver: screensaverProgram,
        doom: p => doom!.run(p), chess: chessProgram, config: configProgram, launch: launchProgram, console: consoleProgram,
        doomsday: doomsdayProgram({ screen: s, snd, tx, drained: waitForDrain, reboot: coldReboot }),
      },
      // Image decoding is faceplate-only, and the metrics depend on the font
      // loaded right now, which F1 can change under a running program.
      pictures: () => pictureHost(s.term),
      face: s.term,
      pickFile,
      saveFile,
      drafts,
      onHome: flush => { flushHome = flush },
      onLogin: after => { afterLogin = after },
      onInbox: svc => {
        inbox = svc
        svc.hooks.onNotice = announce
      },
    })
    // A kernel that fails while the animation plays would otherwise surface
    // only after standby ends on a keypress. Cut the animation; the await
    // below rethrows into the fault report.
    kernelP.catch(() => { standbyAbort?.abort(); bootAbort?.abort() })
    // Resumed under the boot animation, capped at 5s so a dead network cannot
    // hold up the prompt.
    const resumed = api.hasSavedSession
      ? Promise.race([api.resume(), new Promise<null>(res => setTimeout(() => res(null), 5000))])
      : Promise.resolve(null)

    const term = bootTerm = await staged ?? s.term as Term
    if (cold) {
      const gate = new AbortController()
      const abort = new AbortController()
      standbyAbort = gate
      // One lock across standby and the boot: unlocking between them would let
      // a few frames of pty sync and a blinking cursor onto a dark screen.
      await withGrid(async () => {
        // Standby until a choice is made. An AudioContext unlocks only on a user
        // gesture, so a cold boot taken unprompted plays none of its sequence.
        // The picture takes two thirds of the free rows; the four rows of text and the four of the menu sit under it.
        // The console's grid has square pixels, so its pictures are not stretched.
        const face = desk?.staged ? { font: term.font, advance: term.advance, stretch: 1 } : s.term
        const grid = await standbyArt(face, '/standby.png', term.cols, Math.floor((term.rows - 10) * 2 / 3)).catch(() => undefined)
        await standby(term, gate.signal, grid?.art, menu)
        grid?.release()
        standbyAbort = null
        // The console opens at once; the boot sequence belongs to the terminal.
        if (mode === 'terminal') bootAbort = abort
        await snd.unlock()
        snd.powerOn()
        if (mode === 'console') return
        void snd.bootup()
        try {
          await strike(term, snd, abort.signal)
          await bootSequence(term, snd, abort.signal, { version: VERSION, tty: { cols: COLS, rows: ROWS } })
        } catch (err) {
          if (!(err instanceof Aborted)) throw err
          // Aborted by ^C rather than failed: stop the chime and clear to the prompt.
          snd.stopBootup()
          term.clear()
        }
      })
      standbyAbort = null
      bootAbort = null
    } else {
      // Warm boot: no strike. The flash belongs to the power-on sequence only.
      snd.powerOn()
    }
    store.set('lastSeen', String(Date.now()))
    booted()
    // Before the session resumes: the board says so while it waits.
    if (mode === 'console') {
      void desk?.show()
      matchConsole(s)
    } else if (desk?.staged) desk.unstage()
    else keyboard.softInput(true)

    const kernel = await kernelP
    // The identity must resolve before loadSession runs: a parked scrollback is
    // restored only for the member it was saved by.
    await resumed
    await writeMotd(api.username)
    machine = kernel
    up()

    // Dev-only debug handle. A production page shares its realm with untrusted
    // user programs, so a live reference here is reachable by any of them; api
    // holds the session token and is left off even in dev.
    if (import.meta.env.DEV) {
      ;(globalThis as Record<string, unknown>).cs = {
        kernel, fs, tty, snd, screen, tx, xt, saver,
        dbg: {
          get lock() { return grid.locked },
          get halted() { return halted },
          get update() { return updateWaiting() },
        },
      }
    }

    const parked = loadSession()
    // A screen saved at another grid size rewraps badly, so it is dropped; the cwd and jobs are kept.
    const saved = parked && parked.grid && parked.grid !== GRID_SIZE ? { ...parked, screen: '' } : parked
    if (saved) {
      // Written straight to the parser, bypassing the rate limiter: restoring a
      // screen is a repaint, not program output.
      xt.write(saved.screen + '\r\x1b[2K')
      kernel.jobs.device(tty)
      kernel.jobs.restore(saved.jobs, saved.fg)
    }
    void runSession({
      kernel,
      tty,
      halted: () => halted,
      drained: waitForDrain,
      arrival: mode => { tx.mode = mode },
      open: () => { live = true },
      onShell: (p, kill) => { shell = p; killSession = kill },
    }, saved)
  },

  frame(s: CrtScreen, t: number): void {
    desk?.frame(performance.now())
    if (tall) {
      fitTerminal(s, performance.now())
      followCaret(s)
    }
    // `t` is seconds since boot; Baud.drain takes milliseconds.
    const dt = last ? (t - last) * 1000 : 0
    last = t
    if (!grid.locked && !halted) {
      // drain() returns program output only, so echo does not trigger the blip.
      if (tx.drain(dt) > 0 && !desk?.open) snd.blip(1400)
      scroll.clamp()
      syncTerm(xt, s.term, scroll.back)
      if (live && scroll.back === 0) bar.paint(s.term, performance.now())
      barOverChess = false
      // The render loop writes showCursor from RENDER.cursor every frame, so
      // this assignment is what lets a full-screen program hide the caret. It is
      // also hidden while scrolled back, where it would not mark the input point.
      s.term.showCursor = RENDER.cursor && tty.caret && scroll.back === 0
      // Overrides this frame's blink phase; the loop resumes its own afterwards.
      if (performance.now() - keyAt < RENDER.blinkMs) s.term.cursorVisible = true
    } else if (live && chess?.open && !config?.open && !palette?.open) {
      // The bar paints over row 0 of Chess every frame. Chess repaints the row when the bar goes down.
      const up = bar.paint(s.term, performance.now())
      if (barOverChess && !up) chess.redraw()
      barOverChess = up
    }
  },

  key(_s: unknown, e: KeyboardEvent): void {
    keyboard.key(e)
  },

  keyUp(_s: unknown, e: KeyboardEvent): void {
    keyboard.keyUp(e)
  },
}

// rAF stops in a hidden tab, and xterm parses writes asynchronously, so the grid
// trails the parser by a tick. This interval keeps both advancing while hidden.
setInterval(() => {
  if (!document.hidden || grid.locked || halted || !screen) return
  tx.drain(1000)
  syncTerm(xt, screen.term, scroll.back)
  if (live && scroll.back === 0) bar.paint(screen.term, performance.now())
}, 1000)

// Safari and mobile do not fire beforeunload, so pagehide is the reliable exit
// event. visibilitychange also covers a backgrounded tab discarded without
// being shown again.
window.addEventListener('pagehide', saveSession)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveSession()
})

window.addEventListener('paste', e => {
  // The console's own input takes the paste.
  if (desk?.open) return
  const text = e.clipboardData?.getData('text')
  if (!text) return
  e.preventDefault()
  keyboard.paste(text)
})
// Copy and cut are handled from the keyboard, through tty.copy above. The screen
// is a canvas with no DOM selection, so the browser's own copy would overwrite
// the clipboard with an empty string; refuse it and let the tty path write.
window.addEventListener('copy', e => { if (!desk?.open) e.preventDefault() })
window.addEventListener('cut', e => { if (!desk?.open) e.preventDefault() })
// iPad Safari fires no paste event unless an editable element has focus, and
// the tablet wires no soft-keyboard field. A hidden field holds focus so Cmd+V
// raises the paste event above; keys still bubble to the window handler, and
// the field itself takes no text. With a hardware keyboard attached iPadOS
// shows no on-screen keyboard for it.
if (TABLET) {
  const field = document.createElement('textarea')
  field.setAttribute('autocapitalize', 'off')
  field.setAttribute('autocomplete', 'off')
  field.setAttribute('autocorrect', 'off')
  field.setAttribute('spellcheck', 'false')
  field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none'
  document.body.appendChild(field)
  field.addEventListener('beforeinput', e => e.preventDefault())
  const focus = (): void => { if (!desk?.open) field.focus() }
  field.addEventListener('blur', () => setTimeout(focus, 0))
  window.addEventListener('pointerup', focus)
  field.focus()
}

const canvas = document.getElementById('tube') as HTMLCanvasElement

/** Start a line as a job for the console. False while no shell is reading. */
function launchLine(line: string): boolean {
  if (!machine || !live || halted) return false
  void machine.jobs.switchTo({ launch: line })
  return true
}

try {
  // Off until the terminal is chosen; see softInput().
  keyboard.softInput(false)
  await mount(canvas, program)
  if (PHONE) {
    document.documentElement.classList.add('phone')
    keys = new KeyBar(document.getElementById('keys')!, keyboard, {
      screen: () => {
        const buf = xt.buffer.active
        const top = buf.baseY - scroll.back
        const rows: string[] = []
        for (let y = top; y < top + ROWS; y++) rows.push(buf.getLine(y)?.translateToString(true) ?? '')
        return rows.join('\n').trimEnd()
      },
      paste: text => keyboard.paste(text),
    })
    keyboard.wireSoftKeyboard(document.getElementById('slot')!, () => keys!.takeCtrl())
    if (tall) keys.showEnter()
  } else canvas.addEventListener('pointerdown', e => { saver?.stop(); keyboard.pointer(e) })
} catch (err) {
  const fault = document.getElementById('fault')!
  fault.style.display = 'block'
  fault.textContent = 'THE TUBE DID NOT COME UP\n\n' + String((err as Error)?.stack ?? err)
  document.getElementById('screen')!.style.display = 'none'
}
