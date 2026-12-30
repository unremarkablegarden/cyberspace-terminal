// The icons on keys: line drawings at text size, in the 2 pixel stroke of the bold face.

import type { PixelCanvas } from '@cyberspace/tui'

/**
 * Paths of x, y pairs from 0, 0. The stroke adds a pixel to the right and below.
 * y stops at 14: a framed key shows one row, 16 pixels in the small face.
 */
type Paths = number[][]

const mirror = (paths: Paths): Paths => {
  const w = Math.max(...paths.flatMap(pts => pts.filter((_, i) => i % 2 === 0)))
  return paths.map(pts => pts.map((v, i) => (i % 2 ? v : w - v)))
}
/** Swap x and y: left becomes up. */
const turn = (paths: Paths): Paths => paths.map(pts => pts.map((_, i) => pts[i ^ 1]!))

const LEFT: Paths = [[0, 6, 14, 6], [6, 0, 0, 6, 6, 12]]
const RIGHT = mirror(LEFT)
const TAB: Paths = [[0, 6, 12, 6], [6, 0, 12, 6, 6, 12], [16, 0, 16, 12]]
const UNDO: Paths = [[4, 0, 0, 4, 4, 8], [0, 4, 11, 4, 15, 7, 15, 10, 12, 13, 5, 13]]
const box = (x: number, y: number, w: number, h: number): number[] => [x, y, x + w, y, x + w, y + h, x, y + h, x, y]

const ICONS = {
  LEFT,
  RIGHT,
  UP: turn(LEFT),
  DOWN: turn(RIGHT),
  TOP: [[0, 0, 10, 0], [5, 4, 5, 14], [0, 9, 5, 4, 10, 9]],
  TAB,
  UNDO,
  REDO: mirror(UNDO),
  FIND: [[3, 0, 7, 0, 10, 3, 10, 7, 7, 10, 3, 10, 0, 7, 0, 3, 3, 0], [9, 9, 14, 14]],
  RELOAD: [[12, 8, 8, 12, 4, 12, 0, 8, 0, 4, 4, 0, 8, 0, 12, 4], [12, 0, 12, 4, 8, 4]],
  RANDOM: [box(0, 0, 12, 12), ...[[3, 3], [9, 3], [6, 6], [3, 9], [9, 9]].map(([x, y]) => [x!, y!, x!, y!])],
  PLUS: [[6, 0, 6, 12], [0, 6, 12, 6]],
  SEND: [[0, 0, 15, 6, 0, 12, 3, 6, 0, 0], [3, 6, 9, 6]],
  REPLY: [[5, 0, 0, 5, 5, 10], [0, 5, 11, 5, 14, 8, 14, 13]],
  WRITE: [[10, 0, 14, 4, 4, 14, 0, 14, 0, 10, 10, 0]],
  MAIL: [box(0, 0, 16, 11), [0, 0, 8, 7, 16, 0]],
  MEMBER: [[4, 0, 7, 0, 8, 1, 8, 4, 7, 5, 4, 5, 3, 4, 3, 1, 4, 0], [0, 13, 0, 11, 2, 9, 9, 9, 11, 11, 11, 13]],
  INDEX: [box(0, 0, 4, 4), box(8, 0, 4, 4), box(0, 8, 4, 4), box(8, 8, 4, 4)],
  INBOX: [[0, 7, 3, 0, 12, 0, 15, 7, 15, 12, 0, 12, 0, 7], [0, 7, 4, 7, 5, 9, 10, 9, 11, 7, 15, 7]],
  FEED: [0, 5, 10].flatMap(y => [[0, y, 0, y], [4, y, 14, y]]),
  ROOMS: [[4, 0, 4, 13], [9, 0, 9, 13], [0, 4, 13, 4], [0, 9, 13, 9]],
  GLOBE: [[4, 0, 10, 0, 14, 4, 14, 10, 10, 14, 4, 14, 0, 10, 0, 4, 4, 0], [7, 0, 4, 4, 4, 10, 7, 14, 10, 10, 10, 4, 7, 0], [0, 7, 14, 7]],
  CONFIG: [[0, 2, 14, 2], [4, 0, 4, 4], [0, 10, 14, 10], [10, 8, 10, 12]],
} satisfies Record<string, Paths>

export type KeyIcon = keyof typeof ICONS

/** Width and height in pixels, the stroke included. */
export function keyIconSize(name: KeyIcon): [number, number] {
  const size = (axis: number): number => Math.max(...ICONS[name].flatMap((pts: number[]) => pts.filter((_, i) => i % 2 === axis))) + 2
  return [size(0), size(1)]
}

export function keyIcon(c: PixelCanvas, name: KeyIcon, x: number, y: number): void {
  for (const pts of ICONS[name]) {
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      for (let i = 0; i < pts.length - 2; i += 2) {
        c.line(x + dx + pts[i]!, y + dy + pts[i + 1]!, x + dx + pts[i + 2]!, y + dy + pts[i + 3]!)
      }
    }
  }
}
