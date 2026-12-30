// What a screen of the console provides. console.ts lays the parts out, scrolls
// the body and routes taps and keys; a view only draws and answers.

import type { Console } from './console.js'
import type { Notice } from '@cyberspace/apps'
import type { KeyIcon } from './keyicons.js'
import type { Page } from './page.js'

export type Module = 'INDEX' | 'INBOX' | 'FEED' | 'cIRC' | 'C-MAIL' | 'GLOBE' | 'WRITE' | 'CONFIG'

export interface Action {
  text: string
  /** Drawn beside the text where the row has room. */
  icon?: KeyIcon
  act(): void
  /** Drawn dim. It still answers, with the refusal tone. */
  off?: boolean
  /** Unset, the main one is filled and the other framed. */
  filled?: boolean
}

/** The text a view takes. The host edits it in a real input and hands back the value. */
export interface TextSpec {
  value: string
  caret: number
  multiline: boolean
  max: number
  label: string
  /** The host's input for it: its soft keyboard, autofill and masking. Plain text when unset. */
  kind?: 'text' | 'find' | 'email' | 'password' | 'code'
}

/** Where the body stands, for a side rail. In rows. */
export interface Position {
  scroll: number
  view: number
  total: number
}

/** One screen of a stored console: what Console.make() opens it from, and where it stood. */
export interface Place {
  mark: string[]
  scroll?: number
  /** The line in the view's field. Longer texts are kept as drafts. */
  line?: string
  caret?: number
}

export abstract class View {
  abstract readonly title: string
  /** The key lit in the module row of the wide layout. */
  abstract readonly module: Module
  /** Rows of the body above the visible part. */
  scroll = 0
  /** Row to scroll to once the body is long enough, after a reload. Dropped when loading ends short of it. */
  seek: number | null = null
  /** True keeps the body at its end while it is at its end, as a log does. */
  readonly stick: boolean = false
  /** Use the whole width in the wide layout instead of a reading column. */
  readonly full: boolean = false
  /** A request is out. The masthead shows a spinner. */
  loading = false
  /** One line in the masthead, for a failure or a result. */
  status = ''
  /** The text being edited. A view with several fields draws them all and changes this. */
  text: TextSpec | null = null

  constructor(protected readonly c: Console) {}

  /** Put the view back where it stood. Before enter(). */
  settle(at: Place): void {
    this.seek = at.scroll || null
    const { text } = this
    if (!text) return
    if (at.line !== undefined) text.value = at.line
    text.caret = Math.min(text.value.length, at.caret ?? text.caret)
  }

  /** Null when the view is not opened again after a reload. */
  get place(): Place | null {
    const { mark, text } = this
    if (!mark) return null
    return {
      mark,
      // A log opens at its end.
      ...(!this.stick && { scroll: this.seek ?? this.scroll }),
      ...(text && { caret: text.caret, ...(!text.multiline && { line: text.value }) }),
    }
  }

  /** The view came on screen: opened, uncovered, or the console was shown. */
  enter(): void {}
  /** The view left the screen. Streams and timers stop here. */
  leave(): void {}

  /** Rows fixed above the body. `rows` is what the head, body and foot share. */
  headRows(_cols: number, _rows: number): number { return 0 }
  drawHead(_p: Page): void {}
  /** Rows fixed below the body. */
  footRows(_cols: number, _rows: number): number { return 0 }
  drawFoot(_p: Page): void {}
  /** Columns fixed to the right of the body. */
  sideCols(_cols: number): number { return 0 }
  drawSide(_p: Page, _at: Position): void {}

  /** Rows the body needs at this width. `view` is how many are visible. */
  abstract height(cols: number, view: number): number
  abstract draw(p: Page, view: number): void

  /** At most two: the main one, then the other. */
  actions(): Action[] { return [] }
  /** The body was scrolled to within a screen of its end. */
  nearEnd(): void {}
  /** Called every frame. True asks for a redraw. */
  animate(_now: number): boolean { return false }
  /** Whether this notice is about what the view already shows live. */
  shows(_n: Notice): boolean { return false }
  /** The text changed in the host's input. */
  typed(): void {}
  /** Enter in a single-line field. */
  submit(): void {}
  /** Move to the next or previous field. False when there is none that way. */
  hop(_by: 1 | -1): boolean { return false }
  /** What Console.make() opens this view from after a reload. Null for one that is not opened again. */
  get mark(): string[] | null { return null }
  /** Keep the view on screen when the session changes: the change is its own doing. */
  get holds(): boolean { return false }
}
