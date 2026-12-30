// Boots the kernel: registers every program, mounts the filesystems, and seeds
// the files a fresh machine needs.

import { InMemory, fs } from '@zenfs/core'
import { Kernel, mountAll, type Program } from '@cyberspace/kernel'
import { coreutils, sudoProgram } from '@cyberspace/coreutils'
import { shellMain } from '@cyberspace/shell'
import {
  type ApiClient, circProgram, cmailProgram, feedProgram, globeProgram, directoryProgram, cyberspacePrograms, registryPrograms,
  mountPages, umountPages, syncHome, syncedPaths, syncProgram, InboxService, inboxProgram, wardialProgram,
  type CsHooks, type DraftStore, type HomeKey,
} from '@cyberspace/apps'
import { jsFileHandler } from '@cyberspace/compat'
import type { Sound } from '@cyberspace/crt/audio'
import { metricsOf, type ChatPictures, type TermMetrics } from './image'
import { viewProgram } from './view'
import { downloadProgram, type SaveFile } from './download'
import { OpfsHome } from './opfs'
import { changelog, VERSION } from './changelog'
import { ENV, HOME, IMAGE_HOSTS, RTDB_URL, homeOf } from './config'
import { motdNotes, motdPictures, writeMotd } from './motd'
import { installSkel } from './skel'
import { installBin } from './bin'

/** Where JS programs' localStorage files are kept. */
const STORE_DIR = (user: string | null): string => `${homeOf(user)}/.local/share`
const storePath = (user: string | null, name: string): string => `${STORE_DIR(user)}/${name}.json`

/** Programs the faceplate must supply, because they end the session. */
export interface HostPrograms {
  shutdown: Program
  reboot: Program
  /** Guest only, unlisted: wipe every trace of the machine on this browser. */
  reset: Program
  /** The saver picker. Lives on the faceplate: it draws on the CRT grid, not the pty. */
  screensaver: Program
  /** Writes the CRT framebuffer directly and needs key releases, so it lives on the faceplate. */
  doom: Program
  /** Chess, drawn on the CRT grid. Exits when the game screen closes. */
  chess: Program
  /** Opens the F1 config box, which draws on the CRT grid. */
  config: Program
  /** The program list, drawn on the CRT grid like the CMD-K switcher. */
  launch: Program
  /** Shows the console in place of the terminal. */
  console: Program
  /** `sudo rm -rf /`. Run only by sudo(1), not registered as a command. */
  doomsday: Program
}

export interface MachineDeps {
  api: ApiClient
  /** The home's master key, kept by the host beside the session. */
  homeKey: HomeKey
  snd: Sound
  host: HostPrograms
  /**
   * One picture scope per program run. Image decoding needs the DOM, so a host
   * without it (an ssh host, for example) omits this and attachments are named
   * in text rather than drawn. See image.ts.
   */
  pictures?: () => ChatPictures
  /** The face, for programs that draw dots and need its cell shape. See image.ts metricsOf. */
  face?: TermMetrics
  /** The host's file chooser, for upload(1) and import(1). Without it both exit 1 with `no file chooser`. */
  pickFile?: (accept: string) => Promise<File | null>
  /** The host's file save, for download(1). Absent on a host without one. */
  saveFile?: SaveFile
  /** Where feed keeps unsent writing. Absent on a host with no store, and drafts then end with the page. */
  drafts?: DraftStore
  /** Receives the bounded final home sync, for shutdown and reboot. */
  onHome?: (flush: () => Promise<void>) => void
  /** Receives the notification service, for the notice bar and the switcher's counts. */
  onInbox?: (inbox: InboxService) => void
  /** Receives what login(1) runs once a login is complete, for a login made outside the shell. */
  onLogin?: (after: NonNullable<CsHooks['onAuth']>) => void
}

