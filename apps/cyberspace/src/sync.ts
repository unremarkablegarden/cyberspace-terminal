// sync(1): run the home sync now and say what moved.

import { dec, readLine, type Proc, type Program } from '@cyberspace/kernel'
import type { ApiClient } from './api.js'
import type { HomeKey } from './homekey.js'
import { HomeLocked, HomeUnreadable, resetHome, sync, type Report } from './homesync.js'

const VERB_W = 10

/** One raw keypress. True on y or Y; anything else, EOF or ^C is no. */
export async function confirm(p: Proc, prompt: string): Promise<boolean> {
  const tty = p.tty
  if (!tty) return false
  p.out(prompt)
  tty.setRaw()
  try {
    const chunk = await p.stdin.read()
    const ch = chunk ? dec.decode(chunk)[0] ?? '' : ''
    tty.echo(ch >= ' ' ? ch + '\n' : '\n')
    return ch === 'y' || ch === 'Y'
  } finally {
    tty.setCooked()
  }
}

/** Previous-password tries per prompt. Empty input stops early. */
const TRIES = 3

/**
 * Ask for the password the server's wrap was made under until `open` accepts it.
 * False when every try failed or the operator gave up; the caller says what that leaves.
 */
export async function askPrevious(p: Proc, open: (password: string) => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < TRIES; i++) {
    const old = await readLine(p, 'Previous password: ', '*')
    if (!old) return false
    if (await open(old).catch(() => false)) return true
    p.err('Previous password incorrect\n')
  }
  return false
}

/**
 * No key on this device. The server's wrap opens only with the password it was made under, which a password change leaves behind.
 * Asks for it here, so a home declined at login can be unlocked later without logging in again.
 * Rewrapping under the current password needs that password checked against the account, which only login does.
 */
async function unlock(p: Proc, api: ApiClient, key: HomeKey): Promise<boolean> {
  const m = await api.home.manifest()
  const wrap = m.key
  if (!wrap) {
    p.err('sync: home has no key yet; logout, then login to make one\n')
    return false
  }
  if (!p.tty) {
    p.err('sync: home locked; run sync on a terminal to unlock\n')
    return false
  }
  p.out('Home locked: no key on this device.\n')
  p.out('The server copy opens with the password it was wrapped under.\n')
  p.out('After a password change, that is the previous one. Empty skips.\n')
  if (!(await askPrevious(p, pw => key.unlock(pw, wrap)))) {
    p.out('Home stays local. sync asks again.\n')
    p.out('To discard the server copy: logout, login, skip the previous password.\n')
    return false
  }
  p.out('Key recovered. After a password change, logout and login here to rewrap it.\n')
  return true
}

export function syncProgram(api: ApiClient, key: HomeKey): Program {
  return async p => {
    if (!api.authed) { p.err('sync: not logged in\n'); return 1 }
    if (!api.supporter) { p.err('sync: home sync is for supporters\n'); return 1 }
    const verb = p.argv[1]
    if (verb && verb !== 'reset') { p.err('usage: sync [reset]\n'); return 1 }
    // A locked home runs this twice, around the unlock; the reset is confirmed once.
    let confirmed = false
    const run = async (): Promise<Report | null> => {
      if (verb === 'reset') {
        if (!confirmed && !(await confirm(p, 'Discard the server copy? (y/N) '))) return null
        confirmed = true
        await resetHome(api, key)
      }
      return sync(api, key, p.env.HOME ?? '/')
    }
    let report: Report | null
    try {
      try {
        report = await run()
      } catch (e) {
        if (!(e instanceof HomeLocked)) throw e
        if (!(await unlock(p, api, key))) return 1
        report = await run()
      }
    } catch (e) {
      if (e instanceof HomeUnreadable) {
        p.err('sync: home unreadable: the key on this device does not open the server copy\n')
        p.err('sync reset discards the server copy and pushes this home\n')
        return 1
      }
      p.err(`sync: ${(e as Error).message ?? String(e)}\n`)
      return 1
    }
    if (!report) return 1
    if (!report.lines.length) { p.out('Up to date.\n'); return 0 }
    let files = 0, conflicts = 0, skipped = 0
    for (const l of report.lines) {
      const note = l.verb === 'conflict' ? ` -> ${l.note}` : l.note ? `  (${l.note})` : ''
      p.out(`${l.verb.padEnd(VERB_W)}${l.path}${note}\n`)
      if (l.verb === 'conflict') conflicts++
      else if (l.verb === 'skipped') skipped++
      else files++
    }
    const parts = [`${files} file${files === 1 ? '' : 's'}`]
    if (conflicts) parts.push(`${conflicts} conflict${conflicts === 1 ? '' : 's'}`)
    if (skipped) parts.push(`${skipped} skipped`)
    p.out(parts.join(', ') + '\n')
    return skipped ? 1 : 0
  }
}
