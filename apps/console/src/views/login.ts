// The login: e-mail and password, the two-factor code when the account has one,
// and the previous password when the home's key was wrapped under it.
//
// The same steps as login(1) in apps programs.ts, without the modem log.

import { loginFault, needsCode, openHome, restartHome, rewrapHome } from '@cyberspace/apps/data'
import { BOLD, MUTED, NORMAL, type Page } from '../page.js'
import { carrier } from '../scope.js'
import { View, type Action, type Module, type TextSpec } from '../view.js'

/** `discard` asks whether to drop the server copy of a home whose password is lost. */
type Stage = 'form' | 'code' | 'previous' | 'discard'

const FIELD_H = 3
const MESSAGE_H = 2
/** Widest the form gets on a wide grid. */
const FORM_W = 60
/** Rows below which the line panel is left out. */
const PANEL_MIN = 5
const TICK_MS = 50

const SAYS: Record<Stage, string> = {
  form: 'Accounts: cyberspace.online',
  code: 'Two-factor code',
  previous: 'Home key wrapped under an earlier password.',
  discard: 'Discard the server copy and start a new home key?',
}

const spec = (label: string, kind: TextSpec['kind'], max: number): TextSpec =>
  ({ value: '', caret: 0, multiline: false, max, label, kind })

export class LoginView extends View {
  readonly title = 'LOGIN'
  readonly module: Module = 'INDEX'

  private email = spec('E-MAIL', 'email', 254)
  private password = spec('PASSWORD', 'password', 1024)
  /** Six digits and the space some authenticators show between them. */
  private code = spec('2FA CODE', 'code', 7)
  private old = spec('PREVIOUS PASSWORD', 'password', 1024)
  override text: TextSpec | null = this.email

  private stage: Stage = 'form'
  private busy = false
  private fault = ''
  private tick = 0

  /** `then` runs after the login, in place of staying on the index. */
  constructor(c: View['c'], private then?: () => void) { super(c) }

  /** The session changes while the request is out, and the login still has steps to run. */
  override get holds(): boolean { return this.busy }

  override leave(): void {
    if (!this.busy) this.to('form')
  }

  /** Passwords and codes are dropped on the way back to the form and on leaving. */
  private to(stage: Stage): void {
    this.stage = stage
    this.fault = ''
    if (stage === 'form') for (const s of [this.password, this.code, this.old]) wipe(s)
    this.text = { form: this.email.value ? this.password : this.email, code: this.code, previous: this.old, discard: null }[stage]
    this.c.redraw()
  }

  private get fields(): TextSpec[] {
    return { form: [this.email, this.password], code: [this.code], previous: [this.old], discard: [] }[this.stage]
  }

  private get ready(): boolean {
    return !this.busy && this.fields.every(f => f.value.trim())
  }

  override typed(): void { this.fault = '' }

  override hop(by: 1 | -1): boolean {
    const to = this.fields[this.fields.indexOf(this.text!) + by]
    if (!to) return false
    this.text = to
    this.c.redraw()
    this.c.deps.onField?.()
    return true
  }

  override actions(): Action[] {
    const main = (text: string): Action => ({ text, off: !this.ready, act: () => this.submit() })
    if (this.stage === 'form') return [main('LOGIN')]
    if (this.stage === 'code') return [main('VERIFY'), { text: 'CANCEL', off: this.busy, act: () => { if (!this.busy) this.to('form') } }]
    if (this.stage === 'previous') return [main('OPEN'), { text: 'SKIP', off: this.busy, act: () => { if (!this.busy) this.to('discard') } }]
    return [
      { text: 'KEEP', off: this.busy, act: () => { if (!this.busy) this.finish() } },
      { text: 'DISCARD', off: this.busy, act: () => { if (!this.busy) void this.discard() } },
    ]
  }

  override submit(): void {
    if (this.busy) return
    const empty = this.fields.find(f => !f.value.trim())
    if (empty) {
      if (empty === this.text) this.c.snd.beep(220, 0.04)
      this.text = empty
      this.c.redraw()
      this.c.deps.onField?.()
      return
    }
    if (this.stage === 'previous') void this.rewrap()
    else void this.connect()
  }

  private async connect(): Promise<void> {
    const { api, deps } = this.c
    const password = this.password.value
    this.work(true)
    try {
      await api.login(this.email.value.trim(), password, this.code.value.trim() || undefined)
    } catch (e) {
      this.work(false)
      if (needsCode(e)) { this.to('code'); return }
      this.fail(loginFault(e), this.stage === 'code' ? this.code : this.password)
      return
    }
    this.c.snd.beep(1800, 0.2)
    const previous = await openHome(api, deps.homeKey, password)
    this.work(false)
    if (previous && this.c.top === this) this.to('previous')
    else this.finish()
  }

  /** The previous password opens the home's key, which is wrapped again under the current one. */
  private async rewrap(): Promise<void> {
    this.work(true)
    try {
      const open = await rewrapHome(this.c.api, this.c.deps.homeKey!, this.old.value, this.password.value)
      this.work(false)
      if (open) this.finish()
      else this.fail('Previous password incorrect', this.old)
    } catch (e) {
      this.work(false)
      this.fail(loginFault(e), this.old)
    }
  }

  private async discard(): Promise<void> {
    this.work(true)
    try {
      await restartHome(this.c.api, this.c.deps.homeKey!, this.password.value)
      this.work(false)
      this.finish()
    } catch (e) {
      this.work(false)
      this.fail(loginFault(e))
    }
  }

  private work(on: boolean): void {
    this.busy = this.loading = on
    if (on) this.fault = ''
    this.c.redraw()
  }

  private fail(why: string, clear?: TextSpec): void {
    this.fault = why
    if (clear) { wipe(clear); this.text = clear }
    this.c.snd.beep(220, 0.12)
    this.c.redraw()
  }

  private finish(): void {
    const { c, then } = this
    c.deps.signedIn?.()
    const here = c.top === this
    this.to('form')
    if (!here) return
    c.back()
    then?.()
  }

  // --- drawing ------------------------------------------------------------------

  override animate(now: number): boolean {
    if (!this.busy || now - this.tick < TICK_MS) return false
    this.tick = now
    return true
  }

  /** Rows above the line panel. */
  private get formRows(): number { return this.fields.length * FIELD_H + MESSAGE_H + 1 }

  height(_cols: number, view: number): number { return Math.max(view, this.formRows) }

  draw(p: Page): void {
    const w = Math.min(p.cols, FORM_W), x = (p.cols - w) >> 1
    let y = 0
    for (const f of this.fields) {
      p.input({ x, y, w, h: FIELD_H }, f, f === this.text && !this.busy, f.label)
      y += FIELD_H
    }
    p.para(x + 2, y, w - 4, this.fault || SAYS[this.stage], this.fault ? BOLD : this.stage === 'form' ? MUTED : NORMAL, MESSAGE_H)
    y = this.formRows
    const h = p.rows - y
    if (h < PANEL_MIN) return
    const i = p.box({ x, y, w, h }, 'LINE', this.busy ? 'CONNECTING' : this.c.api.authed ? 'CONNECTED' : 'IDLE')
    p.vector(i, carrier(this.busy ? this.tick : null))
  }
}

function wipe(s: TextSpec): void {
  s.value = ''
  s.caret = 0
}