/** Register every program. A later registration replaces an earlier one of the same name. */
function registerPrograms(kernel: Kernel, { api, homeKey, snd, host, pictures, face, saveFile, drafts }: MachineDeps, hooks: CsHooks, inbox: InboxService): void {
  kernel.registerAll(coreutils)
  kernel.register('sudo', sudoProgram(host.doomsday))
  kernel.register('sh', shellMain)
  kernel.register('changelog', changelog)
  kernel.register('shutdown', host.shutdown)
  kernel.register('reboot', host.reboot)
  kernel.register('reset', host.reset)
  kernel.register('screensaver', host.screensaver)
  kernel.register('doom', host.doom)
  kernel.register('chess', host.chess)
  kernel.register('config', host.config)
  kernel.register('launch', host.launch)
  kernel.register('console', host.console)
  // A program's localStorage is a file in the home, so it syncs with it. JS
  // programs get it through the compat host; directory keeps its sort there.
  const storage = {
    load: async (name: string): Promise<Record<string, string>> => {
      const text = await fs.promises.readFile(storePath(api.username, name), 'utf8').catch(() => '')
      return text ? JSON.parse(text) as Record<string, string> : {}
    },
    save: async (name: string, data: Record<string, string>): Promise<void> => {
      const path = storePath(api.username, name)
      await fs.promises.mkdir(STORE_DIR(api.username), { recursive: true })
      await fs.promises.writeFile(path, JSON.stringify(data))
    },
  }
  // Registered after coreutils so the network whoami, which reports the logged-in
  // user, replaces the local one.
  // The chat screens request sounds through this; they hold no audio bus themselves.
  const chatSnd = {
    tick: () => snd.tick(),
    beep: (hz?: number, dur?: number) => snd.beep(hz, dur),
    blip: (hz?: number, dur?: number, jitter?: number) => snd.blip(hz, dur, jitter),
    seek: (count?: number) => snd.seek(count),
  }
  kernel.registerAll(cyberspacePrograms(api, hooks, chatSnd))
  kernel.register('circ', circProgram(api, RTDB_URL, chatSnd, pictures))
  kernel.register('cmail', cmailProgram(api, RTDB_URL, chatSnd, pictures))
  kernel.register('feed', feedProgram(api, chatSnd, pictures, drafts))
  kernel.register('inbox', inboxProgram(api, chatSnd, () => inbox))
  kernel.register('wardial', wardialProgram(chatSnd))
  if (face && pictures) {
    const world = () => fetch('/world.bin').then(r => {
      if (!r.ok) throw new Error(String(r.status))
      return r.arrayBuffer()
    }).then(b => new Uint8Array(b))
    const metrics = () => metricsOf(face)
    const tiny = () => face.fallback ?? undefined
    kernel.register('globe', globeProgram(api, { world, metrics, tiny, pixels: pictures }, chatSnd))
  }
  if (pictures) kernel.register('view', viewProgram(pictures))
  if (pictures) kernel.register('directory', directoryProgram(api, pictures, chatSnd, storage))
  if (saveFile) kernel.register('download', downloadProgram(saveFile))
  kernel.registerAll(registryPrograms(api, chatSnd))
  kernel.register('sync', syncProgram(api, homeKey))

  // JS programs, dispatched by what their default export turns out to be:
  // a function runs as a process, an object with run() on the grid.
  kernel.fileHandlers.push(jsFileHandler({
    username: () => api.username ?? ENV.USER,
    version: VERSION,
    pictures,
    storage,
    api: {
      get: path => api.get(path),
      post: (path, body) => api.post(path, body),
      del: path => api.delete(path),
    },
    snd: {
      blip: (hz, dur, jitter) => snd.blip(hz, dur, jitter),
      beep: (freq, dur) => snd.beep(freq, dur),
      tick: () => snd.tick(),
      seek: n => snd.seek(n),
      hiss: (dur, gain) => snd.hiss(dur, gain),
      degauss: () => snd.degauss(),
      postBeep: (freq, dur) => snd.postBeep(freq, dur),
    },
    // On the beeps bus, as doom's sound is.
    audio: {
      graph: () => snd.graph('beeps'),
      enabled: () => snd.enabled,
      unlock: () => snd.unlock(),
    },
    feed: {
      page: async (limit = 10) => {
        const posts = await api.get<Record<string, unknown>[]>(`/v1/posts?limit=${Math.min(50, limit)}`)
        return posts.map(post => ({
          username: post.authorUsername ?? '?',
          title: post.title ?? '',
          words: typeof post.content === 'string' ? post.content.split(/\s+/).filter(Boolean).length : 0,
          replies: post.replyCount ?? post.repliesCount ?? 0,
          at: post.createdAt,
        }))
      },
    },
    image: async (url: string): Promise<Uint8Array> => {
      let u: URL
      try { u = new URL(url) } catch { throw new Error('image: bad url') }
      if (u.protocol !== 'https:') throw new Error('image: https only')
      const host = u.hostname.toLowerCase()
      if (!IMAGE_HOSTS.some(s => host === s || host.endsWith('.' + s))) {
        throw new Error(`image: host not allowed (${host})`)
      }
      const res = await fetch(u.href, { mode: 'cors' })
      if (!res.ok) throw new Error(`image ${res.status}`)
      return new Uint8Array(await res.arrayBuffer())
    },
  }))
}

