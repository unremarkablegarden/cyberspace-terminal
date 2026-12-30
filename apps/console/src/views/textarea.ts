// A view whose body is one text: drawn wrapped with its caret, and scrolled to
// keep the caret in sight. The host's input does the editing.

import { NORMAL, type Page } from '../page.js'
import { caretAt, rowsOf } from '../text.js'
import { View, type TextSpec } from '../view.js'

export abstract class TextAreaView extends View {
  /** The body's text, also while another field of the view is edited. */
  protected readonly body: TextSpec

  /** The text changed since the last draw, so the body follows the caret. */
  protected follow = true
  private drawnCaret = -1

  constructor(c: View['c'], value: string, max: number, label: string) {
    super(c)
    this.text = this.body = { value, caret: value.length, multiline: true, max, label }
  }

  /** As tall as the text and the frame, or fills the area. */
  height(cols: number, view: number): number {
    const rows = rowsOf(this.body.value, cols - 4)
    const total = Math.max(view, rows.length + 3)
    if (this.body.caret !== this.drawnCaret || this.follow) {
      this.drawnCaret = this.body.caret
      this.follow = false
      const y = caretAt(rows, this.body.caret).row + 1
      if (y < this.scroll + 1) this.scroll = y - 1
      else if (y > this.scroll + view - 3) this.scroll = y - view + 3
    }
    return total
  }

  protected drawText(p: Page, title: string, note: string): void {
    const i = p.box({ x: 0, y: 0, w: p.cols, h: p.rows }, title, note, true)
    const rows = rowsOf(this.body.value, p.cols - 4)
    // A tab is one cell wide here, as in the input over it.
    rows.forEach((r, k) => p.text(2, 1 + k, r.text.replaceAll('\t', ' '), NORMAL))
    const at = caretAt(rows, this.body.caret)
    const under = rows[at.row]!.text[at.col] ?? ' '
    p.text(2 + at.col, 1 + at.row, under === '\t' ? ' ' : under, NORMAL, 1)
    p.fields.push({ ...i, padX: 1, padY: 0, spec: this.body })
  }
}
