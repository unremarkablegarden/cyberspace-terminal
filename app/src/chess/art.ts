// The pieces for the console's board, rasterised from the white set: body and
// drawn lines apart, so one drawing gives the solid white piece and the lined black one.

import type { PieceArt } from '@cyberspace/console'
import bishop from './svg/bishop.svg?raw'
import king from './svg/king.svg?raw'
import knight from './svg/knight.svg?raw'
import pawn from './svg/pawn.svg?raw'
import queen from './svg/queen.svg?raw'
import rook from './svg/rook.svg?raw'

const SOURCE = { bishop, king, knight, pawn, queen, rook }
/** Alpha and luma, 0 to 255, above which a pixel is in the piece and in its body. */
const EDGE = 96
const BODY = 128

async function raster(svg: string, size: number): Promise<Uint8Array> {
  const sized = svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) =>
    `<svg${attrs.replace(/\s+(?:width|height)="[^"]*"/g, '')} width="${size}" height="${size}">`)
  const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(image, 0, 0, size, size)
    const { data } = ctx.getImageData(0, 0, size, size)
    return Uint8Array.from({ length: size * size }, (_, i) =>
      (data[i * 4 + 3]! < EDGE ? 0 : data[i * 4]! > BODY ? 1 : 2))
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function pieceArt(size: number): Promise<PieceArt> {
  const kinds = Object.keys(SOURCE) as (keyof typeof SOURCE)[]
  const all = await Promise.all(kinds.map(k => raster(SOURCE[k], size)))
  return Object.fromEntries(kinds.map((k, i) => [k, all[i]])) as PieceArt
}