/**
 * Fetch the wasm programs into /bin. Runs in the background; failures are
 * ignored.
 *
 * Fetched rather than bundled: megabytes of wasm in the JS bundle would be
 * paid for on every boot. The service worker precaches them, so an offline
 * machine has them.
 */
async function seedCargo(): Promise<void> {
  const install = (name: string, links: string[] = []): Promise<void> =>
    fetch(`/wasm/${name}.wasm`)
      .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then(buf => fs.promises.writeFile(`/bin/${name}`, new Uint8Array(buf), { mode: 0o755 }))
      .then(() => Promise.all(links.map(l => fs.promises.symlink(`/bin/${name}`, `/bin/${l}`))))
      .then(() => {}, () => {})
  void install('cowsay')
  void install('vim', ['vi'])
}

/** The skeleton and the manual, into a home that may already have them. */
const installHome = async (home: string): Promise<void> => {
  await fs.promises.mkdir(home, { recursive: true }).catch(() => {})
  await installSkel(home, await syncedPaths(home))
  await installBin(home)
}

/** Between automatic runs. Each one hashes the home and reads the manifest. */
const SYNC_EVERY_MS = 60_000
/** After NO CARRIER, no automatic run for this long. */
const OFFLINE_HOLD_MS = 5 * 60_000
/** A run that ends the session (logout, shutdown) waits this long at most. */
const FLUSH_MS = 3000

/**
 * A member's home is set up on login and on a boot resume, as guest's is at
 * boot. ~/public_html exists under it only while a supporter is logged in: the
 * mount creates it, and umount removes it again when empty. Every save goes to
 * the server. login(1) waits for the home and the mount and says so; a boot
 * resume is quiet.
 *
 * The home sync runs after the home is up, then every SYNC_EVERY_MS while the
 * tab is visible, and once more, bounded, when the session ends. Quiet: its
 * report is dropped; sync(1) is the way to see one.
 */
