// What a screen of the console provides. console.ts lays the parts out, scrolls
// the body and routes taps and keys; a view only draws and answers.

import type { Console } from './console.js'
import type { Notice } from '@cyberspace/apps'
import type { Page } from './page.js'

export type Module = 'BOARD' | 'INBOX' | 'FEED' | 'cIRC' | 'C-MAIL' | 'GLOBE' | 'WRITE' | 'TTY'

export interface Action {
  text: string
  act(): void
  /** Drawn dim. It still answers, with the refusal tone. */
  off?: boolean
  /** Framed even in the main place: the screen has its main key elsewhere. */
  plain?: boolean
}

/** The text a view takes. The host edits it in a real input and hands back the value. */
export interface TextSpec {
  value: string
  caret: number
  multiline: boolean
  max: number
  label: string
}

/** Where the body stands, for a side rail. In rows. */
export interface Position {
  scroll: number
  view: number
  total: number
}

export abstract class View {
  abstract readonly title: string
  /** The key lit in the module row of the wide layout. */
  abstract readonly module: Module
  /** Rows of the body above the visible part. */
  scroll = 0
  /** True keeps the body at its end while it is at its end, as a log does. */
  readonly stick: boolean = false
  /** Use the whole width in the wide layout instead of a reading column. */
  readonly full: boolean = false
  /** A request is out. The masthead shows a spinner. */
  loading = false
  /** One line in the masthead, for a failure or a result. */
  status = ''
  text: TextSpec | null = null

  constructor(protected readonly c: Console) {}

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
}
