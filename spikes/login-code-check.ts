// login(1) against a stub API whose account has 2FA.
import { configure, fs, InMemory } from '@zenfs/core'
import xterm from '../app/node_modules/@xterm/headless/lib-headless/xterm-headless.js'
import { Kernel } from '../packages/kernel/src/kernel.ts'
import { Tty } from '../packages/kernel/src/tty.ts'
import { coreutils } from '../packages/coreutils/src/index.ts'
import { shellMain } from '../packages/shell/src/index.ts'
import { ApiError } from '../apps/cyberspace/src/api.ts'
import { cyberspacePrograms } from '../apps/cyberspace/src/programs.ts'

await configure({ mounts: { '/': InMemory, '/home': InMemory } })
await fs.promises.mkdir('/home/x', { recursive: true })
const kernel = new Kernel()
kernel.registerAll(coreutils)
const seen: (string | undefined)[] = []
const api: any = { username: null, hasSavedSession: false, login: async (_e: string, pw: string, code?: string) => {
  seen.push(code)
  if (pw !== 'pw') throw new ApiError('UNAUTHORIZED', 'Invalid email or password', 401)
  if (!code) throw new ApiError('TOTP_REQUIRED', 'Two-factor code required', 403)
  if (code !== '123456') throw new ApiError('TOTP_INVALID', 'Invalid two-factor code', 403)
  api.username = 'asdf22'
  return 'asdf22'
} }
kernel.registerAll(cyberspacePrograms(api))
// Checks read the rendered screen, because a repaint sends only the cells that changed.
const term = new xterm.Terminal({ cols: 80, rows: 24, allowProposedApi: true })
const tty = new Tty(d => term.write(d), 80, 24)
kernel.spawn(shellMain, { argv: ['sh'], env: { HOME: '/home/x', USER: 'guest' }, cwd: '/home/x',
  stdin: tty.stdin, stdout: tty.stdout, stderr: tty.stdout, tty })
const tick = (ms = 80) => new Promise(r => setTimeout(r, ms))
const send = async (s: string) => { tty.input(s); await tick() }
const plain = () => Array.from({ length: 24 }, (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n')

await tick()
await send('login a@b.c\r')
await send('no\r')
console.log('wrong password shows Login incorrect:', plain().includes('Login incorrect'))
await send('pw\r')
console.log('code box opens:', plain().includes('2FA code:'), 'login form hidden:', !plain().includes('Password:'))
console.log(plain().trimEnd())
await send('000000\r')
console.log('wrong code shows Code incorrect:', plain().includes('Code incorrect'))
await send('\x1b')
await tick(200)
console.log('Escape returns to the form:', plain().includes('Password:'), 'still open:', tty.alt)
await send('pw\r')
await send('123456\r')
await tick(300)
console.log('code accepted:', api.username === 'asdf22', 'Access granted shown:', plain().includes('Access granted') || tty.alt)
for (let i = 0; i < 100 && tty.alt; i++) await tick(200)
console.log('box closed after the modem log:', !tty.alt)
console.log('codes sent:', JSON.stringify(seen))
process.exit(0)
