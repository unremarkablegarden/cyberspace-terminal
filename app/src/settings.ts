// The settings box that F1 opens, and restoring saved settings at boot.

import type { CrtScreen } from '@cyberspace/crt'
import { RENDER, PRESETS } from '@cyberspace/crt/config'
import type { Sound } from '@cyberspace/crt/audio'
import {
  FONT_ENTRIES, fontFace, fontLabel, familyOf, loadFamily,
} from '@cyberspace/crt/fonts'
import { SettingsOverlay, type Setting } from '@cyberspace/crt/settings'
import { KEY_PACK_NAMES } from '@cyberspace/crt/keypacks'
import { CRT_CONTROLS } from '@cyberspace/crt/controls'
import { SAVER_NAMES } from '@cyberspace/crt/saverdefs'
import type { KeyInput, KnobGroup } from '@cyberspace/tui'
import { store } from './store'
import { ANDROID_TABLET, GRIDS, GRID_SIZE, MOBILE } from './config'
import { grid } from './grid'
import {
  CUSTOM_PHOSPHOR, CUSTOM_PHOSPHOR_DEFAULT, SAVER_MINUTES, USER_PRESET, customPhosphor,
  extraKeys, phosphorTint, readAudio, saverPrefs, screenParams, setExtraKeys, setSaverPrefs,
  userParams, writeAudio, writeCustomPhosphor, writeUserParams, type ExtraKeys, type Hsl,
} from './prefs'
import { SYNC_KEY, syncEnabled } from './prefsync'

/** Volume steps offered by the AUDIO rows, and the gain each maps to. */
const AUDIO_LEVELS: [string, number][] = [['off', 0], ['25%', 0.25], ['50%', 0.5], ['100%', 1]]

const levelLabel = (v: number): string =>
  AUDIO_LEVELS.reduce((best, [label, level]) =>
    Math.abs(level - v) < Math.abs(AUDIO_LEVELS.find(l => l[0] === best)![1] - v) ? label : best,
  AUDIO_LEVELS[0][0])

function setUserParam(screen: CrtScreen, key: string, value: number): void {
  const params = { ...userParams(), [key]: value }
  writeUserParams(params)
  // Adjusting a knob also selects the user preset, so the change takes effect
  // at once rather than after the operator selects that preset by hand.
  store.set('screen', USER_PRESET)
  screen.crt.setParams(params)
}

/** The three controls of the custom phosphor, one box like the user CRT preset's. */
const PHOSPHOR_CONTROLS: KnobGroup[] = [
  {
    title: 'tint',
    knobs: [
      { key: 'h', min: 0, max: 360, step: 1, hint: 'hue, degrees' },
      { key: 's', min: 0, max: 100, step: 1, hint: 'saturation, percent' },
      { key: 'l', min: 0, max: 100, step: 1, hint: 'lightness, percent' },
    ],
  },
]

function setCustomPhosphor(screen: CrtScreen, hsl: Hsl): void {
  writeCustomPhosphor(hsl)
  // Turning a knob also selects the custom phosphor, as adjusting a CRT knob
  // selects the user preset, so the change shows at once.
  store.set('phosphor', CUSTOM_PHOSPHOR)
  screen.crt.setPhosphor(phosphorTint())
}

function resetUserParam(screen: CrtScreen, key?: string): void {
  const base = PRESETS.sharp as Record<string, number>
  const params = key ? { ...userParams(), [key]: base[key] ?? 0 } : { ...base }
  writeUserParams(params)
  screen.crt.setParams(params)
}

/**
 * The settings list, rebuilt on every open rather than cached.
 *
 * `current` is a getter on every row because the authoritative value is in
 * storage, not in the box: saving a preset extends the SCREEN list, and the
 * shell can change any of these while the box is closed.
 */
