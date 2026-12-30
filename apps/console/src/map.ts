// The flat map on the board and the globe, in pixel layers.

import type { PixelCanvas, PixelFont, View as Eye } from '@cyberspace/tui'
import { project, rotate, type P3 } from '@cyberspace/tui'
import {
  FOCAL, HORIZON, fillPolygons, graticule, joinRing, latLonToVector3, toWorld,
  type GlobePin, type Outlines, type World,
} from '@cyberspace/apps/data'
import { circle, path } from './page.js'

/** Latitudes the flat map runs between. Antarctica is cut. */
const TOP = 78
const BOTTOM = -56
const SPAN = TOP - BOTTOM

export class Atlas {
  readonly world: World
  private readonly grid = graticule()
  /** Land as rings of [lat, lon], longitudes running on past 180 rather than jumping. */
  private readonly land: [number, number][][][]

  constructor(private readonly outlines: Outlines) {
    this.world = toWorld(outlines)
    this.land = outlines.polygons.map(rings => rings.map(refs => {
      let last = 0
      return joinRing(outlines.arcs, refs).map(([lat, lon], i): [number, number] => {
        if (i) lon += Math.round((last - lon) / 360) * 360
        last = lon
        return [lat, lon]
      })
    }))
  }

  /** Rows of cells the map needs at this pixel width. */
  static height(w: number): number {
    return w * SPAN / 360
  }

  /** The member map. `name` labels the pins that have room for it. */
  flat(main: PixelCanvas, faint: PixelCanvas, ground: PixelCanvas, pins: GlobePin[], name?: PixelFont): void {
    const k = Math.min(main.w / 360, main.h / SPAN)
    const ox = (main.w - 360 * k) / 2, oy = (main.h - SPAN * k) / 2
    const X = (lon: number): number => ox + (lon + 180) * k
    const Y = (lat: number): number => oy + (TOP - lat) * k

    for (let lon = -180; lon <= 180; lon += 15) faint.line(X(lon), 0, X(lon), main.h - 1)
    for (let lat = 75; lat >= BOTTOM; lat -= 15) faint.line(0, Y(lat), main.w - 1, Y(lat))

    for (const rings of this.land) {
      for (let y = 0; y < main.h; y++) {
        const lat = TOP - (y + 0.5 - oy) / k
        const cuts: number[] = []
        for (const ring of rings) {
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i]!, b = ring[(i + 1) % ring.length]!
            if ((a[0] > lat) === (b[0] > lat)) continue
            cuts.push(a[1] + (lat - a[0]) / (b[0] - a[0]) * (b[1] - a[1]))
          }
        }
        cuts.sort((a, b) => a - b)
        for (let i = 1; i < cuts.length; i += 2) {
          // A ring that ran past 180 is drawn on both edges of the map.
          for (const turn of [-360, 0, 360]) {
            const x0 = Math.max(X(-180), X(cuts[i - 1]! + turn)), x1 = Math.min(X(180), X(cuts[i]! + turn))
            if (x1 > x0) ground.hspan(y, x0, x1)
          }
        }
      }
    }

    for (const arc of this.outlines.arcs) {
      for (let i = 1; i < arc.length; i++) {
        const a = arc[i - 1]!, b = arc[i]!
        if (Math.abs(a[1] - b[1]) < 180) main.line(X(a[1]), Y(a[0]), X(b[1]), Y(b[0]))
      }
    }

    const taken: { x: number; y: number }[] = []
    for (const p of pins) {
      const x = Math.round(X(p.lon)), y = Math.round(Y(p.lat))
      main.erase(x - 2, y - 2, 5, 5)
      for (let dy = -1; dy <= 1; dy++) main.hspan(y + dy, x - 1, x + 2)
      if (!name) continue
      // A label needs clear map around it: with many members most pins stay bare.
      const w = p.username.length * name.cellW
      if (x + 8 + w > main.w || taken.some(t => Math.abs(t.y - y) < name.cellH * 2 && Math.abs(t.x - x) < w + 80)) continue
      taken.push({ x, y })
      circle(main, x, y, 7)
      main.erase(x + 10, y - (name.cellH >> 1), w + 4, name.cellH)
      main.text(x + 12, y - (name.cellH >> 1), p.username, name)
    }
  }

  /** The globe. Returns the pins on the near side with their pixel positions. */
  globe(main: PixelCanvas, faint: PixelCanvas, ground: PixelCanvas, eye: Eye, pins: GlobePin[], sel: number, name: PixelFont): { i: number; x: number; y: number }[] {
    const r: P3 = [0, 0, 0]
    fillPolygons(ground, this.world.polygons, eye, 1)
    const trace = (c: PixelCanvas, lines: P3[][]): void => {
      for (const line of lines) {
        let px = 0, py = 0, on = false
        for (const p of line) {
          rotate(p, eye, r)
          const vis = r[2] < HORIZON
          if (vis) {
            const [x, y] = project(r, eye, 1)
            if (on) c.line(px, py, x, y)
            px = x; py = y
          }
          on = vis
        }
      }
    }
    trace(faint, this.grid)
    trace(main, this.world.arcs)
    circle(main, eye.ox, eye.oy, limb(eye.scale))

    const seen: { i: number; x: number; y: number }[] = []
    let tag: { x: number; y: number } | undefined
    pins.forEach((pin, i) => {
      rotate(latLonToVector3(pin.lat, pin.lon), eye, r)
      if (r[2] >= HORIZON) return
      const [x, y] = project(r, eye, 1)
      seen.push({ i, x, y })
      const k = i === sel ? 4 : 1
      main.erase(x - k - 1, y - k - 1, k * 2 + 3, k * 2 + 3)
      for (let dy = -k; dy <= k; dy++) main.hspan(y + dy, x - k, x + k + 1)
      if (i === sel) tag = { x, y }
    })
    if (tag) {
      const text = pins[sel]!.username
      const w = text.length * name.cellW
      const right = tag.x + 16 + w < main.w
      const x = Math.round(right ? tag.x + 16 : tag.x - 16 - w), y = Math.round(tag.y - name.cellH / 2)
      path(main, [-11, -11, 11, -11, 11, 11, -11, 11, -11, -11], tag.x, tag.y)
      main.erase(x - 2, y, w + 4, name.cellH)
      main.text(x, y, text, name)
    }
    return seen
  }
}

/** Radius of the outline the sphere shows at this scale, wider than the scale by the perspective. */
const limb = (scale: number): number => scale * FOCAL / Math.sqrt(FOCAL * FOCAL - 1)

/** The scale at which the sphere fills a circle of radius `r`. */
export const scaleFor = (r: number): number => r * Math.sqrt(FOCAL * FOCAL - 1) / FOCAL