function wireHome(api: ApiClient, key: HomeKey): { onAuth: CsHooks['onAuth']; up(): void; flush(): Promise<void> } {
  // Set once the filesystems are mounted; a resume can finish before then.
  let fsUp = false
  // The home the mount went under: the user is already null when umount runs.
  let mounted = HOME
  let installed: Promise<void> = Promise.resolve()
  let offlineUntil = 0
  const wanted = () => fsUp && api.authed && api.supporter
  const mount = () => {
    mounted = homeOf(api.username)
    return mountPages(api, mounted, wanted).catch(() => false)
  }
  const syncNow = async (): Promise<void> => {
    if (!wanted() || !key.present || !api.username) return
    try {
      await syncHome(api, key, homeOf(api.username))
    } catch (e) {
      if ((e as { code?: string }).code === 'NO_CARRIER') offlineUntil = Date.now() + OFFLINE_HOLD_MS
    }
  }
  const arrive = () => {
    if (!fsUp || !api.username) return
    installed = installHome(homeOf(api.username))
    if (wanted()) {
      void mount()
      void installed.then(syncNow)
    }
  }
  const previous = api.onAuthChange
  api.onAuthChange = user => {
    previous?.(user)
    if (user) arrive()
    else umountPages(mounted)
  }
  setInterval(() => {
    if (document.hidden || Date.now() < offlineUntil) return
    void installed.then(syncNow)
  }, SYNC_EVERY_MS)
  return {
    onAuth: async user => {
      await installed
      if (!user || !api.supporter) return
      // login(1) unlocked the key after the auth change fired, so the first run is here.
      void syncNow()
      return (await mount()) ? `~/public_html on pages.cyberspace.online/${user}/` : undefined
    },
    up: () => {
      fsUp = true
      arrive()
    },
    flush: () => Promise.race([syncNow(), new Promise<void>(res => setTimeout(res, FLUSH_MS))]),
  }
}

/** How often the notification count is polled while the tab is visible. */
const INBOX_EVERY_MS = 60_000
/** How long login(1) waits for the counts before printing without them. */
const INBOX_LOGIN_MS = 3000

/**
 * The notification service follows the session: started on login or a boot
 * resume, stopped on logout. Its counts are written into the motd as they
 * change; login(1) prints them itself, as it prints `You have mail.`
 */
function wireInbox(api: ApiClient): { inbox: InboxService; onAuth: CsHooks['onAuth'] } {
  const inbox = new InboxService(api, RTDB_URL.replace(/\/$/, ''))
  inbox.hooks.onCounts = () => { void motdNotes(api.username, inbox.lines()) }
  const previous = api.onAuthChange
  api.onAuthChange = user => {
    previous?.(user)
    if (user) inbox.start()
    else inbox.stop()
  }
  // A resume can finish before this runs.
  if (api.authed) inbox.start()
  setInterval(() => { if (!document.hidden) void inbox.poll() }, INBOX_EVERY_MS)
  return {
    inbox,
    onAuth: async user => {
      if (!user) return undefined
      await Promise.race([inbox.ready, new Promise<void>(res => setTimeout(res, INBOX_LOGIN_MS))])
      return inbox.lines().join('\n') || undefined
    },
  }
}

/** Bring the kernel up: programs, mounts, seed files. Never touches the grid. */
export async function bootMachine(deps: MachineDeps): Promise<Kernel> {
  const kernel = new Kernel()
  kernel.release = VERSION
  const home = wireHome(deps.api, deps.homeKey)
  const mail = wireInbox(deps.api)
  deps.onInbox?.(mail.inbox)
  const onAuth: NonNullable<CsHooks['onAuth']> = async user => {
    const notes = [await home.onAuth?.(user), await mail.onAuth?.(user)].filter(Boolean)
    return notes.join('\n') || undefined
  }
  deps.onLogin?.(onAuth)
  registerPrograms(kernel, deps, { onAuth, onLeave: home.flush, homeKey: deps.homeKey, pickFile: deps.pickFile }, mail.inbox)
  deps.onHome?.(home.flush)

  // OPFS exists only in a secure context: https, or http on localhost. A LAN
  // address or 127.0.0.1 over plain http has no navigator.storage at all.
  if (!navigator.storage?.getDirectory) {
    throw new Error('no origin private file system: serve over https or from localhost')
  }
  const opfs = await navigator.storage.getDirectory()
  await mountAll({
    '/': InMemory,
    '/bin': InMemory,
    '/tmp': InMemory,
    '/home': { backend: OpfsHome, handle: opfs },
  })
  await kernel.seed()

  if (deps.pictures) motdPictures(deps.pictures())
  await writeMotd(deps.api.username)
  await installHome(HOME)
  home.up()
  await seedCargo()

  return kernel
}
