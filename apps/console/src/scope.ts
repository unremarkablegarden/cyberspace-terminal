// The oscilloscope trace on the chat tiles: the last hour from left to right,
// with a pulse at each message.

import type { Layers } from './page.js'

const SPAN_MS = 60 * 60_000
/** Width of a pulse as a share of the trace. */
const PULSE = 0.02
/** Height of the trace between pulses, as a share of the full swing. */
const IDLE = 0.05

export interface Pulse {
  /** ms since epoch. Outside the last hour it is not drawn. */
  at: number
  /** 0 to 1. */
  size: number
}

export function trace(pulses: Pulse[], now = Date.now()): Layers {
  const recent = pulses
    .map(p => ({ x: 1 - (now - p.at) / SPAN_MS, size: p.size }))
    .filter(p => p.x >= 0 && p.x <= 1.02)
  return (main, faint) => {
    const { w, h } = main
    const mid = h / 2
    for (let i = 1; i < 6; i++) faint.line(w * i / 6, 0, w * i / 6, h - 1)
    faint.line(0, mid, w - 1, mid)
    let from = mid
    for (let x = 0; x < w; x += 2) {
      let size = IDLE
      for (const p of recent) size += p.size * Math.exp(-(((x / w - Math.min(p.x, 0.97)) / PULSE) ** 2))
      const y = mid + Math.sin(x * 0.9) * Math.cos(x * 0.23) * Math.min(1, size) * (mid - 2)
      if (x) main.line(x - 2, from, x, y)
      from = y
    }
  }
}
