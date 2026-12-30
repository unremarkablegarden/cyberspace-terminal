// Wrapped text with a caret, for the fields the console draws itself, and the
// rows of a post.

import { plain, wrap } from '@cyberspace/tui'
import type { FeedBlock } from '@cyberspace/apps/data'

export interface Row {
  /** Offset of the row's first character in the text. */
  at: number
  text: string
}

/** Wrap at the last space that fits, keeping every character, so offsets hold. */
export function rowsOf(text: string, width: number): Row[] {
  const out: Row[] = []
  let at = 0
  for (const line of text.split('\n')) {
    let from = 0
    while (line.length - from > width) {
      const space = line.lastIndexOf(' ', from + width)
      const cut = space > from ? space + 1 : from + width
      out.push({ at: at + from, text: line.slice(from, cut) })
      from = cut
    }
    out.push({ at: at + from, text: line.slice(from) })
    at += line.length + 1
  }
  return out
}

/** The row and column of an offset. */
export function caretAt(rows: Row[], caret: number): { row: number; col: number } {
  let row = 0
  while (row + 1 < rows.length && rows[row + 1]!.at <= caret) row++
  return { row, col: caret - rows[row]!.at }
}

export interface Line {
  text: string
  /** Drawn quieter: a quote or a code block. */
  quiet?: boolean
}

/** A post's blocks as rows, a blank row between blocks. */
export function blockRows(body: FeedBlock[], width: number): Line[] {
  const out: Line[] = []
  for (const b of body) {
    if (out.length) out.push({ text: '' })
    if (typeof b === 'string') out.push(...lines(b, width))
    else if ('text' in b) out.push(...lines(b.text, width))
    else if ('code' in b) out.push(...b.code.map(l => ({ text: plain(l).slice(0, width), quiet: true })))
    else if ('rule' in b) out.push({ text: '─'.repeat(width), quiet: true })
    else if ('quote' in b) {
      for (const q of b.quote) {
        const bar = '▌'.repeat(q.depth ?? 1) + ' '
        out.push(...lines(q.text, width - bar.length).map(l => ({ text: bar + l.text, quiet: true })))
      }
    } else {
      for (const item of b.list) {
        const pad = '  '.repeat(item.depth ?? 0)
        const mark = pad + (item.n ? `${item.n}. ` : '- ')
        lines(item.text, width - mark.length).forEach((l, i) => out.push({ text: (i ? ' '.repeat(mark.length) : mark) + l.text }))
      }
    }
  }
  return out
}

const lines = (s: string, width: number): Line[] => wrap(plain(s), Math.max(4, width)).map(text => ({ text }))