export function settings(screen: CrtScreen, snd: Sound, onFont?: () => void, onGrid?: () => void): Setting[] {
  const channel = (name: 'background' | 'keys' | 'beeps'): Setting => ({
    label: name,
    level: true,
    values: AUDIO_LEVELS.map(([label]) => label),
    current: () => levelLabel(snd.channel(name)),
    select: (value) => {
      const level = AUDIO_LEVELS.find(([label]) => label === value)?.[1] ?? 0
      snd.setChannel(name, level)
      const next = readAudio()
      next[name] = level
      writeAudio(next)
      return value
    },
  })

  return [
    {
      // Listed by label rather than face name: a family's regular, bold and
      // oblique cuts share a label and would otherwise be three identical rows.
      label: 'FONT',
      values: FONT_ENTRIES.map(e => e.label),
      current: () => fontLabel(store.get('font', 'terminus-8x16')),
      // The only async setting: the font is fetched and parsed. A failed load
      // returns the font still in use.
      select: async (label) => {
        const name = fontFace(label)
        try {
          await loadFamily(screen.term, familyOf(name))
          screen.crt.setSource(screen.term.w, screen.term.h)
          store.set('font', name)
          onFont?.()
          return label
        } catch {
          return fontLabel(store.get('font', 'terminus-8x16'))
        }
      },
    },
    {
      // The tty size is fixed at boot, so a new grid reloads into the parked session.
      label: 'GRID',
      values: GRIDS,
      onEnter: true,
      current: () => GRID_SIZE,
      select: (value) => {
        if (value === GRID_SIZE) return value
        store.set('grid', value)
        onGrid?.()
        return value
      },
    },
    {
      label: 'SCREEN',
      values: [...Object.keys(PRESETS), USER_PRESET],
      current: () => store.get('screen', 'sharp'),
      select: (value) => {
        store.set('screen', value)
        screen.crt.setParams(screenParams())
        return value
      },
      // Only the user preset has knobs to open; the built-in presets are fixed.
      tune: value => value !== USER_PRESET ? null : {
        title: USER_PRESET.toUpperCase(),
        groups: CRT_CONTROLS,
        get: key => userParams()[key] ?? 0,
        set: (key, v) => setUserParam(screen, key, v),
        reset: key => resetUserParam(screen, key),
      },
    },
    {
      label: 'PHOSPHOR',
      values: ['matrix', 'vt320', 'brutalist', 'bubblegum', 'white', CUSTOM_PHOSPHOR],
      current: () => store.get('phosphor', 'matrix'),
      select: (value) => {
        store.set('phosphor', value)
        screen.crt.setPhosphor(phosphorTint())
        return value
      },
      // Only the custom tint opens further; the built-in tints are fixed.
      tune: value => value !== CUSTOM_PHOSPHOR ? null : {
        title: CUSTOM_PHOSPHOR.toUpperCase(),
        groups: PHOSPHOR_CONTROLS,
        get: key => customPhosphor()[key as keyof Hsl],
        set: (key, v) => setCustomPhosphor(screen, { ...customPhosphor(), [key]: v }),
        reset: key => setCustomPhosphor(screen, key
          ? { ...customPhosphor(), [key]: CUSTOM_PHOSPHOR_DEFAULT[key as keyof Hsl] }
          : { ...CUSTOM_PHOSPHOR_DEFAULT }),
      },
    },
    {
      label: 'AUDIO',
      values: [],
      // A group row has no value of its own, so it reports the three channels
      // below it: their shared level, or "mixed" when they differ.
      current: () => {
        const labels = (['background', 'keys', 'beeps'] as const).map(c => levelLabel(snd.channel(c)))
        return labels.every(l => l === labels[0]) ? labels[0] : 'mixed'
      },
      select: v => v,
      children: [
        channel('background'),
        channel('keys'),
        channel('beeps'),
        // Selects the key-sound pack rather than a volume, unlike the other rows
        // in this group. Placed under keys, which sets its volume.
        {
          label: 'keyboard',
          values: KEY_PACK_NAMES,
          current: () => snd.keyPackName,
          select: (value) => {
            const name = snd.setKeyPack(value)
            const next = readAudio()
            next.pack = name
            writeAudio(next)
            return name
          },
        },
      ],
    },
    {
      // The notice bar and its tone. The inbox and the counts are not affected.
      label: 'NOTIFICATIONS',
      values: ['on', 'off'],
      current: () => store.get('notices', 'on') === 'off' ? 'off' : 'on',
      select: (v) => { store.set('notices', v); return v },
    },
    {
      label: 'SCREENSAVER',
      values: [],
      // Reports enabled state and timeout in one word; the saver itself is
      // chosen in the rows below.
      current: () => saverPrefs().enabled ? `${saverPrefs().minutes}min` : 'off',
      select: v => v,
      children: [
        {
          label: 'enabled',
          values: ['on', 'off'],
          current: () => saverPrefs().enabled ? 'on' : 'off',
          select: (v) => { setSaverPrefs({ enabled: v === 'on' }); return v },
        },
        {
          label: 'after',
          values: SAVER_MINUTES,
          current: () => String(saverPrefs().minutes),
          select: (v) => { setSaverPrefs({ minutes: Number(v) || 10 }); return v },
        },
        {
          label: 'saver',
          values: [...SAVER_NAMES],
          current: () => saverPrefs().saver,
          select: (v) => { setSaverPrefs({ saver: v }); return v },
        },
      ],
    },
    // Per device, and only where the key bar exists (main.ts).
    ...(MOBILE || ANDROID_TABLET ? [{
      label: 'EXTRA KEYS',
      values: ['auto', 'always'],
      current: () => extraKeys(),
      select: (v: string) => { setExtraKeys(v as ExtraKeys); return v },
    }] : []),
    {
      // Per device. On, the settings above except GRID and EXTRA KEYS follow the account; see prefsync.ts.
      label: 'SYNC CONFIG',
      values: ['on', 'off'],
      current: () => syncEnabled() ? 'on' : 'off',
      select: (v) => { store.set(SYNC_KEY, v); return v },
    },
  ]
}

