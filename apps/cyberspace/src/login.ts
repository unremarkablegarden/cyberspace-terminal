// The parts of a login shared by login(1) and the console's login screen.

import { ApiError, type ApiClient } from './api.js'
import type { HomeKey } from './homekey.js'
import { unlockHome } from './homesync.js'

/**
 * What a login says in place of the server's wording. An unverified address is
 * refused on every authenticated request, and the machine sends no verification
 * mail, so the message names where to ask for one. Null leaves the error alone.
 */
export function loginError(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null
  if (e.status === 401) return 'Login incorrect'
  if (e.code === 'TOTP_INVALID') return 'Code incorrect'
  if (e.code === 'EMAIL_NOT_VERIFIED') return 'E-mail not verified; verify at cyberspace.online'
  return null
}

/** loginError, or the error's own reason. */
export function loginFault(e: unknown): string {
  const { reason, message } = e as { reason?: string; message?: string }
  return loginError(e) ?? reason ?? message ?? String(e)
}

export const needsCode = (e: unknown): boolean => e instanceof ApiError && e.code === 'TOTP_REQUIRED'

/**
 * Unlock a supporter's home with the password just accepted. True when the
 * home's key opens only with the previous password; the caller asks for it.
 * A home that cannot be unlocked now is not a failed login; sync(1) says so.
 */
export async function openHome(api: ApiClient, key: HomeKey | undefined, password: string): Promise<boolean> {
  if (!api.supporter || !key) return false
  return unlockHome(api, key, password).then(r => r === 'previous', () => false)
}
