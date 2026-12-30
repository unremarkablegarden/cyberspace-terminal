// The board's tiles, as line drawings on a 48 x 48 pixel square.

import type { PixelCanvas } from '@cyberspace/tui'
import { circle, path } from './page.js'

type Draw = (line: (pts: number[]) => void, ring: (x: number, y: number, r: number) => void) => void

const SIZE = 48

const ICONS: Record<string, Draw> = {
  MEMBERS: (line, ring) => {
    for (const [x, y] of [[4, 4], [26, 4], [4, 26], [26, 26]] as const) {
      line([x, y, x + 18, y, x + 18, y + 18, x, y + 18, x, y])
      ring(x + 9, y + 6, 3)
      line([x + 3, y + 18, x + 5, y + 12, x + 13, y + 12, x + 15, y + 18])
    }
  },
  CHESS: line => {
    line([12, 44, 36, 44, 36, 40, 12, 40, 12, 44])
    line([16, 40, 20, 24, 28, 24, 32, 40])
    line([18, 24, 14, 18, 24, 12, 34, 18, 30, 24, 18, 24])
    line([24, 12, 24, 3])
    line([20, 7, 28, 7])
  },
  DOOM: line => {
    line([8, 6, 40, 6, 40, 28, 32, 42, 16, 42, 8, 28, 8, 6])
    line([13, 17, 21, 21, 21, 24, 14, 22, 13, 17])
    line([35, 17, 27, 21, 27, 24, 34, 22, 35, 17])
    line([18, 33, 30, 33])
    for (let x = 18; x <= 30; x += 4) line([x, 31, x, 36])
  },
  EDIT: line => {
    line([6, 4, 30, 4, 40, 14, 40, 44, 6, 44, 6, 4])
    line([30, 4, 30, 14, 40, 14])
    for (const y of [20, 26, 32]) line([12, y, 34, y])
    line([12, 38, 24, 38])
  },
  BROWSE: line => {
    line([4, 4, 32, 4, 32, 32, 4, 32, 4, 4])
    line([32, 12, 44, 12, 44, 44, 14, 44, 14, 32])
    line([4, 10, 32, 10])
  },
  CONFIG: (line, ring) => {
    [10, 24, 38].forEach((x, i) => {
      const y = [16, 32, 22][i]!
      line([x, 4, x, y - 5])
      line([x, y + 5, x, 44])
      ring(x, y, 5)
    })
  },
  TTY: line => {
    line([2, 6, 46, 6, 46, 42, 2, 42, 2, 6])
    line([9, 15, 17, 23, 9, 31])
    line([21, 32, 32, 32])
    line([21, 33, 32, 33])
  },
  TUBE: (line, ring) => {
    ring(24, 24, 14)
    line([24, 24, 33, 13])
    for (let i = 0; i < 9; i++) {
      const a = Math.PI * (0.75 + i * 0.1875)
      line([24 + 18 * Math.cos(a), 24 + 18 * Math.sin(a), 24 + 22 * Math.cos(a), 24 + 22 * Math.sin(a)])
    }
  },
}

/** Draw an icon centred on the canvas. */
export function icon(c: PixelCanvas, name: string): void {
  const ox = (c.w - SIZE) >> 1, oy = (c.h - SIZE) >> 1
  ICONS[name]?.(pts => path(c, pts, ox, oy), (x, y, r) => circle(c, ox + x, oy + y, r))
}