/**
 * The settings box. Holds the grid lock and the caret while it is open.
 *
 * The render loop writes showCursor from RENDER.cursor on every frame, so a
 * screen that clears showCursor itself has it restored a frame later. Setting
 * RENDER.cursor here is the only way to keep the caret hidden.
 */
export class ConfigBox {
  private overlay: SettingsOverlay
  /** RENDER.cursor as it was before the box opened, restored on close. */
  private cursorWas = true
  /** Resolvers for closed(), run on release. */
  private waiting: (() => void)[] = []

  /**
   * `onFont` runs after a font change lands: pictures rasterised for the old cell size need redoing.
   * `onGrid` runs after a new grid size is stored, to reload the page onto it.
   */
  constructor(screen: CrtScreen, snd: Sound, onFont?: () => void, onGrid?: () => void) {
    this.overlay = new SettingsOverlay(screen.term, () => settings(screen, snd, onFont, onGrid))
    this.overlay.onFeedback = kind => {
      if (kind === 'edge') snd.beep(220, 0.04)
      // Same close sound the other screens use.
      else if (kind === 'cancel') snd.blip(420, 0.09, 0)
      else snd.tick()
    }
  }

  get open(): boolean {
    return this.overlay.open
  }

  toggle(): void {
    if (this.overlay.open) {
      this.overlay.hide()
      this.release()
      return
    }
    grid.lock()
    this.cursorWas = RENDER.cursor
    RENDER.cursor = false
    this.overlay.toggle()
  }

  /** Handle one key. Escape and F1 close the box. */
  key(k: KeyInput): void {
    this.overlay.key(k)
    if (!this.overlay.open) this.release()
  }

  /** Resolves when the box next closes, or at once when it is not open. */
  closed(): Promise<void> {
    if (!this.overlay.open) return Promise.resolve()
    return new Promise(res => this.waiting.push(res))
  }

  /** Whether the box plays its own sound for this key, so the host skips the key click. */
  silentKey(k: KeyInput): boolean {
    return this.overlay.silentKey(k)
  }

  private release(): void {
    grid.unlock()
    RENDER.cursor = this.cursorWas
    for (const res of this.waiting.splice(0)) res()
  }
}

/** Apply saved preferences to the CRT and the audio bus at boot. */
export function restoreSettings(screen: CrtScreen, snd: Sound): void {
  const audio = readAudio()
  snd.setChannel('background', audio.background)
  snd.setChannel('keys', audio.keys)
  snd.setChannel('beeps', audio.beeps)
  snd.setKeyPack(audio.pack)

  screen.crt.setParams(screenParams())
  screen.crt.setPhosphor(phosphorTint())
}

/**
 * Apply saved preferences to a running machine, after a settings pull has
 * replaced them. A font that fails to load leaves the current face in place.
 */
export async function reapplySettings(screen: CrtScreen, snd: Sound): Promise<void> {
  restoreSettings(screen, snd)
  try {
    await loadFamily(screen.term, familyOf(store.get('font', 'terminus-8x16')))
    screen.crt.setSource(screen.term.w, screen.term.h)
  } catch {
    // Kept on the current face until the next boot tries the stored one.
  }
}
